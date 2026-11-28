import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { createPartner, loadPartnerContract } from '../sim/partner.mjs'
import { createService } from '../src/service.mjs'

const load = path => readFile(new URL(path, import.meta.url), 'utf8').then(JSON.parse)
const FEED = await load('../fixtures/machine_feed.json')

async function setup(t, { machineFeed = [], partner = false } = {}) {
  const curriculum = await load('../fixtures/curriculum.json')
  const roomBook = await load('../fixtures/room-book.json')
  let partnerBase
  if (partner) {
    const sim = createPartner(await loadPartnerContract())
    sim.listen(0, '127.0.0.1')
    await once(sim, 'listening')
    t.after(() => new Promise(resolve => sim.close(resolve)))
    partnerBase = 'http://127.0.0.1:' + sim.address().port
  }
  const { server } = createService({ curriculum, machineFeed, roomBook, partnerBase })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = 'http://127.0.0.1:' + server.address().port
  const api = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { status: res.status, body: await res.json() }
  }
  return { api }
}

test('机台采样按工件与阶段找回，排课组与操作者视图分离，时钟更正触发复核', async t => {
  const { api } = await setup(t, { machineFeed: FEED })

  const teacher = await api('GET', '/evidence/segments?workpiece=WP3&step=measure&audience=teacher')
  assert.equal(teacher.status, 200)
  assert.equal(teacher.body.underReview, true)
  assert.equal(teacher.body.samples.length, 2)
  const [original, correction] = teacher.body.samples
  assert.equal(original.operatorBadge, 'BB')
  assert.equal(original.superseded, true)
  assert.equal(correction.operatorBadge, 'BA')
  assert.equal(correction.superseded, false)

  const scheduling = await api('GET', '/evidence/segments?workpiece=WP3&step=measure&audience=scheduling')
  assert.equal(scheduling.body.samples.length, 2)
  assert.ok(scheduling.body.samples.every(sample =>
    !('operatorBadge' in sample) && !('operator' in sample)))

  const st1 = await api('GET', '/evidence/segments?workpiece=WP3&step=measure&audience=operator&student=ST1')
  assert.deepEqual(st1.body.samples.map(sample => sample.operatorBadge), ['BA'])
  const st2 = await api('GET', '/evidence/segments?workpiece=WP3&step=measure&audience=operator&student=ST2')
  assert.deepEqual(st2.body.samples.map(sample => sample.operatorBadge), ['BB'])

  const reviews = await api('GET', '/reviews')
  assert.equal(reviews.body.reviews.length, 1)
  assert.equal(reviews.body.reviews[0].reason, 'clock-operator-mismatch')
})

test('个人动作不能给两人重复登记，重申须指明替代原登记', async t => {
  const { api } = await setup(t, { machineFeed: FEED })

  const first = await api('POST', '/attributions', {
    workpiece: 'WP3', step: 'measure', mode: 'individual', students: ['ST2'], teacher: 'T1',
  })
  assert.equal(first.status, 201)

  const duplicate = await api('POST', '/attributions', {
    workpiece: 'WP3', step: 'measure', mode: 'individual', students: ['ST1'], teacher: 'T1',
  })
  assert.equal(duplicate.status, 409)

  const asGroup = await api('POST', '/attributions', {
    workpiece: 'WP3', step: 'measure', mode: 'collaborative', students: ['ST1', 'ST2'], teacher: 'T1',
  })
  assert.equal(asGroup.status, 409)

  const reassert = await api('POST', '/attributions', {
    workpiece: 'WP3', step: 'measure', mode: 'individual', students: ['ST1'], teacher: 'T1',
    replaces: first.body.attribution.id,
  })
  assert.equal(reassert.status, 201)
  const active = await api('GET', '/attributions?workpiece=WP3&step=measure')
  assert.deepEqual(active.body.attributions.map(item => item.students[0]), ['ST1'])

  const outsider = await api('POST', '/attributions', {
    workpiece: 'WP3', step: 'handoff', mode: 'collaborative', students: ['ST1', 'ST9'], teacher: 'T1',
  })
  assert.equal(outsider.status, 422)
})

