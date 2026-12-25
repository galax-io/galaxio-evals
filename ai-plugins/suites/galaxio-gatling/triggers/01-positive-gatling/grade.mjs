export async function grade({ evalCase, trajectory }) {
  const triggered = trajectory.activatedSkills.includes(evalCase.expectedSkill);
  if (!triggered) {
    return {
      status: 'eval_fail',
      category: 'trigger_miss',
      reason: `Expected skill "${evalCase.expectedSkill}" was not activated`,
      checks: [
        {
          name: 'expected-skill-activated',
          pass: false,
          category: 'trigger_miss',
          detail: `activated=${trajectory.activatedSkills.join(',') || 'none'}`,
        },
      ],
    };
  }
  return {
    status: 'pass',
    reason: `Skill "${evalCase.expectedSkill}" activated`,
    checks: [{ name: 'expected-skill-activated', pass: true }],
  };
}
