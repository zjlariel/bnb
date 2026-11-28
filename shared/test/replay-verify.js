// 无界面规则模拟与回放验证脚本（node 1 交付物）。
// 覆盖：箱体遮挡、连锁去重、同时淘汰、回放确定性（同一输入序列两次运行状态一致）。
// 运行：npm run verify-rules （先构建 shared 再以 node 执行本脚本，退出码非 0 表示失败）。

'use strict'

const assert = require('node:assert')
const crypto = require('node:crypto')
const {
  TileKind,
  createInitialGameState,
  createPlayer,
  step,
  generateMap,
  validateMap,
  DEFAULT_CONFIG,
  setTile,
  tileAt,
} = require('../dist/index.js')

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed++
    console.log('[verify] ' + name + ': PASS')
  } catch (err) {
    failed++
    console.log('[verify] ' + name + ': FAIL')
    console.log('         ' + (err && err.message ? err.message : err))
  }
}

function mkMap(w, h) {
  const tiles = new Array(w * h).fill(TileKind.Empty)
  return { width: w, height: h, tiles, spawns: [] }
}

function baseState(map, players, bombs) {
  const s = createInitialGameState(map)
  s.phase = 'playing'
  s.frame = 0
  s.players = players
  s.bombs = bombs || []
  return s
}

function runN(initial, cfg, n, inputFn) {
  let state = initial
  for (let f = 0; f < n; f++) {
    const intents = inputFn ? inputFn(state.frame + 1) : {}
    state = step(state, { frame: state.frame + 1, intents }, cfg).state
  }
  return state
}

// ---------------------------------------------------------------------------
// 场景 A：箱体遮挡 —— 水流被箱子截断，箱子后方同方向格子不被覆盖、不被击碎。
// ---------------------------------------------------------------------------
check('A 箱体遮挡（C3/C4：墙挡水、箱截断）', () => {
  const map = mkMap(9, 5)
  // 炸弹在 (4,2)；左右各放箱子：近距离箱子被击碎并截断，其后方箱子不被击碎。
  setTile(map, 5, 2, TileKind.Crate) // 右 1 格：被击碎
  setTile(map, 6, 2, TileKind.Crate) // 右 2 格：被 (5,2) 箱截断，应保留
  setTile(map, 3, 2, TileKind.Crate) // 左 1 格：被击碎
  setTile(map, 2, 2, TileKind.Crate) // 左 2 格：被 (3,2) 箱截断，应保留
  setTile(map, 4, 1, TileKind.Crate) // 上 1 格：被击碎
  setTile(map, 4, 0, TileKind.Crate) // 上 2 格：应保留
  setTile(map, 4, 3, TileKind.Crate) // 下 1 格：被击碎
  setTile(map, 4, 4, TileKind.Crate) // 下 2 格：应保留

  const p = createPlayer('p1', { x: 0, y: 0 })
  const state = baseState(map, [p], [{ id: 'b1', owner: 'p1', pos: { x: 4, y: 2 }, explodeFrame: 1 }])

  const after = runN(state, DEFAULT_CONFIG, 1)

  assert.strictEqual(tileAt(after.map, 5, 2), TileKind.Empty, '(5,2) 应被击碎')
  assert.strictEqual(tileAt(after.map, 6, 2), TileKind.Crate, '(6,2) 应保留（被箱截断）')
  assert.strictEqual(tileAt(after.map, 3, 2), TileKind.Empty, '(3,2) 应被击碎')
  assert.strictEqual(tileAt(after.map, 2, 2), TileKind.Crate, '(2,2) 应保留（被箱截断）')
  assert.strictEqual(tileAt(after.map, 4, 1), TileKind.Empty, '(4,1) 应被击碎')
  assert.strictEqual(tileAt(after.map, 4, 0), TileKind.Crate, '(4,0) 应保留（被箱截断）')
  assert.strictEqual(tileAt(after.map, 4, 3), TileKind.Empty, '(4,3) 应被击碎')
  assert.strictEqual(tileAt(after.map, 4, 4), TileKind.Crate, '(4,4) 应保留（被箱截断）')
  assert.strictEqual(after.bombs.length, 0, '炸弹应已结算移除')
  // 爆炸原点自身也是水流格
  const blastKeys = new Set(after.blasts.map((b) => b.pos.x + ',' + b.pos.y))
  assert.ok(blastKeys.has('4,2'), '爆炸原点应覆盖')
  assert.ok(blastKeys.has('4,1'), '上 1 格应覆盖')
  assert.ok(blastKeys.has('4,3'), '下 1 格应覆盖')
  assert.ok(!blastKeys.has('4,0'), '上 2 格不应覆盖')
  assert.ok(!blastKeys.has('4,4'), '下 2 格不应覆盖')
})

