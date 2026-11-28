// 房间逻辑进程：权威 20Hz 模拟、10Hz 快照、输入序号校验、断线席位与重连。
// 每个房间一个 Room 对象（进程内逻辑进程），状态仅存内存；通过 PlayerTransport 与网关解耦。

import {
  GameConfig,
  DEFAULT_CONFIG,
  GameState,
  PlayerState,
  PlayerIntent,
  Dir,
  GameEvent,
  CellCoord,
  step,
  generateMap,
  validateMap,
  createInitialGameState,
  createPlayer,
  toPublicPlayer,
  toPublicBomb,
} from '@bnb/shared'

export interface PlayerTransport {
  send(playerId: string, msg: unknown): void
  broadcast(msg: unknown): void
  broadcastExcept(playerId: string, msg: unknown): void
}

export interface RoomOptions {
  seed?: number
  config?: Partial<GameConfig>
  autoLoop?: boolean
}

const MAX_CATCHUP_FRAMES = 10
const LOOP_INTERVAL_MS = 10
const VALID_DIRS = new Set<string>(['up', 'down', 'left', 'right', 'none'])

interface InputBuffer {
  dir: Dir
  bomb: boolean
}

export class Room {
  readonly code: string
  readonly config: GameConfig
  seed: number
  state: GameState
  lastEvents: GameEvent[] = []
  onEmpty?: () => void

  private transport: PlayerTransport
  private inputBuffer = new Map<string, InputBuffer>()
  private destroyedSinceSnapshot: CellCoord[] = []
  private timer: ReturnType<typeof setInterval> | null = null
  private lastTickMs = 0
  private accumulatorMs = 0

  constructor(code: string, transport: PlayerTransport, opts: RoomOptions = {}) {
    this.code = code
    this.config = { ...DEFAULT_CONFIG, ...(opts.config ?? {}) }
    this.seed = opts.seed ?? 1
    this.state = createInitialGameState()
    this.transport = transport
    if (opts.autoLoop !== false) this.start()
  }

  get players(): PlayerState[] {
    return this.state.players
  }

  hasPlayer(id: string): boolean {
    return this.state.players.some((p) => p.id === id)
  }

  playerCount(): number {
    return this.state.players.length
  }

  canJoin(): boolean {
    return this.state.phase === 'lobby' && this.state.players.length < this.config.maxPlayers
  }

  addPlayer(playerId: string): PlayerState | null {
    if (!this.canJoin()) return null
    const p = createPlayer(playerId)
    this.state.players.push(p)
    this.broadcastPlayerList()
    return p
  }

  removePlayer(playerId: string): void {
    const idx = this.state.players.findIndex((p) => p.id === playerId)
    if (idx >= 0) {
      this.state.players.splice(idx, 1)
      this.inputBuffer.delete(playerId)
      this.broadcastPlayerList()
      if (this.state.players.length === 0 && this.onEmpty) this.onEmpty()
    }
  }

  startGame(): { ok: boolean; error?: string } {
    if (this.state.phase !== 'lobby') return { ok: false, error: 'not_in_lobby' }
    if (this.state.players.length < this.config.minPlayers) return { ok: false, error: 'not_enough_players' }
    if (this.state.players.length > this.config.maxPlayers) return { ok: false, error: 'too_many_players' }

    const map = generateMap(this.config.mapWidth, this.config.mapHeight, this.seed, this.config.crateProbability)
    const v = validateMap(map, 2)
    if (!v.ok) return { ok: false, error: 'invalid_map: ' + v.errors.join('; ') }

    this.state.map = map
    this.state.players.forEach((p, i) => {
      const spawn = map.spawns[i % map.spawns.length]
      p.pos = { ...spawn }
      p.alive = true
      p.trapped = false
      p.trappedUntilFrame = 0
      p.disconnectDeadlineFrame = p.connected ? 0 : this.config.disconnectGraceFrames
      p.lastAckedInputSeq = 0
      p.moveCooldownFrames = 0
    })
    this.state.bombs = []
    this.state.blasts = []
    this.state.winnerId = null
    this.state.bombSeq = 0
    this.state.frame = 0
    this.state.phase = 'playing'
    this.inputBuffer.clear()
    this.destroyedSinceSnapshot = []

    this.transport.broadcast({ t: 'game_start', map: this.state.map, players: this.publicPlayers(), seed: this.seed })
    this.broadcastSnapshot()
    return { ok: true }
  }

