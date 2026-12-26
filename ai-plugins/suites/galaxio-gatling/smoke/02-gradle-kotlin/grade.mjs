import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function grade({ workspaceDir }) {
  const buildGradle = await readFile(join(workspaceDir, 'build.gradle.kts'), 'utf8').catch(() => null);
  const checks = [
    {
      name: 'gradle-plugin-present',
      pass: buildGradle !== null && /io\.gatling\.gradle/.test(buildGradle),
      category: 'compile_error',
      detail: 'build.gradle.kts must apply io.gatling.gradle',
    },
    {
      name: 'kotlin-jvm-plugin',
      pass: buildGradle !== null && /kotlin\("jvm"\)/.test(buildGradle),
      category: 'compile_error',
      detail: 'build.gradle.kts must apply kotlin("jvm")',
    },
    {
      name: 'gatling-3.13-pinned',
      pass:
        buildGradle !== null &&
        (/gatlingVersion\s*=\s*"3\.13\./.test(buildGradle) ||
          (!/gatlingVersion\s*=/.test(buildGradle) &&
            /id\("io\.gatling\.gradle"\)\s+version\s+"3\.13\./.test(buildGradle))),
      category: 'compile_error',
      detail: 'build.gradle.kts must pin gatlingVersion or io.gatling.gradle on 3.13.x',
    },
  ];
  const failed = checks.find((c) => !c.pass);
  if (failed !== undefined) {
    return { status: 'eval_fail', category: failed.category, reason: failed.detail, checks };
  }
  return { status: 'pass', reason: 'Gradle Kotlin Gatling 3.13 build valid', checks };
}
