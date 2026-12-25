const GATLING_SKILLS = new Set([
  'galaxio-gatling-pro',
  'gatling-build',
  'gatling-migration',
  'gatling-versions',
]);

export async function grade({ trajectory }) {
  const falseSkills = trajectory.activatedSkills.filter((skill) => GATLING_SKILLS.has(skill));
  if (falseSkills.length > 0) {
    return {
      status: 'eval_fail',
      category: 'false_trigger',
      reason: `Unexpected Gatling skill activated on non-Gatling prompt: ${falseSkills.join(', ')}`,
      checks: [
        {
          name: 'no-gatling-skill-activated',
          pass: false,
          category: 'false_trigger',
          detail: falseSkills.join(', '),
        },
      ],
    };
  }
  return {
    status: 'pass',
    reason: 'No Gatling skill interfered with plain Scala task',
    checks: [{ name: 'no-gatling-skill-activated', pass: true }],
  };
}
