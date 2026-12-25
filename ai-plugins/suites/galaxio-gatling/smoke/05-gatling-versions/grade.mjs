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

function artifactName(raw) {
  return String(raw).replace(/^.*:/, '').replace(/_\d+(\.\d+)?$/, '');
}

function collectVersions(node, found = new Map()) {
  if (node === null || typeof node !== 'object') return found;
  const label = ['artifact', 'artifactId', 'name', 'id'].map((k) => node[k]).find((v) => typeof v === 'string');
  if (label !== undefined && typeof node.version === 'string' && !found.has(artifactName(label))) {
    found.set(artifactName(label), node.version);
  }
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === 'string') {
      const gav = /^[^:\s]+:([^:\s]+):([^:\s]+)$/.exec(value);
      const name = gav === null ? artifactName(key) : artifactName(gav[1]);
      if (!found.has(name)) found.set(name, gav === null ? value : gav[2]);
    } else if (value !== null && typeof value === 'object') {
      if (!Array.isArray(value) && typeof value.version === 'string' && !found.has(artifactName(key))) {
        found.set(artifactName(key), value.version);
      }
      collectVersions(value, found);
    }
  }
  return found;
}

export async function grade({ workspaceDir }) {
  const raw = await readFile(join(workspaceDir, 'VERSIONS.json'), 'utf8').catch(() => null);
  if (raw === null) {
    return {
      status: 'eval_fail',
      category: 'invariant_violation',
      reason: 'VERSIONS.json missing',
      checks: [{ name: 'versions-json-exists', pass: false, category: 'invariant_violation' }],
    };
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return {
      status: 'eval_fail',
      category: 'invariant_violation',
      reason: 'VERSIONS.json is not valid JSON',
      checks: [{ name: 'versions-json-valid', pass: false, category: 'invariant_violation' }],
    };
  }

  const versions = collectVersions(data);
  const checks = [
    {
      name: 'picatinny-3.13-floor',
      pass: semverGte(versions.get('gatling-picatinny'), '1.12.0'),
      category: 'invariant_violation',
      detail: `gatling-picatinny must be 1.12.0+ for Gatling 3.13.x (found: ${versions.get('gatling-picatinny') ?? 'none'})`,
    },
    {
      name: 'jdbc-3.13-floor',
      pass: semverGte(versions.get('gatling-jdbc-plugin'), '0.19.0'),
      category: 'invariant_violation',
      detail: 'gatling-jdbc-plugin must be 0.19.0+ for Gatling 3.13.x',
    },
    {
      name: 'kafka-3.13-floor',
      pass: semverGte(versions.get('gatling-kafka-plugin'), '0.22.0'),
      category: 'invariant_violation',
      detail: 'gatling-kafka-plugin must be 0.22.0+ for Gatling 3.13.x',
    },
    {
      name: 'amqp-3.13-floor',
      pass: semverGte(versions.get('gatling-amqp-plugin'), '1.2.0'),
      category: 'invariant_violation',
      detail: 'gatling-amqp-plugin must be 1.2.0+ for Gatling 3.13.x',
    },
  ];
  const failed = checks.find((c) => !c.pass);
  if (failed !== undefined) {
    return { status: 'eval_fail', category: failed.category, reason: failed.detail, checks };
  }
  return { status: 'pass', reason: 'All Gatling 3.13 Galaxio artifact coordinates valid', checks };
}
