// 网络客户端：连接生命周期、房间会话（房间码 / 玩家 id / 重连令牌）、
// 输入序号递增发送、快照/事件路由、断线自动重连编排。
// 胜负与规则判定一律只认服务端消息，本层不做任何本地结算。

import { Connection } from './connection'
import { CLIENT_CONFIG } from '../config'
import type { S2CMessage, Dir } from '@bnb/shared'

export type ClientStatus =
  | 'connecting' // 初始连接中
  | 'connected' // 已连接，尚未入房
  | 'in_lobby' // 已在房间（等待开局）
  | 'playing' // 对局中
  | 'over' // 结算
  | 'reconnecting' // 断线重连中
  | 'disconnected' // 已断开（放弃 / 手动 / 大厅断线）

export interface RoomSession {
  code: string
  playerId: string
  token: string
}

type Handler = (msg: unknown) => void

export class NetClient {
  private conn: Connection
  private url = ''
  session: RoomSession | null = null
  status: ClientStatus = 'connecting'

  private seq = 0
  private pendingCode = ''
  private handlers = new Map<string, Set<Handler>>()

  private manualClose = false
  private reconnectAttempt = 0
  private reconnectDeadlineAt = 0
  private reconnectTimer: number | null = null
  private reconnectProbeTimer: number | null = null

  private statusListeners = new Set<(status: ClientStatus) => void>()

  constructor() {
    this.conn = new Connection({
      onOpen: () => this.handleOpen(),
      onClose: () => this.handleClose(),
      onError: () => {
        /* 由 onClose 统一处理 */
      },
      onMessage: (msg) => this.dispatch(msg),
    })
  }

  // —— 连接与房间操作 ——

  connect(url: string): void {
    this.url = url
    this.manualClose = false
    this.setStatus('connecting')
    this.conn.open(url)
  }

  createRoom(): void {
    this.conn.send({ t: 'create_room' })
  }

  joinRoom(code: string): void {
    this.pendingCode = code.trim().toUpperCase()
    this.conn.send({ t: 'join_room', code: this.pendingCode })
  }

  startGame(): void {
    this.conn.send({ t: 'start_game' })
  }

  playAgain(): void {
    this.conn.send({ t: 'play_again' })
  }

  /** 每条真实意图发送一个带递增序号的消息；仅在已入房且有会话时发送。 */
  sendInput(dir: Dir, bomb: boolean): void {
    if (!this.session || !this.conn.isOpen) return
    if (this.status !== 'playing') return
    this.conn.send({ t: 'input', seq: this.seq++, dir, bomb })
  }

  disconnect(): void {
    this.manualClose = true
    this.clearReconnectTimers()
    this.conn.close()
    this.session = null
    this.setStatus('disconnected')
  }

  /** 模拟掉线（触发自动重连），供手动/自动化验证断线重连链路。 */
  simulateDrop(): void {
    if (this.session && (this.status === 'playing' || this.status === 'over')) {
      this.conn.simulateDrop()
    }
  }

  // —— 订阅 ——

  on(type: S2CMessage['t'], handler: Handler): () => void {
    let set = this.handlers.get(type)
    if (!set) {
      set = new Set()
      this.handlers.set(type, set)
    }
    set.add(handler)
    return () => set?.delete(handler)
  }

