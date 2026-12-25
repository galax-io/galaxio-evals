import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { gradeTrial, redactSecrets } from '../src/grader.js';
import type { EvalCase, GradeVerdict } from '../src/types.js';

const baseCase: EvalCase = {
  id: '01-test',
  plugin: 'galaxio-gatling',
  skill: 'galaxio-gatling-pro',
  suite: 'smoke',
  kind: 'outcome',
  prompt: 'Add a simulation',
  expectedSkill: 'galaxio-gatling-pro',
  timeoutSeconds: 120,
  expectedNegativeCategory: 'compile_error',
};

describe('grader', () => {
  it('U8: accepts a valid outcome even when the agent read a different references file', async () => {
    const verdict = await gradeTrial({
      workspaceDir: '/tmp/unused',
      evalCase: baseCase,
      trajectory: {
        activatedSkills: ['galaxio-gatling-pro'],
        readReferences: ['references/lang-kotlin.md'],
      },
      changedFiles: ['src/test/scala/MySim.scala'],
      mode: 'offline',
      gradeFn: async (): Promise<GradeVerdict> => ({
        status: 'pass',
        reason: 'outcome valid',
        checks: [{ name: 'simulation-exists', pass: true }],
      }),
    });
    assert.equal(verdict.status, 'pass');
  });

  it('U9: rejects edits outside allowedPaths with eval_fail and unrequested_edit', async () => {
    const scopedCase: EvalCase = {
      ...baseCase,
      id: '06-extend-existing',
      allowedPaths: ['src/test/scala/**'],
    };
    const verdict = await gradeTrial({
      workspaceDir: '/tmp/unused',
      evalCase: scopedCase,
      trajectory: { activatedSkills: ['galaxio-gatling-pro'], readReferences: [] },
      changedFiles: ['src/test/scala/NewSim.scala', 'build.sbt'],
      mode: 'offline',
      gradeFn: async () => ({ status: 'pass', reason: 'ok', checks: [] }),
    });
    assert.equal(verdict.status, 'eval_fail');
    assert.equal(verdict.category, 'unrequested_edit');
    assert.match(verdict.reason, /build\.sbt/);
  });

  it('U10: redacts known token patterns and explicit secret values from artifacts', () => {
    const raw = [
      'key=sk-ant-api03-1234567890abcdef',
      'gh=ghp_1234567890abcdefghijklmnop',
      'slack=xoxb-1234567890-abcdef',
      'google=AIzaSyD1234567890abcdef',
      'custom=my-super-private-token-999',
    ].join('\n');

    const cleaned = redactSecrets(raw, ['my-super-private-token-999']);
    assert.doesNotMatch(cleaned, /sk-ant-api03-1234567890abcdef/);
    assert.doesNotMatch(cleaned, /ghp_1234567890abcdefghijklmnop/);
    assert.doesNotMatch(cleaned, /xoxb-1234567890-abcdef/);
    assert.doesNotMatch(cleaned, /AIzaSyD1234567890abcdef/);
    assert.doesNotMatch(cleaned, /my-super-private-token-999/);
    assert.match(cleaned, /\[redacted\]/i);
  });

  it('U11: preserves infra_error directly without invoking case gradeFn', async () => {
    let called = false;
    const verdict = await gradeTrial({
      workspaceDir: '/tmp/unused',
      evalCase: baseCase,
      trajectory: { activatedSkills: [], readReferences: [] },
      changedFiles: [],
      mode: 'live',
      infraError: 'rate limit 429 from vendor',
      gradeFn: async () => {
        called = true;
        return { status: 'pass', reason: 'should not run', checks: [] };
      },
    });
    assert.equal(called, false);
    assert.equal(verdict.status, 'infra_error');
    assert.equal(verdict.category, 'infra_error');
  });
});
