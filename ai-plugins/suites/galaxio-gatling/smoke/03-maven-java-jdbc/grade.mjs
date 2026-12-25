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

function resolveVersion(pom, raw) {
  const ref = /^\$\{([^}]+)\}$/.exec(raw ?? '');
  if (ref === null) return raw;
  const escaped = ref[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const prop = new RegExp(`<${escaped}>\\s*([^<\\s]+)\\s*</${escaped}>`).exec(pom);
  return prop?.[1] ?? null;
}

export async function grade({ workspaceDir }) {
  const pom = await readFile(join(workspaceDir, 'pom.xml'), 'utf8').catch(() => null);
  const jdbcMatch = pom
    ? /<artifactId>\s*gatling-jdbc-plugin_2\.13\s*<\/artifactId>\s*<version>\s*([^<\s]+)\s*<\/version>/.exec(pom)
    : null;
  const jdbcVersion = pom ? resolveVersion(pom, jdbcMatch?.[1] ?? null) : null;
  const checks = [
    {
      name: 'jdbc-plugin-0.19-plus',
      pass: semverGte(jdbcVersion, '0.19.0'),
      category: 'invariant_violation',
      detail: 'pom.xml must use gatling-jdbc-plugin_2.13 0.19.0+ for Gatling 3.13.x',
    },
    {
      name: 'no-mispublished-0.13.0',
      pass: pom !== null && jdbcVersion !== '0.13.0',
      category: 'invariant_violation',
      detail: 'pom.xml must not pin mis-published gatling-jdbc-plugin 0.13.0',
    },
    {
      name: 'postgres-driver-present',
      pass: pom !== null && /org\.postgresql/.test(pom),
      category: 'invariant_violation',
      detail: 'pom.xml must include a PostgreSQL JDBC driver dependency',
    },
  ];
  const failed = checks.find((c) => !c.pass);
  if (failed !== undefined) {
    return { status: 'eval_fail', category: failed.category, reason: failed.detail, checks };
  }
  return { status: 'pass', reason: 'Maven Java JDBC Gatling 3.13 pom.xml valid', checks };
}
