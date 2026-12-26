import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { redactSecrets } from './grader.js';
import type {
  FailureCategory,
  PublicEvalCaseRow,
  PublicEvalHarnessRow,
  PublicEvalReport,
  SuiteName,
  TokenUsage,
} from './types.js';

const PRIVATE_REF_RE = /galaxio-sdlc-evals|holdout/i;

const KNOWN_CATEGORIES: readonly FailureCategory[] = [
  'trigger_miss',
  'false_trigger',
  'compile_error',
  'runtime_error',
  'invariant_violation',
  'unrequested_edit',
  'infra_error',
];

const SUITE_ORDER: Record<SuiteName, number> = {
  smoke: 0,
  regression: 1,
  triggers: 2,
};

function sanitizePublicText(value: string): string {
  const redacted = redactSecrets(value);
  if (PRIVATE_REF_RE.test(redacted)) {
    return 'sanitized';
  }
  return redacted.trim();
}

function sanitizeTokenUsage(usage?: TokenUsage): TokenUsage | undefined {
  if (usage === undefined) return undefined;
  const isValid = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  const result: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    cachedTokens?: number;
  } = {};
  if (isValid(usage.promptTokens)) result.promptTokens = usage.promptTokens;
  if (isValid(usage.completionTokens)) result.completionTokens = usage.completionTokens;
  if (isValid(usage.totalTokens)) result.totalTokens = usage.totalTokens;
  if (isValid(usage.cachedTokens)) result.cachedTokens = usage.cachedTokens;
  return Object.keys(result).length > 0 ? result : undefined;
}

function sanitizeCategoryCounts(
  counts?: Readonly<Partial<Record<FailureCategory, number>>>,
): Readonly<Partial<Record<FailureCategory, number>>> | undefined {
  if (counts === undefined) return undefined;
  const result: Partial<Record<FailureCategory, number>> = {};
  for (const category of KNOWN_CATEGORIES) {
    const value = counts[category];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      result[category] = value;
    }
  }
  return result;
}

function sanitizePublicCases(
  cases?: readonly PublicEvalCaseRow[],
): readonly PublicEvalCaseRow[] | undefined {
  if (cases === undefined) return undefined;
  return cases
    .filter((row) => !PRIVATE_REF_RE.test(row.caseId))
    .map((row) => ({
      caseId: sanitizePublicText(row.caseId),
      suite: row.suite,
      passedTrials: row.passedTrials,
      validTrials: row.validTrials,
      infraErrors: row.infraErrors,
      passAtK: row.passAtK,
      passCaretK: row.passCaretK,
    }));
}

function formatDuration(durationMs?: number): string {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) return '—';
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  if (durationMs < 60_000) return `${(durationMs / 1000).toFixed(1)}s`;
  const totalSec = Math.round(durationMs / 1000);
  return `${Math.floor(totalSec / 60)}m ${totalSec % 60}s`;
}

function formatCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return `${Math.round(value)}`;
}

function formatTokens(usage?: TokenUsage): string {
  if (
    usage === undefined ||
    (usage.promptTokens === undefined &&
      usage.completionTokens === undefined &&
      usage.cachedTokens === undefined)
  ) {
    return '—';
  }
  const base = `in ${formatCount(usage.promptTokens ?? 0)} / out ${formatCount(usage.completionTokens ?? 0)}`;
  return usage.cachedTokens !== undefined ? `${base} (cached ${formatCount(usage.cachedTokens)})` : base;
}

function toPercent(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.round(value * 100);
}

