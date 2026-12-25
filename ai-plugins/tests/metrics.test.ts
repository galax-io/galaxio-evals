import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  aggregateCase,
  aggregateSuite,
  buildCommitStatusPayload,
  compareSuites,
  evaluateReleaseGate,
} from '../src/metrics.js';
import type { FailureCategory, TrialExecution, VerdictStatus } from '../src/types.js';

function trial(
  caseId: string,
  status: VerdictStatus,
  category?: FailureCategory,
  variant: 'candidate' | 'baseline' = 'candidate',
  trialIndex = 0,
): TrialExecution {
  return {
    caseId,
    variant,
    trialIndex,
    harness: 'claude-code',
    harnessVersion: '2.1.40',
    model: 'claude-sonnet-5-6',
    pluginSha: 'a'.repeat(40),
    durationMs: 1000,
    tokenUsage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
    trajectory: { activatedSkills: [], readReferences: [] },
    verdict: { status, category, reason: status, checks: [] },
  };
}

describe('metrics & pre-release gate', () => {
  it('U18: computes pass@k and pass^k on k=1 and k=3 boundaries', () => {
    const k1Pass = aggregateCase('c', [trial('c', 'pass')]);
    assert.equal(k1Pass.passAtK, 1);
    assert.equal(k1Pass.passCaretK, 1);

    const k1Fail = aggregateCase('c', [trial('c', 'eval_fail', 'compile_error')]);
    assert.equal(k1Fail.passAtK, 0);
    assert.equal(k1Fail.passCaretK, 0);

    const k3None = aggregateCase('c', [
      trial('c', 'eval_fail', 'compile_error', 'candidate', 0),
      trial('c', 'eval_fail', 'compile_error', 'candidate', 1),
      trial('c', 'eval_fail', 'runtime_error', 'candidate', 2),
    ]);
    assert.equal(k3None.passAtK, 0);
    assert.equal(k3None.passCaretK, 0);

    const k3One = aggregateCase('c', [
      trial('c', 'pass', undefined, 'candidate', 0),
      trial('c', 'eval_fail', 'compile_error', 'candidate', 1),
      trial('c', 'eval_fail', 'compile_error', 'candidate', 2),
    ]);
    assert.equal(k3One.passAtK, 1);
    assert.equal(k3One.passCaretK, 0);

    const k3All = aggregateCase('c', [
      trial('c', 'pass', undefined, 'candidate', 0),
      trial('c', 'pass', undefined, 'candidate', 1),
      trial('c', 'pass', undefined, 'candidate', 2),
    ]);
    assert.equal(k3All.passAtK, 1);
    assert.equal(k3All.passCaretK, 1);
  });

  it('U19: excludes infra_error from validTrials and returns null when validTrials === 0', () => {
    const mixed = aggregateCase('c', [
      trial('c', 'pass', undefined, 'candidate', 0),
      trial('c', 'infra_error', 'infra_error', 'candidate', 1),
    ]);
    assert.equal(mixed.validTrials, 1);
    assert.equal(mixed.infraErrors, 1);
    assert.equal(mixed.passAtK, 1);
    assert.equal(mixed.passCaretK, 1);

    const allInfra = aggregateCase('c', [
      trial('c', 'infra_error', 'infra_error', 'candidate', 0),
      trial('c', 'infra_error', 'infra_error', 'candidate', 1),
    ]);
    assert.equal(allInfra.validTrials, 0);
    assert.equal(allInfra.infraErrors, 2);
    assert.equal(allInfra.passAtK, null);
    assert.equal(allInfra.passCaretK, null);
  });

  it('U20: computes paired A/B regressions, improvements, and unchanged cases', () => {
    const baseline = aggregateSuite([
      trial('c1', 'pass', undefined, 'baseline'),
      trial('c2', 'eval_fail', 'compile_error', 'baseline'),
      trial('c3', 'pass', undefined, 'baseline'),
    ]);
    const candidate = aggregateSuite([
      trial('c1', 'eval_fail', 'compile_error', 'candidate'),
      trial('c2', 'pass', undefined, 'candidate'),
      trial('c3', 'pass', undefined, 'candidate'),
    ]);
    const diff = compareSuites(candidate, baseline);
    assert.deepEqual(diff.regressions, ['c1']);
    assert.deepEqual(diff.improvements, ['c2']);
    assert.deepEqual(diff.unchanged, ['c3']);
  });

  it('U24: evaluateReleaseGate returns pass/success when 0 regressions, 0 new false_trigger, and all valid', () => {
    const baseline = aggregateSuite([
      trial('c1', 'pass', undefined, 'baseline'),
      trial('c2', 'eval_fail', 'compile_error', 'baseline'),
    ]);
    const candidate = aggregateSuite([
      trial('c1', 'pass', undefined, 'candidate'),
      trial('c2', 'pass', undefined, 'candidate'),
    ]);
    const decision = evaluateReleaseGate(candidate, baseline);
    assert.equal(decision.status, 'pass');
    const payload = buildCommitStatusPayload(decision, candidate);
    assert.equal(payload.context, 'evals/ai-plugins');
    assert.equal(payload.state, 'success');
    assert.equal('target_url' in payload, false);
  });

  it('U25: evaluateReleaseGate returns fail/failure on pass@k or pass^k regression or new false_trigger', () => {
    const baseline = aggregateSuite([
      trial('c1', 'pass', undefined, 'baseline', 0),
      trial('c1', 'pass', undefined, 'baseline', 1),
      trial('neg', 'pass', undefined, 'baseline', 0),
    ]);
    const stabilityDrop = aggregateSuite([
      trial('c1', 'pass', undefined, 'candidate', 0),
      trial('c1', 'eval_fail', 'compile_error', 'candidate', 1),
      trial('neg', 'pass', undefined, 'candidate', 0),
    ]);
    const d1 = evaluateReleaseGate(stabilityDrop, baseline);
    assert.equal(d1.status, 'fail');
    assert.deepEqual(d1.regressions, ['c1']);
    assert.equal(buildCommitStatusPayload(d1, stabilityDrop).state, 'failure');

    const newFalseTrigger = aggregateSuite([
      trial('c1', 'pass', undefined, 'candidate', 0),
      trial('c1', 'pass', undefined, 'candidate', 1),
      trial('neg', 'eval_fail', 'false_trigger', 'candidate', 0),
    ]);
    const d2 = evaluateReleaseGate(newFalseTrigger, baseline);
    assert.equal(d2.status, 'fail');
    assert.deepEqual(d2.newFalseTriggers, ['neg']);
  });

  it('U26: evaluateReleaseGate returns inconclusive/error on validTrials === 0 and strips private URLs and hidden case IDs', () => {
    const baseline = aggregateSuite([trial('secret-case-xyz', 'pass', undefined, 'baseline')]);
    const candidate = aggregateSuite([trial('secret-case-xyz', 'infra_error', 'infra_error', 'candidate')]);
    const decision = evaluateReleaseGate(candidate, baseline);
    assert.equal(decision.status, 'inconclusive');
    assert.deepEqual(decision.inconclusiveCases, ['secret-case-xyz']);

    const payload = buildCommitStatusPayload(decision, candidate);
    assert.equal(payload.state, 'error');
    assert.equal(payload.context, 'evals/ai-plugins');
    assert.equal('target_url' in payload, false);
    assert.doesNotMatch(payload.description, /secret-case-xyz|galaxio-sdlc-evals|https:\/\//);
  });
});
