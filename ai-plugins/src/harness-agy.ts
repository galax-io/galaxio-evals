import type { ParsedHarnessOutput, TokenUsage } from './types.js';

const INFRA_ERROR_RE =
  /\b429\b|rate[- ]?limit|too many requests|quota exceeded|oauth.*rejected|invalid.*token|\b401\b|unauthorized|permission.*denied|ECONNRESET|ETIMEDOUT/i;

const SKILL_PATH_RE = /\/\.agents\/skills\/([^/]+)\/SKILL\.md$/;

/** Options for building a headless `agy` CLI command. */
export interface AgyCommandInput {
  readonly prompt: string;
  readonly model: string;
}

/**
 * Builds the headless `agy` CLI argv executed inside the Docker container.
 */
export function buildAgyCommand(input: AgyCommandInput): string[] {
  return ['agy', '--model', input.model, '--output-format', 'stream-json', '--prompt', input.prompt];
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

    if (event.event === 'step_update' && event.step_type === 'tool_call') {
      const toolInfo = event.tool_info;
      if (typeof toolInfo === 'object' && toolInfo !== null) {
        const params = (toolInfo as { parameters?: unknown }).parameters;
        if (typeof params === 'object' && params !== null) {
          const pathValue = (params as Record<string, unknown>).Path;
          if (typeof pathValue === 'string') {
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

    if (event.event === 'result') {
      if (typeof event.response === 'string') {
        responseText = event.response;
      }
      if (event.status === 'error' && typeof event.error === 'string') {
        resultError = event.error;
      }
      if (Array.isArray(event.denied_actions)) {
        for (const action of event.denied_actions) {
          if (typeof action === 'object' && action !== null) {
            const name = (action as { action?: unknown }).action;
            if (typeof name === 'string' && /auth|login|token/i.test(name)) {
              deniedAuth = true;
            }
          }
        }
      }
      if (typeof event.usage === 'object' && event.usage !== null) {
        const usage = event.usage as Record<string, unknown>;
        if (typeof usage.input_tokens === 'number') promptTokens = usage.input_tokens;
        if (typeof usage.output_tokens === 'number') completionTokens = usage.output_tokens;
        if (typeof usage.total_tokens === 'number') {
          totalTokens = usage.total_tokens;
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
