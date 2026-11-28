# 技能实训小组的证据认定与补练安排

本地资料使用合成业务编号和样例值。`src/` 是实训室与学籍系统之间的认定服务；`sim/` 是学籍对接方，以 HTTP 重放收件、查询和回执，可用于离线联调。

## 本地运行

使用 Node.js 22.23.4，依赖均为标准库。

- `npm test` 运行认定服务的业务测试与对接方的协议测试。
- `npm start` 启动认定服务，默认地址 `http://127.0.0.1:8080`，可用 `PORT` 更改端口；`PARTNER_BASE` 指定学籍对接方地址（默认 `http://127.0.0.1:4100`）。
- `npm run start:partner` 启动学籍对接方，默认地址 `http://127.0.0.1:4100`，可用 `PORT` 更改端口。

`sim/partner.mjs` 读取 `fixtures/partner-http.json`，按各路径记录和顺序返回样例响应。对同一路径重复访问会依次读到下一条，最后一条会保留。请求结构按样例核对，业务标识和结果由样例回报给出。

`GET /health` 查看对接方是否可用。`GET /__simulation/requests` 查看发给对接方的请求。`POST /__simulation/reset` 清空近期请求和重放位置。

## 业务资料

- `fixtures/machine_feed.json` 保存实训设备导出记录。
- `fixtures/curriculum.json` 保存能力口径与可替代项目。
- `fixtures/room-book.json` 保存补练场次和老师签认。

对接路径与回执字段见 `fixtures/partner-http.json`。

## 认定服务接口

启动时载入三份业务资料；机台导出也可经接口继续补录。所有事实追加留痕，旧记录（含学籍旧接收记录）不隐去。

### 机台证据

- `POST /evidence/samples` 入库一批采样（`{samples:[...]}`）。时钟校准更正改变了操作者时，自动对该工件工段开立复核。
- `GET /evidence/segments?workpiece=&step=&audience=` 按工件与执行阶段找回。`audience=scheduling` 给排课组，不含操作者身份；`audience=operator&student=` 只看本人记录；`audience=teacher` 看全部（含被替代的校准版本）。
- `GET /reviews` 看未结复核；`POST /reviews/:id/close` 复核结案。

### 老师登记与现场确认

- `POST /attributions` 登记某工段确属一名学员（`mode:"individual"`）或指出协作（`mode:"collaborative"`）。只认个人的动作不能给两人重复登记；更正须在 `replaces` 中指明原登记。
- `GET /attributions?workpiece=&step=` 看当前有效登记。
- `POST /signoffs` 登记现场确认（如安全操作）；`POST /signoffs/:id/withdraw` 撤下。撤下后不再作为后续训练的前置资格，已完成的机器采样仍保留。
- `GET /signoffs?student=` 看签认链与当前有效性。
- `POST /legacy-credits` 登记旧版学分；只按互认表免修对应新动作，名称相近不抵消缺口。

### 认定、补练与在场训练

- `GET /students/:id/recognition` 认定状态与缺口：`recognized / missing / withdrawn / paused / blocked`。
- `GET /students/:id/makeup-options` 可补场次（含是否可确认与原因）；`POST /bookings` 确认场次——只适合该缺口、机台代次获互认、准备条件满足且同机台同时段未满员的场次可确认。`DELETE /bookings/:id` 取消。
- `POST /sessions` 登记在场训练；`GET /sessions` 查看每名在场学员是否仍满足机台安全前置：满足为 `continue`，否则 `escalate` 交指导员处理。
- `GET /rooms` 看场次与剩余容量。

### 学籍同步与学员查询

- `POST /registrar/sync` 对比当前认定与已递交记录：新认定的逐项递交，不再成立的（含被撤下的依赖项）逐项发撤回；随后逐项查询学籍回执并留痕。
- `GET /registrar/ledger?student=` 看递交与回报全量留痕。
- `GET /students/:id/dashboard` 学员查本人已有能力、具体缺口、补练安排与学籍同步状态。
