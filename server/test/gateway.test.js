// 网关 WebSocket 联机冒烟测试：真实 socket 走查建房/入房/开局/输入/快照/断线重连/令牌失效。
// 使用 autoLoop=false 手动推进帧，避免墙钟抖动；所有消息经真实 JSON 信封收发。
// 运行：npm run test:server（先构建，再以 node 执行本脚本）。

'use strict'

const assert = require('node:assert')
const WebSocket = require('ws')
const { Gateway } = require('../dist/gateway/gateway.js')

const SMALL_CONFIG = {
  minPlayers: 2,
  maxPlayers: 4,
  snapshotIntervalFrames: 2,
  bombFuseFrames: 20,
  trappedFrames: 30,
  disconnectGraceFrames: 10,
  reconnectTokenTtlMs: 200, // 短 TTL，便于测过期
  moveFramesPerCell: 1,
  timeoutFrames: 500,
  mapWidth: 9,
  mapHeight: 9,
  crateProbability: 0,
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function connect(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://127.0.0.1:' + port)
    ws.on('open', () => resolve(ws))
    ws.on('error', reject)
  })
}

function wire(ws) {
  const inbox = []
  ws.on('message', (d) => inbox.push(JSON.parse(d.toString())))
  return inbox
}

async function waitFor(inbox, pred, timeoutMs = 3000) {
  const start = Date.now()
  for (;;) {
    const idx = inbox.findIndex(pred)
    if (idx >= 0) return inbox.splice(idx, 1)[0]
    if (Date.now() - start > timeoutMs) throw new Error('timeout waiting for message')
    await sleep(5)
  }
}

function send(ws, msg) {
  ws.send(JSON.stringify(msg))
}

async function close(ws) {
  await new Promise((r) => {
    ws.once('close', r)
    ws.close()
  })
}

let passed = 0
let failed = 0
async function check(name, fn) {
  try {
    await fn()
    passed++
    console.log('[gateway] ' + name + ': PASS')
  } catch (err) {
    failed++
    console.log('[gateway] ' + name + ': FAIL')
    console.log('          ' + (err && err.message ? err.message : err))
  }
}

