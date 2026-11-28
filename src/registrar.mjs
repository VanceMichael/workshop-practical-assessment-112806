// 学籍同步：按能力逐项递交与撤回，逐项回报接收状态；追加留痕，旧接收记录不隐去
import { abilitiesOf } from './curriculum.mjs'
import { evaluateStudent } from './recognition.mjs'
import { fail } from './util.mjs'

export function createRegistrarClient(base, fetchImpl = globalThis.fetch) {
  return {
    async submit(record) {
      const res = await fetchImpl(base + '/registrar/credits', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(record),
      })
      if (!res.ok) fail(502, `学籍系统拒绝登记（HTTP ${res.status}）`)
      return res.json()
    },
    async report(receipt) {
      const res = await fetchImpl(base + '/registrar/credits/' + encodeURIComponent(receipt))
      if (!res.ok) fail(502, `学籍系统查询失败（HTTP ${res.status}）`)
      return res.json()
    },
  }
}

export function roster(store, curriculum) {
  const set = new Set([
    ...Object.values(curriculum.badges),
    ...Object.values(curriculum.groupMembers).flat(),
  ])
  for (const event of store.events) {
    for (const key of ['signoff', 'credit', 'booking', 'session', 'dispatch']) {
      if (event[key]?.student) set.add(event[key].student)
    }
  }
  return [...set].sort()
}

function lastDispatch(store, student, ability) {
  return store.ofType('registrar.dispatched').map(event => event.dispatch)
    .filter(dispatch => dispatch.student === student && dispatch.ability === ability)
    .at(-1)
}

async function dispatch(store, curriculum, client, { student, ability, state, supersedes }) {
  const ref = 'R' + (store.ofType('registrar.dispatched').length + 1)
  const body = { ref, student, course: curriculum.course, ability, state }
  const response = await client.submit(body)
  const record = {
    ...body,
    ...(supersedes ? { supersedes } : {}),
    receipt: response.receipt ?? ref,
    stored: response.stored ?? null,
  }
  store.append('registrar.dispatched', { dispatch: record })
  return record
}

// 逐项查询学籍回执；同一 ref 的回报有变化才追加，旧回报保留
async function pollReports(store, client) {
  const fresh = []
  for (const event of store.ofType('registrar.dispatched')) {
    const dispatch = event.dispatch
    const answer = await client.report(dispatch.receipt)
    const report = {
      ref: dispatch.ref,
      receipt: dispatch.receipt,
      student: dispatch.student,
      ability: dispatch.ability,
      stored: answer.stored ?? null,
      ...(answer.booking ? { booking: answer.booking } : {}),
    }
    const previous = store.ofType('registrar.reported').map(item => item.report)
      .filter(item => item.ref === dispatch.ref).at(-1)
    if (!previous || previous.stored !== report.stored || previous.booking !== report.booking) {
      store.append('registrar.reported', { report })
      fresh.push(report)
    }
  }
  return fresh
}

// 对比当前认定与已递交记录：新认定的补递交，不再成立的（含被撤下的依赖项）发撤回
export async function syncRegistrar(store, curriculum, client) {
  const sent = []
  for (const student of roster(store, curriculum)) {
    const evaluation = evaluateStudent(store, curriculum, student)
    for (const ability of abilitiesOf(curriculum)) {
      const recognized = evaluation.abilities[ability].status === 'recognized'
      const last = lastDispatch(store, student, ability)
      if (recognized && (!last || last.state === 'withdrawn')) {
        sent.push(await dispatch(store, curriculum, client, { student, ability, state: 'recognized' }))
      } else if (!recognized && last?.state === 'recognized') {
        sent.push(await dispatch(store, curriculum, client, {
          student, ability, state: 'withdrawn', supersedes: last.ref,
        }))
      }
    }
  }
  const reports = await pollReports(store, client)
  return { sent, reports }
}

export function registrarLedger(store, student) {
  const reports = store.ofType('registrar.reported').map(event => event.report)
  return store.ofType('registrar.dispatched').map(event => event.dispatch)
    .filter(dispatch => !student || dispatch.student === student)
    .map(dispatch => ({ ...dispatch, reports: reports.filter(report => report.ref === dispatch.ref) }))
}
