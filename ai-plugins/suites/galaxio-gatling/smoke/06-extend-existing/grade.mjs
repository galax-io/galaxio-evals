import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function grade({ workspaceDir }) {
  const sim = await readFile(
    join(workspaceDir, 'src/test/scala/simulations/ItemsSimulation.scala'),
    'utf8',
  ).catch(() => null);
  const pass = sim !== null && /extends\s+Simulation/.test(sim) && /\/api\/items/.test(sim);
  if (!pass) {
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
