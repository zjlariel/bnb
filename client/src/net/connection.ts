// 底层 WebSocket 封装：单条连接的打开 / 收发 / 关闭，JSON 信封编解码。
// 不做业务状态机；重连编排在 NetClient 层。

export interface ConnectionCallbacks {
  onOpen: () => void
  onClose: (code: number) => void
  onError: () => void
  onMessage: (msg: unknown) => void
}

export class Connection {
  private ws: WebSocket | null = null
  private url = ''
  private closedByUs = false

  constructor(private readonly cb: ConnectionCallbacks) {}

  open(url: string): void {
    this.close()
    this.closedByUs = false
    this.url = url
    const ws = new WebSocket(url)
    this.ws = ws
    ws.onopen = () => this.cb.onOpen()
    ws.onmessage = (ev: MessageEvent) => {
      let msg: unknown
      try {
        msg = JSON.parse(String(ev.data))
      } catch {
        return // 非法 JSON 静默丢弃
      }
      this.cb.onMessage(msg)
    }
    ws.onclose = (ev: CloseEvent) => {
      this.ws = null
      this.cb.onClose(ev.code)
    }
    ws.onerror = () => this.cb.onError()
  }

  get isOpen(): boolean {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN
  }

  send(msg: unknown): void {
    if (this.isOpen) this.ws?.send(JSON.stringify(msg))
  }

  close(): void {
    if (this.ws) {
      this.closedByUs = true
      const ws = this.ws
      this.ws = null
      ws.onclose = null
      try {
        ws.close()
      } catch {
        /* ignore */
      }
    }
  }

  /** 模拟网络中断：直接终止底层连接并让 onclose 正常触发（供断线重连验证）。 */
  simulateDrop(): void {
    if (this.ws) {
      this.closedByUs = false
      try {
        this.ws.close()
      } catch {
        /* ignore */
      }
    }
  }
}
