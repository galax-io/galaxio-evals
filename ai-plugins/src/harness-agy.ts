import type { ParsedHarnessOutput, TokenUsage } from './types.js';

const INFRA_ERROR_RE =
  /\b429\b|rate[- ]?limit|too many requests|quota exceeded|oauth.*rejected|invalid.*token|\b401\b|unauthorized|permission.*denied|authentication required|not authenticated|not logged in|sign in with agy|API_KEY_INVALID|API key not valid|INVALID_ARGUMENT|ECONNRESET|ETIMEDOUT/i;

const PATH_KEYS = ['Path', 'path', 'AbsolutePath', 'file_path', 'TargetFile', 'SearchPath', 'DirectoryPath'] as const;

const SKILL_PATH_RE = /\/\.agents\/skills\/([^/]+)\/SKILL\.md$/;

/** Options for building a headless `agy` CLI command. */
export interface AgyCommandInput {
  readonly prompt: string;
  readonly model: string;
  readonly useGeminiApiKey?: boolean;
}

/**
 * Builds the headless `agy` CLI argv executed inside the Docker container.
 */
export function buildAgyCommand(input: AgyCommandInput): string[] {
  const args = [
    'agy',
    '--no-server',
    '--mode',
    'accept-edits',
    '--dangerously-skip-permissions',
  ];
  if (input.useGeminiApiKey === true) {
    args.push('--settings', '{"modelProvider":"gemini"}');
  }
  args.push('--model', input.model, '--output-format', 'stream-json', '--prompt', input.prompt);
  return args;
}

/**
 * Parses `agy` newline-delimited JSON stream events (`init`, `step_update`, `result`)
 * into normalized token usage, trajectory telemetry, and infrastructure error classification.
 */
export function parseAgyStream(stdout: string, stderr = ''): ParsedHarnessOutput {
  const activatedSkills = new Set<string>();
  const readReferences = new Set<string>();
  let harnessVersion: string | undefined;
  let responseText = '';
  let promptTokens: number | undefined;
  let completionTokens: number | undefined;
  let totalTokens: number | undefined;
  let resultError: string | undefined;
  let deniedAuth = false;

  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;

    let event: Record<string, unknown>;
    try {
      event = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (event.event === 'init' && typeof event.version === 'string') {
      harnessVersion = event.version;
    }

    if (event.event === 'step_update') {
      const step =
        typeof event.step_update === 'object' && event.step_update !== null
          ? (event.step_update as Record<string, unknown>)
          : event;
      if (step.step_type === 'tool' || step.step_type === 'tool_call') {
        const toolInfo = step.tool_info;
        if (typeof toolInfo === 'object' && toolInfo !== null) {
          const params = (toolInfo as { parameters?: unknown }).parameters;
          if (typeof params === 'object' && params !== null) {
            const record = params as Record<string, unknown>;
            for (const key of PATH_KEYS) {
              const pathValue = record[key];
              if (typeof pathValue !== 'string') continue;
              const skillMatch = SKILL_PATH_RE.exec(pathValue);
              if (skillMatch?.[1] !== undefined) {
                activatedSkills.add(skillMatch[1]);
              }
              if (pathValue.includes('/references/')) {
                readReferences.add(pathValue);
              }
            }
          }
        }
      }
    }

    if (event.event === 'result') {
      const res =
        typeof event.result === 'object' && event.result !== null
          ? (event.result as Record<string, unknown>)
          : event;
      if (typeof res.response === 'string') {
        responseText = res.response;
      }
      if (typeof res.status === 'string' && res.status.toLowerCase() === 'error' && typeof res.error === 'string') {
        resultError = res.error;
      }
      if (Array.isArray(res.denied_actions)) {
        for (const action of res.denied_actions) {
          if (typeof action === 'object' && action !== null) {
            const name = (action as { action?: unknown }).action;
            if (typeof name === 'string' && /auth|login|token/i.test(name)) {
              deniedAuth = true;
            }
          }
        }
      }
      if (typeof res.usage === 'object' && res.usage !== null) {
        const usage = res.usage as Record<string, unknown>;
        const inputTokens = typeof usage.input_tokens === 'number' ? usage.input_tokens : undefined;
        const cacheReadTokens = typeof usage.cache_read_tokens === 'number' ? usage.cache_read_tokens : 0;
        if (inputTokens !== undefined) promptTokens = inputTokens + cacheReadTokens;
        if (typeof usage.output_tokens === 'number') completionTokens = usage.output_tokens;
        if (typeof usage.total_tokens === 'number') {
          totalTokens = Math.max(usage.total_tokens, (promptTokens ?? 0) + (completionTokens ?? 0));
        } else if (promptTokens !== undefined || completionTokens !== undefined) {
          totalTokens = (promptTokens ?? 0) + (completionTokens ?? 0);
        }
      }
    }
  }

  let infraError: string | undefined;
  if (resultError !== undefined && (INFRA_ERROR_RE.test(resultError) || deniedAuth)) {
    infraError = deniedAuth ? `Auth denied: ${resultError}` : resultError.trim();
  } else if (stderr.trim().length > 0 && INFRA_ERROR_RE.test(stderr) && responseText.length === 0) {
    infraError = stderr.trim().slice(0, 400);
  }

  const tokenUsage: TokenUsage = {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
  };

  return {
    responseText,
    tokenUsage,
    trajectory: {
      activatedSkills: [...activatedSkills],
      readReferences: [...readReferences],
    },
    ...(harnessVersion !== undefined ? { harnessVersion } : {}),
    ...(infraError !== undefined ? { infraError } : {}),
  };
}