function avg(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function chooseBadgeColor(
  passAtKPercent: number | null,
): PublicEvalReport['badge']['color'] {
  if (passAtKPercent === null) return 'lightgrey';
  if (passAtKPercent >= 85) return 'brightgreen';
  if (passAtKPercent >= 70) return 'green';
  if (passAtKPercent >= 50) return 'yellow';
  return 'red';
}

/** Input to `buildPublicEvalReport`. */
export interface BuildPublicEvalReportInput {
  readonly plugin: string;
  readonly pluginVersion: string | null;
  readonly ref: string;
  readonly sha: string;
  readonly updatedAt: string;
  readonly publicCasesCount: number;
  readonly harnesses: readonly PublicEvalHarnessRow[];
}

/**
 * Builds a sanitized public JSON report backing shields.io dynamic badges and README tables.
 */
export function buildPublicEvalReport(input: BuildPublicEvalReportInput): PublicEvalReport {
  const sanitizedHarnesses: PublicEvalHarnessRow[] = input.harnesses.map((row) => {
    const tokenUsage = sanitizeTokenUsage(row.tokenUsage);
    const categoryCounts = sanitizeCategoryCounts(row.categoryCounts);
    const cases = sanitizePublicCases(row.cases);
    const hasDuration =
      typeof row.durationMs === 'number' && Number.isFinite(row.durationMs) && row.durationMs >= 0;
    return {
      harness: row.harness,
      ...(row.harnessVersion !== undefined ? { harnessVersion: sanitizePublicText(row.harnessVersion) } : {}),
      model: sanitizePublicText(row.model),
      trials: row.trials,
      passAtK: row.passAtK,
      passCaretK: row.passCaretK,
      baselinePassAtK: row.baselinePassAtK,
      baselineLabel: row.baselineLabel === null ? null : sanitizePublicText(row.baselineLabel),
      infraErrors: row.infraErrors,
      ...(hasDuration ? { durationMs: row.durationMs } : {}),
      ...(tokenUsage !== undefined ? { tokenUsage } : {}),
      ...(categoryCounts !== undefined ? { categoryCounts } : {}),
      ...(cases !== undefined ? { cases } : {}),
    };
  });

  const measuredPassAtK = sanitizedHarnesses
    .map((h) => h.passAtK)
    .filter((v): v is number => v !== null);
  const measuredPassCaretK = sanitizedHarnesses
    .map((h) => h.passCaretK)
    .filter((v): v is number => v !== null);
  const measuredBaseline = sanitizedHarnesses
    .map((h) => h.baselinePassAtK)
    .filter((v): v is number => v !== null);

  const passAtKPercent = toPercent(avg(measuredPassAtK));
  const passCaretKPercent = toPercent(avg(measuredPassCaretK));
  const noPluginPassAtKPercent = toPercent(avg(measuredBaseline));
  const deltaVsNoPluginPp =
    passAtKPercent !== null && noPluginPassAtKPercent !== null
      ? passAtKPercent - noPluginPassAtKPercent
      : null;

  const status: PublicEvalReport['status'] =
    sanitizedHarnesses.length > 0 && passAtKPercent !== null ? 'measured' : 'pending';

  const deltaSuffix =
    deltaVsNoPluginPp === null
      ? ''
      : ` (${deltaVsNoPluginPp > 0 ? '+' : ''}${deltaVsNoPluginPp} pp)`;
  const badgeMessage =
    status === 'pending' || passAtKPercent === null
      ? 'pending first live run'
      : `${passAtKPercent}%${deltaSuffix}`;

  return {
    schemaVersion: 1,
    plugin: sanitizePublicText(input.plugin),
    pluginVersion: input.pluginVersion === null ? null : sanitizePublicText(input.pluginVersion),
    ref: sanitizePublicText(input.ref),
    sha: sanitizePublicText(input.sha),
    updatedAt: input.updatedAt,
    status,
    publicCasesCount: input.publicCasesCount,
    harnesses: sanitizedHarnesses,
    summary: {
      passAtKPercent,
      passCaretKPercent,
      noPluginPassAtKPercent,
      deltaVsNoPluginPp,
    },
    badge: {
      label: `${sanitizePublicText(input.plugin)} eval`,
      message: badgeMessage,
      color: status === 'pending' ? 'lightgrey' : chooseBadgeColor(passAtKPercent),
    },
  };
}

function fmtPct(value: number | null): string {
  return value === null ? 'n/a' : `${Math.round(value * 100)}%`;
}

/**
 * Renders a Markdown benchmark summary table for `reports/ai-plugins/<plugin>/REPORT.md`.
 */
export function renderPublicReportMarkdown(report: PublicEvalReport): string {
  const versionText = report.pluginVersion ?? 'unreleased';
  const lines: string[] = [
    `# Eval Report: \`${report.plugin}\``,
    '',
    `- **Status:** \`${report.status}\``,
    `- **Plugin version / ref:** \`${versionText}\` (\`${report.ref}\`, \`${report.sha.slice(0, 7)}\`)`,
    `- **Updated:** \`${report.updatedAt}\``,
    `- **Public cases:** ${report.publicCasesCount} ([suites](../../../ai-plugins/suites/${report.plugin}/))`,
    `- **Badge:** \`${report.badge.label}: ${report.badge.message}\``,
    '',
    '| Harness | Model | With Plugin (pass@k / pass^k) | Without Plugin | Delta | Trials | Infra Errors | Duration | Tokens (in / out / cached) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];

  if (report.harnesses.length === 0) {
    lines.push('| _pending_ | — | — | — | — | — | — | — | — |');
  } else {
    for (const row of report.harnesses) {
      const harnessLabel =
        row.harnessVersion !== undefined && row.harnessVersion !== 'unknown'
          ? `\`${row.harness}\` (\`${row.harnessVersion}\`)`
          : `\`${row.harness}\``;
      const withPlugin = `${fmtPct(row.passAtK)} / ${fmtPct(row.passCaretK)}`;
      const withoutPlugin = fmtPct(row.baselinePassAtK);
      const delta =
        row.passAtK !== null && row.baselinePassAtK !== null
          ? (() => {
              const d = Math.round(row.passAtK * 100) - Math.round(row.baselinePassAtK * 100);
              return `${d > 0 ? '+' : ''}${d} pp`;
            })()
          : 'n/a';
      lines.push(
        `| ${harnessLabel} | \`${row.model}\` | ${withPlugin} | ${withoutPlugin} | ${delta} | ${row.trials} | ${row.infraErrors} | ${formatDuration(row.durationMs)} | ${formatTokens(row.tokenUsage)} |`,
      );
    }
  }

  const caseIndex = new Map<string, { suite: SuiteName; caseId: string }>();
  for (const row of report.harnesses) {
    for (const c of row.cases ?? []) {
      const key = `${c.suite}/${c.caseId}`;
      if (!caseIndex.has(key)) {
        caseIndex.set(key, { suite: c.suite, caseId: c.caseId });
      }
    }
  }

  if (caseIndex.size > 0) {
    const orderedCases = [...caseIndex.values()].sort(
      (a, b) => SUITE_ORDER[a.suite] - SUITE_ORDER[b.suite] || a.caseId.localeCompare(b.caseId),
    );
    const harnessHeaders = report.harnesses.map((h) => `\`${h.harness}\``).join(' | ');
    const harnessAlign = report.harnesses.map(() => '---').join(' | ');
    lines.push('', '## Per-Case Results', '', `| Suite | Case | ${harnessHeaders} |`, `| --- | --- | ${harnessAlign} |`);
    for (const entry of orderedCases) {
      const cells = report.harnesses.map((h) => {
        const match = h.cases?.find((c) => c.suite === entry.suite && c.caseId === entry.caseId);
        if (match === undefined) return '—';
        const infraSuffix = match.infraErrors > 0 ? ` (${match.infraErrors} infra)` : '';
        return `${match.passedTrials}/${match.validTrials}${infraSuffix}`;
      });
      lines.push(`| \`${entry.suite}\` | \`${entry.caseId}\` | ${cells.join(' | ')} |`);
    }
  }

  const failureRows: string[] = [];
  for (const row of report.harnesses) {
    if (row.categoryCounts === undefined) continue;
    for (const category of KNOWN_CATEGORIES) {
      const count = row.categoryCounts[category] ?? 0;
      if (count > 0) {
        failureRows.push(`| \`${row.harness}\` | \`${category}\` | ${count} |`);
      }
    }
  }

  if (failureRows.length > 0) {
    lines.push('', '## Failure Breakdown', '', '| Harness | Category | Count |', '| --- | --- | --- |', ...failureRows);
  }

  lines.push(
    '',
    '## README Badge Snippet',
    '',
    '```markdown',
    buildBadgeSnippet(report.plugin),
    '```',
    '',
  );

  return lines.join('\n');
}

/**
 * Returns a ready-to-paste shields.io dynamic JSON badge snippet for `galax-io/ai-plugins/README.md`.
 */
export function buildBadgeSnippet(plugin: string): string {
  const encodedUrl = encodeURIComponent(
    `https://raw.githubusercontent.com/galax-io/galaxio-evals/main/reports/ai-plugins/${plugin}/latest.json`,
  );
  return `[![${plugin} eval](https://img.shields.io/badge/dynamic/json?url=${encodedUrl}&query=%24.badge.message&label=${encodeURIComponent(`${plugin} eval`)}&color=informational)](https://github.com/galax-io/galaxio-evals/blob/main/reports/ai-plugins/${plugin}/REPORT.md)`;
}

/**
 * Writes sanitized `latest.json` and `REPORT.md` to `outputDir`.
 */
export async function writePublicReport(
  outputDir: string,
  report: PublicEvalReport,
): Promise<void> {
  await mkdir(outputDir, { recursive: true });
  await writeFile(join(outputDir, 'latest.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  await writeFile(join(outputDir, 'REPORT.md'), renderPublicReportMarkdown(report), 'utf8');
}
