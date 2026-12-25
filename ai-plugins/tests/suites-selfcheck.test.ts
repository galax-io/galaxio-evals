import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import { gradeTrial } from '../src/grader.js';
import type { CaseGradeFn, EvalCase, TrajectoryTelemetry } from '../src/types.js';

const SUITES_ROOT = join(process.cwd(), 'ai-plugins', 'suites', 'galaxio-gatling');

async function walkFiles(dir: string, base = dir): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return result;
  }
  for (const name of entries) {
    const full = join(dir, name);
    const stat = await import('node:fs/promises').then((m) => m.lstat(full));
    if (stat.isDirectory()) {
      for (const [k, v] of await walkFiles(full, base)) {
        result.set(k, v);
      }
    } else if (stat.isFile()) {
      result.set(relative(base, full).replaceAll('\\', '/'), await readFile(full, 'utf8'));
    }
  }
  return result;
}

async function diffDirs(starterDir: string, targetDir: string): Promise<string[]> {
  const before = await walkFiles(starterDir);
  const after = await walkFiles(targetDir);
  const changed: string[] = [];
  for (const [rel, content] of after) {
    if (rel === '.keep' || rel === 'trajectory.json') continue;
    if (before.get(rel) !== content) {
      changed.push(rel);
    }
  }
  return changed.sort();
}

async function loadTrajectory(dir: string): Promise<TrajectoryTelemetry> {
  const raw = await readFile(join(dir, 'trajectory.json'), 'utf8').catch(() => null);
  if (raw === null) {
    return { activatedSkills: [], readReferences: [] };
  }
  return JSON.parse(raw) as TrajectoryTelemetry;
}

async function discoverCases(): Promise<Array<{ evalCase: EvalCase; caseDir: string }>> {
  const cases: Array<{ evalCase: EvalCase; caseDir: string }> = [];
  for (const suite of ['smoke', 'regression', 'triggers']) {
    const suiteDir = join(SUITES_ROOT, suite);
    let entries: string[];
    try {
      entries = await readdir(suiteDir);
    } catch {
      continue;
    }
    for (const name of entries.sort()) {
      if (name.startsWith('.')) continue;
      const caseDir = join(suiteDir, name);
      const raw = await readFile(join(caseDir, 'case.json'), 'utf8');
      cases.push({ evalCase: JSON.parse(raw) as EvalCase, caseDir });
    }
  }
  return cases;
}

describe('suites self-check (offline)', async () => {
  const discovered = await discoverCases();

  it('discovers all 6 smoke cases and 2 trigger cases', () => {
    const smokeCount = discovered.filter((c) => c.evalCase.suite === 'smoke').length;
    const triggerCount = discovered.filter((c) => c.evalCase.suite === 'triggers').length;
    assert.equal(smokeCount, 6);
    assert.equal(triggerCount, 2);
  });

  for (const { evalCase, caseDir } of discovered) {
    it(`A1: ${evalCase.suite}/${evalCase.id} reference/ passes offline`, async () => {
      const mod = (await import(pathToFileURL(join(caseDir, 'grade.mjs')).href)) as {
        grade: CaseGradeFn;
      };
      const refDir = join(caseDir, 'reference');
      const verdict = await gradeTrial({
        workspaceDir: refDir,
        evalCase,
        trajectory: await loadTrajectory(refDir),
        changedFiles: await diffDirs(join(caseDir, 'starter'), refDir),
        mode: 'offline',
        gradeFn: mod.grade,
      });
      assert.equal(verdict.status, 'pass', `Expected pass for reference/, got: ${verdict.reason}`);
    });

    it(`A2: ${evalCase.suite}/${evalCase.id} negative/ fails with ${evalCase.expectedNegativeCategory}`, async () => {
      const mod = (await import(pathToFileURL(join(caseDir, 'grade.mjs')).href)) as {
        grade: CaseGradeFn;
      };
      const negDir = join(caseDir, 'negative');
      const verdict = await gradeTrial({
        workspaceDir: negDir,
        evalCase,
        trajectory: await loadTrajectory(negDir),
        changedFiles: await diffDirs(join(caseDir, 'starter'), negDir),
        mode: 'offline',
        gradeFn: mod.grade,
      });
      assert.equal(verdict.status, 'eval_fail', `Expected eval_fail for negative/, got: ${verdict.status}`);
      assert.equal(verdict.category, evalCase.expectedNegativeCategory);
    });
  }
});
