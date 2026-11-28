// 补练：场次容量按排课表，只有适合缺口且满足准备条件的场次可确认
import { evaluateStudent } from './recognition.mjs'
import { fail } from './util.mjs'

export function loadRooms(store, rooms) {
  for (const room of rooms) store.append('room.listed', { room })
}

export function roomsWithCapacity(store) {
  const cancelled = new Set(store.ofType('booking.cancelled').map(event => event.bookingId))
  const active = store.ofType('booking.confirmed').map(event => event.booking)
    .filter(booking => !cancelled.has(booking.id))
  return store.ofType('room.listed').map(event => event.room).map(room => {
    const taken = active.filter(booking => booking.roomId === room.id).length
    return { ...room, taken, remaining: room.capacity - taken }
  })
}

export function bookingsOf(store, studentId) {
  const cancelled = new Set(store.ofType('booking.cancelled').map(event => event.bookingId))
  return store.ofType('booking.confirmed').map(event => event.booking)
    .filter(booking => booking.student === studentId && !cancelled.has(booking.id))
}

// 不同代机台的场次，只有互认表明确可替代时才算适合
export function sessionFits(curriculum, room, ability) {
  if (room.ability !== ability) return false
  if (room.course === curriculum.course) return true
  return curriculum.creditMap.some(entry =>
    entry.origin === room.course && entry.credit === room.ability && entry.canCover === ability)
}

function unmetPrerequisites(evaluation, curriculum, ability) {
  return (curriculum.prerequisites[ability] ?? [])
    .filter(prereq => evaluation.abilities[prereq]?.status !== 'recognized')
}

export function makeupOptions(store, curriculum, studentId) {
  const evaluation = evaluateStudent(store, curriculum, studentId)
  const options = []
  for (const gap of evaluation.gaps) {
    if (gap.status === 'paused') continue // 复核未结束，暂不作为可补缺口
    for (const room of roomsWithCapacity(store)) {
      if (!sessionFits(curriculum, room, gap.ability)) continue
      const unmet = unmetPrerequisites(evaluation, curriculum, gap.ability)
      const reasons = []
      if (unmet.length) reasons.push('前置未满足：' + unmet.join('、'))
      if (room.remaining <= 0) reasons.push('该时段机台容量已满')
      options.push({
        roomId: room.id,
        at: room.at,
        ability: gap.ability,
        course: room.course,
        remaining: room.remaining,
        confirmable: reasons.length === 0,
        ...(reasons.length ? { reasons } : {}),
      })
    }
  }
  return { student: studentId, options }
}

export function confirmBooking(store, curriculum, studentId, roomId) {
  const room = roomsWithCapacity(store).find(item => item.id === roomId)
  if (!room) fail(404, `场次 ${roomId} 不存在`)
  const evaluation = evaluateStudent(store, curriculum, studentId)
  const gap = evaluation.gaps.find(item => item.ability === room.ability && item.status !== 'paused')
  if (!gap) fail(409, `动作 ${room.ability} 不是学员 ${studentId} 当前可补的缺口`)
  if (!sessionFits(curriculum, room, room.ability)) {
    fail(409, `场次 ${roomId} 的机台代次（${room.course}）未获互认，不能补 ${room.ability} 缺口`)
  }
  const unmet = unmetPrerequisites(evaluation, curriculum, room.ability)
  if (unmet.length) fail(409, '准备条件未满足：' + unmet.join('、'))
  if (room.remaining <= 0) fail(409, `场次 ${roomId} 同时段容量已满`)
  if (bookingsOf(store, studentId).some(booking => booking.roomId === roomId)) {
    fail(409, `学员 ${studentId} 已预约场次 ${roomId}`)
  }
  const booking = {
    id: 'BK' + (store.ofType('booking.confirmed').length + 1),
    student: studentId,
    roomId,
    ability: room.ability,
    course: room.course,
    at: room.at,
  }
  store.append('booking.confirmed', { booking })
  return booking
}

export function cancelBooking(store, id) {
  const cancelled = new Set(store.ofType('booking.cancelled').map(event => event.bookingId))
  const booking = store.ofType('booking.confirmed').map(event => event.booking)
    .find(item => item.id === id && !cancelled.has(id))
  if (!booking) fail(404, `预约 ${id} 不存在或已取消`)
  store.append('booking.cancelled', { bookingId: id })
  return booking
}