  playAgain(requesterId: string): { ok: boolean; error?: string } {
    if (this.state.phase !== 'over') return { ok: false, error: 'not_over' }
    if (!this.hasPlayer(requesterId)) return { ok: false, error: 'not_member' }
    this.seed = this.seed + 1
    this.state.phase = 'lobby'
    return this.startGame()
  }

  queueInput(playerId: string, seq: number, dir: Dir | undefined, bomb: boolean): void {
    const p = this.state.players.find((pl) => pl.id === playerId)
    if (!p) return
    if (!Number.isInteger(seq) || seq < 0) return
    if (seq <= p.lastAckedInputSeq) return // 重复/乱序序号忽略
    p.lastAckedInputSeq = seq
    if (this.state.phase !== 'playing') return
    if (!p.connected || !p.alive || p.trapped) return

    const buf: InputBuffer = this.inputBuffer.get(playerId) ?? { dir: 'none', bomb: false }
    if (typeof dir === 'string' && VALID_DIRS.has(dir)) buf.dir = dir as Dir
    if (bomb === true) buf.bomb = true
    this.inputBuffer.set(playerId, buf)
  }

  markDisconnected(playerId: string): void {
    const p = this.state.players.find((pl) => pl.id === playerId)
    if (!p) return
    if (this.state.phase === 'lobby') {
      this.removePlayer(playerId)
      return
    }
    p.connected = false
    p.disconnectDeadlineFrame = this.state.frame + this.config.disconnectGraceFrames
    this.inputBuffer.delete(playerId)
    if (this.state.phase === 'over' && this.state.players.every((pl) => !pl.connected) && this.onEmpty) {
      this.onEmpty()
    }
  }

  reconnectPlayer(playerId: string): boolean {
    const p = this.state.players.find((pl) => pl.id === playerId)
    if (!p) return false
    p.connected = true
    p.disconnectDeadlineFrame = 0
    this.transport.send(playerId, this.fullSnapshot())
    return true
  }

  start(): void {
    if (this.timer) return
    this.lastTickMs = Date.now()
    this.accumulatorMs = 0
    this.timer = setInterval(() => this.pump(), LOOP_INTERVAL_MS)
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  tick(): void {
    if (this.state.phase !== 'playing') return
    const intents = this.consumeInputs()
    const result = step(this.state, { frame: this.state.frame + 1, intents }, this.config)
    this.state = result.state
    this.lastEvents = result.events
    for (const e of result.events) {
      if (e.t === 'crate_destroyed') this.destroyedSinceSnapshot.push({ ...e.pos })
      if (e.t === 'game_over') {
        this.transport.broadcast({ t: 'game_over', winnerId: e.winnerId, players: this.publicPlayers() })
      }
    }
    if (this.state.frame % this.config.snapshotIntervalFrames === 0) this.broadcastSnapshot()
  }

  publicPlayers() {
    return this.state.players.map(toPublicPlayer)
  }

  broadcastPlayerList(): void {
    this.transport.broadcast({ t: 'player_list', players: this.publicPlayers() })
  }

  private consumeInputs(): Record<string, PlayerIntent> {
    const intents: Record<string, PlayerIntent> = {}
    for (const [pid, buf] of this.inputBuffer) {
      intents[pid] = { dir: buf.dir, bomb: buf.bomb }
      buf.bomb = false
    }
    return intents
  }

  private broadcastSnapshot(): void {
    const mapDiff = this.destroyedSinceSnapshot
    this.destroyedSinceSnapshot = []
    this.transport.broadcast(this.snapshotMsg(mapDiff))
  }

  private snapshotMsg(mapDiff: CellCoord[]) {
    const ack: Record<string, number> = {}
    for (const p of this.state.players) ack[p.id] = p.lastAckedInputSeq
    return {
      t: 'snapshot',
      frame: this.state.frame,
      ack,
      players: this.publicPlayers(),
      bombs: this.state.bombs.map(toPublicBomb),
      blasts: this.state.blasts.map((b) => ({ pos: { ...b.pos }, untilFrame: b.untilFrame })),
      mapDiff,
    }
  }

  private fullSnapshot() {
    return { ...this.snapshotMsg([]), map: this.state.map }
  }

  private pump(): void {
    const now = Date.now()
    const elapsed = now - this.lastTickMs
    this.lastTickMs = now
    this.accumulatorMs += elapsed
    let steps = 0
    while (this.accumulatorMs >= this.config.tickMs && steps < MAX_CATCHUP_FRAMES) {
      this.tick()
      this.accumulatorMs -= this.config.tickMs
      steps++
    }
    if (this.accumulatorMs >= this.config.tickMs) this.accumulatorMs = 0 // 丢弃积压，防止追帧失控
  }
}
