// 权威游戏状态与格子类型（纯类型，无运行时依赖，可 JSON 无损往返）

export enum TileKind {
  Empty = 0,
  SolidWall = 1,
  Crate = 2,
}

export interface CellCoord {
  x: number
  y: number
}

export interface MapGrid {
  width: number
  height: number
  tiles: TileKind[] // 行优先一维数组，长度 = width * height
  spawns: CellCoord[]
}

export type Phase = 'lobby' | 'playing' | 'over'

export interface PlayerState {
  id: string
  alive: boolean
  pos: CellCoord // 当前格（整数格坐标）
  trapped: boolean // 受困中
  trappedUntilFrame: number // 受困解除/淘汰帧号（受困到期即淘汰）
  connected: boolean // 断线席位保留标志
  disconnectDeadlineFrame: number // 断线判淘汰帧号（0 = 未断线）
  lastAckedInputSeq: number // 最近确认的输入序号
  moveCooldownFrames: number // 内部：距下次可移动的剩余帧数（确定性状态）
}

export interface Bomb {
  id: string
  owner: string
  pos: CellCoord
  explodeFrame: number
}

export interface BlastCell {
  pos: CellCoord
  untilFrame: number
}

export interface GameState {
  frame: number // 服务端帧号，权威时间
  phase: Phase
  map: MapGrid
  players: PlayerState[]
  bombs: Bomb[]
  blasts: BlastCell[] // 当前存活的水流格
  winnerId: string | null // 'draw' 表示平局
  bombSeq: number // 内部：水泡 id 计数器（保证回放确定）
}
