// 追加式事件存储：所有业务事实只增不改，旧记录（含学籍旧接收记录）始终可回溯

export function createStore() {
  const events = []
  return {
    events,
    append(type, data) {
      const event = { seq: events.length + 1, type, at: new Date().toISOString(), ...data }
      events.push(event)
      return event
    },
    ofType(type) {
      return events.filter(event => event.type === type)
    },
  }
}
