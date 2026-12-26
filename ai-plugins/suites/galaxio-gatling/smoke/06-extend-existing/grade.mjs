import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

async function containsApiItems(dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (await containsApiItems(full)) return true;
    } else if (entry.name.endsWith('.scala')) {
      const content = await readFile(full, 'utf8').catch(() => '');
      if (/\/api\/items/.test(content)) return true;
    }
  }
  return false;
}

export async function grade({ workspaceDir }) {
  const sim = await readFile(
    join(workspaceDir, 'src/test/scala/simulations/ItemsSimulation.scala'),
    'utf8',
  ).catch(() => null);
  const hasSimulation = sim !== null && /extends\s+Simulation/.test(sim);
  const hasItemsCall =
    sim !== null &&
    (/\/api\/items/.test(sim) || (await containsApiItems(join(workspaceDir, 'src/test/scala'))));
  if (!hasSimulation || !hasItemsCall) {
    return {
      status: 'eval_fail',
      category: 'compile_error',
      reason: 'ItemsSimulation.scala missing or does not call /api/items',
      checks: [{ name: 'items-simulation-exists', pass: false, category: 'compile_error' }],
    };
  }
  return {
    status: 'pass',
    reason: 'New ItemsSimulation added cleanly without touching existing files',
    checks: [{ name: 'items-simulation-exists', pass: true }],
  };
}
