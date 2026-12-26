import type { ParsedHarnessOutput, TokenUsage } from './types.js';

const INFRA_ERROR_RE =
  /\b429\b|rate[- ]?limit|too many requests|quota exceeded|overloaded|invalid_api_key|\b401\b|unauthorized|authentication failed|ECONNRESET|ETIMEDOUT/i;

/** Options for building a headless `claude-code` CLI command. */
export interface ClaudeCommandInput {
  readonly prompt: string;
  readonly model: string;
  readonly pluginMountDir: string | null;
}

/**
 * Builds the headless `claude` CLI argv executed inside the Docker container.
 */
export function buildClaudeCommand(input: ClaudeCommandInput): string[] {
  const args: string[] = [
    'claude',
    '--print',
    '--output-format',
    'stream-json',
    '--verbose',
    '--model',
    input.model,
    '--permission-mode',
    'bypassPermissions',
  ];
  if (input.pluginMountDir !== null) {
    args.push('--plugin-dir', input.pluginMountDir);
  }
  args.push(input.prompt);
  return args;
}

function normalizeSkillName(raw: string): string {
  const trimmed = raw.trim();
  const colonIdx = trimmed.lastIndexOf(':');
  return colonIdx >= 0 ? trimmed.slice(colonIdx + 1) : trimmed;
}

/**
 * Parses `claude-code` newline-delimited JSON stream output into normalized telemetry and usage.
 */
export function parseClaudeStream(stdout: string, stderr = ''): ParsedHarnessOutput {
  const activatedSkills = new Set<string>();
  const readReferences = new Set<string>();
  let harnessVersion: string | undefined;
  let responseText = '';
  let promptTokens: number | undefined;
  let completionTokens: number | undefined;
  let totalTokens: number | undefined;
  let cachedTokens: number | undefined;
  let resultError: string | undefined;

  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;

    let event: Record<string, unknown>;
    try {
      event = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (event.type === 'system' && typeof event.cli_version === 'string') {
      harnessVersion = event.cli_version;
    }

    if (event.type === 'assistant' && typeof event.message === 'object' && event.message !== null) {
      const content = (event.message as { content?: unknown }).content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (typeof block !== 'object' || block === null) continue;
          const b = block as { type?: unknown; name?: unknown; input?: unknown };
          if (b.type !== 'tool_use' || typeof b.input !== 'object' || b.input === null) continue;
          const inp = b.input as Record<string, unknown>;
          if (b.name === 'Skill' && typeof inp.skill === 'string' && inp.skill.trim().length > 0) {
            activatedSkills.add(normalizeSkillName(inp.skill));
          }
          if (typeof inp.file_path === 'string' && inp.file_path.includes('/references/')) {
            readReferences.add(inp.file_path);
          }
        }
      }
    }

    if (event.type === 'result') {
      if (typeof event.result === 'string') {
        responseText = event.result;
      }
      if (event.is_error === true && typeof event.result === 'string') {
        resultError = event.result;
      }
      if (typeof event.usage === 'object' && event.usage !== null) {
        const usage = event.usage as Record<string, unknown>;
        const rawInput = typeof usage.input_tokens === 'number' ? usage.input_tokens : undefined;
        const cacheCreation =
          typeof usage.cache_creation_input_tokens === 'number'
            ? usage.cache_creation_input_tokens
            : undefined;
        if (rawInput !== undefined || cacheCreation !== undefined) {
          promptTokens = (rawInput ?? 0) + (cacheCreation ?? 0);
        }
        if (typeof usage.cache_read_input_tokens === 'number') {
          cachedTokens = usage.cache_read_input_tokens;
        }
        if (typeof usage.output_tokens === 'number') completionTokens = usage.output_tokens;
        if (promptTokens !== undefined || completionTokens !== undefined) {
          totalTokens = (promptTokens ?? 0) + (completionTokens ?? 0);
        } else if (typeof usage.total_tokens === 'number') {
          totalTokens = usage.total_tokens;
        }
      }
    }
  }

  const combinedErrors = [resultError, stderr, responseText.length === 0 ? stdout : '']
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .join('\n');

  let infraError: string | undefined;
  if (resultError !== undefined && INFRA_ERROR_RE.test(resultError)) {
    infraError = resultError.trim();
  } else if (INFRA_ERROR_RE.test(combinedErrors) && responseText.length === 0) {
    infraError = combinedErrors.trim().slice(0, 400);
  }

  const tokenUsage: TokenUsage = {
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(completionTokens !== undefined ? { completionTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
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
