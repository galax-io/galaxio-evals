import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { defaultListChangedFiles, DockerAgentProvider } from '../src/docker-agent-provider.js';
import type { EvalCase } from '../src/types.js';

const sampleCase: EvalCase = {
  id: '01-sbt-scala-picatinny',
  plugin: 'galaxio-gatling',
  skill: 'galaxio-gatling-pro',
  suite: 'smoke',
  kind: 'outcome',
  prompt: 'Scaffold sbt Scala Gatling project',
  expectedSkill: 'galaxio-gatling-pro',
  timeoutSeconds: 60,
  expectedNegativeCategory: 'compile_error',
};

describe('DockerAgentProvider', () => {
  it('U16: implements Promptfoo ApiProvider id() and callApi() returning output, tokenUsage, and metadata', async () => {
    const root = mkdtempSync(join(tmpdir(), 'eval-provider-'));
    try {
      const starterDir = join(root, 'starter');
      mkdirSync(starterDir, { recursive: true });
      writeFileSync(join(starterDir, 'README.md'), 'empty');

      const provider = new DockerAgentProvider({
        config: {
          harness: 'claude-code',
          variant: 'candidate',
          model: 'claude-sonnet-5-6',
          image: 'galaxio-eval:test',
          pluginSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          pluginMountDir: '/tmp/plugin-stage',
          mode: 'offline',
          env: { ANTHROPIC_API_KEY: 'sk-ant-test-key' },
        },
        deps: {
          runDocker: async () => ({
            kind: 'completed',
            exitCode: 0,
            stdout: [
              JSON.stringify({ type: 'system', subtype: 'init', cli_version: '2.1.40' }),
              JSON.stringify({
                type: 'assistant',
                message: {
                  content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'galaxio-gatling-pro' } }],
                },
              }),
              JSON.stringify({
                type: 'result',
                result: 'Completed',
                usage: { input_tokens: 100, output_tokens: 50 },
              }),
            ].join('\n'),
            stderr: '',
          }),
          loadGradeFn: () => async () => ({
            status: 'pass',
            reason: 'all checks passed',
            checks: [{ name: 'build', pass: true }],
          }),
          listChangedFiles: async () => ['build.sbt'],
          resolveStarterDir: () => starterDir,
        },
      });

      assert.equal(provider.id(), 'galaxio-docker:claude-code:candidate:claude-sonnet-5-6');
      const res = await provider.callApi(sampleCase.prompt, {
        vars: { evalCase: sampleCase },
        prompt: { raw: sampleCase.prompt, label: sampleCase.id },
      });

      assert.equal(res.output, 'Completed');
      assert.deepEqual(res.tokenUsage, { prompt: 100, completion: 50, total: 150 });
      assert.deepEqual(res.metadata?.tokenUsage, {
        promptTokens: 100,
        completionTokens: 50,
        totalTokens: 150,
      });
      assert.equal(res.metadata?.verdict?.status, 'pass');
      assert.equal(res.metadata?.harnessVersion, '2.1.40');
      assert.equal(res.metadata?.pluginSha, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('U17: propagates infra_error distinctly in metadata without collapsing into eval_fail', async () => {
    const root = mkdtempSync(join(tmpdir(), 'eval-provider-infra-'));
    try {
      const starterDir = join(root, 'starter');
      mkdirSync(starterDir, { recursive: true });

      const provider = new DockerAgentProvider({
        config: {
          harness: 'agy',
          variant: 'candidate',
          model: 'gemini-4-neon',
          image: 'galaxio-eval:test',
          pluginSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
          pluginMountDir: '/tmp/plugin-agy',
          mode: 'live',
          env: { GEMINI_API_KEY: 'AIzaTest' },
        },
        deps: {
          runDocker: async () => ({
            kind: 'infra_error',
            reason: 'Docker trial timeout after 60s',
            stdout: '',
            stderr: '',
          }),
          loadGradeFn: () => async () => {
            throw new Error('gradeFn must not run on infra_error');
          },
          listChangedFiles: async () => [],
          resolveStarterDir: () => starterDir,
        },
      });

      const res = await provider.callApi(sampleCase.prompt, {
        vars: { evalCase: sampleCase },
        prompt: { raw: sampleCase.prompt, label: sampleCase.id },
      });

      assert.equal(res.metadata?.verdict?.status, 'infra_error');
      assert.equal(res.metadata?.verdict?.category, 'infra_error');
      assert.match(res.metadata?.verdict?.reason ?? '', /timeout/i);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('resolves starter/ and grade.mjs from context.vars.caseDir and falls back to process.env', async () => {
    const root = mkdtempSync(join(tmpdir(), 'eval-provider-casedir-'));
    const prevKey = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = 'sk-ant-env-fallback-token';
    try {
      const customCaseDir = join(root, 'holdout', 'custom-case');
      const starterDir = join(customCaseDir, 'starter');
      mkdirSync(starterDir, { recursive: true });
      writeFileSync(join(starterDir, 'keep.txt'), 'ok');
      writeFileSync(
        join(customCaseDir, 'grade.mjs'),
        `import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
export async function grade({ workspaceDir }) {
  const txt = await readFile(join(workspaceDir, 'keep.txt'), 'utf8');
  return { status: txt === 'ok' ? 'pass' : 'eval_fail', reason: txt, checks: [] };
}
`,
      );

      let capturedKey: string | undefined;
      const provider = new DockerAgentProvider({
        config: {
          harness: 'claude-code',
          variant: 'candidate',
          model: 'claude-sonnet-5-6',
          image: 'galaxio-eval:test',
          pluginSha: 'c'.repeat(40),
          pluginMountDir: '/tmp/plugin',
          mode: 'live',
        },
        deps: {
          runDocker: async (req) => {
            capturedKey = req.env.ANTHROPIC_API_KEY;
            return {
              kind: 'completed',
              exitCode: 0,
              stdout: JSON.stringify({ type: 'result', result: 'done' }),
              stderr: '',
            };
          },
        },
      });

      const res = await provider.callApi(sampleCase.prompt, {
        vars: { evalCase: sampleCase, caseDir: customCaseDir },
        prompt: { raw: sampleCase.prompt, label: sampleCase.id },
      });
      assert.equal(capturedKey, 'sk-ant-env-fallback-token');
      assert.equal(res.metadata?.verdict?.status, 'pass');
    } finally {
      if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prevKey;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('defaultListChangedFiles detects added and modified files while ignoring build dirs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'eval-diff-'));
    try {
      const starter = join(root, 'starter');
      const ws = join(root, 'ws');
      mkdirSync(starter, { recursive: true });
      mkdirSync(join(ws, 'target'), { recursive: true });
      mkdirSync(join(ws, 'project', 'target'), { recursive: true });
      writeFileSync(join(starter, 'build.sbt'), 'old');
      writeFileSync(join(ws, 'build.sbt'), 'new');
      writeFileSync(join(ws, 'Added.scala'), 'object Added');
      writeFileSync(join(ws, 'target', 'out.class'), 'ignored');
      writeFileSync(join(ws, 'project', 'target', 'cache'), 'ignored');
      writeFileSync(join(ws, '.eval-transcript.log'), 'ignored');

      const changed = await defaultListChangedFiles(starter, ws);
      assert.deepEqual(changed, ['Added.scala', 'build.sbt']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
