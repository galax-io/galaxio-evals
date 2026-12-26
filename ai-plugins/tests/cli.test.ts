import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  buildPromptfooConfig,
  loadSuiteCases,
  loadSuiteCasesWithDirs,
  parseCliArgs,
  publishCommitStatus,
  resolveModelForHarness,
} from '../src/cli.js';
import type { CommitStatusPayload, EvalCase } from '../src/types.js';

const cases: EvalCase[] = [
  {
    id: '01-sbt',
    plugin: 'galaxio-gatling',
    skill: 'galaxio-gatling-pro',
    suite: 'smoke',
    kind: 'outcome',
    prompt: 'Create sbt simulation',
    expectedSkill: 'galaxio-gatling-pro',
    timeoutSeconds: 60,
    expectedNegativeCategory: 'compile_error',
  },
];

describe('cli', () => {
  it('U23: parses valid CLI args and rejects unknown harness or suite names', () => {
    const parsed = parseCliArgs([
      '--ref',
      'feat/test',
      '--baseline',
      'main',
      '--suite',
      'smoke',
      '--harness',
      'claude-code,agy',
      '--trials',
      '3',
      '--publish-status',
    ]);
    assert.equal(parsed.ref, 'feat/test');
    assert.equal(parsed.baseline, 'main');
    assert.equal(parsed.suite, 'smoke');
    assert.deepEqual(parsed.harnesses, ['claude-code', 'agy']);
    assert.equal(parsed.trials, 3);
    assert.equal(parsed.publishStatus, true);

    assert.equal(parsed.model, null);
    assert.equal(parseCliArgs([]).model, null);
    assert.equal(resolveModelForHarness('claude-code', null), 'claude-sonnet-5-6');
    assert.equal(resolveModelForHarness('agy', null), 'gemini-helium-medium');
    assert.equal(parseCliArgs(['--model', 'custom-model']).model, 'custom-model');
    assert.equal(resolveModelForHarness('agy', 'custom-model'), 'custom-model');

    assert.throws(() => parseCliArgs(['--harness', 'unknown-cli']), /harness/i);
    assert.throws(() => parseCliArgs(['--suite', 'invalid-suite']), /suite/i);
    assert.throws(() => parseCliArgs(['--trials', '0']), /trials/i);
  });

  it('U23: generates Promptfoo config disabling cache and configuring repeat/providers', () => {
    const config = buildPromptfooConfig({
      cases,
      harness: 'claude-code',
      model: 'claude-sonnet-5-6',
      image: 'galaxio-eval:latest',
      candidateSha: 'a'.repeat(40),
      baselineSha: 'b'.repeat(40),
      candidatePluginDir: '/tmp/cand',
      baselinePluginDir: '/tmp/base',
      providerModulePath: '/tmp/provider.js',
      trials: 3,
      mode: 'live',
    });

    assert.equal(config.evaluateOptions.cache, false);
    assert.equal(config.evaluateOptions.repeat, 3);
    assert.equal(config.providers.length, 2);
    assert.equal(config.tests.length, 1);
  });

  it('U26: publishCommitStatus posts sanitized status to galax-io/ai-plugins without target_url', async () => {
    const calls: string[][] = [];
    const payload: CommitStatusPayload = {
      context: 'evals/ai-plugins',
      state: 'failure',
      description: 'pass@k=67% | Blocked: 1 regression(s), 0 new false trigger(s)',
    };
    const sha = 'a'.repeat(40);
    await publishCommitStatus(sha, payload, async (args) => {
      calls.push([...args]);
      return { exitCode: 0, stdout: '{}', stderr: '' };
    });

    assert.equal(calls.length, 1);
    const args = calls[0]!;
    assert.deepEqual(args.slice(0, 4), ['api', '--method', 'POST', `repos/galax-io/ai-plugins/statuses/${sha}`]);
    assert.ok(args.includes('state=failure'));
    assert.ok(args.includes('context=evals/ai-plugins'));
    assert.equal(args.some((a) => a.includes('target_url')), false);

    await assert.rejects(() => publishCommitStatus('not-a-sha', payload), /Invalid commit SHA/);
  });

  it('parses --extra-suites, --public-report-dir, and --plugin-version and merges extra suite directories', async () => {
    const parsed = parseCliArgs([
      '--plugin',
      'galaxio-gatling',
      '--plugin-version',
      '0.4.0',
      '--extra-suites',
      '/tmp/holdout-1',
      '--extra-suites',
      '/tmp/holdout-2',
      '--public-report-dir',
      '/tmp/public-report',
    ]);
    assert.equal(parsed.pluginVersion, '0.4.0');
    assert.deepEqual(parsed.extraSuitesDirs, ['/tmp/holdout-1', '/tmp/holdout-2']);
    assert.equal(parsed.publicReportDir, '/tmp/public-report');

    const root = mkdtempSync(join(tmpdir(), 'eval-cli-suites-'));
    try {
      const pubCaseDir = join(root, 'public', 'galaxio-gatling', 'smoke', '01-pub');
      const extraCaseDir = join(root, 'extra', 'galaxio-gatling', 'smoke', '02-extra');
      mkdirSync(pubCaseDir, { recursive: true });
      mkdirSync(extraCaseDir, { recursive: true });
      writeFileSync(join(pubCaseDir, 'case.json'), JSON.stringify({ ...cases[0], id: '01-pub' }));
      writeFileSync(join(extraCaseDir, 'case.json'), JSON.stringify({ ...cases[0], id: '02-extra' }));

      const merged = await loadSuiteCases(join(root, 'public'), 'galaxio-gatling', 'smoke', [
        join(root, 'extra'),
      ]);
      assert.deepEqual(
        merged.map((c) => c.id),
        ['01-pub', '02-extra'],
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('discovers flat holdout cases, supports --baseline no-plugin, propagates caseDir, and omits secrets', async () => {
    const prevKey = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = 'sk-ant-never-serialize-me';
    const root = mkdtempSync(join(tmpdir(), 'eval-cli-flat-'));
    try {
      const flatCaseDir = join(root, 'holdout', 'galaxio-gatling', '01-flat-holdout');
      mkdirSync(flatCaseDir, { recursive: true });
      writeFileSync(
        join(flatCaseDir, 'case.json'),
        JSON.stringify({ ...cases[0], id: '01-flat-holdout', suite: 'regression' }),
      );

      const loaded = await loadSuiteCasesWithDirs(join(root, 'missing-pub'), 'galaxio-gatling', 'all', [
        join(root, 'holdout'),
      ]);
      assert.equal(loaded.length, 1);
      assert.equal(loaded[0]!.evalCase.id, '01-flat-holdout');
      assert.equal(loaded[0]!.caseDir, flatCaseDir);

      const filtered = await loadSuiteCasesWithDirs(
        join(root, 'missing-pub'),
        'galaxio-gatling',
        'smoke',
        [join(root, 'holdout')],
      );
      assert.equal(filtered.length, 0);

      const parsed = parseCliArgs(['--baseline', 'no-plugin']);
      assert.equal(parsed.baseline, 'no-plugin');

      const config = buildPromptfooConfig({
        cases: loaded.map((l) => l.evalCase),
        caseDirs: { 'regression/01-flat-holdout': flatCaseDir },
        harness: 'claude-code',
        model: 'claude-sonnet-5-6',
        image: 'galaxio-eval:latest',
        candidateSha: 'a'.repeat(40),
        baselineSha: null,
        candidatePluginDir: '/tmp/cand',
        baselinePluginDir: null,
        includeNoPluginBaseline: true,
        providerModulePath: '/tmp/provider.js',
        trials: 1,
        mode: 'live',
      });
      assert.equal(config.providers.length, 2);
      assert.equal(config.providers[1]!.config.variant, 'no-plugin');
      assert.equal(config.tests[0]!.vars.caseDir, flatCaseDir);
      assert.doesNotMatch(JSON.stringify(config), /sk-ant-never-serialize-me/);
    } finally {
      if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prevKey;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