async function main() {
  const gw = new Gateway(SMALL_CONFIG, false)
  const port = await gw.listen(0)

  await check('建房/入房/开局/快照（A/B/G）', async () => {
    const ws1 = await connect(port)
    const box1 = wire(ws1)
    send(ws1, { t: 'create_room' })
    const created = await waitFor(box1, (m) => m.t === 'room_created')
    assert.ok(created.code && created.playerId && created.token, '应返回房间码/玩家id/令牌')

    const ws2 = await connect(port)
    const box2 = wire(ws2)
    send(ws2, { t: 'join_room', code: created.code })
    const joined = await waitFor(box2, (m) => m.t === 'joined')
    assert.ok(joined.playerId && joined.token, '入房应返回玩家id/令牌')
    assert.strictEqual(joined.players.length, 2, '入房应看到 2 名成员')

    send(ws1, { t: 'start_game' })
    await waitFor(box1, (m) => m.t === 'game_start')
    await waitFor(box2, (m) => m.t === 'game_start')

    // 输入 + 手动推进，验证快照与 ack
    send(ws1, { t: 'input', seq: 1, dir: 'right', bomb: false })
    await sleep(30) // 等待服务器处理该输入消息
    gw.tickAll()
    gw.tickAll()
    await sleep(20)
    const snap = await waitFor(box1, (m) => m.t === 'snapshot' && m.frame >= 1)
    assert.ok('ack' in snap && 'players' in snap && 'bombs' in snap && 'blasts' in snap && 'mapDiff' in snap, '快照字段完整')
    assert.strictEqual(snap.ack[created.playerId], 1, 'ack 应确认 seq=1')

    // 重复序号忽略：再发 seq=1，ack 不变
    send(ws1, { t: 'input', seq: 1, dir: 'right', bomb: false })
    await sleep(30)
    gw.tickAll()
    gw.tickAll()
    await sleep(20)
    const snap2 = await waitFor(box1, (m) => m.t === 'snapshot' && m.frame > snap.frame)
    assert.strictEqual(snap2.ack[created.playerId], 1, '重复序号不应推进 ack')

    await close(ws1)
    await close(ws2)
  })

  await check('断线重连全量快照 + 令牌单次使用（F2/F4）', async () => {
    const ws1 = await connect(port)
    const box1 = wire(ws1)
    send(ws1, { t: 'create_room' })
    const created = await waitFor(box1, (m) => m.t === 'room_created')

    const ws2 = await connect(port)
    const box2 = wire(ws2)
    send(ws2, { t: 'join_room', code: created.code })
    const joined = await waitFor(box2, (m) => m.t === 'joined')

    send(ws1, { t: 'start_game' })
    await waitFor(box1, (m) => m.t === 'game_start')
    await waitFor(box2, (m) => m.t === 'game_start')

    await close(ws2) // 断线
    await sleep(10)

    // 用令牌重连
    const ws2b = await connect(port)
    const box2b = wire(ws2b)
    send(ws2b, { t: 'reconnect', code: created.code, token: joined.token })
    const snap = await waitFor(box2b, (m) => m.t === 'snapshot' && m.map, 3000)
    assert.ok(snap.map && snap.map.tiles && snap.map.tiles.length > 0, '重连应收到含全量地图的快照')

    // 同一令牌二次使用应失效
    const ws2c = await connect(port)
    const box2c = wire(ws2c)
    send(ws2c, { t: 'reconnect', code: created.code, token: joined.token })
    const err = await waitFor(box2c, (m) => m.t === 'error')
    assert.strictEqual(err.code, 'invalid_token', '令牌单次使用')

    await close(ws1)
    await close(ws2b)
    await close(ws2c)
  })

  await check('过期令牌无法重连（F4）', async () => {
    const ws1 = await connect(port)
    const box1 = wire(ws1)
    send(ws1, { t: 'create_room' })
    const created = await waitFor(box1, (m) => m.t === 'room_created')

    const ws2 = await connect(port)
    const box2 = wire(ws2)
    send(ws2, { t: 'join_room', code: created.code })
    const joined = await waitFor(box2, (m) => m.t === 'joined')

    send(ws1, { t: 'start_game' })
    await waitFor(box1, (m) => m.t === 'game_start')

    await close(ws2)
    await sleep(250) // 超过 reconnectTokenTtlMs(200)

    const ws2b = await connect(port)
    const box2b = wire(ws2b)
    send(ws2b, { t: 'reconnect', code: created.code, token: joined.token })
    const err = await waitFor(box2b, (m) => m.t === 'error')
    assert.strictEqual(err.code, 'invalid_token', '过期令牌应被拒绝')

    await close(ws1)
    await close(ws2b)
  })

  await check('断线超时淘汰并结算（F3）', async () => {
    const ws1 = await connect(port)
    const box1 = wire(ws1)
    send(ws1, { t: 'create_room' })
    const created = await waitFor(box1, (m) => m.t === 'room_created')

    const ws2 = await connect(port)
    const box2 = wire(ws2)
    send(ws2, { t: 'join_room', code: created.code })
    await waitFor(box2, (m) => m.t === 'joined')

    send(ws1, { t: 'start_game' })
    await waitFor(box1, (m) => m.t === 'game_start')
    await waitFor(box2, (m) => m.t === 'game_start')

    await close(ws2) // 断线，席位保留 10 帧
    await sleep(10)
    for (let i = 0; i < 12; i++) gw.tickAll()
    await sleep(10)

    const over = await waitFor(box1, (m) => m.t === 'game_over', 3000)
    assert.strictEqual(over.winnerId, created.playerId, '断线方超时淘汰，剩余者获胜')

    await close(ws1)
  })

  await check('四人加入并同步、第 5 人被拒（A2）', async () => {
    const ws1 = await connect(port)
    const box1 = wire(ws1)
    send(ws1, { t: 'create_room' })
    const created = await waitFor(box1, (m) => m.t === 'room_created')

    const members = [ws1]
    const boxes = [box1]
    for (let i = 0; i < 3; i++) {
      const ws = await connect(port)
      const box = wire(ws)
      send(ws, { t: 'join_room', code: created.code })
      const joined = await waitFor(box, (m) => m.t === 'joined')
      assert.strictEqual(joined.players.length, i + 2, `第 ${i + 2} 名成员应看到 ${i + 2} 人`)
      members.push(ws)
      boxes.push(box)
    }

    // 第 5 人被拒
    const ws5 = await connect(port)
    const box5 = wire(ws5)
    send(ws5, { t: 'join_room', code: created.code })
    const err = await waitFor(box5, (m) => m.t === 'error')
    assert.strictEqual(err.code, 'room_full', '第 5 人加入应被拒绝')

    // 开局后四端均收到 game_start 与含 4 人的快照（同步）
    send(ws1, { t: 'start_game' })
    for (const box of boxes) await waitFor(box, (m) => m.t === 'game_start')
    gw.tickAll()
    gw.tickAll()
    await sleep(20)
    for (const box of boxes) {
      const snap = await waitFor(box, (m) => m.t === 'snapshot' && m.frame >= 2)
      assert.strictEqual(snap.players.length, 4, '四端快照应含 4 名玩家')
    }

    for (const ws of members) await close(ws)
    await close(ws5)
  })

  gw.close()
  console.log('')
  console.log('Gateway smoke: ' + passed + ' passed, ' + failed + ' failed')
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((err) => {
  console.error('[gateway] fatal', err)
  process.exit(1)
})
