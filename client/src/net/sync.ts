// 同步纯逻辑：快照缓冲、插值采样、本地预测与校正。无 Phaser/浏览器依赖，
// 可在 Node 中直接测试（test/sync.test.mjs）。所有数值经 SyncConfig 注入，
// 类型经 import type 复用 shared 契约（编译期擦除，运行时不依赖 shared 产物）。

import type { CellCoord, Dir, PlayerPublic, MapGrid } from '@bnb/shared'

export interface SnapshotBlast {
  pos: CellCoord
  untilFrame: number
}

export interface Snapshot {
  frame: number
  ack: Record<string, number>
  players: PlayerPublic[]
  bombs: { id: string; owner: string; pos: CellCoord; explodeFrame: number }[]
  blasts: SnapshotBlast[]
  mapDiff: CellCoord[]
  map?: MapGrid
}

export interface SyncConfig {
  moveFramesPerCell: number
  tickMs: number
  interpDelayFrames: number
  bufferFrames: number
}

export interface LocalState {
  cell: CellCoord
  dir: Dir
  moveCooldownMs: number
  trapped: boolean
  alive: boolean
  connected: boolean
}

const DIR_DELTA: Record<Exclude<Dir, 'none'>, CellCoord> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
}

export const TILE_EMPTY = 0

// 最小地图视图（渲染/预测只需 tiles 与尺寸，MapGrid 结构上可赋值给它）
export interface MapView {
  tiles: number[]
  width: number
  height: number
}

export function cellKey(x: number, y: number): string {
  return x + ',' + y
}

export function inBounds(map: { width: number; height: number }, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < map.width && y < map.height
}

export function tileIsEmpty(map: MapView, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) return false
  return map.tiles[y * map.width + x] === TILE_EMPTY
}

// 将快照增量 mapDiff 应用到本地地图（被击碎的箱子置空）。返回改动格子（供渲染移除）。
export function applyMapDiff(map: MapGrid, mapDiff: CellCoord[]): CellCoord[] {
  const changed: CellCoord[] = []
  for (const c of mapDiff) {
    if (inBounds(map, c.x, c.y) && map.tiles[c.y * map.width + c.x] !== TILE_EMPTY) {
      map.tiles[c.y * map.width + c.x] = TILE_EMPTY
      changed.push({ ...c })
    }
  }
  return changed
}

// 快照缓冲：按帧号升序维护，超出缓冲窗口的旧快照丢弃。
export class SnapshotBuffer {
  readonly snapshots: Snapshot[] = []

  constructor(private readonly cfg: SyncConfig) {}

  push(s: Snapshot): void {
    const arr = this.snapshots
    // 丢弃乱序/过期（重连全量快照后可能收到旧帧号）
    if (arr.length > 0 && s.frame <= arr[arr.length - 1].frame) {
      // 若为更旧，直接丢弃；等帧号相同且带全量 map 时替换尾部（重连恢复）
      if (s.frame === arr[arr.length - 1].frame && s.map) {
        arr[arr.length - 1] = s
      }
      return
    }
    arr.push(s)
    const minFrame = s.frame - this.cfg.bufferFrames
    while (arr.length > 2 && arr[0].frame < minFrame) arr.shift()
  }

  latest(): Snapshot | undefined {
    return this.snapshots[this.snapshots.length - 1]
  }

  renderFrame(): number {
    const latest = this.latest()
    if (!latest) return 0
    return Math.max(0, latest.frame - this.cfg.interpDelayFrames)
  }
}

export interface SampleResult {
  a: Snapshot
  b: Snapshot | null
  alpha: number
}

// 采样：返回 frame 所落的快照区间 [a, b] 及插值系数 alpha。
export function sampleSnapshot(snapshots: Snapshot[], frame: number): SampleResult | null {
  if (snapshots.length === 0) return null
  let a = snapshots[0]
  let b: Snapshot | null = null
  for (const s of snapshots) {
    if (s.frame <= frame) a = s
    else {
      b = s
      break
    }
  }
  if (!b) return { a, b: null, alpha: 0 }
  const span = b.frame - a.frame
  const alpha = span > 0 ? Math.min(1, Math.max(0, (frame - a.frame) / span)) : 0
  return { a, b, alpha }
}

