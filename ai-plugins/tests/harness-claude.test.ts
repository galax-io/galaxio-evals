import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildClaudeCommand, parseClaudeStream } from '../src/harness-claude.js';

describe('harness-claude', () => {
  it('U12: parses claude-code JSON stream into tokenUsage, trajectory, and harnessVersion', () => {
    const stream = [
      JSON.stringify({ type: 'system', subtype: 'init', cli_version: '2.1.40' }),
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', name: 'Skill', input: { skill: 'galaxio-gatling:galaxio-gatling-pro' } },
            { type: 'tool_use', name: 'Read', input: { file_path: '/plugin/skills/galaxio-gatling-pro/references/lang-scala.md' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        result: 'Created Scala sbt simulation.',
        usage: { input_tokens: 1200, output_tokens: 340 },
      }),
    ].join('\n');

    const parsed = parseClaudeStream(stream);
    assert.equal(parsed.harnessVersion, '2.1.40');
    assert.equal(parsed.responseText, 'Created Scala sbt simulation.');
    assert.deepEqual(parsed.tokenUsage, {
      promptTokens: 1200,
      completionTokens: 340,
      totalTokens: 1540,
    });
    assert.deepEqual(parsed.trajectory.activatedSkills, ['galaxio-gatling-pro']);
    assert.ok(parsed.trajectory.readReferences.some((p) => p.endsWith('references/lang-scala.md')));
    assert.equal(parsed.infraError, undefined);
  });

  it('U13: classifies 429 rate-limit and auth failures as infra_error', () => {
    const rateLimited = parseClaudeStream(
      JSON.stringify({ type: 'result', is_error: true, result: 'API Error: 429 Too Many Requests' }),
    );
    assert.match(rateLimited.infraError ?? '', /429|rate limit/i);

    const authFailed = parseClaudeStream(
      'Error: invalid_api_key - authentication failed',
      'HTTP 401 unauthorized',
    );
    assert.match(authFailed.infraError ?? '', /auth|401/i);
  });

  it('builds claude-code CLI argv with plugin directory when mounted', () => {
    const cmd = buildClaudeCommand({
      prompt: 'Create a Gatling simulation',
      model: 'claude-sonnet-5-6',
      pluginMountDir: '/plugin',
    });
    assert.equal(cmd[0], 'claude');
    assert.ok(cmd.includes('--plugin-dir'));
    assert.ok(cmd.includes('/plugin'));
    assert.ok(cmd.includes('--model'));
    assert.ok(cmd.includes('claude-sonnet-5-6'));
  });

  it('counts cache_creation_input_tokens in promptTokens and separates cache_read_input_tokens into cachedTokens', () => {
    const stream = JSON.stringify({
      type: 'result',
      subtype: 'success',
      result: 'Done.',
      usage: {
        input_tokens: 18,
        cache_creation_input_tokens: 42000,
        cache_read_input_tokens: 195000,
        output_tokens: 5100,
      },
    });

    const parsed = parseClaudeStream(stream);
    assert.deepEqual(parsed.tokenUsage, {
      promptTokens: 42018,
      completionTokens: 5100,
      totalTokens: 47118,
      cachedTokens: 195000,
    });
  });
});
