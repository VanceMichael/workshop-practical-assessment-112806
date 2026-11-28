// 服务入口：加载业务资料，连接学籍对接方
import { readFile } from 'node:fs/promises'
import { createService } from './service.mjs'

const load = path => readFile(new URL(path, import.meta.url), 'utf8').then(JSON.parse)

const [curriculum, machineFeed, roomBook] = await Promise.all([
  load('../fixtures/curriculum.json'),
  load('../fixtures/machine_feed.json'),
  load('../fixtures/room-book.json'),
])

const { server } = createService({
  curriculum,
  machineFeed,
  roomBook,
  partnerBase: process.env.PARTNER_BASE ?? 'http://127.0.0.1:4100',
})

const port = Number(process.env.PORT ?? 8080)
server.listen(port, '127.0.0.1', () => {
  console.log(`实训认定服务监听 http://127.0.0.1:${server.address().port}`)
})
