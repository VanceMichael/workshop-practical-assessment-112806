// 在场训练：复核或签认变动时，仍满足机台安全前置的学员可继续，否则交指导员处理
import { evaluateStudent } from './recognition.mjs'
import { fail } from './util.mjs'

export function startSession(store, curriculum, { student, ability }) {
  if (!student || !ability) fail(422, '需要 student 与 ability')
  const session = {
    id: 'SS' + (store.ofType('session.started').length + 1),
    student,
    ability,
    course: curriculum.course,
  }
  store.append('session.started', { session })
  return session
}

export function sessionAdmission(store, curriculum, session) {
  const evaluation = evaluateStudent(store, curriculum, session.student)
  const unmet = (curriculum.prerequisites[session.ability] ?? [])
    .filter(prereq => evaluation.abilities[prereq]?.status !== 'recognized')
  return unmet.length === 0
    ? { status: 'continue' }
    : { status: 'escalate', to: 'instructor', unmet }
}

export function activeSessions(store, curriculum) {
  return store.ofType('session.started').map(event => event.session)
    .map(session => ({ ...session, admission: sessionAdmission(store, curriculum, session) }))
}
