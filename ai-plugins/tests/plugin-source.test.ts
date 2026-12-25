import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  assertSafeRelativePath,
  resolvePluginRef,
  stagePluginForHarness,
  type GitRunner,
} from '../src/plugin-source.js';

function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'eval-plugin-src-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true }));
}

describe('plugin-source', () => {
  it('U1: resolves a valid git ref to an exact 40-char commit SHA', async () => {
    const fakeSha = '0123456789abcdef0123456789abcdef01234567';
    const git: GitRunner = async (args) => {
      if (args[0] === 'ls-remote') {
        return { exitCode: 0, stdout: `${fakeSha}\trefs/heads/main\n`, stderr: '' };
      }
      return { exitCode: 1, stdout: '', stderr: 'unexpected command' };
    };

    const sha = await resolvePluginRef('https://github.com/galax-io/ai-plugins.git', 'main', git);
    assert.equal(sha, fakeSha);
  });

  it('U1: rejects a missing or invalid git ref before creating any workspace', async () => {
    const git: GitRunner = async () => ({ exitCode: 0, stdout: '', stderr: '' });
    await assert.rejects(
      () => resolvePluginRef('https://github.com/galax-io/ai-plugins.git', 'nonexistent-ref', git),
      /ref.*not found|cannot resolve/i,
    );
  });

  it('U2: stages .claude-plugin layout for claude-code and .agents/skills layout for agy', async () => {
    await withTempDir(async (root) => {
      const sourcePluginDir = join(root, 'plugin-src');
      mkdirSync(join(sourcePluginDir, '.claude-plugin'), { recursive: true });
      mkdirSync(join(sourcePluginDir, 'skills', 'galaxio-gatling-pro'), { recursive: true });
      writeFileSync(join(sourcePluginDir, '.claude-plugin', 'plugin.json'), '{"name":"galaxio-gatling"}');
      writeFileSync(join(sourcePluginDir, 'skills', 'galaxio-gatling-pro', 'SKILL.md'), '# Skill');

      const claudeDest = join(root, 'stage-claude');
      await stagePluginForHarness({
        sourcePluginDir,
        destinationDir: claudeDest,
        harness: 'claude-code',
        variant: 'candidate',
        pluginName: 'galaxio-gatling',
      });
      assert.equal(
        readFileSync(join(claudeDest, '.claude-plugin', 'plugin.json'), 'utf8'),
        '{"name":"galaxio-gatling"}',
      );
      assert.equal(
        readFileSync(join(claudeDest, 'skills', 'galaxio-gatling-pro', 'SKILL.md'), 'utf8'),
        '# Skill',
      );

      const agyDest = join(root, 'stage-agy');
      await stagePluginForHarness({
        sourcePluginDir,
        destinationDir: agyDest,
        harness: 'agy',
        variant: 'candidate',
        pluginName: 'galaxio-gatling',
      });
      assert.equal(
        readFileSync(join(agyDest, '.agents', 'skills', 'galaxio-gatling-pro', 'SKILL.md'), 'utf8'),
        '# Skill',
      );
    });
  });

  it('U3: rejects path traversal segments and symlinks escaping source directory', async () => {
    assert.throws(() => assertSafeRelativePath('../etc/passwd'), /traversal|unsafe/i);
    assert.throws(() => assertSafeRelativePath('skills/../../secret'), /traversal|unsafe/i);
    assert.doesNotThrow(() => assertSafeRelativePath('skills/galaxio-gatling-pro/SKILL.md'));

    await withTempDir(async (root) => {
      const outside = join(root, 'outside.txt');
      writeFileSync(outside, 'secret');
      const sourcePluginDir = join(root, 'plugin-src');
      mkdirSync(join(sourcePluginDir, 'skills', 'evil'), { recursive: true });
      symlinkSync(outside, join(sourcePluginDir, 'skills', 'evil', 'SKILL.md'));

      await assert.rejects(
        () =>
          stagePluginForHarness({
            sourcePluginDir,
            destinationDir: join(root, 'dest'),
            harness: 'agy',
            variant: 'candidate',
            pluginName: 'evil',
          }),
        /symlink/i,
      );
    });
  });

  it('U4: skips plugin staging cleanly when variant is no-plugin', async () => {
    await withTempDir(async (root) => {
      const result = await stagePluginForHarness({
        sourcePluginDir: join(root, 'does-not-exist'),
        destinationDir: join(root, 'dest'),
        harness: 'claude-code',
        variant: 'no-plugin',
        pluginName: 'galaxio-gatling',
      });
      assert.equal(result.staged, false);
      assert.equal(result.mountPath, null);
    });
  });
});
