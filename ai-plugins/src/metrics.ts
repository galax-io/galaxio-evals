import type {
  CaseAggregate,
  CommitStatusPayload,
  ComparisonSummary,
  FailureCategory,
  ReleaseGateDecision,
  SuiteAggregate,
  TrialExecution,
} from './types.js';

function incrementCategory(
  counts: Partial<Record<FailureCategory, number>>,
  category: FailureCategory | undefined,
): void {
  if (category === undefined) return;
  counts[category] = (counts[category] ?? 0) + 1;
}

/**
 * Aggregates all trials of one case.
 * `infra_error` trials are excluded from `validTrials` so provider/network faults never lower `pass@k` or `pass^k`.
 */
export function aggregateCase(caseId: string, trials: readonly TrialExecution[]): CaseAggregate {
  let validTrials = 0;
  let passedTrials = 0;
  let infraErrors = 0;
  const categoryCounts: Partial<Record<FailureCategory, number>> = {};

  for (const trial of trials) {
    if (trial.verdict.status === 'infra_error') {
      infraErrors += 1;
      incrementCategory(categoryCounts, 'infra_error');
      continue;
    }
    validTrials += 1;
    if (trial.verdict.status === 'pass') {
      passedTrials += 1;
    } else {
      incrementCategory(categoryCounts, trial.verdict.category);
    }
  }

  return {
    caseId,
    validTrials,
    passedTrials,
    infraErrors,
    passAtK: validTrials === 0 ? null : passedTrials > 0 ? 1 : 0,
    passCaretK: validTrials === 0 ? null : passedTrials === validTrials ? 1 : 0,
    categoryCounts,
  };
}

/**
 * Aggregates all trials across a suite grouped by `caseId`.
 */
export function aggregateSuite(trials: readonly TrialExecution[]): SuiteAggregate {
  const byCase = new Map<string, TrialExecution[]>();
  for (const trial of trials) {
    const existing = byCase.get(trial.caseId);
    if (existing !== undefined) {
      existing.push(trial);
    } else {
      byCase.set(trial.caseId, [trial]);
    }
  }

  const cases = [...byCase.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([caseId, list]) => aggregateCase(caseId, list));

  let totalValidTrials = 0;
  let totalPassedTrials = 0;
  let totalInfraErrors = 0;
  let evaluatedCases = 0;
  let passAtKSum = 0;
  let passCaretKSum = 0;
  const categoryCounts: Partial<Record<FailureCategory, number>> = {};

  for (const c of cases) {
    totalValidTrials += c.validTrials;
    totalPassedTrials += c.passedTrials;
    totalInfraErrors += c.infraErrors;
    if (c.passAtK !== null && c.passCaretK !== null) {
      evaluatedCases += 1;
      passAtKSum += c.passAtK;
      passCaretKSum += c.passCaretK;
    }
    for (const [cat, n] of Object.entries(c.categoryCounts) as [FailureCategory, number][]) {
      categoryCounts[cat] = (categoryCounts[cat] ?? 0) + n;
    }
  }

  return {
    totalCases: cases.length,
    evaluatedCases,
    totalValidTrials,
    totalPassedTrials,
    totalInfraErrors,
    passAtK: evaluatedCases === 0 ? null : passAtKSum / evaluatedCases,
    passCaretK: evaluatedCases === 0 ? null : passCaretKSum / evaluatedCases,
    categoryCounts,
    cases,
  };
}

/**
 * Compares candidate and baseline suite aggregates across cases.
 */
