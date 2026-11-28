// 纯规则模拟：单帧 step。固定处理顺序、帧初障碍物快照、连锁去重、无随机源。
// 禁止任何运行时依赖（无 node:*、无 Phaser、无 window/setInterval/performance）。

import { TileKind, CellCoord, GameState, PlayerState, Bomb } from '../types/state'
import { Dir, PlayerIntent, StepInput, GameEvent, PlayerPublic, BombPublic } from '../types/messages'
import { GameConfig } from './config'
import { inBounds, tileAt, setTile, cellKey } from '../map/format'

export interface StepResult {
  state: GameState
  events: GameEvent[]
}

export const DIR_VALUES: ReadonlyArray<Dir> = ['up', 'down', 'left', 'right', 'none']

const DIRS: Record<Exclude<Dir, 'none'>, CellCoord> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
}

const DIR_DELTAS: CellCoord[] = [DIRS.up, DIRS.down, DIRS.left, DIRS.right]

function cloneState(s: GameState): GameState {
  return JSON.parse(JSON.stringify(s)) as GameState
}

export function createInitialGameState(map?: GameState['map']): GameState {
  return {
    frame: 0,
    phase: 'lobby',
    map: map ?? { width: 0, height: 0, tiles: [], spawns: [] },
    players: [],
    bombs: [],
    blasts: [],
    winnerId: null,
    bombSeq: 0,
  }
}

export function createPlayer(id: string, pos: CellCoord = { x: 0, y: 0 }): PlayerState {
  return {
    id,
    alive: true,
    pos: { ...pos },
    trapped: false,
    trappedUntilFrame: 0,
    connected: true,
    disconnectDeadlineFrame: 0,
    lastAckedInputSeq: 0,
    moveCooldownFrames: 0,
  }
}

export function toPublicPlayer(p: PlayerState): PlayerPublic {
  return {
    id: p.id,
    pos: { ...p.pos },
    alive: p.alive,
    trapped: p.trapped,
    trappedUntilFrame: p.trappedUntilFrame,
    connected: p.connected,
  }
}

export function toPublicBomb(b: Bomb): BombPublic {
  return { id: b.id, owner: b.owner, pos: { ...b.pos }, explodeFrame: b.explodeFrame }
}

// 单帧结算。处理顺序（固定，见 design.md 3.2）：
// 应用输入（放泡额度）→ 移动 → 连锁爆炸（帧初快照 + 去重）→ 统一破坏与伤害 → 受困/断线到期淘汰 → 胜负判定。
export function step(prev: GameState, input: StepInput, cfg: GameConfig): StepResult {
  const state = cloneState(prev)
  const frame = prev.frame + 1
  state.frame = frame
  const events: GameEvent[] = []

  if (state.phase !== 'playing') return { state, events }

  // 剪枝过期水流
  state.blasts = state.blasts.filter((b) => b.untilFrame > frame)

  // 1. 应用输入：放泡
  placeBombs(state, input.intents, cfg, frame, events)

  // 2. 移动
  movePlayers(state, input.intents, cfg)

  // 3. 连锁爆炸：帧初障碍物快照
  const snapshotTiles = state.map.tiles.slice()
  const { newBlasts, destroyed } = resolveExplosions(state, snapshotTiles, cfg, events)

  // 4. 统一应用破坏与伤害
  applyDestruction(state, destroyed, events)
  applyDamage(state, newBlasts, cfg, frame, events)

  // 本帧水流写入状态
  for (const cell of newBlasts.values()) addBlast(state, cell, frame + cfg.blastFrames)

  // 5. 受困 / 断线到期淘汰
  eliminate(state, frame, events)

  // 6. 胜负判定
  decideWinner(state, cfg, events)

  return { state, events }
}

function placeBombs(state: GameState, intents: Record<string, PlayerIntent>, cfg: GameConfig, frame: number, events: GameEvent[]) {
  for (const p of state.players) {
    const intent = intents[p.id]
    if (!intent || !intent.bomb) continue
    if (!p.alive || p.trapped || !p.connected) continue
    const active = state.bombs.filter((b) => b.owner === p.id).length
    if (active >= cfg.maxActiveBombsPerPlayer) continue // 放泡额度
    if (tileAt(state.map, p.pos.x, p.pos.y) !== TileKind.Empty) continue
    if (state.bombs.some((b) => b.pos.x === p.pos.x && b.pos.y === p.pos.y)) continue
    const id = p.id + '#' + state.bombSeq
    state.bombSeq += 1
    const bomb: Bomb = { id, owner: p.id, pos: { ...p.pos }, explodeFrame: frame + cfg.bombFuseFrames }
    state.bombs.push(bomb)
    events.push({ t: 'bomb_placed', playerId: p.id, bombId: id, pos: { ...p.pos }, explodeFrame: bomb.explodeFrame })
  }
}