// ---------------------------------------------------------------------------
// 场景 B：连锁去重 —— A 触发 B（B 未到期），B 反向触发 A 被去重；同格多炸弹覆盖只结算一次。
// ---------------------------------------------------------------------------
check('B 连锁去重（C5/C6：连锁触发 + 同帧去重）', () => {
  const map = mkMap(9, 7)
  // (2,3) 与 (5,3) 同时被 A、B 两枚水泡覆盖 => 双重覆盖只结算一次；
  // (4,1) 仅被 B 覆盖，证明 B 确被连锁触发且其水流独立传播。
  setTile(map, 2, 3, TileKind.Crate)
  setTile(map, 5, 3, TileKind.Crate)
  setTile(map, 4, 1, TileKind.Crate)

  const p = createPlayer('p1', { x: 0, y: 0 })
  const bombs = [
    { id: 'A', owner: 'p1', pos: { x: 3, y: 3 }, explodeFrame: 1 }, // 自然到期
    { id: 'B', owner: 'p1', pos: { x: 4, y: 3 }, explodeFrame: 100 }, // 未到期，仅能被连锁触发
  ]
  const state = baseState(map, [p], bombs)

  const events = []
  // 手动驱动一帧，收集事件（用 step 的 events 断言去重）
  const result = step(state, { frame: 1, intents: {} }, DEFAULT_CONFIG)
  const after = result.state
  for (const e of result.events) events.push(e)

  const exploded = events.filter((e) => e.t === 'bomb_exploded').map((e) => e.bombId).sort()
  assert.deepStrictEqual(exploded, ['A', 'B'], 'A 自然爆炸 + B 连锁爆炸，各结算一次')

  const destroyed = events.filter((e) => e.t === 'crate_destroyed').map((e) => e.pos.x + ',' + e.pos.y).sort()
  assert.deepStrictEqual(destroyed, ['2,3', '4,1', '5,3'], '每个箱子各被破坏一次（无重复破坏）')

  assert.strictEqual(tileAt(after.map, 2, 3), TileKind.Empty)
  assert.strictEqual(tileAt(after.map, 5, 3), TileKind.Empty)
  assert.strictEqual(tileAt(after.map, 4, 1), TileKind.Empty)
  assert.strictEqual(after.bombs.length, 0, '两个水泡均被结算移除')
})

// ---------------------------------------------------------------------------
// 场景 C：同时淘汰 —— 两名玩家同帧被命中，同帧受困到期，结算为平局。
// ---------------------------------------------------------------------------
check('C 同时淘汰（D2/D3：受困 60 帧淘汰 + 平局）', () => {
  const map = mkMap(9, 7)
  const p1 = createPlayer('p1', { x: 1, y: 3 })
  const p2 = createPlayer('p2', { x: 7, y: 3 })
  const bombs = [
    { id: 'A', owner: 'p1', pos: { x: 3, y: 3 }, explodeFrame: 1 }, // 左向覆盖 (1,3) 命中 p1
    { id: 'B', owner: 'p2', pos: { x: 5, y: 3 }, explodeFrame: 1 }, // 右向覆盖 (7,3) 命中 p2
  ]
  let state = baseState(map, [p1, p2], bombs)

  // 第 1 帧：爆炸命中，进入受困（trappedUntilFrame = 1 + 60 = 61）
  state = step(state, { frame: 1, intents: {} }, DEFAULT_CONFIG).state
  assert.strictEqual(state.players[0].trapped, true, 'p1 应受困')
  assert.strictEqual(state.players[1].trapped, true, 'p2 应受困')
  assert.strictEqual(state.players[0].alive, true, '第 1 帧 p1 仍存活')
  assert.strictEqual(state.players[1].alive, true, '第 1 帧 p2 仍存活')
  assert.strictEqual(state.phase, 'playing', '尚未结算')

  // 推进到第 60 帧：仍存活（未到 61）
  state = runN(state, DEFAULT_CONFIG, 60 - state.frame)
  assert.strictEqual(state.players[0].alive, true, '第 60 帧 p1 仍存活')
  assert.strictEqual(state.players[1].alive, true, '第 60 帧 p2 仍存活')

  // 第 61 帧：同帧淘汰，平局
  state = step(state, { frame: 61, intents: {} }, DEFAULT_CONFIG).state
  assert.strictEqual(state.players[0].alive, false, 'p1 应淘汰')
  assert.strictEqual(state.players[1].alive, false, 'p2 应淘汰')
  assert.strictEqual(state.phase, 'over', '应结算')
  assert.strictEqual(state.winnerId, 'draw', '同时淘汰应为平局')
})

// ---------------------------------------------------------------------------
// 回放确定性：固定地图/种子/输入序列，两次运行输出状态与哈希完全一致（H3）。
// ---------------------------------------------------------------------------
check('回放确定性（H3：同一输入序列两次运行状态一致）', () => {
  const map = generateMap(15, 13, 42, 0.6)
  assert.ok(validateMap(map, 2).ok, '生成地图应通过校验')

  function buildInitial() {
    const s = createInitialGameState(map)
    s.phase = 'playing'
    s.players = [createPlayer('p1', { ...map.spawns[0] }), createPlayer('p2', { ...map.spawns[1] })]
    return s
  }

  const dirs = ['right', 'down', 'left', 'up']
  function inputFn(frame) {
    const intents = {}
    intents['p1'] = { dir: dirs[Math.floor(frame / 25) % 4], bomb: frame % 37 === 5 }
    intents['p2'] = { dir: dirs[Math.floor(frame / 20) % 4], bomb: frame % 41 === 3 }
    return intents
  }

  const a = runN(buildInitial(), DEFAULT_CONFIG, 200, inputFn)
  const b = runN(buildInitial(), DEFAULT_CONFIG, 200, inputFn)

  const ja = JSON.stringify(a)
  const jb = JSON.stringify(b)
  assert.strictEqual(ja, jb, '两次运行最终状态应完全一致')

  const ha = crypto.createHash('sha256').update(ja).digest('hex')
  const hb = crypto.createHash('sha256').update(jb).digest('hex')
  assert.strictEqual(ha, hb, '两次运行状态哈希应一致')
  console.log('         state sha256 = ' + ha.slice(0, 16) + '…')
})

console.log('')
console.log('Rules verification: ' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) process.exit(1)
