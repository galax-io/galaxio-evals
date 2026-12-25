import { readFile } from 'node:fs/promises';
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
  const re = new RegExp(`"${artifact}"\\s*%\\s*"([^"]+)"`);
  return content ? re.exec(content)?.[1] ?? null : null;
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
    detail: 'build.sbt must pair Gatling 3.13.x with gatling-picatinny 1.12.0+',
  });

  const plugins = await read('project/plugins.sbt');
  const gatlingSbtVersion = extractSbtArtifactVersion(plugins, 'gatling-sbt');
  checks.push({
    name: 'gatling-sbt-4.10.2-plus',
    pass: semverGte(gatlingSbtVersion, '4.10.2'),
    category: 'compile_error',
    detail: 'project/plugins.sbt must declare gatling-sbt 4.10.2+',
  });

  const sim = await read('src/test/scala/simulations/SmokeSimulation.scala');
  checks.push({
    name: 'smoke-simulation-exists',
    pass: sim !== null && /extends\s+Simulation/.test(sim) && /\/health/.test(sim),
    category: 'compile_error',
    detail: 'src/test/scala/simulations/SmokeSimulation.scala must extend Simulation and call /health',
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
