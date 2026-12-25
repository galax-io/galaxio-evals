import { chmod, cp, lstat, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { ApiProvider, CallApiContextParams, ProviderResponse } from 'promptfoo';

import {
  defaultProcessRunner,
  runInDocker,
  type DockerExecutionRequest,
  type DockerExecutionResult,
} from './docker-runner.js';
import { gradeTrial, redactSecrets } from './grader.js';
import { buildAgyCommand, parseAgyStream } from './harness-agy.js';
import { buildClaudeCommand, parseClaudeStream } from './harness-claude.js';
import type {
  CaseGradeFn,
  EvalCase,
  EvalVariant,
  HarnessName,
  ParsedHarnessOutput,
} from './types.js';

/** Configuration passed to `DockerAgentProvider`. */
export interface DockerAgentProviderConfig {
  readonly harness: HarnessName;
  readonly variant: EvalVariant;
  readonly model: string;
  readonly image: string;
  readonly pluginSha: string | null;
  readonly pluginMountDir: string | null;
  readonly mode: 'offline' | 'live';
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly artifactsDir?: string;
  readonly platform?: string;
}

const IGNORED_DIRS = new Set(['target', 'build', '.gradle']);
const IGNORED_FILES = new Set(['.eval-transcript.log']);

async function makeContainerWritable(rootDir: string): Promise<void> {
  const info = await lstat(rootDir);
  if (info.isSymbolicLink()) return;
  if (info.isDirectory()) {
    await chmod(rootDir, 0o777);
    const entries = await readdir(rootDir);
    for (const name of entries) {
      await makeContainerWritable(join(rootDir, name));
    }
    return;
  }
  await chmod(rootDir, (info.mode & 0o111) !== 0 ? 0o777 : 0o666);
}

async function cleanupWorkspaceDir(
  workspaceDir: string,
  mode: 'offline' | 'live',
  image: string,
  platform?: string,
): Promise<void> {
  try {
    await rm(workspaceDir, { recursive: true, force: true });
  } catch {
    if (mode === 'live') {
      await defaultProcessRunner(
        'docker',
        [
          'run',
          '--rm',
          '--platform',
          platform ?? 'linux/amd64',
          '--user',
          '0:0',
          '--entrypoint',
          'sh',
          '-v',
          `${workspaceDir}:/cleanup`,
          image,
          '-c',
          'chmod -R a+rwx /cleanup && rm -rf /cleanup/* /cleanup/.[!.]* /cleanup/..?*',
        ],
        30,
        {},
      ).catch(() => undefined);
    }
    await rm(workspaceDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function collectFiles(rootDir: string, currentDir = rootDir): Promise<Map<string, Buffer>> {
  const result = new Map<string, Buffer>();
  let entries;
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch {
    return result;
  }
  for (const entry of entries) {
    const full = join(currentDir, entry.name);
    const rel = relative(rootDir, full).replaceAll('\\', '/');
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name) || rel === 'project/target') {
        continue;
      }
      const nested = await collectFiles(rootDir, full);
      for (const [k, v] of nested) {
        result.set(k, v);
      }
    } else if (entry.isFile()) {
      if (IGNORED_FILES.has(entry.name)) continue;
      result.set(rel, await readFile(full));
    }
  }
  return result;
}

/**
 * Recursively lists files added or modified relative to `starterDir`,
 * ignoring build artifacts (`target/`, `build/`, `.gradle/`, `project/target/`) and `.eval-transcript.log`.
 */
export async function defaultListChangedFiles(
  starterDir: string,
  workspaceDir: string,
): Promise<string[]> {
  const before = await collectFiles(starterDir);
  const after = await collectFiles(workspaceDir);
  const changed: string[] = [];

  for (const [rel, afterBuf] of after) {
    const beforeBuf = before.get(rel);
    if (beforeBuf === undefined || !beforeBuf.equals(afterBuf)) {
      changed.push(rel);
    }
  }

  return changed.sort();
}

/** Injectable dependencies keeping provider unit tests strictly offline. */
export interface DockerAgentProviderDeps {
  readonly runDocker?: (request: DockerExecutionRequest) => Promise<DockerExecutionResult>;
  readonly loadGradeFn?: (evalCase: EvalCase) => CaseGradeFn | Promise<CaseGradeFn>;
  readonly listChangedFiles?: (starterDir: string, workspaceDir: string) => Promise<readonly string[]>;
  readonly resolveStarterDir?: (evalCase: EvalCase) => string;
  readonly now?: () => number;
}

async function defaultLoadGradeFn(caseDir: string): Promise<CaseGradeFn> {
  const mod = (await import(pathToFileURL(join(caseDir, 'grade.mjs')).href)) as { grade: CaseGradeFn };
  return mod.grade;
}

/**
 * Promptfoo `ApiProvider` that runs either `claude-code` or `agy` inside a fresh Docker container,
 * keeps hidden checks outside the container, classifies `infra_error` separately from `eval_fail`,
 * and returns normalized telemetry and redacted diagnostic metadata.
 */
export default class DockerAgentProvider implements ApiProvider {
  readonly config: DockerAgentProviderConfig;
  private readonly deps: DockerAgentProviderDeps;

  constructor(options: {
    id?: string;
    config: DockerAgentProviderConfig;
    deps?: DockerAgentProviderDeps;
  }) {
    this.config = options.config;
    this.deps = options.deps ?? {};
  }

  id(): string {
    return `galaxio-docker:${this.config.harness}:${this.config.variant}:${this.config.model}`;
  }

  async callApi(prompt: string, context?: CallApiContextParams): Promise<ProviderResponse> {
    const evalCase = context?.vars?.evalCase as EvalCase | undefined;
    if (evalCase === undefined) {
      throw new Error('DockerAgentProvider requires context.vars.evalCase');
    }

    const now = this.deps.now ?? Date.now;
    const startedAt = now();
    const effectiveEnv = this.config.env ?? process.env;
    const extraSecrets = Object.values(effectiveEnv).filter(
      (v): v is string => typeof v === 'string' && v.trim().length > 0,
    );

    const caseDirFromVars =
      typeof context?.vars?.caseDir === 'string' && context.vars.caseDir.trim().length > 0
        ? context.vars.caseDir
        : undefined;
    const caseDir =
      caseDirFromVars ??
      join(process.cwd(), 'ai-plugins', 'suites', evalCase.plugin, evalCase.suite, evalCase.id);
    const starterDir = this.deps.resolveStarterDir?.(evalCase) ?? join(caseDir, 'starter');
    const workspaceDir = await mkdtemp(join(tmpdir(), `eval-ws-${evalCase.id}-`));

    try {
      await cp(starterDir, workspaceDir, { recursive: true, dereference: false });
      await makeContainerWritable(workspaceDir);

      const useGeminiApiKey =
        !(typeof effectiveEnv.AGY_OAUTH_TOKEN_FILE === 'string' && effectiveEnv.AGY_OAUTH_TOKEN_FILE.trim().length > 0) &&
        typeof effectiveEnv.GEMINI_API_KEY === 'string' &&
        effectiveEnv.GEMINI_API_KEY.trim().length > 0;

      const command =
        this.config.harness === 'claude-code'
          ? buildClaudeCommand({
              prompt,
              model: this.config.model,
              pluginMountDir: this.config.pluginMountDir === null ? null : '/plugin',
            })
          : buildAgyCommand({ prompt, model: this.config.model, useGeminiApiKey });

      const executeDocker = this.deps.runDocker ?? ((req) => runInDocker(req));
      const dockerResult = await executeDocker({
        image: this.config.image,
        workspaceDir,
        pluginMountDir: this.config.pluginMountDir,
        harness: this.config.harness,
        command,
        env: effectiveEnv,
        timeoutSeconds: evalCase.timeoutSeconds,
        platform: this.config.platform,
      });

      const durationMs = Math.max(0, now() - startedAt);
      let parsed: ParsedHarnessOutput;
      let infraError: string | undefined;

      if (dockerResult.kind === 'infra_error') {
        infraError = dockerResult.reason;
        parsed = {
          responseText: '',
          tokenUsage: {},
          trajectory: { activatedSkills: [], readReferences: [] },
          infraError,
        };
      } else {
        parsed =
          this.config.harness === 'claude-code'
            ? parseClaudeStream(dockerResult.stdout, dockerResult.stderr)
            : parseAgyStream(dockerResult.stdout, dockerResult.stderr);
        infraError = parsed.infraError;
      }

      const changedFiles =
        infraError !== undefined
          ? []
          : await (this.deps.listChangedFiles?.(starterDir, workspaceDir) ??
              defaultListChangedFiles(starterDir, workspaceDir));

      const gradeFn =
        infraError !== undefined
          ? async () => {
              throw new Error('unreachable');
            }
          : await (this.deps.loadGradeFn?.(evalCase) ?? defaultLoadGradeFn(caseDir));

      const verdict = await gradeTrial({
        workspaceDir,
        evalCase,
        trajectory: parsed.trajectory,
        changedFiles,
        mode: this.config.mode,
        gradeFn,
        infraError,
      });

      const errorTail = redactSecrets(
        [dockerResult.stderr, infraError ?? ''].filter(Boolean).join('\n').slice(-2000),
        extraSecrets,
      );

      let artifactDir: string | undefined;
      if (this.config.artifactsDir !== undefined && verdict.status !== 'pass') {
        artifactDir = join(this.config.artifactsDir, `${evalCase.id}-${this.config.variant}-${Date.now()}`);
        await writeFile(join(workspaceDir, '.eval-transcript.log'), redactSecrets(dockerResult.stdout, extraSecrets));
      }

      const promptfooTokenUsage = {
        ...(parsed.tokenUsage.promptTokens !== undefined ? { prompt: parsed.tokenUsage.promptTokens } : {}),
        ...(parsed.tokenUsage.completionTokens !== undefined
          ? { completion: parsed.tokenUsage.completionTokens }
          : {}),
        ...(parsed.tokenUsage.totalTokens !== undefined ? { total: parsed.tokenUsage.totalTokens } : {}),
      };

      return {
        output: redactSecrets(parsed.responseText, extraSecrets),
        tokenUsage: promptfooTokenUsage,
        metadata: {
          caseId: evalCase.id,
          variant: this.config.variant,
          harness: this.config.harness,
          harnessVersion: parsed.harnessVersion ?? 'unknown',
          model: this.config.model,
          pluginSha: this.config.pluginSha,
          durationMs,
          tokenUsage: parsed.tokenUsage,
          trajectory: parsed.trajectory,
          verdict,
          errorTail,
          ...(artifactDir !== undefined ? { artifactDir } : {}),
        },
      };
    } finally {
      await cleanupWorkspaceDir(workspaceDir, this.config.mode, this.config.image, this.config.platform);
    }
  }
}

export { DockerAgentProvider };
