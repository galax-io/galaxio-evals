import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

import type {
  ComparisonSummary,
  FailureCategory,
  HarnessName,
  HistoryRecord,
  SuiteAggregate,
  TokenUsage,
} from './types.js';

const ALL_CATEGORIES: readonly FailureCategory[] = [
  'trigger_miss',
  'false_trigger',
  'compile_error',
  'runtime_error',
  'invariant_violation',
  'unrequested_edit',
  'infra_error',
];

/** Input for rendering a Markdown summary report. */
export interface MarkdownSummaryInput {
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
  readonly candidate: SuiteAggregate;
  readonly comparison?: ComparisonSummary;
}

function fmtMetric(value: number | null): string {
  return value === null ? 'n/a' : `${(value * 100).toFixed(1)}%`;
}

function fmtDelta(value: number | null): string {
  if (value === null) return 'n/a';
  const sign = value > 0 ? '+' : '';
  return `${sign}${(value * 100).toFixed(1)} pp`;
}

/**
 * Renders a concise Markdown report covering provenance, `pass@k`/`pass^k`, deltas, and all 7 failure categories.
 */
export function renderMarkdownSummary(input: MarkdownSummaryInput): string {
  const cachedSuffix =
    input.tokenUsage.cachedTokens !== undefined ? `, cached=${input.tokenUsage.cachedTokens}` : '';
  const lines: string[] = [
    `# Eval Summary: \`${input.plugin}\` (${input.suite})`,
    '',
    '| Field | Value |',
    '| --- | --- |',
    `| ref / sha | \`${input.ref}\` (\`${input.sha}\`) |`,
    `| baseline | \`${input.baselineRef ?? 'none'}\` |`,
    `| harness | \`${input.harness}\` (\`${input.harnessVersion}\`) |`,
    `| model | \`${input.model}\` |`,
    `| trials | ${input.trials} |`,
    `| duration | ${input.durationMs} ms |`,
    `| tokens | in=${input.tokenUsage.promptTokens ?? 0}, out=${input.tokenUsage.completionTokens ?? 0}, total=${input.tokenUsage.totalTokens ?? 0}${cachedSuffix} |`,
    `| pass@k | ${fmtMetric(input.candidate.passAtK)}${input.comparison ? ` (${fmtDelta(input.comparison.passAtKDelta)})` : ''} |`,
    `| pass^k | ${fmtMetric(input.candidate.passCaretK)}${input.comparison ? ` (${fmtDelta(input.comparison.passCaretKDelta)})` : ''} |`,
    `| infra_error trials | ${input.candidate.totalInfraErrors} |`,
    '',
    '## Failure Categories',
    '',
    '| Category | Count |',
    '| --- | --- |',
  ];

  for (const cat of ALL_CATEGORIES) {
    lines.push(`| \`${cat}\` | ${input.candidate.categoryCounts[cat] ?? 0} |`);
  }

  if (input.comparison !== undefined) {
    lines.push(
      '',
      '## Comparison vs Baseline',
      '',
      `- Regressions: ${input.comparison.regressions.length > 0 ? input.comparison.regressions.join(', ') : 'none'}`,
      `- Improvements: ${input.comparison.improvements.length > 0 ? input.comparison.improvements.join(', ') : 'none'}`,
      `- New false triggers: ${input.comparison.newFalseTriggers.length > 0 ? input.comparison.newFalseTriggers.join(', ') : 'none'}`,
      `- Inconclusive (infra_error only): ${input.comparison.inconclusiveCases.length > 0 ? input.comparison.inconclusiveCases.join(', ') : 'none'}`,
    );
  }

  lines.push('');
  return lines.join('\n');
}

/**
 * Appends one JSONL `HistoryRecord` line without overwriting prior entries.
 */
export async function appendHistoryRecord(filePath: string, record: HistoryRecord): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await appendFile(filePath, `${JSON.stringify(record)}\n`, 'utf8');
}
