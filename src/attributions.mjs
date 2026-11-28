// 老师登记：重申某工段确属一名学员，或指出其中协作；个人动作不得给两人重复登记
import { abilityForStep } from './curriculum.mjs'
import { effectiveSamples } from './evidence.mjs'
import { fail } from './util.mjs'

export function activeAttributions(store) {
  const replaced = new Set()
  const all = []
  for (const event of store.ofType('attribution.recorded')) {
    if (event.attribution.replaces) replaced.add(event.attribution.replaces)
    all.push(event.attribution)
  }
  return all.filter(attribution => !replaced.has(attribution.id))
}

export function recordAttribution(store, curriculum, { workpiece, step, mode, students, teacher, replaces }) {
  if (!workpiece || !step || !mode || !teacher) fail(422, '登记需要 workpiece、step、mode、teacher')
  if (!Array.isArray(students) || students.length === 0) fail(422, 'students 须为非空数组')
  const ability = abilityForStep(curriculum, step)
  if (!ability) fail(422, `工段 ${step} 未映射到任何能力动作`)
  const personal = curriculum.personalAbilities.has(ability)
  if (personal && mode !== 'individual') fail(409, `${ability} 是只认个人的动作，不能按协作登记`)
  if (!personal && mode !== 'collaborative') fail(409, `${ability} 是小组动作，应按协作登记`)
  if (personal && students.length !== 1) fail(422, '个人动作须且只须登记一名学员')

  const sample = effectiveSamples(store).find(item => item.workpiece === workpiece && item.step === step)
  if (!sample) fail(404, `工件 ${workpiece} 的 ${step} 阶段没有机台记录，不能登记`)
  if (!personal) {
    const members = curriculum.groupMembers[sample.group]
    if (members) {
      for (const student of students) {
        if (!members.includes(student)) fail(422, `${student} 不在小组 ${sample.group} 名册内`)
      }
    }
  }

  const existing = activeAttributions(store)
    .filter(item => item.workpiece === workpiece && item.step === step)
  if (personal) {
    const conflict = existing.find(item => item.students[0] !== students[0])
    if (conflict && conflict.id !== replaces) {
      fail(409, `该工段已登记给 ${conflict.students[0]}；个人动作不能给两人重复登记，` +
        `如确属更正请在 replaces 中指明原登记 ${conflict.id}`)
    }
    if (replaces && !existing.some(item => item.id === replaces)) {
      fail(404, `要替代的登记 ${replaces} 不存在`)
    }
  }

  const attribution = {
    id: 'AT' + (store.ofType('attribution.recorded').length + 1),
    workpiece,
    step,
    ability,
    mode,
    students,
    teacher,
    ...(replaces ? { replaces } : {}),
  }
  store.append('attribution.recorded', { attribution })
  return attribution
}
