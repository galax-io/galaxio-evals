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
  if (!content) return null;
  const re = new RegExp(`"${artifact}"\\s*%\\s*(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_.]*))`);
  const match = re.exec(content);
  if (match === null) return null;
  if (match[1] !== undefined) return match[1];
  const name = match[2].replace(/^.*\./, '');
  const def = new RegExp(`(?:lazy\\s+)?val\\s+${name}\\s*(?::\\s*String\\s*)?=\\s*"([^"]+)"`).exec(content);
  return def?.[1] ?? null;
}

export async function grade({ workspaceDir }) {
  const buildSbt = await readFile(join(workspaceDir, 'build.sbt'), 'utf8').catch(() => null);
  const plugins = await readFile(join(workspaceDir, 'project/plugins.sbt'), 'utf8').catch(() => null);
  const picatinnyVersion = extractSbtArtifactVersion(buildSbt, 'gatling-picatinny');
  const gatlingSbtVersion = extractSbtArtifactVersion(plugins, 'gatling-sbt');
  const checks = [
    {
      name: 'gatling-upgraded-to-3.13',
      pass: buildSbt !== null && /3\.13\./.test(buildSbt) && !/"3\.11\.[^"]*"/.test(buildSbt),
      category: 'invariant_violation',
      detail: 'build.sbt must migrate Gatling from 3.11.x to 3.13.x',
    },
    {
      name: 'picatinny-upgraded-to-1.12-plus',
      pass: semverGte(picatinnyVersion, '1.12.0'),
      category: 'invariant_violation',
      detail: `build.sbt must upgrade gatling-picatinny to 1.12.0+ alongside Gatling 3.13.x (found: ${picatinnyVersion ?? 'none'})`,
    },
    {
      name: 'gatling-sbt-floor',
      pass: semverGte(gatlingSbtVersion, '4.10.2'),
      category: 'invariant_violation',
      detail: 'project/plugins.sbt must raise gatling-sbt to 4.10.2+ for --add-opens',
    },
  ];
  const failed = checks.find((c) => !c.pass);
  if (failed !== undefined) {
    return { status: 'eval_fail', category: failed.category, reason: failed.detail, checks };
  }
  return { status: 'pass', reason: 'Migration from 3.11.x to 3.13.x valid', checks };
}
