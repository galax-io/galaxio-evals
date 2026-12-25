import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { redactSecrets } from './grader.js';
import type { PublicEvalHarnessRow, PublicEvalReport } from './types.js';

const PRIVATE_REF_RE = /galaxio-sdlc-evals|holdout/i;

function sanitizePublicText(value: string): string {
  const redacted = redactSecrets(value);
  if (PRIVATE_REF_RE.test(redacted)) {
    return 'sanitized';
  }
  return redacted.trim();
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
  const sanitizedHarnesses: PublicEvalHarnessRow[] = input.harnesses.map((row) => ({
    harness: row.harness,
    model: sanitizePublicText(row.model),
    trials: row.trials,
    passAtK: row.passAtK,
    passCaretK: row.passCaretK,
    baselinePassAtK: row.baselinePassAtK,
    baselineLabel: row.baselineLabel === null ? null : sanitizePublicText(row.baselineLabel),
    infraErrors: row.infraErrors,
  }));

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
    '| Harness | Model | With Plugin (pass@k / pass^k) | Without Plugin | Delta | Trials |',
    '| --- | --- | --- | --- | --- | --- |',
  ];

  if (report.harnesses.length === 0) {
    lines.push('| _pending_ | — | — | — | — | — |');
  } else {
    for (const row of report.harnesses) {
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
        `| \`${row.harness}\` | \`${row.model}\` | ${withPlugin} | ${withoutPlugin} | ${delta} | ${row.trials} |`,
      );
    }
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
