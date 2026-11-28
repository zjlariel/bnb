// 网关 / 大厅进程：房间码签发、入房路由、重连令牌签发与校验、输入转发、快照下行。
// 不做规则判定；规则全部在房间内判定。

import { createServer, Server } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { WebSocketServer, WebSocket } from 'ws'
import { GameConfig, DEFAULT_CONFIG } from '@bnb/shared'
import { Room, PlayerTransport } from '../room/room'

interface Binding {
  roomCode?: string
  playerId?: string
}

interface TokenRecord {
  roomCode: string
  playerId: string
  expiresAt: number
}

export class Gateway {
  readonly config: GameConfig
  private rooms = new Map<string, Room>()
  private tokens = new Map<string, TokenRecord>()
  private socketBinding = new Map<WebSocket, Binding>()
  private playerSocket = new Map<string, WebSocket>()
  private wss: WebSocketServer | null = null
  private httpServer: Server | null = null
  private autoLoop: boolean

  constructor(config: Partial<GameConfig> = {}, autoLoop = true) {
    this.config = { ...DEFAULT_CONFIG, ...config }
    this.autoLoop = autoLoop
  }

  listen(port: number, host = '127.0.0.1'): Promise<number> {
    return new Promise((resolve) => {
      const http = createServer()
      this.httpServer = http
      this.wss = new WebSocketServer({ server: http })
      this.wss.on('connection', (ws) => this.onConnection(ws))
      http.listen(port, host, () => resolve((http.address() as { port: number }).port))
    })
  }

  close(): void {
    for (const ws of this.socketBinding.keys()) {
      try {
        ws.close()
      } catch {
        /* ignore */
      }
    }
    for (const room of this.rooms.values()) room.stop()
    this.wss?.close()
    this.httpServer?.close()
  }

  getRoom(code: string): Room | undefined {
    return this.rooms.get(code)
  }

  // 测试用：手动推进所有房间一帧（autoLoop=false 时使用）。
  tickAll(): void {
    for (const room of this.rooms.values()) room.tick()
  }

  private onConnection(ws: WebSocket): void {
    this.socketBinding.set(ws, {})
    ws.on('message', (data) => this.onMessage(ws, data))
    ws.on('close', () => this.onClose(ws))
    ws.on('error', () => {
      /* ignore */
    })
  }

  private onClose(ws: WebSocket): void {
    const b = this.socketBinding.get(ws)
    if (b && b.roomCode && b.playerId) {
      const key = b.roomCode + ':' + b.playerId
      if (this.playerSocket.get(key) === ws) this.playerSocket.delete(key)
      const room = this.rooms.get(b.roomCode)
      if (room) room.markDisconnected(b.playerId)
    }
    this.socketBinding.delete(ws)
  }