  onStatus(listener: (status: ClientStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  // —— 内部：连接生命周期 ——

  private handleOpen(): void {
    if (this.status === 'reconnecting' && this.session) {
      // 新 socket 就绪，立即凭短期令牌重连（单次使用）
      this.conn.send({ t: 'reconnect', code: this.session.code, token: this.session.token })
      this.armReconnectProbe()
      return
    }
    this.setStatus('connected')
  }

  private handleClose(): void {
    if (this.manualClose) return
    const inSeat = this.session && (this.status === 'playing' || this.status === 'over')
    if (inSeat) {
      this.beginReconnect()
      return
    }
    // 大厅 / 未入房断线：服务端已移除席位，回到已断开，需重新建房/入房
    if (this.status === 'in_lobby' || this.status === 'connected' || this.status === 'connecting') {
      this.session = null
      this.setStatus('disconnected')
    }
  }

  private beginReconnect(): void {
    if (this.status === 'reconnecting') return
    this.reconnectAttempt = 0
    this.reconnectDeadlineAt = Date.now() + CLIENT_CONFIG.reconnect.totalDeadlineMs
    this.setStatus('reconnecting')
    this.scheduleReconnect(CLIENT_CONFIG.reconnect.initialDelayMs)
  }

  private scheduleReconnect(delayMs: number): void {
    this.clearReconnectTimers()
    this.reconnectTimer = window.setTimeout(() => this.attemptReconnect(), delayMs)
  }

  private attemptReconnect(): void {
    this.reconnectTimer = null
    if (this.manualClose || this.status !== 'reconnecting') return
    if (Date.now() > this.reconnectDeadlineAt || this.reconnectAttempt >= CLIENT_CONFIG.reconnect.maxAttempts) {
      this.giveUp()
      return
    }
    this.reconnectAttempt += 1
    // 重开 socket；open 后由 handleOpen 发送 reconnect
    this.conn.open(this.url)
  }

  private armReconnectProbe(): void {
    // 若 reconnect 发出后一段时间仍未收到快照，视为失败，重试
    this.clearProbe()
    this.reconnectProbeTimer = window.setTimeout(() => {
      this.reconnectProbeTimer = null
      if (this.status !== 'reconnecting') return
      const delay =
        Math.min(
          CLIENT_CONFIG.reconnect.initialDelayMs *
            Math.pow(CLIENT_CONFIG.reconnect.backoffFactor, this.reconnectAttempt),
          CLIENT_CONFIG.reconnect.maxDelayMs,
        )
      this.scheduleReconnect(delay)
    }, 1500)
  }

  private giveUp(): void {
    this.clearReconnectTimers()
    this.setStatus('disconnected')
  }

  private clearProbe(): void {
    if (this.reconnectProbeTimer !== null) {
      window.clearTimeout(this.reconnectProbeTimer)
      this.reconnectProbeTimer = null
    }
  }

  private clearReconnectTimers(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.clearProbe()
  }

  // —— 内部：消息分发 ——

  private dispatch(raw: unknown): void {
    const msg = raw as { t?: string } | null
    if (!msg || typeof msg.t !== 'string') return
    this.applySessionState(msg.t, raw)

    const set = this.handlers.get(msg.t)
    if (set) for (const h of set) h(raw)
  }

  // 依据服务端消息推进本地会话状态（不判胜负，只记录阶段）
  private applySessionState(t: string, raw: unknown): void {
    const m = raw as Record<string, unknown>
    switch (t) {
      case 'room_created':
        this.session = { code: m.code as string, playerId: m.playerId as string, token: m.token as string }
        this.setStatus('in_lobby')
        break
      case 'joined':
        if (this.session) this.session.playerId = m.playerId as string
        else this.session = { code: this.pendingCode, playerId: m.playerId as string, token: m.token as string }
        this.session.code = this.pendingCode
        this.session.token = m.token as string
        this.setStatus('in_lobby')
        break
      case 'game_start':
        this.clearReconnectTimers()
        this.setStatus('playing')
        break
      case 'snapshot':
        if (this.status === 'reconnecting') {
          this.clearReconnectTimers()
          this.setStatus('playing')
        }
        break
      case 'game_over':
        this.clearReconnectTimers()
        this.setStatus('over')
        break
      case 'error':
        if (m.code === 'invalid_token' || m.code === 'room_not_found') {
          if (this.status === 'reconnecting') this.giveUp()
        }
        break
      default:
        break
    }
  }

  private setStatus(status: ClientStatus): void {
    if (this.status === status) return
    this.status = status
    for (const l of this.statusListeners) l(status)
  }
}
