// HTTP 装配：实训室与学籍系统之间的认定服务
import { createServer } from 'node:http'
import { createStore } from './store.mjs'
import { normalizeCurriculum, abilitiesOf, coversLegacy } from './curriculum.mjs'
import { ingestSamples, effectiveSamples, openReviews, closeReview, isSegmentUnderReview } from './evidence.mjs'
import { recordAttribution, activeAttributions } from './attributions.mjs'
import { registerSignoff, withdrawSignoff, signoffHistory, signoffValid } from './signoffs.mjs'
import { evaluateStudent } from './recognition.mjs'
import { loadRooms, roomsWithCapacity, makeupOptions, confirmBooking, cancelBooking, bookingsOf } from './booking.mjs'
import { startSession, activeSessions, sessionAdmission } from './sessions.mjs'
import { createRegistrarClient, syncRegistrar, registrarLedger } from './registrar.mjs'
import { fail, readJson, send } from './util.mjs'

export function createService({ curriculum: rawCurriculum, machineFeed = [], roomBook = {}, partnerBase, fetchImpl } = {}) {
  if (!rawCurriculum) throw new Error('缺少课程能力口径（curriculum）')
  const store = createStore()
  const curriculum = normalizeCurriculum(rawCurriculum)
  if (machineFeed.length) ingestSamples(store, curriculum, machineFeed)
  for (const signoff of roomBook.signoffs ?? []) registerSignoff(store, signoff)
  loadRooms(store, roomBook.rooms ?? [])
  const registrar = partnerBase ? createRegistrarClient(partnerBase, fetchImpl) : null

  const routes = []
  const route = (method, pattern, handler) => {
    const keys = []
    const regex = new RegExp('^' + pattern.replace(/:[^/]+/g, match => {
      keys.push(match.slice(1))
      return '([^/]+)'
    }) + '$')
    routes.push({ method, regex, keys, handler })
  }

  route('GET', '/health', () => ({ ok: true }))

  // ---- 机台证据：按工件与执行阶段找回，排课组与实际操作者分开看 ----
  route('POST', '/evidence/samples', ({ body }) => {
    const { ingested, reviews } = ingestSamples(store, curriculum, body.samples)
    return { status: 201, body: { ingested: ingested.length, samples: ingested, reviews } }
  })

  route('GET', '/evidence/segments', ({ query }) => {
    const workpiece = query.get('workpiece')
    const step = query.get('step')
    if (!workpiece || !step) fail(422, '需要 workpiece 与 step 参数')
    const audience = query.get('audience') ?? 'teacher'
    const effective = new Set(effectiveSamples(store).map(sample => sample.id))
    const samples = store.ofType('sample.ingested').map(event => event.sample)
      .filter(sample => sample.workpiece === workpiece && sample.step === step)
      .map(sample => {
        const base = {
          id: sample.id,
          station: sample.station,
          workpiece: sample.workpiece,
          step: sample.step,
          tick: sample.tick,
          group: sample.group,
          clockRev: sample.clockRev,
          correctionOf: sample.correctionOf ?? null,
          superseded: !effective.has(sample.id),
        }
        if (audience === 'scheduling') return base // 排课组不看操作者身份
        const withOperator = {
          ...base,
          operatorBadge: sample.operatorBadge,
          operator: curriculum.badges[sample.operatorBadge] ?? null,
        }
        if (audience === 'operator') {
          const me = query.get('student')
          if (!me) fail(422, '操作者视角需要 student 参数')
          return curriculum.badges[sample.operatorBadge] === me ? withOperator : null
        }
        return withOperator
      })
      .filter(Boolean)
    return { workpiece, step, underReview: isSegmentUnderReview(store, workpiece, step), samples }
  })

  // ---- 复核 ----
  route('GET', '/reviews', () => ({ reviews: openReviews(store) }))

  route('POST', '/reviews/:id/close', ({ params, body }) => {
    const review = closeReview(store, params.id, body.teacher, body.note)
    if (!review) fail(404, `复核 ${params.id} 不存在或已关闭`)
    return { closed: review.id }
  })

  // ---- 老师登记 ----
  route('POST', '/attributions', ({ body }) => {
    const attribution = recordAttribution(store, curriculum, body)
    return { status: 201, body: { attribution } }
  })

  route('GET', '/attributions', ({ query }) => {
    let list = activeAttributions(store)
    if (query.get('workpiece')) list = list.filter(item => item.workpiece === query.get('workpiece'))
    if (query.get('step')) list = list.filter(item => item.step === query.get('step'))
    return { attributions: list }
  })

  // ---- 现场确认（安全操作等） ----
  route('POST', '/signoffs', ({ body }) => {
    const signoff = registerSignoff(store, {
      student: body.student,
      ability: body.ability,
      course: body.course ?? curriculum.course,
    })
    return { status: 201, body: { signoff } }
  })

  route('POST', '/signoffs/:id/withdraw', ({ params }) => {
    const signoff = withdrawSignoff(store, params.id)
    if (!signoff) fail(404, `签认 ${params.id} 不存在`)
    return { status: 201, body: { signoff } }
  })

  route('GET', '/signoffs', ({ query }) => {
    const student = query.get('student')
    if (!student) fail(422, '需要 student 参数')
    const records = signoffHistory(store, student, query.get('ability'), query.get('course'))
    const abilities = [...new Set(records.map(record => record.ability))]
    const valid = Object.fromEntries(abilities.map(ability => [
      ability,
      signoffValid(store, student, ability, query.get('course') ?? curriculum.course),
    ]))
    return { records, valid }
  })

  // ---- 旧版学分（互认表之外一律不免） ----
  route('POST', '/legacy-credits', ({ body }) => {
    const { student, course, ability } = body
    if (!student || !course || !ability) fail(422, '需要 student、course、ability')
    const credit = { student, course, ability }
    store.append('legacy.credit', { credit })
    const covers = abilitiesOf(curriculum)
      .filter(item => coversLegacy(curriculum, course, ability, item))
    return { status: 201, body: { credit, covers } }
  })

  // ---- 认定与缺口 ----
  route('GET', '/students/:id/recognition', ({ params }) =>
    evaluateStudent(store, curriculum, params.id))

  // ---- 补练 ----
  route('GET', '/rooms', () => ({ rooms: roomsWithCapacity(store) }))

  route('GET', '/students/:id/makeup-options', ({ params }) =>
    makeupOptions(store, curriculum, params.id))

  route('POST', '/bookings', ({ body }) => {
    if (!body.student || !body.roomId) fail(422, '需要 student 与 roomId')
    const booking = confirmBooking(store, curriculum, body.student, body.roomId)
    return { status: 201, body: { booking } }
  })

  route('DELETE', '/bookings/:id', ({ params }) => {
    const booking = cancelBooking(store, params.id)
    return { cancelled: booking.id }
  })

  route('GET', '/students/:id/bookings', ({ params }) =>
    ({ bookings: bookingsOf(store, params.id) }))

  // ---- 在场训练 ----
  route('POST', '/sessions', ({ body }) => {
    const session = startSession(store, curriculum, body)
    return { status: 201, body: { session: { ...session, admission: sessionAdmission(store, curriculum, session) } } }
  })

  route('GET', '/sessions', () => ({ sessions: activeSessions(store, curriculum) }))

  // ---- 学籍同步 ----
  route('POST', '/registrar/sync', async () => {
    if (!registrar) fail(503, '未配置学籍对接地址（partnerBase）')
    return syncRegistrar(store, curriculum, registrar)
  })

  route('GET', '/registrar/ledger', ({ query }) =>
    ({ ledger: registrarLedger(store, query.get('student')) }))

  // ---- 学员总览：已有能力、具体缺口、补练安排、学籍同步状态 ----
  route('GET', '/students/:id/dashboard', ({ params }) => {
    const studentId = params.id
    const evaluation = evaluateStudent(store, curriculum, studentId)
    const rooms = roomsWithCapacity(store)
    const bookings = bookingsOf(store, studentId)
      .map(booking => ({ ...booking, room: rooms.find(room => room.id === booking.roomId) ?? null }))
    const sessions = activeSessions(store, curriculum)
      .filter(session => session.student === studentId)
    const registrarView = registrarLedger(store, studentId).map(dispatch => ({
      ability: dispatch.ability,
      state: dispatch.state,
      ref: dispatch.ref,
      receipt: dispatch.receipt,
      latest: dispatch.reports.at(-1) ?? null,
      reports: dispatch.reports,
    }))
    return {
      student: studentId,
      course: curriculum.course,
      abilities: evaluation.abilities,
      gaps: evaluation.gaps,
      bookings,
      sessions,
      registrar: registrarView,
    }
  })

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost')
      for (const item of routes) {
        if (item.method !== req.method) continue
        const match = item.regex.exec(url.pathname)
        if (!match) continue
        const params = Object.fromEntries(item.keys.map((key, index) => [key, decodeURIComponent(match[index + 1])]))
        const body = req.method === 'GET' || req.method === 'DELETE' ? {} : await readJson(req)
        const result = await item.handler({ params, query: url.searchParams, body })
        if (result && typeof result === 'object' && 'status' in result && 'body' in result) {
          return send(res, result.status, result.body)
        }
        return send(res, 200, result ?? {})
      }
      send(res, 404, { error: '未知路径' })
    } catch (error) {
      send(res, error.status ?? 500, { error: error.message })
    }
  })

  return { server, store, curriculum }
}
