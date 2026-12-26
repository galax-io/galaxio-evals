/** Target CLI agent harnesses supported by the ai-plugins Docker eval runner. */
export type HarnessName = 'claude-code' | 'agy';

/** Variant executed in a paired A/B or baseline comparison. */
export type EvalVariant = 'candidate' | 'baseline' | 'no-plugin';

/** Logical grouping of eval cases under a plugin suite directory. */
export type SuiteName = 'smoke' | 'regression' | 'triggers';

/** Evaluation mode for a single case. */
export type CaseKind = 'outcome' | 'trigger_positive' | 'trigger_negative';

/** Canonical taxonomy of evaluation failure reasons. */
export type FailureCategory =
  | 'trigger_miss'
  | 'false_trigger'
  | 'compile_error'
  | 'runtime_error'
  | 'invariant_violation'
  | 'unrequested_edit'
  | 'infra_error';

/** Skill-level failure categories excluding infrastructure failures. */
export type SkillFailureCategory = Exclude<FailureCategory, 'infra_error'>;

/** Top-level verdict status returned by a grader or trial evaluation. */
export type VerdictStatus = 'pass' | 'eval_fail' | 'infra_error';

/** Manifest contract loaded from each case's `case.json`. */
export interface EvalCase {
  readonly id: string;
  readonly plugin: string;
  readonly skill: string;
  readonly suite: SuiteName;
  readonly kind: CaseKind;
  readonly prompt: string;
  readonly expectedSkill: string;
  readonly allowedPaths?: readonly string[];
  readonly timeoutSeconds: number;
  readonly expectedNegativeCategory: SkillFailureCategory;
}

/** Diagnostic trajectory extracted from an agent stream (telemetry only for outcome cases). */
export interface TrajectoryTelemetry {
  readonly activatedSkills: readonly string[];
  readonly readReferences: readonly string[];
}

/** Token consumption reported by an agent harness. */
export interface TokenUsage {
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly totalTokens?: number;
  readonly cachedTokens?: number;
}

/** Result of an individual deterministic check inside a case grader. */
export interface GradeCheckResult {
  readonly name: string;
  readonly pass: boolean;
  readonly category?: SkillFailureCategory;
  readonly detail?: string;
}

/** Final deterministic verdict for one trial. */
export interface GradeVerdict {
  readonly status: VerdictStatus;
  readonly category?: FailureCategory;
  readonly reason: string;
  readonly checks: readonly GradeCheckResult[];
}

/** Input passed to each case's `grade.mjs` module. */
export interface CaseGradeInput {
  readonly workspaceDir: string;
  readonly evalCase: EvalCase;
  readonly trajectory: TrajectoryTelemetry;
  readonly changedFiles: readonly string[];
  readonly mode: 'offline' | 'live';
}

/** Signature exported by each case's `grade.mjs`. */
export type CaseGradeFn = (input: CaseGradeInput) => Promise<GradeVerdict>;

/** Normalized output produced by a harness stream parser. */
export interface ParsedHarnessOutput {
  readonly responseText: string;
  readonly tokenUsage: TokenUsage;
  readonly trajectory: TrajectoryTelemetry;
  readonly harnessVersion?: string;
  readonly infraError?: string;
}

/** Recorded outcome of one isolated Docker trial. */
export interface TrialExecution {
  readonly caseId: string;
  readonly variant: EvalVariant;
  readonly trialIndex: number;
  readonly harness: HarnessName;
  readonly harnessVersion: string;
  readonly model: string;
  readonly pluginSha: string | null;
  readonly durationMs: number;
  readonly tokenUsage: TokenUsage;
  readonly trajectory: TrajectoryTelemetry;
  readonly verdict: GradeVerdict;
  readonly diffSummary?: string;
  readonly errorTail?: string;
  readonly rawTranscriptRef?: string;
}

/** Per-case aggregate computed across `k` trials, excluding `infra_error` from validity. */
export interface CaseAggregate {
  readonly caseId: string;
  readonly validTrials: number;
  readonly passedTrials: number;
  readonly infraErrors: number;
  readonly passAtK: number | null;
  readonly passCaretK: number | null;
  readonly categoryCounts: Readonly<Partial<Record<FailureCategory, number>>>;
}

