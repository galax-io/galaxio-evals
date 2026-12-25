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
    assert.match(md, /\| Harness \| Model \| With Plugin \(pass@k \/ pass\^k\) \| Without Plugin \| Delta \| Trials \|/);
    assert.match(md, /ai-plugins\/suites\/galaxio-gatling\//);

    const snippet = buildBadgeSnippet('galaxio-gatling');
    assert.match(snippet, /img\.shields\.io\/badge\/dynamic\/json/);
    assert.match(snippet, /galax-io\/galaxio-evals/);
    assert.match(decodeURIComponent(snippet), /reports\/ai-plugins\/galaxio-gatling\/latest\.json/);
  });
});
