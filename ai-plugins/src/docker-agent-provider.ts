import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { ApiProvider, CallApiContextParams, ProviderResponse } from 'promptfoo';

import {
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
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly artifactsDir?: string;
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
    const extraSecrets = Object.values(this.config.env).filter(
      (v): v is string => typeof v === 'string' && v.trim().length > 0,
    );

    const starterDir =
      this.deps.resolveStarterDir?.(evalCase) ??
      join(process.cwd(), 'ai-plugins', 'suites', evalCase.plugin, evalCase.suite, evalCase.id, 'starter');
    const workspaceDir = await mkdtemp(join(tmpdir(), `eval-ws-${evalCase.id}-`));

    try {
      await cp(starterDir, workspaceDir, { recursive: true, dereference: false });

      const command =
        this.config.harness === 'claude-code'
          ? buildClaudeCommand({
              prompt,
              model: this.config.model,
              pluginMountDir: this.config.pluginMountDir === null ? null : '/plugin',
            })
          : buildAgyCommand({ prompt, model: this.config.model });

      const executeDocker = this.deps.runDocker ?? ((req) => runInDocker(req));
      const dockerResult = await executeDocker({
        image: this.config.image,
        workspaceDir,
        pluginMountDir: this.config.pluginMountDir,
        harness: this.config.harness,
        command,
        env: this.config.env,
        timeoutSeconds: evalCase.timeoutSeconds,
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
          : await (this.deps.listChangedFiles?.(starterDir, workspaceDir) ?? Promise.resolve([]));

      const caseDir = join(
        process.cwd(),
        'ai-plugins',
        'suites',
        evalCase.plugin,
        evalCase.suite,
        evalCase.id,
      );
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
      await rm(workspaceDir, { recursive: true, force: true });
    }
  }
}

export { DockerAgentProvider };
