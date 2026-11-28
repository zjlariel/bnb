// 大厅场景：建房 / 入房（房间码）/ 开局，展示房间码与成员列表。
// 只做界面与消息转发，胜负与规则一律由服务端消息驱动。

import Phaser from 'phaser'
import { NetClient } from '../net/client'
import { CLIENT_CONFIG } from '../config'
import { makeButton, makeText } from '../render/ui'
import type { PlayerPublic, S2CMessage } from '@bnb/shared'

export class LobbyScene extends Phaser.Scene {
  private net!: NetClient
  private statusText!: Phaser.GameObjects.Text
  private codeText!: Phaser.GameObjects.Text
  private roomCodeText!: Phaser.GameObjects.Text
  private playerListText!: Phaser.GameObjects.Text
  private noticeText!: Phaser.GameObjects.Text

  private createBtn!: Phaser.GameObjects.Container
  private joinBtn!: Phaser.GameObjects.Container
  private startBtn!: Phaser.GameObjects.Container
  private roomPanel!: Phaser.GameObjects.Container

  private enteringCode = false
  private code = ''
  private players: PlayerPublic[] = []

  constructor() {
    super('LobbyScene')
  }

  create(): void {
    const c = CLIENT_CONFIG
    const W = Number(this.game.config.width)
    this.net = this.registry.get('net') as NetClient

    makeText(this, W / 2, 60, 'bnb 泡泡堂式对战', '28px', '#ffffff')
    this.statusText = makeText(this, W / 2, 100, '正在连接服务端…', '16px')

    this.createBtn = makeButton(this, W / 2 - 130, 200, 220, 56, '创建房间', () => this.net.createRoom())
    this.joinBtn = makeButton(this, W / 2 + 130, 200, 220, 56, '加入房间', () => this.beginCodeEntry())

    this.codeText = makeText(this, W / 2, 280, '', '26px', '#ffd43b').setVisible(false)
    this.noticeText = makeText(this, W / 2, 330, '', '15px', '#ff6b6b')

    // 房间面板（建房/入房后显示）
    this.roomPanel = this.add.container(0, 0).setVisible(false)
    this.roomCodeText = makeText(this, W / 2, 170, '', '24px', '#ffd43b')
    this.playerListText = makeText(this, W / 2, 230, '', '17px')
    this.startBtn = makeButton(this, W / 2, 320, 220, 56, '开始游戏', () => this.net.startGame(), 0x2f6b3a)
    this.roomPanel.add([this.roomCodeText, this.playerListText, this.startBtn])

    this.setupKeyboard()
    this.subscribe()
    this.refreshStatus(this.net.status)
  }

  private setupKeyboard(): void {
    this.input.keyboard?.on('keydown', (event: KeyboardEvent) => {
      if (!this.enteringCode) return
      if (event.key === 'Escape') {
        this.enteringCode = false
        this.codeText.setVisible(false)
        this.code = ''
        return
      }
      if (event.key === 'Backspace') {
        this.code = this.code.slice(0, -1)
        this.renderCode()
        return
      }
      if (event.key === 'Enter') {
        if (this.code.length >= 4) {
          this.enteringCode = false
          this.codeText.setVisible(false)
          this.net.joinRoom(this.code)
          this.code = ''
        }
        return
      }
      if (event.key.length === 1 && /[a-zA-Z0-9]/.test(event.key) && this.code.length < 6) {
        this.code += event.key.toUpperCase()
        this.renderCode()
      }
    })
  }

  private beginCodeEntry(): void {
    this.enteringCode = true
    this.code = ''
    this.renderCode()
    this.codeText.setVisible(true)
  }

  private renderCode(): void {
    this.codeText.setText('房间码：' + this.code + (this.code.length < 6 ? '_'.repeat(6 - this.code.length) : ''))
  }

  private subscribe(): void {
    this.net.on('room_created', (raw) => {
      const m = raw as Extract<S2CMessage, { t: 'room_created' }>
      this.players = m.players
      this.showRoom(m.code)
      this.notice('房间已创建，等待其他玩家…')
    })
    this.net.on('joined', (raw) => {
      const m = raw as Extract<S2CMessage, { t: 'joined' }>
      this.players = m.players
      this.showRoom(this.net.session?.code ?? '')
      this.notice('已加入房间，等待开局…')
    })
    this.net.on('player_list', (raw) => {
      const m = raw as Extract<S2CMessage, { t: 'player_list' }>
      this.players = m.players
      this.renderRoom()
    })
    this.net.on('game_start', (raw) => {
      const m = raw as Extract<S2CMessage, { t: 'game_start' }>
      this.scene.start('GameScene', { map: m.map, players: m.players, seed: m.seed })
    })
    this.net.on('error', (raw) => {
      const m = raw as Extract<S2CMessage, { t: 'error' }>
      this.notice(`${m.code}: ${m.message}`)
    })
    this.net.onStatus((status) => this.refreshStatus(status))
  }

  private showRoom(code: string): void {
    this.createBtn.setVisible(false)
    this.joinBtn.setVisible(false)
    this.roomPanel.setVisible(true)
    this.roomCodeText.setText('房间码：' + code)
    this.renderRoom()
  }

  private renderRoom(): void {
    const n = this.players.length
    const names = this.players.map((p) => p.id.slice(0, 4)).join(' · ')
    this.playerListText.setText(`成员（${n}/4）：${names}`)
    this.startBtn.setVisible(n >= 2)
    if (n < 2) this.notice('至少 2 人才能开局')
  }

  private notice(text: string): void {
    this.noticeText.setText(text)
  }

  private refreshStatus(status: NetClient['status']): void {
    switch (status) {
      case 'connecting':
        this.statusText.setText('正在连接服务端…')
        break
      case 'connected':
        this.statusText.setText('已连接，请创建或加入房间')
        break
      case 'in_lobby':
        this.statusText.setText('已在房间')
        break
      case 'disconnected':
        this.statusText.setText('连接已断开（刷新页面重新加入）')
        this.notice('连接已断开')
        break
      default:
        break
    }
  }
}