  private onMessage(ws: WebSocket, data: unknown): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(data as string) as Record<string, unknown>
    } catch {
      this.send(ws, { t: 'error', code: 'bad_json', message: 'invalid json' })
      return
    }
    if (!msg || typeof msg.t !== 'string') {
      this.send(ws, { t: 'error', code: 'bad_message', message: 'missing type' })
      return
    }
    switch (msg.t) {
      case 'create_room':
        this.createRoom(ws)
        break
      case 'join_room':
        this.joinRoom(ws, msg)
        break
      case 'start_game':
        this.startGame(ws)
        break
      case 'play_again':
        this.playAgain(ws)
        break
      case 'input':
        this.handleInput(ws, msg)
        break
      case 'reconnect':
        this.handleReconnect(ws, msg)
        break
      default:
        break // 未知类型静默忽略
    }
  }

  private createRoom(ws: WebSocket): void {
    const code = this.genRoomCode()
    const room = new Room(code, this.makeTransport(code), {
      config: this.config,
      autoLoop: this.autoLoop,
      seed: randomBytes(4).readUInt32BE(0),
    })
    room.onEmpty = () => {
      room.stop()
      this.rooms.delete(code)
    }
    this.rooms.set(code, room)
    const playerId = randomUUID()
    room.addPlayer(playerId)
    this.bindSocket(ws, code, playerId)
    const token = this.issueToken(code, playerId)
    this.send(ws, { t: 'room_created', code, playerId, token, players: room.publicPlayers() })
  }

  private joinRoom(ws: WebSocket, msg: Record<string, unknown>): void {
    const code = typeof msg.code === 'string' ? msg.code.toUpperCase() : ''
    const room = this.rooms.get(code)
    if (!room) {
      this.send(ws, { t: 'error', code: 'room_not_found', message: 'room not found' })
      return
    }
    if (!room.canJoin()) {
      this.send(ws, { t: 'error', code: 'room_full', message: 'room full or game in progress' })
      return
    }
    const playerId = randomUUID()
    const added = room.addPlayer(playerId)
    if (!added) {
      this.send(ws, { t: 'error', code: 'room_full', message: 'room full' })
      return
    }
    this.bindSocket(ws, code, playerId)
    const token = this.issueToken(code, playerId)
    this.send(ws, { t: 'joined', playerId, token, players: room.publicPlayers() })
  }

  private startGame(ws: WebSocket): void {
    const b = this.socketBinding.get(ws)
    if (!b || !b.roomCode) {
      this.send(ws, { t: 'error', code: 'not_in_room', message: 'not in a room' })
      return
    }
    const room = this.rooms.get(b.roomCode)
    if (!room) {
      this.send(ws, { t: 'error', code: 'room_not_found', message: 'room not found' })
      return
    }
    const res = room.startGame()
    if (!res.ok) this.send(ws, { t: 'error', code: res.error ?? 'start_failed', message: res.error ?? 'start failed' })
  }

  private playAgain(ws: WebSocket): void {
    const b = this.socketBinding.get(ws)
    if (!b || !b.roomCode || !b.playerId) {
      this.send(ws, { t: 'error', code: 'not_in_room', message: 'not in a room' })
      return
    }
    const room = this.rooms.get(b.roomCode)
    if (!room) {
      this.send(ws, { t: 'error', code: 'room_not_found', message: 'room not found' })
      return
    }
    const res = room.playAgain(b.playerId)
    if (!res.ok) this.send(ws, { t: 'error', code: res.error ?? 'play_again_failed', message: res.error ?? 'play again failed' })
  }

  private handleInput(ws: WebSocket, msg: Record<string, unknown>): void {
    const b = this.socketBinding.get(ws)
    if (!b || !b.roomCode || !b.playerId) return
    const room = this.rooms.get(b.roomCode)
    if (!room) return
    room.queueInput(b.playerId, msg.seq as number, msg.dir as 'up' | 'down' | 'left' | 'right' | 'none', msg.bomb === true)
  }

  private handleReconnect(ws: WebSocket, msg: Record<string, unknown>): void {
    const code = typeof msg.code === 'string' ? msg.code.toUpperCase() : ''
    const token = typeof msg.token === 'string' ? msg.token : ''
    const tok = this.tokens.get(token)
    const now = Date.now()
    if (!tok || tok.roomCode !== code || now > tok.expiresAt) {
      this.send(ws, { t: 'error', code: 'invalid_token', message: 'invalid or expired token' })
      return
    }
    this.tokens.delete(token) // 单次使用
    const room = this.rooms.get(code)
    if (!room) {
      this.send(ws, { t: 'error', code: 'room_not_found', message: 'room not found' })
      return
    }
    if (!room.hasPlayer(tok.playerId)) {
      this.send(ws, { t: 'error', code: 'invalid_token', message: 'unknown player' })
      return
    }
    this.bindSocket(ws, code, tok.playerId)
    room.reconnectPlayer(tok.playerId)
  }

  private bindSocket(ws: WebSocket, roomCode: string, playerId: string): void {
    const b = this.socketBinding.get(ws) ?? {}
    if (b.roomCode && b.playerId) {
      const oldKey = b.roomCode + ':' + b.playerId
      if (this.playerSocket.get(oldKey) === ws) this.playerSocket.delete(oldKey)
    }
    b.roomCode = roomCode
    b.playerId = playerId
    this.socketBinding.set(ws, b)
    this.playerSocket.set(roomCode + ':' + playerId, ws)
  }

  private makeTransport(code: string): PlayerTransport {
    const sendTo = (playerId: string, msg: unknown) => {
      const ws = this.playerSocket.get(code + ':' + playerId)
      if (ws && ws.readyState === WebSocket.OPEN) this.send(ws, msg)
    }
    return {
      send: sendTo,
      broadcast: (msg) => {
        for (const [ws, b] of this.socketBinding) {
          if (b.roomCode === code) sendTo(b.playerId ?? '', msg)
        }
      },
      broadcastExcept: (playerId, msg) => {
        for (const [ws, b] of this.socketBinding) {
          if (b.roomCode === code && b.playerId !== playerId) sendTo(b.playerId ?? '', msg)
        }
      },
    }
  }

  private issueToken(roomCode: string, playerId: string): string {
    const token = randomBytes(16).toString('hex')
    this.tokens.set(token, { roomCode, playerId, expiresAt: Date.now() + this.config.reconnectTokenTtlMs })
    return token
  }

  private genRoomCode(): string {
    const alphabet = this.config.roomCodeAlphabet
    let code = ''
    do {
      const bytes = randomBytes(this.config.roomCodeLength)
      code = ''
      for (let i = 0; i < this.config.roomCodeLength; i++) code += alphabet[bytes[i] % alphabet.length]
    } while (this.rooms.has(code))
    return code
  }

  private send(ws: WebSocket, msg: unknown): void {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
  }
}