function movePlayers(state: GameState, intents: Record<string, PlayerIntent>, cfg: GameConfig) {
  for (const p of state.players) {
    if (!p.alive || p.trapped || !p.connected) continue // 受困/断线/死亡不可移动
    if (p.moveCooldownFrames > 0) {
      p.moveCooldownFrames -= 1
      continue
    }
    const dir = intents[p.id]?.dir ?? 'none'
    if (dir === 'none') continue
    const d = DIRS[dir]
    const tx = p.pos.x + d.x
    const ty = p.pos.y + d.y
    if (!inBounds(state.map, tx, ty)) continue
    if (tileAt(state.map, tx, ty) !== TileKind.Empty) continue
    if (state.bombs.some((b) => b.pos.x === tx && b.pos.y === ty)) continue
    if (state.players.some((o) => o.alive && o.id !== p.id && o.pos.x === tx && o.pos.y === ty)) continue
    p.pos = { x: tx, y: ty }
    p.moveCooldownFrames = cfg.moveFramesPerCell - 1
  }
}

function resolveExplosions(
  state: GameState,
  snapshotTiles: TileKind[],
  cfg: GameConfig,
  events: GameEvent[],
): { newBlasts: Map<string, CellCoord>; destroyed: Map<string, CellCoord> } {
  // 自然到期水泡先入队，连锁触发的其他水泡随后入队；exploded 集合保证每个水泡仅结算一次。
  const queue: string[] = state.bombs.filter((b) => b.explodeFrame <= state.frame).map((b) => b.id)
  const exploded = new Set<string>()
  const newBlasts = new Map<string, CellCoord>()
  const destroyed = new Map<string, CellCoord>()

  while (queue.length > 0) {
    const bid = queue.shift() as string
    if (exploded.has(bid)) continue
    const bomb = state.bombs.find((b) => b.id === bid)
    if (!bomb) continue
    exploded.add(bid)
    events.push({ t: 'bomb_exploded', bombId: bid, pos: { ...bomb.pos } })

    // 爆炸原点本身也是水流格
    newBlasts.set(cellKey(bomb.pos.x, bomb.pos.y), { ...bomb.pos })

    for (const d of DIR_DELTAS) {
      for (let r = 1; r <= cfg.blastRangeCells; r++) {
        const x = bomb.pos.x + d.x * r
        const y = bomb.pos.y + d.y * r
        if (!inBounds(state.map, x, y)) break
        const tile = snapshotTiles[y * state.map.width + x] // 帧初障碍物快照
        if (tile === TileKind.SolidWall) break // 固定墙阻挡，该格不覆盖
        const cell: CellCoord = { x, y }
        newBlasts.set(cellKey(x, y), cell)
        if (tile === TileKind.Crate) {
          destroyed.set(cellKey(x, y), cell) // 箱子击碎并截断该方向
          break
        }
        // 空地：水流穿过，触发该格其他水泡（连锁）
        for (const other of state.bombs) {
          if (other.id !== bid && other.pos.x === x && other.pos.y === y && !exploded.has(other.id)) {
            queue.push(other.id)
          }
        }
      }
    }
  }

  state.bombs = state.bombs.filter((b) => !exploded.has(b.id))
  return { newBlasts, destroyed }
}

function applyDestruction(state: GameState, destroyed: Map<string, CellCoord>, events: GameEvent[]) {
  for (const cell of destroyed.values()) {
    setTile(state.map, cell.x, cell.y, TileKind.Empty)
    events.push({ t: 'crate_destroyed', pos: { ...cell } })
  }
}

function applyDamage(state: GameState, newBlasts: Map<string, CellCoord>, cfg: GameConfig, frame: number, events: GameEvent[]) {
  for (const p of state.players) {
    if (!p.alive) continue
    if (newBlasts.has(cellKey(p.pos.x, p.pos.y))) {
      p.trapped = true
      p.trappedUntilFrame = frame + cfg.trappedFrames
      events.push({ t: 'player_hit', playerId: p.id, pos: { ...p.pos }, trappedUntilFrame: p.trappedUntilFrame })
    }
  }
}

function addBlast(state: GameState, cell: CellCoord, untilFrame: number) {
  const existing = state.blasts.find((b) => b.pos.x === cell.x && b.pos.y === cell.y)
  if (existing) {
    if (untilFrame > existing.untilFrame) existing.untilFrame = untilFrame
    return
  }
  state.blasts.push({ pos: cell, untilFrame })
}

function eliminate(state: GameState, frame: number, events: GameEvent[]) {
  for (const p of state.players) {
    if (!p.alive) continue
    if (p.trapped && frame >= p.trappedUntilFrame) {
      p.alive = false
      events.push({ t: 'player_eliminated', playerId: p.id, reason: 'trapped' })
    } else if (!p.connected && p.disconnectDeadlineFrame > 0 && frame >= p.disconnectDeadlineFrame) {
      p.alive = false
      events.push({ t: 'player_eliminated', playerId: p.id, reason: 'disconnect' })
    }
  }
}

function decideWinner(state: GameState, cfg: GameConfig, events: GameEvent[]) {
  if (state.phase !== 'playing') return
  const alive = state.players.filter((p) => p.alive)
  let winner: string | null = null
  if (alive.length === 0) winner = 'draw'
  else if (alive.length === 1) winner = alive[0].id
  else if (cfg.timeoutFrames > 0 && state.frame >= cfg.timeoutFrames) winner = 'draw'

  if (winner !== null) {
    state.phase = 'over'
    state.winnerId = winner
    events.push({ t: 'game_over', winnerId: winner })
  }
}
