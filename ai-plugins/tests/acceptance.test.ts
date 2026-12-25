import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import { DockerAgentProvider } from '../src/docker-agent-provider.js';
import { aggregateSuite, buildCommitStatusPayload, compareSuites, evaluateReleaseGate } from '../src/metrics.js';
import { stagePluginForHarness } from '../src/plugin-source.js';
import { appendHistoryRecord, renderMarkdownSummary } from '../src/report.js';
import type { CaseGradeFn, EvalCase, TrialExecution } from '../src/types.js';

function withTemp(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'eval-acc-'));
  return fn(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

describe('acceptance (outer loop A3-A9, A11)', () => {
  it('A3 & A4 & A5: stages per harness, runs isolated provider, tracks telemetry, and separates infra_error', async () => {
    await withTemp(async (root) => {
      const pluginSrc = join(root, 'plugin');
      mkdirSync(join(pluginSrc, '.claude-plugin'), { recursive: true });
      mkdirSync(join(pluginSrc, 'skills', 'galaxio-gatling-pro'), { recursive: true });
      writeFileSync(join(pluginSrc, '.claude-plugin', 'plugin.json'), '{"name":"galaxio-gatling"}');
      writeFileSync(join(pluginSrc, 'skills', 'galaxio-gatling-pro', 'SKILL.md'), '# Pro');

      const starterDir = join(root, 'starter');
      mkdirSync(starterDir, { recursive: true });

      const claudeStage = await stagePluginForHarness({
        sourcePluginDir: pluginSrc,
        destinationDir: join(root, 'stage-claude'),
        harness: 'claude-code',
        variant: 'candidate',
        pluginName: 'galaxio-gatling',
      });
      const agyStage = await stagePluginForHarness({
        sourcePluginDir: pluginSrc,
        destinationDir: join(root, 'stage-agy'),
        harness: 'agy',
        variant: 'candidate',
        pluginName: 'galaxio-gatling',
      });
      assert.equal(claudeStage.staged, true);
      assert.equal(agyStage.staged, true);

      const evalCase: EvalCase = {
        id: '01-sbt-scala-picatinny',
        plugin: 'galaxio-gatling',
        skill: 'galaxio-gatling-pro',
        suite: 'smoke',
        kind: 'outcome',
        prompt: 'Scaffold sbt project',
        expectedSkill: 'galaxio-gatling-pro',
        timeoutSeconds: 60,
        expectedNegativeCategory: 'compile_error',
      };

      const provider = new DockerAgentProvider({
        config: {
          harness: 'claude-code',
          variant: 'candidate',
          model: 'claude-sonnet-5-6',
          image: 'galaxio-eval:latest',
          pluginSha: 'c'.repeat(40),
          pluginMountDir: claudeStage.mountPath,
          mode: 'offline',
          env: { ANTHROPIC_API_KEY: 'sk-ant-secret-token-xyz123' },
        },
        deps: {
          runDocker: async () => ({
            kind: 'completed',
            exitCode: 1,
            stdout: JSON.stringify({
              type: 'result',
              is_error: true,
              result: 'API Error: 429 Too Many Requests sk-ant-secret-token-xyz123',
            }),
            stderr: '',
          }),
          loadGradeFn: () => async () => {
            throw new Error('must not grade infra_error');
          },
          resolveStarterDir: () => starterDir,
        },
      });

      const res = await provider.callApi(evalCase.prompt, {
        vars: { evalCase },
        prompt: { raw: evalCase.prompt, label: evalCase.id },
      });
      assert.equal(res.metadata?.verdict?.status, 'infra_error');
      assert.doesNotMatch(res.metadata?.errorTail ?? '', /sk-ant-secret-token-xyz123/);
    });
  });

  it('A6 & A7: trigger cases detect trigger_miss and false_trigger accurately', async () => {
    const posDir = join(process.cwd(), 'ai-plugins', 'suites', 'galaxio-gatling', 'triggers', '01-positive-gatling');
    const negDir = join(process.cwd(), 'ai-plugins', 'suites', 'galaxio-gatling', 'triggers', '02-negative-plain-scala');
    const posCase = JSON.parse(readFileSync(join(posDir, 'case.json'), 'utf8')) as EvalCase;
    const negCase = JSON.parse(readFileSync(join(negDir, 'case.json'), 'utf8')) as EvalCase;
    const posGrade = (await import(pathToFileURL(join(posDir, 'grade.mjs')).href)) as { grade: CaseGradeFn };
    const negGrade = (await import(pathToFileURL(join(negDir, 'grade.mjs')).href)) as { grade: CaseGradeFn };

    const miss = await posGrade.grade({
      workspaceDir: posDir,
      evalCase: posCase,
      trajectory: { activatedSkills: [], readReferences: [] },
      changedFiles: [],
      mode: 'offline',
    });
    assert.equal(miss.status, 'eval_fail');
    assert.equal(miss.category, 'trigger_miss');

    const clean = await negGrade.grade({
      workspaceDir: negDir,
      evalCase: negCase,
      trajectory: { activatedSkills: [], readReferences: [] },
      changedFiles: [],
      mode: 'offline',
    });
    assert.equal(clean.status, 'pass');

    const falseTrig = await negGrade.grade({
      workspaceDir: negDir,
      evalCase: negCase,
      trajectory: { activatedSkills: ['galaxio-gatling-pro'], readReferences: [] },
      changedFiles: [],
      mode: 'offline',
    });
    assert.equal(falseTrig.status, 'eval_fail');
    assert.equal(falseTrig.category, 'false_trigger');
  });

  it('A8 & A9 & A11: paired A/B aggregates pass@k/pass^k, writes summary/history, and gates release cleanly', async () => {
    await withTemp(async (root) => {
      const make = (
        caseId: string,
        variant: 'candidate' | 'baseline',
        status: 'pass' | 'eval_fail' | 'infra_error',
        idx: number,
      ): TrialExecution => ({
        caseId,
        variant,
        trialIndex: idx,
        harness: 'agy',
        harnessVersion: '1.5.20',
        model: 'gemini-4-neon',
        pluginSha: variant === 'candidate' ? 'd'.repeat(40) : 'e'.repeat(40),
        durationMs: 1200,
        tokenUsage: { promptTokens: 200, completionTokens: 100, totalTokens: 300 },
        trajectory: { activatedSkills: [], readReferences: [] },
        verdict: {
          status,
          category: status === 'pass' ? undefined : status === 'infra_error' ? 'infra_error' : 'compile_error',
          reason: status,
          checks: [],
        },
      });

      const base = aggregateSuite([
        make('c1', 'baseline', 'pass', 0),
        make('c1', 'baseline', 'pass', 1),
        make('c1', 'baseline', 'pass', 2),
      ]);
      const cand = aggregateSuite([
        make('c1', 'candidate', 'pass', 0),
        make('c1', 'candidate', 'eval_fail', 1),
        make('c1', 'candidate', 'infra_error', 2),
      ]);
      const diff = compareSuites(cand, base);
      const gate = evaluateReleaseGate(cand, base);
      assert.equal(gate.status, 'fail');
      const statusPayload = buildCommitStatusPayload(gate, cand);
      assert.equal(statusPayload.context, 'evals/ai-plugins');
      assert.equal(statusPayload.state, 'failure');
      assert.doesNotMatch(statusPayload.description, /c1|https:\/\//);

      const md = renderMarkdownSummary({
        plugin: 'galaxio-gatling',
        suite: 'smoke',
        ref: 'feat/y',
        sha: 'd'.repeat(40),
        baselineRef: 'main',
        harness: 'agy',
        harnessVersion: '1.5.20',
        model: 'gemini-4-neon',
        trials: 3,
        durationMs: 3600,
        tokenUsage: { promptTokens: 600, completionTokens: 300, totalTokens: 900 },
        candidate: cand,
        comparison: diff,
      });
      assert.ok(md.includes('pass@k'));
      assert.ok(md.includes('pass^k'));

      const historyPath = join(root, 'history.jsonl');
      await appendHistoryRecord(historyPath, {
        ts: '2026-12-25T17:30:00Z',
        plugin: 'galaxio-gatling',
        suite: 'smoke',
        ref: 'feat/y',
        sha: 'd'.repeat(40),
        baselineRef: 'main',
        harness: 'agy',
        harnessVersion: '1.5.20',
        model: 'gemini-4-neon',
        trials: 3,
        durationMs: 3600,
        tokenUsage: { promptTokens: 600, completionTokens: 300, totalTokens: 900 },
        passAtK: cand.passAtK,
        passCaretK: cand.passCaretK,
        infraErrors: cand.totalInfraErrors,
        categoryCounts: cand.categoryCounts,
      });
      assert.equal(readFileSync(historyPath, 'utf8').trim().split('\n').length, 1);
    });
  });
});
