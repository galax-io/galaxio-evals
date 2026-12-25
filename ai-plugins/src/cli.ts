import { execFile } from 'node:child_process';
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { aggregateSuite, buildCommitStatusPayload, compareSuites, evaluateReleaseGate } from './metrics.js';
import { resolvePluginRef } from './plugin-source.js';
import { buildPublicEvalReport, writePublicReport } from './public-report.js';
import { appendHistoryRecord, renderMarkdownSummary } from './report.js';
import type {
  CommitStatusPayload,
  EvalCase,
  HarnessName,
  PublicEvalHarnessRow,
  SuiteName,
  TrialExecution,
} from './types.js';

const execFileAsync = promisify(execFile);
const SHA_RE = /^[0-9a-f]{40}$/i;
const DEFAULT_PLUGIN_REPO = 'https://github.com/galax-io/ai-plugins.git';

const VALID_HARNESSES = new Set<HarnessName>(['claude-code', 'agy']);
const VALID_SUITES = new Set<string>(['smoke', 'regression', 'triggers', 'all']);

/** Parsed CLI arguments for `eval:ai-plugins`. */
export interface ParsedCliArgs {
  readonly plugin: string;
  readonly pluginVersion: string | null;
  readonly ref: string;
  readonly baseline: string | null;
  readonly suite: SuiteName | 'all';
  readonly harnesses: readonly HarnessName[];
  readonly model: string;
  readonly trials: number;
  readonly image: string;
  readonly publishStatus: boolean;
  readonly extraSuitesDirs: readonly string[];
  readonly publicReportDir: string | null;
}

/**
 * Parses and validates CLI flags for `ai-plugins/src/cli.ts`.
 */
export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let plugin = 'galaxio-gatling';
  let pluginVersion: string | null = null;
  let ref = 'main';
  let baseline: string | null = 'main';
  let suite: SuiteName | 'all' = 'smoke';
  let harnesses: HarnessName[] = ['claude-code'];
  let model = 'claude-sonnet-5-6';
  let trials = 1;
  let image = 'galaxio-ai-plugins-eval:latest';
  let publishStatus = false;
  const extraSuitesDirs: string[] = [];
  let publicReportDir: string | null = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const next = (): string => {
      const value = argv[i + 1];
      if (value === undefined) {
        throw new Error(`Missing value for flag ${arg}`);
      }
      i += 1;
      return value;
    };

    switch (arg) {
      case '--plugin':
        plugin = next();
        break;
      case '--plugin-version':
        pluginVersion = next();
        break;
      case '--ref':
        ref = next();
        break;
      case '--baseline': {
        const val = next();
        baseline = val === 'none' ? null : val;
        break;
      }
      case '--suite': {
        const val = next();
        if (!VALID_SUITES.has(val)) {
          throw new Error(`Unknown suite "${val}". Expected one of: smoke, regression, triggers, all`);
        }
        suite = val as SuiteName | 'all';
        break;
      }
      case '--harness': {
        const items = next()
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s.length > 0);
        if (items.length === 0) {
          throw new Error('Empty --harness value');
        }
        for (const item of items) {
          if (!VALID_HARNESSES.has(item as HarnessName)) {
            throw new Error(`Unknown harness "${item}". Expected one of: claude-code, agy`);
          }
        }
        harnesses = items as HarnessName[];
        break;
      }
      case '--model':
        model = next();
        break;
      case '--trials':
      case '--repeat': {
        const parsed = Number.parseInt(next(), 10);
        if (!Number.isFinite(parsed) || parsed < 1) {
          throw new Error(`Invalid --trials value: must be integer >= 1`);
        }
        trials = parsed;
        break;
      }
      case '--image':
        image = next();
        break;
      case '--publish-status':
        publishStatus = true;
        break;
      case '--extra-suites':
        extraSuitesDirs.push(next());
        break;
      case '--public-report-dir':
        publicReportDir = next();
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    plugin,
    pluginVersion,
    ref,
    baseline,
    suite,
    harnesses,
    model,
    trials,
    image,
    publishStatus,
    extraSuitesDirs,
    publicReportDir,
  };
}

