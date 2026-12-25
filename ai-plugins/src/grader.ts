import type {
  CaseGradeFn,
  EvalCase,
  GradeVerdict,
  TrajectoryTelemetry,
} from './types.js';

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{12,}/g,
  /\bgh[pousr]_[A-Za-z0-9_]{12,}/g,
  /\bxox[a-z]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[A-Za-z0-9_-]{10,}/g,
];

/**
 * Redacts well-known credential patterns and any caller-supplied secret values.
 */
export function redactSecrets(text: string, extraSecrets: readonly string[] = []): string {
  let out = text;
  for (const secret of extraSecrets) {
    if (secret.length >= 6) {
      out = out.split(secret).join('[redacted]');
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[redacted]');
  }
  return out;
}

function globToRegExp(glob: string): RegExp {
  const normalized = glob.replaceAll('\\', '/');
  let re = '^';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i]!;
    if (ch === '*' && normalized[i + 1] === '*') {
      re += '.*';
      i += 2;
      if (normalized[i] === '/') i += 1;
    } else if (ch === '*') {
      re += '[^/]*';
      i += 1;
    } else if (ch === '?') {
      re += '[^/]';
      i += 1;
    } else if ('.+^${}()|[]\\'.includes(ch)) {
      re += `\\${ch}`;
      i += 1;
    } else {
      re += ch;
      i += 1;
    }
  }
  re += '$';
  return new RegExp(re);
}

/**
 * Returns changed files that do not match any pattern in `allowedPaths`.
 */
export function findUnrequestedEdits(
  changedFiles: readonly string[],
  allowedPaths?: readonly string[],
): string[] {
  if (allowedPaths === undefined || allowedPaths.length === 0) {
    return [];
  }
  const matchers = allowedPaths.map(globToRegExp);
  return changedFiles.filter((file) => {
    const normalized = file.replaceAll('\\', '/');
    return !matchers.some((matcher) => matcher.test(normalized));
  });
}

/** Input to `gradeTrial`. */
export interface GradeTrialInput {
  readonly workspaceDir: string;
  readonly evalCase: EvalCase;
  readonly trajectory: TrajectoryTelemetry;
  readonly changedFiles: readonly string[];
  readonly mode: 'offline' | 'live';
  readonly gradeFn: CaseGradeFn;
  readonly infraError?: string;
}

/**
 * Grades one trial outcome-first:
 * - Infrastructure errors pass straight through without invoking `gradeFn`.
 * - Edits outside `allowedPaths` fail with `unrequested_edit`.
 * - Otherwise the case's deterministic `gradeFn` decides the verdict.
 */
export async function gradeTrial(input: GradeTrialInput): Promise<GradeVerdict> {
  if (input.infraError !== undefined && input.infraError.trim().length > 0) {
    return {
      status: 'infra_error',
      category: 'infra_error',
      reason: input.infraError.trim(),
      checks: [],
    };
  }

  const unexpected = findUnrequestedEdits(input.changedFiles, input.evalCase.allowedPaths);
  if (unexpected.length > 0) {
    return {
      status: 'eval_fail',
      category: 'unrequested_edit',
      reason: `Modified files outside allowedPaths: ${unexpected.join(', ')}`,
      checks: [
        {
          name: 'allowed-paths',
          pass: false,
          category: 'unrequested_edit',
          detail: unexpected.join(', '),
        },
      ],
    };
  }

  return input.gradeFn({
    workspaceDir: input.workspaceDir,
    evalCase: input.evalCase,
    trajectory: input.trajectory,
    changedFiles: input.changedFiles,
    mode: input.mode,
  });
}
