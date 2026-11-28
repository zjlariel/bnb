// 同步纯逻辑无界面测试：将 sync.ts 经 esbuild 打包为自包含 ESM 后在 Node 中验证
// 快照采样 / 插值 / 本地预测 / 校正回拉 / 增量地图等行为。
// 运行：node test/sync.test.mjs（无需浏览器）

import { build } from 'esbuild'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const entry = join(here, '..', 'src', 'net', 'sync.ts')

const res = await build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  write: false,
  target: 'es2021',
  logLevel: 'silent',
})
const dir = mkdtempSync(join(tmpdir(), 'bnb-sync-'))
const file = join(dir, 'sync.mjs')
writeFileSync(file, res.outputFiles[0].text)
const S = await import(pathToFileURL(file).href)
rmSync(dir, { recursive: true, force: true })

let passed = 0
let failed = 0
function ok(name, cond) {
  if (cond) {
    passed++
    console.log('  PASS', name)
  } else {
    failed++
    console.log('  FAIL', name)
  }
}
function eq(name, got, want) {
  const c = JSON.stringify(got) === JSON.stringify(want)
  if (c) {
    passed++
    console.log('  PASS', name)
  } else {
    failed++
    console.log('  FAIL', name, 'got=', JSON.stringify(got), 'want=', JSON.stringify(want))
  }
}

const cfg = { moveFramesPerCell: 4, tickMs: 50, interpDelayFrames: 1, bufferFrames: 24 }

// 空地图，便于控制障碍
function emptyMap(w = 7, h = 7) {
  return { width: w, height: h, tiles: new Array(w * h).fill(0) }
}

console.log('[sync] 快照采样与插值')
{
  const snaps = [
    { frame: 0, ack: {}, players: [], bombs: [], blasts: [], mapDiff: [] },
    { frame: 2, ack: {}, players: [], bombs: [], blasts: [], mapDiff: [] },
    { frame: 4, ack: {}, players: [], bombs: [], blasts: [], mapDiff: [] },
  ]
  const s = S.sampleSnapshot(snaps, 3)
  ok('采样落在 [2,4] 区间', s && s.a.frame === 2 && s.b && s.b.frame === 4)
  ok('插值系数 alpha=0.5', s && Math.abs(s.alpha - 0.5) < 1e-9)
  const sEnd = S.sampleSnapshot(snaps, 10)
  ok('超出最新快照时 b=null', sEnd && sEnd.a.frame === 4 && sEnd.b === null)
}

console.log('[sync] 玩家插值')
{
  const pa = { id: 'a', pos: { x: 1, y: 1 }, alive: true, trapped: false, trappedUntilFrame: 0, connected: true }
  const pb = { id: 'a', pos: { x: 2, y: 1 }, alive: true, trapped: false, trappedUntilFrame: 0, connected: true }
  eq('相邻格线性插值', S.interpolatePlayer(pa, pb, 0.5), { x: 1.5, y: 1 })
  const pj = { ...pb, pos: { x: 5, y: 1 } }
  eq('跳变 >1 格采用新值', S.interpolatePlayer(pa, pj, 0.5), { x: 5, y: 1 })
  const pd = { ...pb, alive: false }
  eq('生死变化采用新值', S.interpolatePlayer(pa, pd, 0.5), { x: 2, y: 1 })
  eq('缺失旧值返回新值', S.interpolatePlayer(undefined, pb, 0), { x: 2, y: 1 })
}

console.log('[sync] 本地预测')
{
  const map = emptyMap()
  map.tiles[1 * 7 + 3] = 1 // (3,1) 墙
  const occupied = new Set(['4,1'])
  let local = { cell: { x: 1, y: 1 }, dir: 'right', moveCooldownMs: 0, trapped: false, alive: true, connected: true }
  local = S.tryPredictMove(local, map, occupied, 16, cfg)
  eq('冷却结束沿方向前进一格', local.cell, { x: 2, y: 1 })
  eq('移动后进入冷却', local.moveCooldownMs, cfg.moveFramesPerCell * cfg.tickMs)
  const blocked = S.tryPredictMove({ ...local, moveCooldownMs: 0 }, map, occupied, 16, cfg)
  eq('前方是墙则拒绝', blocked.cell, { x: 2, y: 1 })
  const blocked2 = S.tryPredictMove({ cell: { x: 3, y: 1 }, dir: 'right', moveCooldownMs: 0, trapped: false, alive: true, connected: true }, map, occupied, 16, cfg)
  eq('目标格被占则拒绝', blocked2.cell, { x: 3, y: 1 })
  const trapped = S.tryPredictMove({ cell: { x: 1, y: 1 }, dir: 'right', moveCooldownMs: 0, trapped: true, alive: true, connected: true }, map, occupied, 16, cfg)
  eq('受困不可预测移动', trapped.cell, { x: 1, y: 1 })
}