/** Suite-level aggregate derived from per-case aggregates. */
export interface SuiteAggregate {
  readonly totalCases: number;
  readonly evaluatedCases: number;
  readonly totalValidTrials: number;
  readonly totalPassedTrials: number;
  readonly totalInfraErrors: number;
  readonly passAtK: number | null;
  readonly passCaretK: number | null;
  readonly categoryCounts: Readonly<Partial<Record<FailureCategory, number>>>;
  readonly cases: readonly CaseAggregate[];
}

/** Delta comparing candidate against baseline across shared cases. */
export interface ComparisonSummary {
  readonly regressions: readonly string[];
  readonly improvements: readonly string[];
  readonly unchanged: readonly string[];
  readonly newFalseTriggers: readonly string[];
  readonly inconclusiveCases: readonly string[];
  readonly passAtKDelta: number | null;
  readonly passCaretKDelta: number | null;
}

/** Append-only JSONL record capturing run metrics over time. */
export interface HistoryRecord {
  readonly ts: string;
  readonly plugin: string;
  readonly suite: string;
  readonly ref: string;
  readonly sha: string;
  readonly baselineRef: string | null;
  readonly harness: HarnessName;
  readonly harnessVersion: string;
  readonly model: string;
  readonly trials: number;
  readonly durationMs: number;
  readonly tokenUsage: TokenUsage;
  readonly passAtK: number | null;
  readonly passCaretK: number | null;
  readonly infraErrors: number;
  readonly categoryCounts: Readonly<Partial<Record<FailureCategory, number>>>;
}

/** Outcome of the deterministic pre-release eval gate. */
export type ReleaseGateStatus = 'pass' | 'fail' | 'inconclusive';

/** Decision produced by `evaluateReleaseGate`. */
export interface ReleaseGateDecision {
  readonly status: ReleaseGateStatus;
  readonly regressions: readonly string[];
  readonly improvements: readonly string[];
  readonly newFalseTriggers: readonly string[];
  readonly inconclusiveCases: readonly string[];
  readonly summary: string;
}

/** Sanitized GitHub Commit Status payload published to `galax-io/ai-plugins`. */
export interface CommitStatusPayload {
  readonly context: 'evals/ai-plugins';
  readonly state: 'success' | 'failure' | 'error';
  readonly description: string;
}

/** One sanitized per-case result row in a public benchmark report. */
export interface PublicEvalCaseRow {
  readonly caseId: string;
  readonly suite: SuiteName;
  readonly passedTrials: number;
  readonly validTrials: number;
  readonly infraErrors: number;
  readonly passAtK: number | null;
  readonly passCaretK: number | null;
}

/** One sanitized harness row in a public benchmark report. */
export interface PublicEvalHarnessRow {
  readonly harness: HarnessName;
  readonly harnessVersion?: string;
  readonly model: string;
  readonly trials: number;
  readonly passAtK: number | null;
  readonly passCaretK: number | null;
  readonly baselinePassAtK: number | null;
  readonly baselineLabel: string | null;
  readonly infraErrors: number;
  readonly durationMs?: number;
  readonly tokenUsage?: TokenUsage;
  readonly categoryCounts?: Readonly<Partial<Record<FailureCategory, number>>>;
  readonly cases?: readonly PublicEvalCaseRow[];
}

/** Sanitized JSON artifact backing shields.io dynamic badges and public README tables. */
export interface PublicEvalReport {
  readonly schemaVersion: 1;
  readonly plugin: string;
  readonly pluginVersion: string | null;
  readonly ref: string;
  readonly sha: string;
  readonly updatedAt: string;
  readonly status: 'measured' | 'pending';
  readonly publicCasesCount: number;
  readonly harnesses: readonly PublicEvalHarnessRow[];
  readonly summary: {
    readonly passAtKPercent: number | null;
    readonly passCaretKPercent: number | null;
    readonly noPluginPassAtKPercent: number | null;
    readonly deltaVsNoPluginPp: number | null;
  };
  readonly badge: {
    readonly label: string;
    readonly message: string;
    readonly color: 'brightgreen' | 'green' | 'yellow' | 'red' | 'lightgrey';
  };
}
