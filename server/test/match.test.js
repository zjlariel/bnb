// 双人完整对局端到端测试（H1）：建房→开局→走位→放泡→爆炸→命中受困→到期淘汰→
// 结算（胜者）→ 再来一局（状态重置回到对战）。手动推进帧（无墙钟），确定性断言。
// 运行：npm run test:server（先构建，再以 node 执行本脚本）。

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
  const room = new Room('MATCH', t.transport, { config: SMALL_CONFIG, autoLoop: false, seed: 1 })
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
    console.log('[match] ' + name + ': PASS')
  } catch (err) {
    failed++
    console.log('[match] ' + name + ': FAIL')
    console.log('         ' + (err && err.message ? err.message : err))
  }
}

check('双人完整对局：放泡→爆炸→受困→淘汰→结算→再来一局', () => {
  const { room, t } = newRoom()
  const res = room.startGame()
  assert.strictEqual(res.ok, true, '2 人应可开局')
  const p1 = () => room.state.players.find((p) => p.id === 'p1')
  const p2 = () => room.state.players.find((p) => p.id === 'p2')

  // 出生点：p1=(1,1)、p2=(7,1)（无箱子 9x9 地图四角）
  assert.deepStrictEqual({ x: p1().pos.x, y: p1().pos.y }, { x: 1, y: 1 }, 'p1 出生点 (1,1)')
  assert.deepStrictEqual({ x: p2().pos.x, y: p2().pos.y }, { x: 7, y: 1 }, 'p2 出生点 (7,1)')

  // p1 向右走 4 格到 (5,1)
  room.queueInput('p1', 1, 'right', false)
  for (let i = 0; i < 4; i++) room.tick()
  assert.deepStrictEqual({ x: p1().pos.x, y: p1().pos.y }, { x: 5, y: 1 }, 'p1 走位到 (5,1)')

  // p1 原地放泡（explodeFrame = 5 + 20）
  room.queueInput('p1', 2, 'none', true)
  room.tick()
  assert.strictEqual(room.state.bombs.length, 1, '应放置 1 个水泡')
  assert.deepStrictEqual({ x: room.state.bombs[0].pos.x, y: room.state.bombs[0].pos.y }, { x: 5, y: 1 }, '水泡位于 (5,1)')

  // p1 左移 3 格到 (2,1) 避开 2 格水流（水流向左覆盖 (4,1)/(3,1)）
  room.queueInput('p1', 3, 'left', false)
  for (let i = 0; i < 3; i++) room.tick()
  assert.deepStrictEqual({ x: p1().pos.x, y: p1().pos.y }, { x: 2, y: 1 }, 'p1 退到安全格 (2,1)')
  room.queueInput('p1', 4, 'none', false) // 停住

  // 推进到爆炸帧（frame 25）：水流向右覆盖 (6,1)/(7,1)，命中 p2
  while (room.state.frame < 25) room.tick()
  assert.strictEqual(room.state.bombs.length, 0, '水泡应已爆炸')
  assert.strictEqual(p2().trapped, true, 'p2 应被水流命中进入受困')

  // 推进到受困到期（frame 55）：p2 淘汰，仅剩 p1 存活 → 结算
  while (room.state.phase === 'playing') room.tick()
  assert.strictEqual(room.state.phase, 'over', '应进入结算阶段')
  assert.strictEqual(room.state.winnerId, 'p1', 'p1 应获胜')
  assert.strictEqual(p2().alive, false, 'p2 应被淘汰')
  const over = t.broadcast.find((m) => m.t === 'game_over')
  assert.ok(over, '应广播 game_over')
  assert.strictEqual(over.winnerId, 'p1', 'game_over 胜者为 p1')

  // 再来一局：状态重置，回到对战
  const again = room.playAgain('p1')
  assert.strictEqual(again.ok, true, '再来一局应成功')
  assert.strictEqual(room.state.phase, 'playing', '应回到对战阶段')
  assert.strictEqual(room.state.frame, 0, '帧号应归零')
  assert.strictEqual(room.state.bombs.length, 0, '水泡应清零')
  assert.strictEqual(room.state.blasts.length, 0, '水流应清零')
  assert.strictEqual(room.state.winnerId, null, '胜者应重置')
  assert.strictEqual(p1().alive, true, 'p1 应复活')
  assert.strictEqual(p2().alive, true, 'p2 应复活')
  assert.deepStrictEqual({ x: p1().pos.x, y: p1().pos.y }, { x: 1, y: 1 }, 'p1 回到出生点 (1,1)')
  assert.deepStrictEqual({ x: p2().pos.x, y: p2().pos.y }, { x: 7, y: 1 }, 'p2 回到出生点 (7,1)')
})

check('再来一局仅结算阶段可发起（E3）', () => {
  const { room } = newRoom()
  const res = room.playAgain('p1')
  assert.strictEqual(res.ok, false, '对战/lobby 阶段不可再来一局')
  assert.strictEqual(res.error, 'not_over')
})

console.log('')
console.log('Match end-to-end: ' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) process.exit(1)