// 玩家插值：返回浮点格坐标。若区间内位置跳变 > 1 格或生死/连接状态变化，采用较新值（合法重置）。
export function interpolatePlayer(
  pa: PlayerPublic | undefined,
  pb: PlayerPublic | undefined,
  alpha: number,
): CellCoord | null {
  if (!pa && !pb) return null
  if (!pa) return { ...(pb as PlayerPublic).pos }
  if (!pb) return { ...pa.pos }
  const dx = pb.pos.x - pa.pos.x
  const dy = pb.pos.y - pa.pos.y
  if (Math.abs(dx) > 1 || Math.abs(dy) > 1 || pa.alive !== pb.alive || pa.connected !== pb.connected) {
    return { ...pb.pos }
  }
  return { x: pa.pos.x + dx * alpha, y: pa.pos.y + dy * alpha }
}

// 依据快照计算“占用格”（其他存活玩家的权威格 + 全部水泡格），用于本地预测与校正校验。
export function occupiedCells(snap: Snapshot, meId: string): Set<string> {
  const occ = new Set<string>()
  for (const p of snap.players) {
    if (p.id !== meId && p.alive) occ.add(cellKey(p.pos.x, p.pos.y))
  }
  for (const b of snap.bombs) occ.add(cellKey(b.pos.x, b.pos.y))
  return occ
}

// 本地预测：冷却结束后沿当前方向尝试移动一格（校验墙/箱/越界/占用）。
export function tryPredictMove(
  local: LocalState,
  map: MapView,
  occupied: Set<string>,
  dtMs: number,
  cfg: SyncConfig,
): LocalState {
  const next: LocalState = { ...local }
  if (local.moveCooldownMs > 0) {
    next.moveCooldownMs = Math.max(0, local.moveCooldownMs - dtMs)
    return next
  }
  if (!local.alive || local.trapped || !local.connected || local.dir === 'none') return next
  const d = DIR_DELTA[local.dir]
  const tx = local.cell.x + d.x
  const ty = local.cell.y + d.y
  if (!inBounds(map, tx, ty)) return next
  if (!tileIsEmpty(map, tx, ty)) return next
  if (occupied.has(cellKey(tx, ty))) return next
  next.cell = { x: tx, y: ty }
  next.moveCooldownMs = cfg.moveFramesPerCell * cfg.tickMs
  return next
}

export interface ServerSelf {
  pos: CellCoord
  alive: boolean
  trapped: boolean
  connected: boolean
}

// 快照校正：以服务端权威位置收敛本地预测。
// - 位置一致 → 保持；
// - 预测仅超前服务端一格、且该格仍可通行、且方向仍在朝该格前进 → 保留（正常网络前导，避免连续移动抖动）；
// - 其余偏差（被挡 / 偏差 > 1 格 / 状态变化）→ 回拉到权威位置。
// 返回值始终为“原预测格”或“权威格”，绝不会跳变到第三方坐标。
export function reconcileLocal(
  local: LocalState,
  server: ServerSelf,
  map: MapView,
  occupied: Set<string>,
): LocalState {
  const next: LocalState = {
    ...local,
    alive: server.alive,
    trapped: server.trapped,
    connected: server.connected,
  }
  if (next.cell.x === server.pos.x && next.cell.y === server.pos.y) return next

  const dx = next.cell.x - server.pos.x
  const dy = next.cell.y - server.pos.y
  const adjacent = Math.abs(dx) + Math.abs(dy) === 1
  const inHeldDir =
    next.dir !== 'none' && DIR_DELTA[next.dir].x === dx && DIR_DELTA[next.dir].y === dy
  const stepFree =
    adjacent && inHeldDir && tileIsEmpty(map, next.cell.x, next.cell.y) && !occupied.has(cellKey(next.cell.x, next.cell.y))

  if (!stepFree) {
    next.cell = { ...server.pos }
    next.moveCooldownMs = 0
  }
  return next
}
