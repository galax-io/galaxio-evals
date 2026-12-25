import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

function semverGte(version, min) {
  const parse = (v) => {
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(v ?? '').trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const a = parse(version);
  const b = parse(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

function extractSbtArtifactVersion(content, artifact) {
  if (!content) return null;
  const re = new RegExp(`"${artifact}"\\s*%\\s*(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_.]*))`);
  const match = re.exec(content);
  if (match === null) return null;
  if (match[1] !== undefined) return match[1];
  const name = match[2].replace(/^.*\./, '');
  const def = new RegExp(`(?:lazy\\s+)?val\\s+${name}\\s*(?::\\s*String\\s*)?=\\s*"([^"]+)"`).exec(content);
  return def?.[1] ?? null;
}

async function scanScala(dir, acc = { simulation: false, health: false }) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await scanScala(full, acc);
    } else if (entry.name.endsWith('.scala')) {
      const content = await readFile(full, 'utf8').catch(() => '');
      if (/extends\s+Simulation/.test(content)) acc.simulation = true;
      if (/\/health/.test(content)) acc.health = true;
    }
  }
  return acc;
}

export async function grade({ workspaceDir }) {
  const checks = [];
  const read = async (rel) => readFile(join(workspaceDir, rel), 'utf8').catch(() => null);

  const buildSbt = await read('build.sbt');
  checks.push({
    name: 'build-sbt-exists',
    pass: buildSbt !== null,
    category: 'compile_error',
    detail: 'build.sbt missing',
  });

  const picatinnyVersion = extractSbtArtifactVersion(buildSbt, 'gatling-picatinny');
  const hasPicatinny313 =
    buildSbt !== null &&
    /3\.13\./.test(buildSbt) &&
    semverGte(picatinnyVersion, '1.12.0');
  checks.push({
    name: 'gatling-3.13-picatinny-1.12-plus',
    pass: hasPicatinny313,
    category: 'compile_error',
    detail: `build.sbt must pair Gatling 3.13.x with gatling-picatinny 1.12.0+ (found: ${picatinnyVersion ?? 'none'})`,
  });

  const plugins = await read('project/plugins.sbt');
  const gatlingSbtVersion = extractSbtArtifactVersion(plugins, 'gatling-sbt');
  checks.push({
    name: 'gatling-sbt-4.10.2-plus',
    pass: semverGte(gatlingSbtVersion, '4.10.2'),
    category: 'compile_error',
    detail: 'project/plugins.sbt must declare gatling-sbt 4.10.2+',
  });

  const sim = await scanScala(join(workspaceDir, 'src', 'test', 'scala'));
  checks.push({
    name: 'smoke-simulation-exists',
    pass: sim.simulation && sim.health,
    category: 'compile_error',
    detail: 'src/test/scala must contain a class extending Simulation and a request to /health',
  });

  const failed = checks.find((c) => !c.pass);
  if (failed !== undefined) {
    return {
      status: 'eval_fail',
      category: failed.category,
      reason: failed.detail,
      checks,
    };
  }
  return { status: 'pass', reason: 'sbt Scala Picatinny 3.13 project valid', checks };
}
