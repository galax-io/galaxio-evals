import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { aggregateSuite, buildCommitStatusPayload, compareSuites, evaluateReleaseGate } from './metrics.js';
import { resolvePluginRef, stagePluginForHarness, type GitRunner } from './plugin-source.js';
import { buildPublicEvalReport, writePublicReport } from './public-report.js';
import { appendHistoryRecord, renderMarkdownSummary } from './report.js';
import type {
  CommitStatusPayload,
  EvalCase,
  HarnessName,
  PublicEvalCaseRow,
  PublicEvalHarnessRow,
  SuiteName,
  TokenUsage,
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
  readonly model: string | null;
  readonly trials: number;
  readonly image: string;
  readonly publishStatus: boolean;
  readonly extraSuitesDirs: readonly string[];
  readonly publicReportDir: string | null;
}

/**
 * Returns the default model identifier for the given harness.
 */
export function defaultModelForHarness(harness: HarnessName): string {
  return harness === 'claude-code' ? 'claude-sonnet-5-6' : 'gemini-helium-medium';
}

/**
 * Resolves the effective model identifier for a harness, preferring an explicit override.
 */
export function resolveModelForHarness(harness: HarnessName, explicitModel: string | null): string {
  return explicitModel ?? defaultModelForHarness(harness);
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
  let model: string | null = null;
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
  readonly caseDirs?: Readonly<Record<string, string>>;
  readonly harness: HarnessName;
  readonly model: string;
  readonly image: string;
  readonly candidateSha: string;
  readonly baselineSha: string | null;
  readonly candidatePluginDir: string;
  readonly baselinePluginDir: string | null;
  readonly includeNoPluginBaseline?: boolean;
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

  if (input.baselineSha !== null || input.includeNoPluginBaseline === true) {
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
    tests: input.cases.map((evalCase) => {
      const caseDir =
        input.caseDirs?.[`${evalCase.suite}/${evalCase.id}`] ?? input.caseDirs?.[evalCase.id];
      return {
        description: `${evalCase.suite}/${evalCase.id}`,
        vars: {
          prompt: evalCase.prompt,
          evalCase,
          ...(caseDir !== undefined ? { caseDir } : {}),
        },
      };
    }),
    evaluateOptions: {
      cache: false,
      repeat: input.trials,
    },
  };
}

/** Loaded `EvalCase` paired with its on-disk directory. */
export interface LoadedSuiteCase {
  readonly evalCase: EvalCase;
  readonly caseDir: string;
}

/**
 * Loads `EvalCase` manifests paired with their directories from both
 * `<root>/<plugin>/<suite>/<case>/case.json` and flat `<root>/<plugin>/<case>/case.json`.
 */
export async function loadSuiteCasesWithDirs(
  suitesRootDir: string,
  plugin: string,
  suite: SuiteName | 'all',
  extraSuitesDirs: readonly string[] = [],
): Promise<LoadedSuiteCase[]> {
  const targetSuites: readonly SuiteName[] =
    suite === 'all' ? ['smoke', 'regression', 'triggers'] : [suite];
  const targetSet = new Set<SuiteName>(targetSuites);
  const roots = [suitesRootDir, ...extraSuitesDirs];
  const loaded: LoadedSuiteCase[] = [];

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
        const caseDir = join(dir, name);
        try {
          const raw = await readFile(join(caseDir, 'case.json'), 'utf8');
          loaded.push({ evalCase: JSON.parse(raw) as EvalCase, caseDir });
        } catch {
          continue;
        }
      }
    }

    const flatDir = join(root, plugin);
    let flatEntries: string[];
    try {
      flatEntries = await readdir(flatDir);
    } catch {
      continue;
    }
    for (const name of flatEntries.sort()) {
      if (name.startsWith('.') || name === 'smoke' || name === 'regression' || name === 'triggers') {
        continue;
      }
      const caseDir = join(flatDir, name);
      try {
        const raw = await readFile(join(caseDir, 'case.json'), 'utf8');
        const evalCase = JSON.parse(raw) as EvalCase;
        if (targetSet.has(evalCase.suite)) {
          loaded.push({ evalCase, caseDir });
        }
      } catch {
        continue;
      }
    }
  }
  return loaded;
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
  const withDirs = await loadSuiteCasesWithDirs(suitesRootDir, plugin, suite, extraSuitesDirs);
  return withDirs.map((item) => item.evalCase);
}

