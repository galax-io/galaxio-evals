import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { HarnessName } from './types.js';

/** Raw result returned by an injectable subprocess runner. */
export interface ProcessResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

/** Injectable process executor for offline testing. */
export type ProcessRunner = (
  command: string,
  args: readonly string[],
  timeoutSeconds: number,
  env: Readonly<Record<string, string>>,
) => Promise<ProcessResult>;

/** Inputs for constructing `docker run` arguments. */
export interface DockerRunArgsInput {
  readonly image: string;
  readonly workspaceDir: string;
  readonly pluginMountDir: string | null;
  readonly harness: HarnessName;
  readonly command: readonly string[];
  readonly envKeys: readonly string[];
  readonly timeoutSeconds: number;
  readonly tokenFileMount?: string;
  readonly agySettingsFileMount?: string;
  readonly platform?: string;
}

/** Full request to execute one isolated trial inside Docker. */
export interface DockerExecutionRequest {
  readonly image: string;
  readonly workspaceDir: string;
  readonly pluginMountDir: string | null;
  readonly harness: HarnessName;
  readonly command: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly timeoutSeconds: number;
  readonly platform?: string;
}

/** Normalized outcome returned by `runInDocker`. */
export type DockerExecutionResult =
  | { readonly kind: 'completed'; readonly exitCode: number; readonly stdout: string; readonly stderr: string }
  | { readonly kind: 'infra_error'; readonly reason: string; readonly stdout: string; readonly stderr: string };

const CLAUDE_CRED_KEYS = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'] as const;
const AGY_CRED_KEYS = ['GEMINI_API_KEY', 'AGY_OAUTH_TOKEN_FILE'] as const;

/**
 * Verifies required credentials exist for the chosen harness without exposing their values.
 */
export function validateHarnessCredentials(
  harness: HarnessName,
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  const candidates = harness === 'claude-code' ? CLAUDE_CRED_KEYS : AGY_CRED_KEYS;
  const present = candidates.filter((key) => {
    const val = env[key];
    return typeof val === 'string' && val.trim().length > 0;
  });
  if (present.length === 0) {
    throw new Error(
      `Missing credentials for harness "${harness}": set one of ${candidates.join(', ')}`,
    );
  }
  return [...present];
}

/**
 * Builds `docker run --rm` arguments mounting only the ephemeral workspace and staged plugin.
 */
export function buildDockerRunArgs(input: DockerRunArgsInput): string[] {
  const args: string[] = [
    'run',
    '--rm',
    '--platform',
    input.platform ?? 'linux/amd64',
    '--workdir',
    '/workspace',
    '-v',
    `${input.workspaceDir}:/workspace`,
  ];

  if (input.pluginMountDir !== null) {
    if (input.harness === 'claude-code') {
      args.push('-v', `${input.pluginMountDir}:/plugin:ro`);
    } else {
      args.push('-v', `${join(input.pluginMountDir, '.agents', 'skills')}:/home/nonroot/.agents/skills:ro`);
    }
  }

  if (input.tokenFileMount !== undefined) {
    args.push('-v', `${input.tokenFileMount}:/home/nonroot/.gemini/antigravity-cli/antigravity-oauth-token:ro`);
  }

  if (input.agySettingsFileMount !== undefined) {
    args.push('-v', `${input.agySettingsFileMount}:/home/nonroot/.gemini/antigravity-cli/settings.json:ro`);
  }

  for (const key of input.envKeys) {
    args.push('-e', key);
  }

  args.push(input.image, ...input.command);
  return args;
}

const DOCKER_DAEMON_ERROR_RE =
  /cannot connect to the docker daemon|is the docker daemon running|docker: command not found|ENOENT/i;

/** Default subprocess runner backed by `node:child_process.spawn`. */
export const defaultProcessRunner: ProcessRunner = (command, args, timeoutSeconds, env) =>
  new Promise((resolve) => {
    const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, Math.max(1, timeoutSeconds) * 1000);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ exitCode: 127, stdout, stderr: `${stderr}\n${err.message}`.trim(), timedOut: false });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? (timedOut ? 124 : 1), stdout, stderr, timedOut });
    });
  });

/**
 * Executes a single trial command in an ephemeral Docker container.
 */
export async function runInDocker(
  request: DockerExecutionRequest,
  runner: ProcessRunner = defaultProcessRunner,
): Promise<DockerExecutionResult> {
  const presentKeys = validateHarnessCredentials(request.harness, request.env);
  const envKeysForContainer = presentKeys.filter((key) => key !== 'AGY_OAUTH_TOKEN_FILE');
  const tokenFileMount =
    request.harness === 'agy' && typeof request.env.AGY_OAUTH_TOKEN_FILE === 'string'
      ? request.env.AGY_OAUTH_TOKEN_FILE
      : undefined;

  let agySettingsTempDir: string | undefined;
  let agySettingsFileMount: string | undefined;
  if (request.harness === 'agy' && tokenFileMount === undefined && envKeysForContainer.includes('GEMINI_API_KEY')) {
    agySettingsTempDir = mkdtempSync(join(tmpdir(), 'galaxio-agy-settings-'));
    chmodSync(agySettingsTempDir, 0o755);
    agySettingsFileMount = join(agySettingsTempDir, 'settings.json');
    writeFileSync(agySettingsFileMount, '{"modelProvider":"gemini"}\n');
    chmodSync(agySettingsFileMount, 0o644);
  }

  const args = buildDockerRunArgs({
    image: request.image,
    workspaceDir: request.workspaceDir,
    pluginMountDir: request.pluginMountDir,
    harness: request.harness,
    command: request.command,
    envKeys: envKeysForContainer,
    timeoutSeconds: request.timeoutSeconds,
    tokenFileMount,
    agySettingsFileMount,
    platform: request.platform,
  });

  const forwardedEnv: Record<string, string> = {};
  for (const key of envKeysForContainer) {
    const value = request.env[key];
    if (typeof value === 'string') {
      forwardedEnv[key] = value;
    }
  }

  let res: ProcessResult;
  try {
    res = await runner('docker', args, request.timeoutSeconds, forwardedEnv);
  } finally {
    if (agySettingsTempDir !== undefined) {
      rmSync(agySettingsTempDir, { recursive: true, force: true });
    }
  }
  if (res.timedOut) {
    return {
      kind: 'infra_error',
      reason: `Docker trial timeout after ${request.timeoutSeconds}s`,
      stdout: res.stdout,
      stderr: res.stderr,
    };
  }
  if (res.exitCode !== 0 && DOCKER_DAEMON_ERROR_RE.test(res.stderr)) {
    return {
      kind: 'infra_error',
      reason: `Docker daemon unavailable: ${res.stderr.trim()}`,
      stdout: res.stdout,
      stderr: res.stderr,
    };
  }
  return {
    kind: 'completed',
    exitCode: res.exitCode,
    stdout: res.stdout,
    stderr: res.stderr,
  };
}
