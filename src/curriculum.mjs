// 课程能力口径：正在修读版本的能力动作、前置关系、工段映射与新旧版互认表

export function normalizeCurriculum(raw) {
  return {
    course: raw.course,
    groupAbilities: new Set(raw.group ?? []),
    personalAbilities: new Set(raw.personal ?? []),
    prerequisites: raw.prerequisite ?? {},
    stepToAbility: raw.steps ?? {},
    creditMap: raw.creditMap ?? [],
    badges: raw.badges ?? {},
    groupMembers: raw.groupMembers ?? {},
  }
}

export function abilitiesOf(curriculum) {
  return [...curriculum.groupAbilities, ...curriculum.personalAbilities]
}

export function abilityForStep(curriculum, step) {
  return curriculum.stepToAbility[step] ?? null
}

export function stepForAbility(curriculum, ability) {
  for (const [step, mapped] of Object.entries(curriculum.stepToAbility)) {
    if (mapped === ability) return step
  }
  return null
}

// 互认只按互认表逐条核对，名称相近不能抵消任何缺口
export function coversLegacy(curriculum, originCourse, credit, ability) {
  return curriculum.creditMap.some(
    entry => entry.origin === originCourse && entry.credit === credit && entry.canCover === ability,
  )
}