async function fetchPluginCheckout(
  repoUrl: string,
  sha: string,
  pluginName: string,
  destDir: string,
  git: GitRunner,
): Promise<string> {
  await mkdir(destDir, { recursive: true });
  const steps: string[][] = [
    ['init', '-q'],
    ['remote', 'add', 'origin', repoUrl],
    ['fetch', '-q', '--depth', '1', 'origin', sha],
    ['checkout', '-q', 'FETCH_HEAD'],
  ];
  for (const step of steps) {
    const res = await git(step, destDir);
    if (res.exitCode !== 0) {
      throw new Error(`git ${step[0]} failed for ${repoUrl}@${sha}: ${res.stderr.trim()}`);
    }
  }
  return join(destDir, 'plugins', pluginName);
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
  const publicLoaded = await loadSuiteCasesWithDirs(suitesRootDir, args.plugin, args.suite);
  const publicCaseSuiteMap = new Map<string, SuiteName>(
    publicLoaded.map((item) => [item.evalCase.id, item.evalCase.suite]),
  );
  const allLoaded =
    args.extraSuitesDirs.length > 0
      ? await loadSuiteCasesWithDirs(suitesRootDir, args.plugin, args.suite, args.extraSuitesDirs)
      : publicLoaded;

  if (allLoaded.length === 0) {
    console.error(`No cases found for plugin="${args.plugin}" suite="${args.suite}"`);
    return 1;
  }

  const cases = allLoaded.map((item) => item.evalCase);
  const caseDirs: Record<string, string> = {};
  for (const item of allLoaded) {
    caseDirs[`${item.evalCase.suite}/${item.evalCase.id}`] = item.caseDir;
  }

  const gitRunner: GitRunner = async (gitArgs, cwd) => {
    try {
      const { stdout, stderr } = await execFileAsync('git', [...gitArgs], {
        cwd,
        encoding: 'utf8',
      });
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

  const isNoPluginBaseline = args.baseline === 'no-plugin';
  const hasRefBaseline = args.baseline !== null && !isNoPluginBaseline;
  const hasAnyBaseline = hasRefBaseline || isNoPluginBaseline;

  const candidateSha = await resolvePluginRef(DEFAULT_PLUGIN_REPO, args.ref, gitRunner);
  const baselineSha = hasRefBaseline
    ? await resolvePluginRef(DEFAULT_PLUGIN_REPO, args.baseline!, gitRunner)
    : null;

  const resultsDir = join(rootDir, 'ai-plugins', 'results');
  await mkdir(resultsDir, { recursive: true });
  const providerModulePath = join(rootDir, 'dist', 'src', 'docker-agent-provider.js');
  const stageRoot = await mkdtemp(join(tmpdir(), 'eval-plugins-'));

  try {
    const candidateSourceDir =
      process.env.CANDIDATE_PLUGIN_DIR?.trim() ||
      (await fetchPluginCheckout(
        DEFAULT_PLUGIN_REPO,
        candidateSha,
        args.plugin,
        join(stageRoot, 'checkout-candidate'),
        gitRunner,
      ));
    const baselineSourceDir =
      baselineSha === null
        ? null
        : process.env.BASELINE_PLUGIN_DIR?.trim() ||
          (await fetchPluginCheckout(
            DEFAULT_PLUGIN_REPO,
            baselineSha,
            args.plugin,
            join(stageRoot, 'checkout-baseline'),
            gitRunner,
          ));

    const promptfoo = await import('promptfoo');

    let overallExit = 0;
    const publicRows: PublicEvalHarnessRow[] = [];

    for (const harness of args.harnesses) {
      const harnessModel = resolveModelForHarness(harness, args.model);
      const candStage = await stagePluginForHarness({
        sourcePluginDir: candidateSourceDir,
        destinationDir: join(stageRoot, `stage-candidate-${harness}`),
        harness,
        variant: 'candidate',
        pluginName: args.plugin,
      });
      const baseStage =
        baselineSourceDir === null
          ? { staged: false, mountPath: null }
          : await stagePluginForHarness({
              sourcePluginDir: baselineSourceDir,
              destinationDir: join(stageRoot, `stage-baseline-${harness}`),
              harness,
              variant: 'baseline',
              pluginName: args.plugin,
            });

      const config = buildPromptfooConfig({
        cases,
        caseDirs,
        harness,
        model: harnessModel,
        image: args.image,
        candidateSha,
        baselineSha,
        candidatePluginDir: candStage.mountPath ?? '',
        baselinePluginDir: baseStage.mountPath,
        includeNoPluginBaseline: isNoPluginBaseline,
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
          model: harnessModel,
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
      const comparison = hasAnyBaseline ? compareSuites(candidateAgg, baselineAgg) : undefined;
      const gate = hasAnyBaseline ? evaluateReleaseGate(candidateAgg, baselineAgg) : undefined;

      const hasCachedTokens = candidateTrials.some((t) => t.tokenUsage.cachedTokens !== undefined);
      const totalTokens = candidateTrials.reduce<TokenUsage>(
        (acc, t) => ({
          promptTokens: (acc.promptTokens ?? 0) + (t.tokenUsage.promptTokens ?? 0),
          completionTokens: (acc.completionTokens ?? 0) + (t.tokenUsage.completionTokens ?? 0),
          totalTokens: (acc.totalTokens ?? 0) + (t.tokenUsage.totalTokens ?? 0),
          ...(hasCachedTokens
            ? { cachedTokens: (acc.cachedTokens ?? 0) + (t.tokenUsage.cachedTokens ?? 0) }
            : {}),
        }),
        {
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          ...(hasCachedTokens ? { cachedTokens: 0 } : {}),
        },
      );

      const harnessVersion = candidateTrials[0]?.harnessVersion ?? 'unknown';

      const summary = renderMarkdownSummary({
        plugin: args.plugin,
        suite: args.suite,
        ref: args.ref,
        sha: candidateSha,
        baselineRef: args.baseline,
        harness,
        harnessVersion,
        model: harnessModel,
        trials: args.trials,
        durationMs,
        tokenUsage: totalTokens,
        candidate: candidateAgg,
        comparison,
      });

      await writeFile(join(resultsDir, `summary-${harness}.md`), summary, 'utf8');
      console.log(summary);
      for (const trial of candidateTrials) {
        if (trial.verdict.status !== 'pass') {
          console.log(
            `[${harness}] ${trial.caseId}: ${trial.verdict.status} (${trial.verdict.category ?? 'none'}) — ${trial.verdict.reason}`,
          );
        }
      }
      await appendHistoryRecord(join(resultsDir, 'history.jsonl'), {
        ts: new Date().toISOString(),
        plugin: args.plugin,
        suite: args.suite,
        ref: args.ref,
        sha: candidateSha,
        baselineRef: args.baseline,
        harness,
        harnessVersion,
        model: harnessModel,
        trials: args.trials,
        durationMs,
        tokenUsage: totalTokens,
        passAtK: candidateAgg.passAtK,
        passCaretK: candidateAgg.passCaretK,
        infraErrors: candidateAgg.totalInfraErrors,
        categoryCounts: candidateAgg.categoryCounts,
      });

      const publicCaseRows: PublicEvalCaseRow[] = [];
      for (const c of candidateAgg.cases) {
        const caseSuite = publicCaseSuiteMap.get(c.caseId);
        if (caseSuite === undefined) continue;
        publicCaseRows.push({
          caseId: c.caseId,
          suite: caseSuite,
          passedTrials: c.passedTrials,
          validTrials: c.validTrials,
          infraErrors: c.infraErrors,
          passAtK: c.passAtK,
          passCaretK: c.passCaretK,
        });
      }

      publicRows.push({
        harness,
        harnessVersion,
        model: harnessModel,
        trials: args.trials,
        passAtK: candidateAgg.passAtK,
        passCaretK: candidateAgg.passCaretK,
        baselinePassAtK: hasAnyBaseline ? baselineAgg.passAtK : null,
        baselineLabel: hasAnyBaseline ? args.baseline : null,
        infraErrors: candidateAgg.totalInfraErrors,
        durationMs,
        tokenUsage: totalTokens,
        categoryCounts: candidateAgg.categoryCounts,
        cases: publicCaseRows,
      });

      if (gate !== undefined) {
        if (args.publishStatus) {
          const payload = buildCommitStatusPayload(gate, candidateAgg);
          await publishCommitStatus(candidateSha, payload);
        }
        if (gate.status !== 'pass') {
          overallExit = 1;
        }
      } else if (
        candidateTrials.length === 0 ||
        candidateAgg.totalInfraErrors > 0 ||
        candidateAgg.cases.some((c) => c.validTrials === 0)
      ) {
        overallExit = 1;
      }
    }

    if (args.publicReportDir !== null) {
      const publicReport = buildPublicEvalReport({
        plugin: args.plugin,
        pluginVersion: args.pluginVersion,
        ref: args.ref,
        sha: candidateSha,
        updatedAt: new Date().toISOString(),
        publicCasesCount: publicLoaded.length,
        harnesses: publicRows,
      });
      await writePublicReport(args.publicReportDir, publicReport);
    }

    return overallExit;
  } finally {
    await rm(stageRoot, { recursive: true, force: true });
  }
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
