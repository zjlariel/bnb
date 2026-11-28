// WebSocket 消息信封与 C2S / S2C 消息、游戏事件类型

import { CellCoord, MapGrid } from './state'

export type Dir = 'up' | 'down' | 'left' | 'right' | 'none'

export interface PlayerIntent {
  dir: Dir
  bomb: boolean
}

export interface StepInput {
  frame: number
  intents: Record<string, PlayerIntent>
}

export type GameEvent =
  | { t: 'bomb_placed'; playerId: string; bombId: string; pos: CellCoord; explodeFrame: number }
  | { t: 'bomb_exploded'; bombId: string; pos: CellCoord }
  | { t: 'crate_destroyed'; pos: CellCoord }
  | { t: 'player_hit'; playerId: string; pos: CellCoord; trappedUntilFrame: number }
  | { t: 'player_eliminated'; playerId: string; reason: 'trapped' | 'disconnect' }
  | { t: 'game_over'; winnerId: string | null }

export interface PlayerPublic {
  id: string
  pos: CellCoord
  alive: boolean
  trapped: boolean
  trappedUntilFrame: number
  connected: boolean
}

export interface BombPublic {
  id: string
  owner: string
  pos: CellCoord
  explodeFrame: number
}

// —— 客户端 → 服务端 ——
export type C2SMessage =
  | { t: 'create_room' }
  | { t: 'join_room'; code: string }
  | { t: 'start_game' }
  | { t: 'play_again' }
  | { t: 'input'; seq: number; dir: Dir; bomb: boolean }
  | { t: 'reconnect'; code: string; token: string }

// —— 服务端 → 客户端 ——
export type S2CMessage =
  | { t: 'room_created'; code: string; playerId: string; token: string; players: PlayerPublic[] }
  | { t: 'joined'; playerId: string; token: string; players: PlayerPublic[] }
  | { t: 'player_list'; players: PlayerPublic[] }
  | { t: 'game_start'; map: MapGrid; players: PlayerPublic[]; seed: number }
  | {
      t: 'snapshot'
      frame: number
      ack: Record<string, number>
      players: PlayerPublic[]
      bombs: BombPublic[]
      blasts: { pos: CellCoord; untilFrame: number }[]
      mapDiff: CellCoord[]
      map?: MapGrid // 仅重连全量恢复时携带
    }
  | { t: 'game_over'; winnerId: string | null; players: PlayerPublic[] }
  | { t: 'error'; code: string; message: string }