console.log('[sync] 快照校正（平滑回拉）')
{
  const map = emptyMap()
  const occupied = new Set()
  const base = { dir: 'right', moveCooldownMs: 0, trapped: false, alive: true, connected: true }

  // 合法前导一格：保留，不抖动
  const lead = S.reconcileLocal({ ...base, cell: { x: 2, y: 1 } }, { pos: { x: 1, y: 1 }, alive: true, trapped: false, connected: true }, map, occupied)
  eq('合法前导一格保留', lead.cell, { x: 2, y: 1 })

  // 前导格被墙挡：回拉
  const wallMap = emptyMap()
  wallMap.tiles[1 * 7 + 2] = 1 // (2,1) 墙
  const blocked = S.reconcileLocal({ ...base, cell: { x: 2, y: 1 } }, { pos: { x: 1, y: 1 }, alive: true, trapped: false, connected: true }, wallMap, occupied)
  eq('前导格被挡则回拉', blocked.cell, { x: 1, y: 1 })

  // 偏差 >1 格：回拉
  const far = S.reconcileLocal({ ...base, cell: { x: 4, y: 1 } }, { pos: { x: 1, y: 1 }, alive: true, trapped: false, connected: true }, map, occupied)
  eq('偏差 >1 格回拉', far.cell, { x: 1, y: 1 })

  // 状态同步
  const synced = S.reconcileLocal({ ...base, cell: { x: 1, y: 1 } }, { pos: { x: 1, y: 1 }, alive: true, trapped: true, connected: false }, map, occupied)
  ok('受困/断线状态同步', synced.trapped === true && synced.connected === false)

  // 无瞬移：校正结果只能是“原预测格”或“权威格”
  const localCell = { x: 4, y: 4 }
  const out = S.reconcileLocal({ ...base, cell: { ...localCell } }, { pos: { x: 1, y: 1 }, alive: true, trapped: false, connected: true }, map, occupied)
  const isPrev = out.cell.x === localCell.x && out.cell.y === localCell.y
  const isServer = out.cell.x === 1 && out.cell.y === 1
  ok('校正结果不落到第三方坐标（无瞬移）', isPrev || isServer)
}

console.log('[sync] 快照缓冲与增量地图')
{
  const buf = new S.SnapshotBuffer(cfg)
  const mk = (frame) => ({ frame, ack: {}, players: [], bombs: [], blasts: [], mapDiff: [] })
  buf.push(mk(0))
  buf.push(mk(2))
  buf.push(mk(4))
  eq('最新帧号为 4', buf.latest().frame, 4)
  eq('渲染帧 = 最新 - 1', buf.renderFrame(), 3)
  buf.push(mk(3)) // 乱序
  eq('乱序快照被丢弃', buf.latest().frame, 4)

  const map = emptyMap()
  map.tiles[2 * 7 + 2] = 2 // (2,2) 箱
  const changed = S.applyMapDiff(map, [{ x: 2, y: 2 }])
  ok('增量击碎箱子置空', map.tiles[2 * 7 + 2] === 0)
  eq('返回改动格子', changed, [{ x: 2, y: 2 }])

  const occ = S.occupiedCells(
    { frame: 0, ack: {}, players: [
      { id: 'me', pos: { x: 1, y: 1 }, alive: true, trapped: false, trappedUntilFrame: 0, connected: true },
      { id: 'other', pos: { x: 3, y: 3 }, alive: true, trapped: false, trappedUntilFrame: 0, connected: true },
      { id: 'dead', pos: { x: 5, y: 5 }, alive: false, trapped: false, trappedUntilFrame: 0, connected: true },
    ], bombs: [{ id: 'b', owner: 'other', pos: { x: 2, y: 2 }, explodeFrame: 10 }], blasts: [], mapDiff: [] },
    'me',
  )
  ok('占用含其他存活玩家', occ.has('3,3'))
  ok('占用含水泡格', occ.has('2,2'))
  ok('占用不含自己与阵亡玩家', !occ.has('1,1') && !occ.has('5,5'))
}

console.log(`\nSync tests: ${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
