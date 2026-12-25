import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildDockerRunArgs,
  runInDocker,
  validateHarnessCredentials,
  type ProcessRunner,
} from '../src/docker-runner.js';

describe('docker-runner', () => {
  it('U5: builds docker run --rm mounting only workspace and staged plugin, never hidden checks', () => {
    const args = buildDockerRunArgs({
      image: 'galaxio-eval:latest',
      workspaceDir: '/tmp/ws-123',
      pluginMountDir: '/tmp/plugin-123',
      harness: 'claude-code',
      command: ['claude', '--print'],
      envKeys: ['ANTHROPIC_API_KEY'],
      timeoutSeconds: 120,
    });

    assert.equal(args[0], 'run');
    assert.ok(args.includes('--rm'));
    assert.deepEqual(args.slice(2, 4), ['--platform', 'linux/amd64']);
    const joined = args.join(' ');
    assert.match(joined, /\/tmp\/ws-123:\/workspace/);
    assert.match(joined, /\/tmp\/plugin-123:\/plugin:ro/);
    assert.doesNotMatch(joined, /grade\.mjs|reference|negative|hidden/);

    const customPlatformArgs = buildDockerRunArgs({
      image: 'galaxio-eval:latest',
      workspaceDir: '/tmp/ws-123',
      pluginMountDir: null,
      harness: 'claude-code',
      command: ['claude'],
      envKeys: [],
      timeoutSeconds: 60,
      platform: 'linux/arm64',
    });
    assert.deepEqual(customPlatformArgs.slice(2, 4), ['--platform', 'linux/arm64']);

    const withToken = buildDockerRunArgs({
      image: 'galaxio-eval:latest',
      workspaceDir: '/tmp/ws-123',
      pluginMountDir: '/tmp/plugin-123',
      harness: 'agy',
      command: ['agy'],
      envKeys: [],
      timeoutSeconds: 120,
      tokenFileMount: '/tmp/oauth-token',
    });
    assert.match(
      withToken.join(' '),
      /\/tmp\/oauth-token:\/home\/nonroot\/\.gemini\/antigravity-cli\/antigravity-oauth-token:ro/,
    );
  });

  it('U6: refuses to run when required harness credentials are absent without leaking secret values', () => {
    const secret = 'sk-ant-super-secret-value-12345';
    assert.throws(
      () => validateHarnessCredentials('claude-code', {}),
      /credential|missing/i,
    );
    assert.doesNotThrow(() =>
      validateHarnessCredentials('claude-code', { ANTHROPIC_API_KEY: secret }),
    );
    assert.throws(
      () => validateHarnessCredentials('agy', {}),
      /credential|missing/i,
    );
    assert.doesNotThrow(() =>
      validateHarnessCredentials('agy', { GEMINI_API_KEY: 'AIzaTestKey' }),
    );
    assert.doesNotThrow(() =>
      validateHarnessCredentials('agy', { AGY_OAUTH_TOKEN_FILE: '/tmp/token' }),
    );

    try {
      validateHarnessCredentials('claude-code', { ANTHROPIC_API_KEY: '' });
    } catch (err) {
      assert.doesNotMatch(String(err), new RegExp(secret));
    }
  });

  it('U7: classifies timeout exit as infra_error and unavailable Docker daemon as startup error', async () => {
    const timeoutExec: ProcessRunner = async () => ({
      exitCode: 124,
      stdout: '',
      stderr: '',
      timedOut: true,
    });
    const timeoutResult = await runInDocker(
      {
        image: 'galaxio-eval:latest',
        workspaceDir: '/tmp/ws',
        pluginMountDir: null,
        harness: 'claude-code',
        command: ['claude'],
        env: { ANTHROPIC_API_KEY: 'sk-ant-test' },
        timeoutSeconds: 10,
      },
      timeoutExec,
    );
    assert.equal(timeoutResult.kind, 'infra_error');
    assert.match(timeoutResult.reason ?? '', /timeout/i);

    const noDockerExec: ProcessRunner = async (cmd) => {
      if (cmd === 'docker') {
        return { exitCode: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon', timedOut: false };
      }
      return { exitCode: 0, stdout: '', stderr: '', timedOut: false };
    };
    const dockerErr = await runInDocker(
      {
        image: 'galaxio-eval:latest',
        workspaceDir: '/tmp/ws',
        pluginMountDir: null,
        harness: 'claude-code',
        command: ['claude'],
        env: { ANTHROPIC_API_KEY: 'sk-ant-test' },
        timeoutSeconds: 10,
      },
      noDockerExec,
    );
    assert.equal(dockerErr.kind, 'infra_error');
    assert.match(dockerErr.reason ?? '', /docker/i);
  });
});
