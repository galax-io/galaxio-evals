import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildAgyCommand, parseAgyStream } from '../src/harness-agy.js';

describe('harness-agy', () => {
  it('U14: parses agy JSON stream into normalized tokenUsage and TrajectoryTelemetry', () => {
    const stream = [
      JSON.stringify({ event: 'init', version: '1.5.20' }),
      JSON.stringify({
        event: 'step_update',
        step_type: 'tool_call',
        tool_name: 'read_file',
        tool_info: {
          name: 'read_file',
          parameters: { Path: '/workspace/.agents/skills/galaxio-gatling-pro/SKILL.md' },
        },
      }),
      JSON.stringify({
        event: 'step_update',
        step_type: 'tool_call',
        tool_name: 'read_file',
        tool_info: {
          name: 'read_file',
          parameters: { Path: '/workspace/.agents/skills/galaxio-gatling-pro/references/protocol-kafka.md' },
        },
      }),
      JSON.stringify({
        event: 'result',
        status: 'success',
        response: 'Done creating simulation.',
        usage: { input_tokens: 900, output_tokens: 210, total_tokens: 1110 },
      }),
    ].join('\n');

    const parsed = parseAgyStream(stream);
    assert.equal(parsed.harnessVersion, '1.5.20');
    assert.equal(parsed.responseText, 'Done creating simulation.');
    assert.deepEqual(parsed.tokenUsage, {
      promptTokens: 900,
      completionTokens: 210,
      totalTokens: 1110,
    });
    assert.deepEqual(parsed.trajectory.activatedSkills, ['galaxio-gatling-pro']);
    assert.ok(parsed.trajectory.readReferences.some((p) => p.endsWith('references/protocol-kafka.md')));
    assert.equal(parsed.infraError, undefined);
  });

  it('U15: classifies 429, quota exhaustion, and denied auth errors as infra_error', () => {
    const quota = parseAgyStream(
      JSON.stringify({ event: 'result', status: 'error', error: 'Quota exceeded (429)' }),
    );
    assert.match(quota.infraError ?? '', /429|quota/i);

    const auth = parseAgyStream(
      JSON.stringify({
        event: 'result',
        status: 'error',
        error: 'OAuth token rejected',
        denied_actions: [{ action: 'authenticate', display_name: 'Google login' }],
      }),
    );
    assert.match(auth.infraError ?? '', /oauth|auth|denied/i);
  });

  it('parses nested agy stream events and classifies unauthenticated errors as infra_error', () => {
    const stream = [
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_type: 'tool',
          state: 'DONE',
          tool_info: {
            name: 'read_file',
            parameters: { path: '/home/nonroot/.agents/skills/galaxio-gatling-pro/SKILL.md' },
          },
        },
      }),
      JSON.stringify({
        event: 'result',
        result: {
          status: 'SUCCESS',
          response: 'Created simulation.',
          usage: { input_tokens: 500, output_tokens: 120 },
        },
      }),
    ].join('\n');

    const parsed = parseAgyStream(stream);
    assert.equal(parsed.responseText, 'Created simulation.');
    assert.deepEqual(parsed.tokenUsage, {
      promptTokens: 500,
      completionTokens: 120,
      totalTokens: 620,
    });
    assert.deepEqual(parsed.trajectory.activatedSkills, ['galaxio-gatling-pro']);
    assert.equal(parsed.infraError, undefined);

    const authErr = parseAgyStream(
      JSON.stringify({
        event: 'result',
        result: {
          status: 'ERROR',
          error: 'not authenticated: please sign in with agy',
        },
      }),
    );
    assert.match(authErr.infraError ?? '', /not authenticated/i);
  });

  it('builds agy CLI argv with headless flags, model, and JSON output mode', () => {
    const cmd = buildAgyCommand({
      prompt: 'Add Kafka simulation',
      model: 'gemini-4-neon',
    });
    assert.equal(cmd[0], 'agy');
    assert.ok(cmd.includes('--no-server'));
    assert.ok(cmd.includes('--mode'));
    assert.ok(cmd.includes('accept-edits'));
    assert.ok(cmd.includes('--dangerously-skip-permissions'));
    assert.ok(cmd.includes('--model'));
    assert.ok(cmd.includes('gemini-4-neon'));
  });
});