/** Input for generating a Promptfoo config object. */
export interface BuildPromptfooConfigInput {
  readonly cases: readonly EvalCase[];
  readonly harness: HarnessName;
  readonly model: string;
  readonly image: string;
  readonly candidateSha: string;
  readonly baselineSha: string | null;
  readonly candidatePluginDir: string;
  readonly baselinePluginDir: string | null;
  readonly providerModulePath: string;
  readonly trials: number;
  readonly mode: 'offline' | 'live';
}

/**
 * Generates a Promptfoo configuration object with caching disabled and paired providers.
 */
export function buildPromptfooConfig(input: BuildPromptfooConfigInput): {
  description: string;
  prompts: string[];
  providers: Array<{ id: string; label: string; config: Record<string, unknown> }>;
  tests: Array<{ description: string; vars: Record<string, unknown> }>;
  evaluateOptions: { cache: false; repeat: number };
} {
  const providerRef = pathToFileURL(input.providerModulePath).href;
  const providers: Array<{ id: string; label: string; config: Record<string, unknown> }> = [
    {
      id: providerRef,
      label: `candidate:${input.harness}`,
      config: {
        harness: input.harness,
        variant: 'candidate',
        model: input.model,
        image: input.image,
        pluginSha: input.candidateSha,
        pluginMountDir: input.candidatePluginDir,
        mode: input.mode,
      },
    },
  ];

  if (input.baselineSha !== null) {
    providers.push({
      id: providerRef,
      label: `baseline:${input.harness}`,
      config: {
        harness: input.harness,
        variant: input.baselinePluginDir === null ? 'no-plugin' : 'baseline',
        model: input.model,
        image: input.image,
        pluginSha: input.baselineSha,
        pluginMountDir: input.baselinePluginDir,
        mode: input.mode,
      },
    });
  }

  return {
    description: `galaxio ai-plugins eval (${input.harness})`,
    prompts: ['{{prompt}}'],
    providers,
    tests: input.cases.map((evalCase) => ({
      description: `${evalCase.suite}/${evalCase.id}`,
      vars: { prompt: evalCase.prompt, evalCase },
    })),
    evaluateOptions: {
      cache: false,
      repeat: input.trials,
    },
  };
}

/**
 * Loads all `EvalCase` manifests under `ai-plugins/suites/<plugin>/`.
 */
export async function loadSuiteCases(
  suitesRootDir: string,
  plugin: string,
  suite: SuiteName | 'all',
  extraSuitesDirs: readonly string[] = [],
): Promise<EvalCase[]> {
  const targetSuites: readonly SuiteName[] =
    suite === 'all' ? ['smoke', 'regression', 'triggers'] : [suite];
  const roots = [suitesRootDir, ...extraSuitesDirs];
  const loaded: EvalCase[] = [];

  for (const root of roots) {
    for (const s of targetSuites) {
      const dir = join(root, plugin, s);
      let entries: string[];
      try {
        entries = await readdir(dir);
      } catch {
        continue;
      }
      for (const name of entries.sort()) {
        if (name.startsWith('.')) continue;
        const casePath = join(dir, name, 'case.json');
        try {
          const raw = await readFile(casePath, 'utf8');
          loaded.push(JSON.parse(raw) as EvalCase);
        } catch {
          continue;
        }
      }
    }
  }
  return loaded;
}

/** Injectable runner for `gh` invocations so unit tests remain offline. */
export type GhRunner = (args: readonly string[]) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

