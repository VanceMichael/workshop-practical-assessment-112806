// 现场确认（如安全操作）：按学员、动作、课程版本记录；撤回以新记录替代，旧记录保留
import { fail } from './util.mjs'

export function registerSignoff(store, { id, student, ability, course, state = 'valid', supersedes }) {
  if (!student || !ability || !course) fail(422, '签认需要 student、ability、course')
  const signoff = {
    id: id ?? 'SG' + (store.ofType('signoff.recorded').length + 1),
    student,
    ability,
    course,
    state,
    ...(supersedes ? { supersedes } : {}),
  }
  store.append('signoff.recorded', { signoff })
  return signoff
}

export function signoffHistory(store, student, ability, course) {
  return store.ofType('signoff.recorded').map(event => event.signoff)
    .filter(signoff =>
      (!student || signoff.student === student) &&
      (!ability || signoff.ability === ability) &&
      (!course || signoff.course === course))
}

// 有效性看签认链末端：被替代的旧记录不再生效，撤下后不再作为前置资格
export function signoffValid(store, student, ability, course) {
  const all = signoffHistory(store, student, ability, course)
  if (all.length === 0) return false
  const superseded = new Set(all.map(signoff => signoff.supersedes).filter(Boolean))
  return all.filter(signoff => !superseded.has(signoff.id))
    .some(signoff => signoff.state === 'valid')
}

export function withdrawSignoff(store, id) {
  const all = store.ofType('signoff.recorded').map(event => event.signoff)
  const target = all.find(signoff => signoff.id === id)
  if (!target) return null
  const superseded = new Set(all.map(signoff => signoff.supersedes).filter(Boolean))
  if (superseded.has(id)) fail(409, `签认 ${id} 已被后续记录替代，不能重复撤下`)
  return registerSignoff(store, {
    student: target.student,
    ability: target.ability,
    course: target.course,
    state: 'withdrawn',
    supersedes: id,
  })
}
