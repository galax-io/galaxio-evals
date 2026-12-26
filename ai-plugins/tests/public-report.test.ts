import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildBadgeSnippet,
  buildPublicEvalReport,
  renderPublicReportMarkdown,
} from '../src/public-report.js';

describe('public-report', () => {
  it('generates pending PublicEvalReport with lightgrey badge when no harnesses are measured', () => {
    const report = buildPublicEvalReport({
      plugin: 'galaxio-gatling',
      pluginVersion: null,
      ref: 'main',
      sha: '0'.repeat(40),
      updatedAt: '2026-12-25T18:00:00Z',
      publicCasesCount: 8,
      harnesses: [],
    });

    assert.equal(report.schemaVersion, 1);
    assert.equal(report.status, 'pending');
    assert.equal(report.publicCasesCount, 8);
    assert.equal(report.summary.passAtKPercent, null);
    assert.equal(report.summary.passCaretKPercent, null);
    assert.equal(report.summary.deltaVsNoPluginPp, null);
    assert.equal(report.badge.label, 'galaxio-gatling eval');
    assert.equal(report.badge.color, 'lightgrey');
    assert.equal(report.badge.message, 'pending first live run');
  });

  it('computes summary percentages, delta, and badge color thresholds cleanly', () => {
    const high = buildPublicEvalReport({
      plugin: 'galaxio-gatling',
      pluginVersion: '0.4.0',
      ref: 'main',
      sha: 'a'.repeat(40),
      updatedAt: '2026-12-25T18:00:00Z',
      publicCasesCount: 8,
      harnesses: [
        {
          harness: 'claude-code',
          model: 'claude-sonnet-5-6',
          trials: 3,
          passAtK: 0.9,
          passCaretK: 0.8,
          baselinePassAtK: 0.5,
          baselineLabel: 'no-plugin',
          infraErrors: 0,
        },
      ],
    });
    assert.equal(high.status, 'measured');
    assert.equal(high.summary.passAtKPercent, 90);
    assert.equal(high.summary.passCaretKPercent, 80);
    assert.equal(high.summary.noPluginPassAtKPercent, 50);
    assert.equal(high.summary.deltaVsNoPluginPp, 40);
    assert.equal(high.badge.color, 'brightgreen');
    assert.equal(high.badge.message, '90% (+40 pp)');

    const green = buildPublicEvalReport({
      plugin: 'galaxio-gatling',
      pluginVersion: '0.4.0',
      ref: 'main',
      sha: 'b'.repeat(40),
      updatedAt: '2026-12-25T18:00:00Z',
      publicCasesCount: 8,
      harnesses: [
        {
          harness: 'agy',
          model: 'gemini-4-neon',
          trials: 3,
          passAtK: 0.72,
          passCaretK: 0.6,
          baselinePassAtK: null,
          baselineLabel: null,
          infraErrors: 1,
        },
      ],
    });
    assert.equal(green.badge.color, 'green');
    assert.equal(green.badge.message, '72%');

    const yellow = buildPublicEvalReport({
      plugin: 'galaxio-gatling',
      pluginVersion: '0.4.0',
      ref: 'main',
      sha: 'c'.repeat(40),
      updatedAt: '2026-12-25T18:00:00Z',
      publicCasesCount: 8,
      harnesses: [
        {
          harness: 'agy',
          model: 'gemini-4-neon',
          trials: 3,
          passAtK: 0.55,
          passCaretK: 0.4,
          baselinePassAtK: null,
          baselineLabel: null,
          infraErrors: 0,
        },
      ],
    });
    assert.equal(yellow.badge.color, 'yellow');

    const red = buildPublicEvalReport({
      plugin: 'galaxio-gatling',
      pluginVersion: '0.4.0',
      ref: 'main',
      sha: 'd'.repeat(40),
      updatedAt: '2026-12-25T18:00:00Z',
      publicCasesCount: 8,
      harnesses: [
        {
          harness: 'claude-code',
          model: 'claude-sonnet-5-6',
          trials: 3,
          passAtK: 0.3,
          passCaretK: 0.1,
          baselinePassAtK: 0.4,
          baselineLabel: 'no-plugin',
          infraErrors: 0,
        },
      ],
    });
    assert.equal(red.badge.color, 'red');
    assert.equal(red.badge.message, '30% (-10 pp)');
  });

  it('sanitizes private repo names, holdout identifiers, and secrets from JSON and Markdown', () => {
    const report = buildPublicEvalReport({
      plugin: 'galaxio-gatling',
      pluginVersion: '0.4.0',
      ref: 'galaxio-sdlc-evals/secret-holdout-case',
      sha: 'a'.repeat(40),
      updatedAt: '2026-12-25T18:00:00Z',
      publicCasesCount: 8,
      harnesses: [
        {
          harness: 'claude-code',
          model: 'claude-sonnet-5-6 sk-ant-secretvalue123456',
          trials: 3,
          passAtK: 0.88,
          passCaretK: 0.75,
          baselinePassAtK: 0.45,
          baselineLabel: 'no-plugin',
          infraErrors: 0,
        },
      ],
    });

    const json = JSON.stringify(report);
    const md = renderPublicReportMarkdown(report);
    for (const output of [json, md]) {
      assert.doesNotMatch(output, /galaxio-sdlc-evals|secret-holdout-case|sk-ant-secretvalue123456/);
    }
    assert.match(
      md,
      /\| Harness \| Model \| With Plugin \(pass@k \/ pass\^k\) \| Without Plugin \| Delta \| Trials \| Infra Errors \| Duration \| Tokens \(in \/ out \/ cached\) \|/,
    );
    assert.match(md, /ai-plugins\/suites\/galaxio-gatling\//);

    const snippet = buildBadgeSnippet('galaxio-gatling');
    assert.match(snippet, /img\.shields\.io\/badge\/dynamic\/json/);
    assert.match(snippet, /galax-io\/galaxio-evals/);
    assert.match(decodeURIComponent(snippet), /reports\/ai-plugins\/galaxio-gatling\/latest\.json/);
  });

  it('renders duration, token usage, per-case matrix, failure breakdown, and strips holdout cases', () => {
    const report = buildPublicEvalReport({
      plugin: 'galaxio-gatling',
      pluginVersion: '0.4.0',
      ref: 'main',
      sha: 'e'.repeat(40),
      updatedAt: '2026-12-26T06:00:00Z',
      publicCasesCount: 2,
      harnesses: [
        {
          harness: 'claude-code',
          harnessVersion: '2.1.40',
          model: 'claude-sonnet-5-6',
          trials: 3,
          passAtK: 1,
          passCaretK: 0.75,
          baselinePassAtK: null,
          baselineLabel: null,
          infraErrors: 0,
          durationMs: 714000,
          tokenUsage: {
            promptTokens: 42018,
            completionTokens: 127166,
            totalTokens: 169184,
            cachedTokens: 195000,
          },
          categoryCounts: { unrequested_edit: 2, infra_error: 0 },
          cases: [
            {
              caseId: '01-sbt-scala-http',
              suite: 'smoke',
              passedTrials: 3,
              validTrials: 3,
              infraErrors: 0,
              passAtK: 1,
              passCaretK: 1,
            },
            {
              caseId: '06-extend-existing',
              suite: 'smoke',
              passedTrials: 1,
              validTrials: 3,
              infraErrors: 0,
              passAtK: 1,
              passCaretK: 0,
            },
            {
              caseId: '01-kafka-avro-sbt-holdout',
              suite: 'regression',
              passedTrials: 2,
              validTrials: 3,
              infraErrors: 0,
              passAtK: 1,
              passCaretK: 0,
            },
          ],
        },
        {
          harness: 'agy',
          harnessVersion: '1.6.1',
          model: 'gemini-helium-medium',
          trials: 3,
          passAtK: 1,
          passCaretK: 0.875,
          baselinePassAtK: null,
          baselineLabel: null,
          infraErrors: 1,
          durationMs: 267000,
          tokenUsage: {
            promptTokens: 180000,
            completionTokens: 114804,
            totalTokens: 294804,
            cachedTokens: 5400000,
          },
          categoryCounts: { compile_error: 1, infra_error: 1 },
          cases: [
            {
              caseId: '01-sbt-scala-http',
              suite: 'smoke',
              passedTrials: 3,
              validTrials: 3,
              infraErrors: 0,
              passAtK: 1,
              passCaretK: 1,
            },
            {
              caseId: '06-extend-existing',
              suite: 'smoke',
              passedTrials: 2,
              validTrials: 2,
              infraErrors: 1,
              passAtK: 1,
              passCaretK: 1,
            },
          ],
        },
      ],
    });

    const json = JSON.stringify(report);
    const md = renderPublicReportMarkdown(report);
    for (const output of [json, md]) {
      assert.doesNotMatch(output, /01-kafka-avro-sbt-holdout|holdout/i);
    }

    assert.equal(report.harnesses[0]?.tokenUsage?.cachedTokens, 195000);
    assert.equal(report.harnesses[1]?.durationMs, 267000);
    assert.ok(md.includes('11m 54s'));
    assert.ok(md.includes('4m 27s'));
    assert.ok(md.includes('in 42.0k / out 127.2k (cached 195.0k)'));
    assert.ok(md.includes('in 180.0k / out 114.8k (cached 5.40M)'));
    assert.ok(md.includes('`claude-code` (`2.1.40`)'));
    assert.ok(md.includes('`agy` (`1.6.1`)'));
    assert.ok(md.includes('## Per-Case Results'));
    assert.ok(md.includes('| `smoke` | `01-sbt-scala-http` | 3/3 | 3/3 |'));
    assert.ok(md.includes('| `smoke` | `06-extend-existing` | 1/3 | 2/2 (1 infra) |'));
    assert.ok(md.includes('## Failure Breakdown'));
    assert.ok(md.includes('| `claude-code` | `unrequested_edit` | 2 |'));
    assert.ok(md.includes('| `agy` | `compile_error` | 1 |'));
    assert.ok(md.includes('| `agy` | `infra_error` | 1 |'));
  });
});
