// 房间逻辑进程无界面集成测试：手动推进帧（无墙钟），覆盖输入序号校验、放泡额度、
// 10Hz 快照字段、断线席位保留与重连全量快照。
// 运行：npm run test:server（先构建 server + shared，再以 node 执行本脚本）。

'use strict'

const assert = require('node:assert')
const { Room } = require('../dist/room/room.js')

const SMALL_CONFIG = {
  minPlayers: 2,
  maxPlayers: 4,
  snapshotIntervalFrames: 2,
  bombFuseFrames: 20,
  blastRangeCells: 2,
  blastFrames: 4,
  trappedFrames: 30,
  disconnectGraceFrames: 10,
  reconnectTokenTtlMs: 15000,
  moveFramesPerCell: 1,
  timeoutFrames: 1000,
  mapWidth: 9,
  mapHeight: 9,
  crateProbability: 0, // 无箱子，便于确定性断言
}

function makeTransport() {
  const sent = []
  const broadcast = []
  return {
    sent,
    broadcast,
    transport: {
      send(playerId, msg) {
        sent.push({ playerId, msg })
      },
      broadcast(msg) {
        broadcast.push(msg)
      },
      broadcastExcept(playerId, msg) {
        broadcast.push(msg)
      },
    },
  }
}

function newRoom() {
  const t = makeTransport()
  const room = new Room('TEST', t.transport, { config: SMALL_CONFIG, autoLoop: false, seed: 1 })
  room.addPlayer('p1')
  room.addPlayer('p2')
  return { room, t }
}

let passed = 0
let failed = 0
function check(name, fn) {
  try {
    fn()
    passed++
    console.log('[room] ' + name + ': PASS')
  } catch (err) {
    failed++
    console.log('[room] ' + name + ': FAIL')
    console.log('       ' + (err && err.message ? err.message : err))
  }
}

check('开局校验与 game_start 广播', () => {
  const { room, t } = newRoom()
  const res = room.startGame()
  assert.strictEqual(res.ok, true, '应可开局')
  assert.strictEqual(room.state.phase, 'playing')
  assert.strictEqual(room.state.players.length, 2)
  const gs = t.broadcast.find((m) => m.t === 'game_start')
  assert.ok(gs, '应广播 game_start')
  assert.ok(gs.map && Array.isArray(gs.map.spawns) && gs.map.spawns.length >= 2, 'game_start 应含地图与出生点')
})

check('输入序号去重（B4）', () => {
  const { room } = newRoom()
  room.startGame()
  room.queueInput('p1', 1, 'right', false)
  assert.strictEqual(room.state.players[0].lastAckedInputSeq, 1)
  room.queueInput('p1', 1, 'left', false) // 重复序号
  assert.strictEqual(room.state.players[0].lastAckedInputSeq, 1, '重复序号不应推进 ack')
  room.queueInput('p1', 2, 'left', false)
  assert.strictEqual(room.state.players[0].lastAckedInputSeq, 2)
})

check('放泡额度 = 1（B3）', () => {
  const { room } = newRoom()
  room.startGame()
  room.queueInput('p1', 1, 'none', true)
  room.tick()
  room.queueInput('p1', 2, 'none', true) // 水泡未爆前再次放泡
  room.tick()
  const active = room.state.bombs.filter((b) => b.owner === 'p1').length
  assert.strictEqual(active, 1, '同一玩家同时最多 1 个水泡')
})

check('水泡 2 秒延时爆炸（C1）', () => {
  const { room } = newRoom()
  room.startGame()
  room.queueInput('p1', 1, 'none', true)
  room.tick() // frame 1：放泡，explodeFrame = 1 + 20
  const bomb = room.state.bombs.find((b) => b.owner === 'p1')
  assert.ok(bomb, '应已放泡')
  assert.strictEqual(bomb.explodeFrame - room.state.frame, 20, '延时应为 bombFuseFrames 帧')
})

check('10Hz 快照字段完整（G2/G3）', () => {
  const { room, t } = newRoom()
  room.startGame()
  const before = t.broadcast.length
  for (let i = 0; i < 20; i++) room.tick()
  const snaps = t.broadcast.slice(before).filter((m) => m.t === 'snapshot')
  assert.strictEqual(snaps.length, 10, '20 帧应产生 10 次快照')
  const s = snaps[0]
  assert.ok('frame' in s && 'ack' in s && 'players' in s && 'bombs' in s && 'blasts' in s && 'mapDiff' in s, '快照字段完整')
  assert.ok(Array.isArray(s.mapDiff), 'mapDiff 应为数组')
})

check('断线席位保留 10 秒后淘汰（F1/F3）', () => {
  const { room, t } = newRoom()
  room.startGame()
  room.markDisconnected('p2')
  const p2AtDisc = room.state.players.find((p) => p.id === 'p2')
  assert.strictEqual(p2AtDisc.connected, false)
  assert.strictEqual(p2AtDisc.disconnectDeadlineFrame, room.state.frame + 10, '断线截止帧应为当前帧 + 10')
  // 推进 9 帧：仍存活（席位保留）
  for (let i = 0; i < 9; i++) room.tick()
  assert.strictEqual(room.state.players.find((p) => p.id === 'p2').alive, true, '宽限期内仍存活')
  // 再推进 1 帧：超时淘汰
  room.tick()
  assert.strictEqual(room.state.players.find((p) => p.id === 'p2').alive, false, '超时应淘汰')
  const over = t.broadcast.find((m) => m.t === 'game_over')
  assert.ok(over, '应广播 game_over')
  assert.strictEqual(over.winnerId, 'p1', '仅剩 p1 存活，p1 获胜')
})

check('重连下发全量快照（F2）', () => {
  const { room, t } = newRoom()
  room.startGame()
  room.markDisconnected('p2')
  const ok = room.reconnectPlayer('p2')
  assert.strictEqual(ok, true)
  const p2 = room.state.players.find((p) => p.id === 'p2')
  assert.strictEqual(p2.connected, true)
  const sent = t.sent.filter((s) => s.playerId === 'p2' && s.msg && s.msg.t === 'snapshot')
  assert.strictEqual(sent.length, 1, '重连应收到一次全量快照')
  assert.ok(sent[0].msg.map, '重连快照应含全量地图')
})

console.log('')
console.log('Room integration: ' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) process.exit(1)
