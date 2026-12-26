import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { appendHistoryRecord, renderMarkdownSummary } from '../src/report.js';
import type { ComparisonSummary, HistoryRecord, SuiteAggregate } from '../src/types.js';

describe('report', () => {
  it('U21: renders Markdown summary with SHA, harness, CLI version, model, pass@k, pass^k, infraErrors, deltas, and 7 categories', () => {
    const candidate: SuiteAggregate = {
      totalCases: 2,
      evaluatedCases: 2,
      totalValidTrials: 4,
      totalPassedTrials: 3,
      totalInfraErrors: 1,
      passAtK: 1,
      passCaretK: 0.5,
      categoryCounts: { compile_error: 1, infra_error: 1 },
      cases: [],
    };
    const comparison: ComparisonSummary = {
      regressions: ['01-sbt'],
      improvements: ['02-gradle'],
      unchanged: [],
      newFalseTriggers: [],
      inconclusiveCases: [],
      passAtKDelta: 0,
      passCaretKDelta: -0.5,
    };

    const md = renderMarkdownSummary({
      plugin: 'galaxio-gatling',
      suite: 'smoke',
      ref: 'feat/x',
      sha: '0123456789abcdef0123456789abcdef01234567',
      baselineRef: 'main',
      harness: 'claude-code',
      harnessVersion: '2.1.40',
      model: 'claude-sonnet-5-6',
      trials: 3,
      durationMs: 4200,
      tokenUsage: { promptTokens: 500, completionTokens: 200, totalTokens: 700 },
      candidate,
      comparison,
    });

    for (const needle of [
      '0123456789abcdef0123456789abcdef01234567',
      'claude-code',
      '2.1.40',
      'claude-sonnet-5-6',
      'pass@k',
      'pass^k',
      'infra_error',
      'compile_error',
      'trigger_miss',
      'false_trigger',
      'runtime_error',
      'invariant_violation',
      'unrequested_edit',
      '01-sbt',
      '02-gradle',
    ]) {
      assert.ok(md.includes(needle), `expected summary to include "${needle}"`);
    }
    assert.equal(md.includes('cached='), false);

    const mdWithCache = renderMarkdownSummary({
      plugin: 'galaxio-gatling',
      suite: 'smoke',
      ref: 'feat/x',
      sha: '0123456789abcdef0123456789abcdef01234567',
      baselineRef: 'main',
      harness: 'agy',
      harnessVersion: '1.6.1',
      model: 'gemini-helium-medium',
      trials: 3,
      durationMs: 267000,
      tokenUsage: { promptTokens: 4500, completionTokens: 1200, totalTokens: 5700, cachedTokens: 210000 },
      candidate,
      comparison,
    });
    assert.ok(mdWithCache.includes('in=4500, out=1200, total=5700, cached=210000'));
  });

  it('U22: appends valid single-line JSONL HistoryRecord entries without overwriting earlier lines', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-history-'));
    try {
      const file = join(dir, 'nested', 'history.jsonl');
      const base: HistoryRecord = {
        ts: '2026-12-25T17:00:00Z',
        plugin: 'galaxio-gatling',
        suite: 'smoke',
        ref: 'main',
        sha: 'a'.repeat(40),
        baselineRef: null,
        harness: 'claude-code',
        harnessVersion: '2.1.40',
        model: 'claude-sonnet-5-6',
        trials: 1,
        durationMs: 1000,
        tokenUsage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        passAtK: 1,
        passCaretK: 1,
        infraErrors: 0,
        categoryCounts: {},
      };

      await appendHistoryRecord(file, base);
      await appendHistoryRecord(file, { ...base, sha: 'b'.repeat(40), harness: 'agy' });

      const lines = readFileSync(file, 'utf8').trim().split('\n');
      assert.equal(lines.length, 2);
      assert.equal(JSON.parse(lines[0]!).sha, 'a'.repeat(40));
      assert.equal(JSON.parse(lines[1]!).harness, 'agy');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