test('认定：个人动作需机台记录与老师确认一致，小组动作按小组过关，复核期间暂停', async t => {
  const { api } = await setup(t, { machineFeed: FEED.slice(0, 3) })
  await api('POST', '/attributions', { workpiece: 'WP3', step: 'start', mode: 'individual', students: ['ST1'], teacher: 'T1' })
  await api('POST', '/attributions', { workpiece: 'WP3', step: 'handoff', mode: 'collaborative', students: ['ST1', 'ST2'], teacher: 'T1' })
  const measure = await api('POST', '/attributions', { workpiece: 'WP3', step: 'measure', mode: 'individual', students: ['ST2'], teacher: 'T1' })

  let rec = (await api('GET', '/students/ST2/recognition')).body
  assert.equal(rec.abilities.handoff.status, 'recognized')
  assert.equal(rec.abilities.safety.status, 'withdrawn')
  assert.equal(rec.abilities.measure2.status, 'blocked')
  assert.deepEqual(rec.abilities.measure2.unmetPrerequisites, ['safety'])

  // 时钟更正到达：measure 工段进入复核，依赖它的确认暂停
  const ingest = await api('POST', '/evidence/samples', { samples: [FEED[3]] })
  assert.equal(ingest.body.reviews.length, 1)
  rec = (await api('GET', '/students/ST2/recognition')).body
  assert.equal(rec.abilities.measure2.status, 'paused')

  // 老师重申该段确属 ST1 并关闭复核
  await api('POST', '/attributions', {
    workpiece: 'WP3', step: 'measure', mode: 'individual', students: ['ST1'], teacher: 'T1',
    replaces: measure.body.attribution.id,
  })
  await api('POST', '/reviews/' + ingest.body.reviews[0].id + '/close', { teacher: 'T1' })

  rec = (await api('GET', '/students/ST1/recognition')).body
  for (const ability of ['safety', 'startup', 'handoff', 'measure2']) {
    assert.equal(rec.abilities[ability].status, 'recognized', ability)
  }
  rec = (await api('GET', '/students/ST2/recognition')).body
  assert.equal(rec.abilities.measure2.status, 'missing')
  assert.equal(rec.abilities.handoff.status, 'recognized')
})

test('安全确认被撤下后停止作为前置资格，已完成的机器采样仍保留', async t => {
  const { api } = await setup(t)
  await api('POST', '/evidence/samples', {
    samples: [{ station: 'S2', clockRev: 'A', workpiece: 'WP9', step: 'measure', operatorBadge: 'BB', tick: 50, group: 'KG4' }],
  })
  await api('POST', '/attributions', { workpiece: 'WP9', step: 'measure', mode: 'individual', students: ['ST2'], teacher: 'T1' })
  const signoff = await api('POST', '/signoffs', { student: 'ST2', ability: 'safety' })

  let rec = (await api('GET', '/students/ST2/recognition')).body
  assert.equal(rec.abilities.measure2.status, 'recognized')

  await api('POST', '/signoffs/' + signoff.body.signoff.id + '/withdraw')
  rec = (await api('GET', '/students/ST2/recognition')).body
  assert.equal(rec.abilities.safety.status, 'withdrawn')
  assert.equal(rec.abilities.measure2.status, 'blocked')

  const segment = await api('GET', '/evidence/segments?workpiece=WP9&step=measure&audience=teacher')
  assert.equal(segment.body.samples.length, 1)
})

test('旧版学分按互认表免修，名称相近不能抵消缺口', async t => {
  const { api } = await setup(t)
  await api('POST', '/signoffs', { student: 'ST2', ability: 'safety' })

  const startup = await api('POST', '/legacy-credits', { student: 'ST2', course: 'MMR-v1', ability: 'startup' })
  assert.deepEqual(startup.body.covers, ['startup'])
  const meas = await api('POST', '/legacy-credits', { student: 'ST2', course: 'MMR-v1', ability: 'meas' })
  assert.deepEqual(meas.body.covers, [])

  const rec = (await api('GET', '/students/ST2/recognition')).body
  assert.equal(rec.abilities.startup.status, 'recognized')
  assert.equal(rec.abilities.startup.evidence.via, 'legacy')
  assert.equal(rec.abilities.measure2.status, 'missing')
})

test('补练场次须适合缺口且满足准备条件，同机台同时段容量受限', async t => {
  const { api } = await setup(t)

  // ST2 安全确认已被撤回：能看到 measure2 场次但不能确认
  let options = (await api('GET', '/students/ST2/makeup-options')).body.options
  const b7 = options.find(option => option.roomId === 'B7')
  assert.ok(b7 && !b7.confirmable)
  assert.ok(!options.some(option => option.roomId === 'B8'))
  let booking = await api('POST', '/bookings', { student: 'ST2', roomId: 'B7' })
  assert.equal(booking.status, 409)

  // 重新完成安全确认后可确认
  await api('POST', '/signoffs', { student: 'ST2', ability: 'safety' })
  options = (await api('GET', '/students/ST2/makeup-options')).body.options
  assert.ok(options.find(option => option.roomId === 'B7').confirmable)
  booking = await api('POST', '/bookings', { student: 'ST2', roomId: 'B7' })
  assert.equal(booking.status, 201)

  // B7 容量为 1，同时段不再接受他人
  await api('POST', '/signoffs', { student: 'ST3', ability: 'safety' })
  const full = await api('POST', '/bookings', { student: 'ST3', roomId: 'B7' })
  assert.equal(full.status, 409)
  const rooms = (await api('GET', '/rooms')).body.rooms
  assert.equal(rooms.find(room => room.id === 'B7').remaining, 0)
})

