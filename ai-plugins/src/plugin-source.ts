import { chmod, cp, lstat, mkdir, readdir, readlink, realpath } from 'node:fs/promises';
import { isAbsolute, join, normalize, relative, resolve } from 'node:path';

import type { EvalVariant, HarnessName } from './types.js';

/** Result returned by an injectable git command runner. */
export interface GitCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Injectable executor for git commands so unit tests remain offline. */
export type GitRunner = (args: readonly string[], cwd?: string) => Promise<GitCommandResult>;

/** Input describing how to stage an `ai-plugins` plugin for one harness. */
export interface StagePluginInput {
  readonly sourcePluginDir: string;
  readonly destinationDir: string;
  readonly harness: HarnessName;
  readonly variant: EvalVariant;
  readonly pluginName: string;
}

/** Outcome of staging a plugin into a temporary directory for mounting. */
export interface StagePluginResult {
  readonly staged: boolean;
  readonly mountPath: string | null;
}

const SHA_RE = /^[0-9a-f]{40}$/i;

/**
 * Ensures a relative path contains no absolute root or `..` traversal segment.
 */
export function assertSafeRelativePath(relPath: string): void {
  if (isAbsolute(relPath)) {
    throw new Error(`Unsafe absolute path rejected: ${relPath}`);
  }
  const normalized = normalize(relPath).replaceAll('\\', '/');
  if (normalized === '..' || normalized.startsWith('../') || normalized.includes('/../')) {
    throw new Error(`Unsafe path traversal segment rejected: ${relPath}`);
  }
}

/**
 * Resolves a git ref in a remote repository to an exact 40-character commit SHA.
 */
export async function resolvePluginRef(
  repoUrl: string,
  ref: string,
  git: GitRunner,
): Promise<string> {
  const trimmedRef = ref.trim();
  if (trimmedRef.length === 0) {
    throw new Error('Cannot resolve empty git ref');
  }
  if (SHA_RE.test(trimmedRef)) {
    return trimmedRef.toLowerCase();
  }
  const res = await git(['ls-remote', repoUrl, trimmedRef]);
  if (res.exitCode !== 0) {
    throw new Error(`Cannot resolve ref "${trimmedRef}" in ${repoUrl}: ${res.stderr.trim()}`);
  }
  const firstLine = res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (firstLine === undefined) {
    throw new Error(`Git ref not found in ${repoUrl}: ${trimmedRef}`);
  }
  const sha = firstLine.split(/\s+/)[0] ?? '';
  if (!SHA_RE.test(sha)) {
    throw new Error(`Cannot resolve ref "${trimmedRef}" to a commit SHA: got "${sha}"`);
  }
  return sha.toLowerCase();
}

async function assertNoEscapingSymlinks(rootDir: string, currentDir: string): Promise<void> {
  const rootReal = await realpath(rootDir);
  const entries = await readdir(currentDir);
  for (const name of entries) {
    assertSafeRelativePath(name);
    const fullPath = join(currentDir, name);
    const info = await lstat(fullPath);
    if (info.isSymbolicLink()) {
      const target = await readlink(fullPath);
      const resolvedTarget = isAbsolute(target) ? resolve(target) : resolve(currentDir, target);
      const targetReal = await realpath(resolvedTarget).catch(() => resolvedTarget);
      const rel = relative(rootReal, targetReal);
      if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
        throw new Error(`Symlink rejected in staged plugin tree: ${fullPath}`);
      }
      throw new Error(`Symlink escaping plugin directory rejected: ${fullPath}`);
    }
    if (info.isDirectory()) {
      await assertNoEscapingSymlinks(rootDir, fullPath);
    }
  }
}

async function makeContainerReadable(rootDir: string): Promise<void> {
  const info = await lstat(rootDir);
  if (info.isSymbolicLink()) return;
  if (info.isDirectory()) {
    await chmod(rootDir, 0o755);
    const entries = await readdir(rootDir);
    for (const name of entries) {
      await makeContainerReadable(join(rootDir, name));
    }
    return;
  }
  await chmod(rootDir, (info.mode & 0o111) !== 0 ? 0o755 : 0o644);
}

/**
 * Stages a read-only plugin directory into the layout expected by the chosen harness.
 * Returns `{ staged: false, mountPath: null }` for `no-plugin` baseline runs.
 */
export async function stagePluginForHarness(input: StagePluginInput): Promise<StagePluginResult> {
  if (input.variant === 'no-plugin') {
    return { staged: false, mountPath: null };
  }
  assertSafeRelativePath(input.pluginName);
  await assertNoEscapingSymlinks(input.sourcePluginDir, input.sourcePluginDir);
  await mkdir(input.destinationDir, { recursive: true });

  if (input.harness === 'claude-code') {
    await cp(input.sourcePluginDir, input.destinationDir, { recursive: true, dereference: false });
    await makeContainerReadable(input.destinationDir);
    return { staged: true, mountPath: input.destinationDir };
  }

  const sourceSkills = join(input.sourcePluginDir, 'skills');
  const destSkills = join(input.destinationDir, '.agents', 'skills');
  await mkdir(destSkills, { recursive: true });
  await cp(sourceSkills, destSkills, { recursive: true, dereference: false });
  await makeContainerReadable(input.destinationDir);
  return { staged: true, mountPath: input.destinationDir };
}
