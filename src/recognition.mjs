// 认定引擎：把证据映射到正在修读版本的能力动作，得出每名学员的认定状态与缺口
import { abilitiesOf, stepForAbility, coversLegacy } from './curriculum.mjs'
import { effectiveSamples, isSegmentUnderReview } from './evidence.mjs'
import { activeAttributions } from './attributions.mjs'
import { signoffValid, signoffHistory } from './signoffs.mjs'

const STATUS_TEXT = {
  recognized: '已认定',
  missing: '缺少有效证据',
  withdrawn: '现场确认已撤回',
  paused: '证据复核中，暂停认定',
  blocked: '前置能力未满足',
}

// 旧版学分只按互认表免修对应动作
function legacyOr(store, curriculum, studentId, ability, fallback) {
  const hit = store.ofType('legacy.credit').map(event => event.credit)
    .find(credit => credit.student === studentId &&
      coversLegacy(curriculum, credit.course, credit.ability, ability))
  if (hit) {
    return { state: 'ok', evidence: { via: 'legacy', originCourse: hit.course, originAbility: hit.ability } }
  }
  return fallback
}

function ownState(store, curriculum, studentId, ability, context) {
  // 小组动作：协作登记覆盖该学员，且其小组在对应工件工段留有有效采样，即按小组过关
  if (curriculum.groupAbilities.has(ability)) {
    let paused = false
    for (const attribution of context.attributions) {
      if (attribution.ability !== ability || attribution.mode !== 'collaborative') continue
      if (!attribution.students.includes(studentId)) continue
      const sample = context.samples.find(item =>
        item.workpiece === attribution.workpiece &&
        item.step === attribution.step &&
        context.groups.includes(item.group))
      if (!sample) continue
      if (isSegmentUnderReview(store, attribution.workpiece, attribution.step)) {
        paused = true
        continue
      }
      return {
        state: 'ok',
        evidence: { via: 'group', workpiece: attribution.workpiece, step: attribution.step, sampleId: sample.id, attribution: attribution.id },
      }
    }
    if (paused) return { state: 'paused' }
    return legacyOr(store, curriculum, studentId, ability, { state: 'missing' })
  }

  const step = stepForAbility(curriculum, ability)
  // 现场签认类动作（如安全操作）：看本人当期版本的有效签认
  if (!step) {
    if (signoffValid(store, studentId, ability, curriculum.course)) {
      return { state: 'ok', evidence: { via: 'signoff' } }
    }
    const had = signoffHistory(store, studentId, ability, curriculum.course).length > 0
    return legacyOr(store, curriculum, studentId, ability, { state: had ? 'withdrawn' : 'missing' })
  }

  // 个人机台动作：机台记录与老师登记必须指向同一名学员
  let paused = false
  for (const attribution of context.attributions) {
    if (attribution.ability !== ability || attribution.mode !== 'individual') continue
    if (attribution.students[0] !== studentId) continue
    const sample = context.samples.find(item =>
      item.workpiece === attribution.workpiece && item.step === attribution.step)
    if (!sample) continue
    if (isSegmentUnderReview(store, attribution.workpiece, attribution.step)) {
      paused = true
      continue
    }
    if (curriculum.badges[sample.operatorBadge] !== studentId) continue
    return {
      state: 'ok',
      evidence: { via: 'machine+attribution', workpiece: attribution.workpiece, step: attribution.step, sampleId: sample.id, attribution: attribution.id },
    }
  }
  if (paused) return { state: 'paused' }
  return legacyOr(store, curriculum, studentId, ability, { state: 'missing' })
}

export function evaluateStudent(store, curriculum, studentId) {
  const context = {
    samples: effectiveSamples(store),
    attributions: activeAttributions(store),
    groups: Object.entries(curriculum.groupMembers)
      .filter(([, members]) => members.includes(studentId))
      .map(([name]) => name),
  }
  const own = {}
  for (const ability of abilitiesOf(curriculum)) {
    own[ability] = ownState(store, curriculum, studentId, ability, context)
  }
  // 前置关系：自身证据成立且前置均已认定，才算认定
  const memo = new Map()
  const recognized = (ability, trail = new Set()) => {
    if (memo.has(ability)) return memo.get(ability)
    if (trail.has(ability)) return false
    trail.add(ability)
    const ok = own[ability]?.state === 'ok' &&
      (curriculum.prerequisites[ability] ?? []).every(prereq => recognized(prereq, trail))
    memo.set(ability, ok)
    return ok
  }
  const abilities = {}
  const gaps = []
  for (const ability of abilitiesOf(curriculum)) {
    const state = own[ability]
    const unmet = (curriculum.prerequisites[ability] ?? []).filter(prereq => !recognized(prereq))
    const status = state.state === 'ok' ? (unmet.length ? 'blocked' : 'recognized') : state.state
    const entry = { status, label: STATUS_TEXT[status] }
    if (state.evidence) entry.evidence = state.evidence
    if (unmet.length && status !== 'recognized') entry.unmetPrerequisites = unmet
    abilities[ability] = entry
    if (status !== 'recognized') {
      gaps.push({
        ability,
        status,
        reason: status === 'blocked' ? `前置能力未满足：${unmet.join('、')}` : STATUS_TEXT[status],
      })
    }
  }
  return { student: studentId, course: curriculum.course, abilities, gaps }
}