test('复核暂停依赖确认；在场学员安全前置不满足时交指导员处理', async t => {
  const { api } = await setup(t, { machineFeed: FEED.slice(0, 3) })
  await api('POST', '/attributions', { workpiece: 'WP3', step: 'measure', mode: 'individual', students: ['ST2'], teacher: 'T1' })
  const signoff = await api('POST', '/signoffs', { student: 'ST2', ability: 'safety' })

  let rec = (await api('GET', '/students/ST2/recognition')).body
  assert.equal(rec.abilities.measure2.status, 'recognized')
  const session = await api('POST', '/sessions', { student: 'ST2', ability: 'measure2' })
  assert.equal(session.body.session.admission.status, 'continue')

  // 时钟更正触发复核，依赖该证据的确认暂停
  await api('POST', '/evidence/samples', { samples: [FEED[3]] })
  rec = (await api('GET', '/students/ST2/recognition')).body
  assert.equal(rec.abilities.measure2.status, 'paused')

  // 安全确认又被撤下：在场学员不再满足机台安全前置
  await api('POST', '/signoffs/' + signoff.body.signoff.id + '/withdraw')
  const sessions = (await api('GET', '/sessions')).body.sessions
  const st2Session = sessions.find(item => item.student === 'ST2')
  assert.equal(st2Session.admission.status, 'escalate')
  assert.equal(st2Session.admission.to, 'instructor')
  assert.deepEqual(st2Session.admission.unmet, ['safety'])
})

test('向学籍按能力递交与撤回，回报更正留痕，旧接收记录不隐去', async t => {
  const { api } = await setup(t, { partner: true })
  await api('POST', '/evidence/samples', { samples: FEED })
  await api('POST', '/attributions', { workpiece: 'WP3', step: 'start', mode: 'individual', students: ['ST1'], teacher: 'T1' })
  await api('POST', '/attributions', { workpiece: 'WP3', step: 'handoff', mode: 'collaborative', students: ['ST1', 'ST2'], teacher: 'T1' })
  await api('POST', '/attributions', { workpiece: 'WP3', step: 'measure', mode: 'individual', students: ['ST1'], teacher: 'T1' })
  const reviews = (await api('GET', '/reviews')).body.reviews
  await api('POST', '/reviews/' + reviews[0].id + '/close', { teacher: 'T1' })

  const sync1 = await api('POST', '/registrar/sync')
  const recognized = sync1.body.sent.filter(dispatch => dispatch.state === 'recognized')
  assert.equal(recognized.filter(dispatch => dispatch.student === 'ST1').length, 4)
  assert.deepEqual(recognized.filter(dispatch => dispatch.student === 'ST2').map(dispatch => dispatch.ability), ['handoff'])

  // 撤下 ST1 的安全确认：只影响依赖它的项
  await api('POST', '/signoffs/SA1/withdraw')
  const sync2 = await api('POST', '/registrar/sync')
  const withdrawn = sync2.body.sent.filter(dispatch => dispatch.state === 'withdrawn')
  assert.deepEqual(withdrawn.map(dispatch => dispatch.ability).sort(), ['measure2', 'safety', 'startup'])

  const ledger = (await api('GET', '/registrar/ledger?student=ST1')).body.ledger
  const safety = ledger.filter(dispatch => dispatch.ability === 'safety')
  assert.deepEqual(safety.map(dispatch => dispatch.state), ['recognized', 'withdrawn'])
  assert.ok(safety[0].reports.length >= 1)
  const handoff = ledger.filter(dispatch => dispatch.ability === 'handoff')
  assert.deepEqual(handoff.map(dispatch => dispatch.state), ['recognized'])
})

test('学员总览呈现已有能力、具体缺口、补练安排与学籍同步状态', async t => {
  const { api } = await setup(t, { partner: true })
  await api('POST', '/signoffs', { student: 'ST2', ability: 'safety' })
  await api('POST', '/bookings', { student: 'ST2', roomId: 'B7' })
  await api('POST', '/registrar/sync')

  const dash = (await api('GET', '/students/ST2/dashboard')).body
  assert.equal(dash.student, 'ST2')
  assert.equal(dash.abilities.safety.status, 'recognized')
  assert.ok(dash.gaps.some(gap => gap.ability === 'measure2'))
  assert.equal(dash.bookings.length, 1)
  assert.equal(dash.bookings[0].roomId, 'B7')
  assert.ok(dash.registrar.some(entry => entry.ability === 'safety' && entry.state === 'recognized'))
  assert.ok('latest' in dash.registrar[0])
})