export function compareSuites(candidate: SuiteAggregate, baseline: SuiteAggregate): ComparisonSummary {
  const baseById = new Map(baseline.cases.map((c) => [c.caseId, c]));
  const regressions: string[] = [];
  const improvements: string[] = [];
  const unchanged: string[] = [];
  const newFalseTriggers: string[] = [];
  const inconclusiveCases: string[] = [];

  for (const cand of candidate.cases) {
    if (cand.validTrials === 0) {
      inconclusiveCases.push(cand.caseId);
      continue;
    }
    const base = baseById.get(cand.caseId);
    const candFalseTrigger = cand.categoryCounts.false_trigger ?? 0;
    const baseFalseTrigger = base?.categoryCounts.false_trigger ?? 0;
    if (candFalseTrigger > baseFalseTrigger) {
      newFalseTriggers.push(cand.caseId);
    }

    if (base === undefined || base.validTrials === 0) {
      unchanged.push(cand.caseId);
      continue;
    }

    const passAtKDrop = (cand.passAtK ?? 0) < (base.passAtK ?? 0);
    const passCaretKDrop = (cand.passCaretK ?? 0) < (base.passCaretK ?? 0);
    const passAtKGain = (cand.passAtK ?? 0) > (base.passAtK ?? 0);
    const passCaretKGain = (cand.passCaretK ?? 0) > (base.passCaretK ?? 0);

    if (passAtKDrop || passCaretKDrop) {
      regressions.push(cand.caseId);
    } else if (passAtKGain || passCaretKGain) {
      improvements.push(cand.caseId);
    } else {
      unchanged.push(cand.caseId);
    }
  }

  return {
    regressions,
    improvements,
    unchanged,
    newFalseTriggers,
    inconclusiveCases,
    passAtKDelta:
      candidate.passAtK !== null && baseline.passAtK !== null
        ? candidate.passAtK - baseline.passAtK
        : null,
    passCaretKDelta:
      candidate.passCaretK !== null && baseline.passCaretK !== null
        ? candidate.passCaretK - baseline.passCaretK
        : null,
  };
}

/**
 * Deterministic pre-release gate blocking merges on regressions or new `false_trigger`s,
 * and marking runs with any inconclusive case (`validTrials === 0`) as `inconclusive`.
 */
export function evaluateReleaseGate(
  candidate: SuiteAggregate,
  baseline: SuiteAggregate,
): ReleaseGateDecision {
  const diff = compareSuites(candidate, baseline);

  if (diff.regressions.length > 0 || diff.newFalseTriggers.length > 0) {
    return {
      status: 'fail',
      regressions: diff.regressions,
      improvements: diff.improvements,
      newFalseTriggers: diff.newFalseTriggers,
      inconclusiveCases: diff.inconclusiveCases,
      summary: `Blocked: ${diff.regressions.length} regression(s), ${diff.newFalseTriggers.length} new false trigger(s)`,
    };
  }

  if (diff.inconclusiveCases.length > 0) {
    return {
      status: 'inconclusive',
      regressions: diff.regressions,
      improvements: diff.improvements,
      newFalseTriggers: diff.newFalseTriggers,
      inconclusiveCases: diff.inconclusiveCases,
      summary: `Inconclusive: ${diff.inconclusiveCases.length} case(s) had only infra_error; retry required`,
    };
  }

  return {
    status: 'pass',
    regressions: diff.regressions,
    improvements: diff.improvements,
    newFalseTriggers: diff.newFalseTriggers,
    inconclusiveCases: diff.inconclusiveCases,
    summary: `Passed: 0 regressions, ${diff.improvements.length} improvement(s)`,
  };
}

/**
 * Builds a sanitized GitHub Commit Status payload with no `target_url`, logs, or hidden case IDs.
 */
export function buildCommitStatusPayload(
  decision: ReleaseGateDecision,
  candidate: SuiteAggregate,
): CommitStatusPayload {
  const pct = candidate.passAtK === null ? 'n/a' : `${Math.round(candidate.passAtK * 100)}%`;
  const state: CommitStatusPayload['state'] =
    decision.status === 'pass' ? 'success' : decision.status === 'fail' ? 'failure' : 'error';

  const description = `pass@k=${pct} | ${decision.summary}`.slice(0, 140);
  return {
    context: 'evals/ai-plugins',
    state,
    description,
  };
}