const defaultGhRunner: GhRunner = async (args) => {
  try {
    const { stdout, stderr } = await execFileAsync('gh', [...args], { encoding: 'utf8' });
    return { exitCode: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
    return {
      exitCode: typeof e.code === 'number' ? e.code : 1,
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? e.message ?? 'gh command failed',
    };
  }
};

/**
 * Publishes a sanitized Commit Status (`evals/ai-plugins`) to `galax-io/ai-plugins`.
 * Never attaches `target_url`, logs, or hidden case IDs.
 */
export async function publishCommitStatus(
  sha: string,
  payload: CommitStatusPayload,
  gh: GhRunner = defaultGhRunner,
  repo = 'galax-io/ai-plugins',
): Promise<void> {
  if (!SHA_RE.test(sha)) {
    throw new Error(`Invalid commit SHA for commit status: "${sha}"`);
  }
  const args = [
    'api',
    '--method',
    'POST',
    `repos/${repo}/statuses/${sha}`,
    '-f',
    `state=${payload.state}`,
    '-f',
    `context=${payload.context}`,
    '-f',
    `description=${payload.description}`,
  ];
  const res = await gh(args);
  if (res.exitCode !== 0) {
    throw new Error(`Failed to publish commit status to ${repo}@${sha}: ${res.stderr.trim()}`);
  }
}

async function runCli(argv: readonly string[]): Promise<number> {
  const args = parseCliArgs(argv);
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const suitesRootDir = join(rootDir, 'ai-plugins', 'suites');
  const publicCases = await loadSuiteCases(suitesRootDir, args.plugin, args.suite);
  const cases =
    args.extraSuitesDirs.length > 0
      ? await loadSuiteCases(suitesRootDir, args.plugin, args.suite, args.extraSuitesDirs)
      : publicCases;

  if (cases.length === 0) {
    console.error(`No cases found for plugin="${args.plugin}" suite="${args.suite}"`);
    return 1;
  }

  const gitRunner = async (gitArgs: readonly string[]) => {
    try {
      const { stdout, stderr } = await execFileAsync('git', [...gitArgs], { encoding: 'utf8' });
      return { exitCode: 0, stdout, stderr };
    } catch (err) {
      const e = err as { code?: number; stdout?: string; stderr?: string; message?: string };
      return {
        exitCode: typeof e.code === 'number' ? e.code : 1,
        stdout: e.stdout ?? '',
        stderr: e.stderr ?? e.message ?? 'git command failed',
      };
    }
  };

  const candidateSha = await resolvePluginRef(DEFAULT_PLUGIN_REPO, args.ref, gitRunner);
  const baselineSha =
    args.baseline === null ? null : await resolvePluginRef(DEFAULT_PLUGIN_REPO, args.baseline, gitRunner);

  const resultsDir = join(rootDir, 'ai-plugins', 'results');
  await mkdir(resultsDir, { recursive: true });
  const providerModulePath = join(rootDir, 'dist', 'src', 'docker-agent-provider.js');

  const promptfoo = await import('promptfoo');

  let overallExit = 0;
  const publicRows: PublicEvalHarnessRow[] = [];

  for (const harness of args.harnesses) {
    const config = buildPromptfooConfig({
      cases,
      harness,
      model: args.model,
      image: args.image,
      candidateSha,
      baselineSha,
      candidatePluginDir: process.env.CANDIDATE_PLUGIN_DIR ?? '',
      baselinePluginDir: process.env.BASELINE_PLUGIN_DIR ?? null,
      providerModulePath,
      trials: args.trials,
      mode: 'live',
    });

    const configPath = join(resultsDir, `promptfoo-${harness}.json`);
    await writeFile(configPath, JSON.stringify(config, null, 2), 'utf8');

    const startedAt = Date.now();
    const evalRecord = await promptfoo.evaluate(
      {
        description: config.description,
        prompts: config.prompts,
        providers: config.providers,
        tests: config.tests.map((t) => ({
          description: t.description,
          vars: t.vars as Record<string, string | object>,
        })),
      },
      { cache: false, repeat: args.trials },
    );
    const evalSummary = await evalRecord.toEvaluateSummary();
    const durationMs = Date.now() - startedAt;

    const candidateTrials: TrialExecution[] = [];
    const baselineTrials: TrialExecution[] = [];
    const trialCounters = new Map<string, number>();

    for (const row of evalSummary.results) {
      const meta = row.response?.metadata;
      if (meta === undefined || meta.verdict === undefined) continue;
      const variant = (meta.variant as TrialExecution['variant']) ?? 'candidate';
      const caseId = String(meta.caseId ?? 'unknown');
      const key = `${variant}:${caseId}`;
      const trialIndex = row.repeatIndex ?? trialCounters.get(key) ?? 0;
      trialCounters.set(key, trialIndex + 1);

      const execution: TrialExecution = {
        caseId,
        variant,
        trialIndex,
        harness,
        harnessVersion: String(meta.harnessVersion ?? 'unknown'),
        model: args.model,
        pluginSha: (meta.pluginSha as string | null) ?? null,
        durationMs: Number(meta.durationMs ?? 0),
        tokenUsage: (meta.tokenUsage as TrialExecution['tokenUsage']) ?? {},
        trajectory: (meta.trajectory as TrialExecution['trajectory']) ?? {
          activatedSkills: [],
          readReferences: [],
        },
        verdict: meta.verdict as TrialExecution['verdict'],
      };

      if (variant === 'candidate') {
        candidateTrials.push(execution);
      } else {
        baselineTrials.push(execution);
      }
    }

    const candidateAgg = aggregateSuite(candidateTrials);
    const baselineAgg = aggregateSuite(baselineTrials);
    const comparison = baselineSha !== null ? compareSuites(candidateAgg, baselineAgg) : undefined;
    const gate = baselineSha !== null ? evaluateReleaseGate(candidateAgg, baselineAgg) : undefined;

    const totalTokens = candidateTrials.reduce(
      (acc, t) => ({
        promptTokens: acc.promptTokens + (t.tokenUsage.promptTokens ?? 0),
        completionTokens: acc.completionTokens + (t.tokenUsage.completionTokens ?? 0),
        totalTokens: acc.totalTokens + (t.tokenUsage.totalTokens ?? 0),
      }),
      { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    );

    const summary = renderMarkdownSummary({
      plugin: args.plugin,
      suite: args.suite,
      ref: args.ref,
      sha: candidateSha,
      baselineRef: args.baseline,
      harness,
      harnessVersion: candidateTrials[0]?.harnessVersion ?? 'unknown',
      model: args.model,
      trials: args.trials,
      durationMs,
      tokenUsage: totalTokens,
      candidate: candidateAgg,
      comparison,
    });

    await writeFile(join(resultsDir, `summary-${harness}.md`), summary, 'utf8');
    await appendHistoryRecord(join(resultsDir, 'history.jsonl'), {
      ts: new Date().toISOString(),
      plugin: args.plugin,
      suite: args.suite,
      ref: args.ref,
      sha: candidateSha,
      baselineRef: args.baseline,
      harness,
      harnessVersion: candidateTrials[0]?.harnessVersion ?? 'unknown',
      model: args.model,
      trials: args.trials,
      durationMs,
      tokenUsage: totalTokens,
      passAtK: candidateAgg.passAtK,
      passCaretK: candidateAgg.passCaretK,
      infraErrors: candidateAgg.totalInfraErrors,
      categoryCounts: candidateAgg.categoryCounts,
    });

    publicRows.push({
      harness,
      model: args.model,
      trials: args.trials,
      passAtK: candidateAgg.passAtK,
      passCaretK: candidateAgg.passCaretK,
      baselinePassAtK: baselineSha !== null ? baselineAgg.passAtK : null,
      baselineLabel: baselineSha !== null ? args.baseline : null,
      infraErrors: candidateAgg.totalInfraErrors,
    });

    if (gate !== undefined) {
      if (args.publishStatus) {
        const payload = buildCommitStatusPayload(gate, candidateAgg);
        await publishCommitStatus(candidateSha, payload);
      }
      if (gate.status !== 'pass') {
        overallExit = 1;
      }
    }
  }

  if (args.publicReportDir !== null) {
    const publicReport = buildPublicEvalReport({
      plugin: args.plugin,
      pluginVersion: args.pluginVersion,
      ref: args.ref,
      sha: candidateSha,
      updatedAt: new Date().toISOString(),
      publicCasesCount: publicCases.length,
      harnesses: publicRows,
    });
    await writePublicReport(args.publicReportDir, publicReport);
  }

  return overallExit;
}

const isEntrypoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntrypoint) {
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    },
  );
}
