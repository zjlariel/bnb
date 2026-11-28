// 对战场景：渲染地图 / 玩家 / 水泡 / 水流，处理输入，快照插值与本地校正，结算与再来一局。
// 胜负、受困、淘汰、断线席位等一律以服务端快照为准，本场景不做任何本地规则结算。

import Phaser from 'phaser'
import { NetClient } from '../net/client'
import { CLIENT_CONFIG } from '../config'
import {
  SnapshotBuffer,
  Snapshot,
  SyncConfig,
  LocalState,
  sampleSnapshot,
  interpolatePlayer,
  tryPredictMove,
  reconcileLocal,
  applyMapDiff,
  occupiedCells,
  cellKey,
} from '../net/sync'
import { makeButton, makeText } from '../render/ui'
import { DEFAULT_CONFIG, TileKind } from '@bnb/shared'
import type { MapGrid, PlayerPublic, Dir, S2CMessage } from '@bnb/shared'

interface PlayerSprite {
  body: Phaser.GameObjects.Image
  trapped: Phaser.GameObjects.Image
}

interface GameStartData {
  map: MapGrid
  players: PlayerPublic[]
  seed: number
}

const DIR_ROTATION: Record<Dir, number> = {
  none: 0,
  up: 0,
  down: Math.PI,
  left: -Math.PI / 2,
  right: Math.PI / 2,
}

export class GameScene extends Phaser.Scene {
  private net!: NetClient
  private syncCfg!: SyncConfig
  private buffer!: SnapshotBuffer

  private map: MapGrid | null = null
  private mapY = CLIENT_CONFIG.hudHeight
  private ts = CLIENT_CONFIG.tileSize
  private speedPxPerMs = CLIENT_CONFIG.localPixelSpeed / 1000

  private staticLayer!: Phaser.GameObjects.Container
  private crates = new Map<string, Phaser.GameObjects.Image>()
  private bombs = new Map<string, Phaser.GameObjects.Image>()
  private blasts = new Map<string, Phaser.GameObjects.Image>()
  private playerSprites = new Map<string, PlayerSprite>()

  private occupied = new Set<string>()
  private local: LocalState | null = null
  private renderFrame = 0
  private targetRenderFrame = 0
  private heldDir: Dir = 'none'
  private myId = ''

  private keys!: {
    up: Phaser.Input.Keyboard.Key
    down: Phaser.Input.Keyboard.Key
    left: Phaser.Input.Keyboard.Key
    right: Phaser.Input.Keyboard.Key
    space: Phaser.Input.Keyboard.Key
  }

  private hudRoom!: Phaser.GameObjects.Text
  private hudStatus!: Phaser.GameObjects.Text
  private overlay!: Phaser.GameObjects.Container
  private overlayTitle!: Phaser.GameObjects.Text
  private overlayHint!: Phaser.GameObjects.Text
  private playAgainBtn!: Phaser.GameObjects.Container

  constructor() {
    super('GameScene')
  }

  create(data?: GameStartData): void {
    this.net = this.registry.get('net') as NetClient
    this.myId = this.net.session?.playerId ?? ''
    this.syncCfg = {
      moveFramesPerCell: DEFAULT_CONFIG.moveFramesPerCell,
      tickMs: DEFAULT_CONFIG.tickMs,
      interpDelayFrames: CLIENT_CONFIG.interpDelayFrames,
      bufferFrames: CLIENT_CONFIG.bufferFrames,
    }
    this.buffer = new SnapshotBuffer(this.syncCfg)

    this.buildHud()
    this.buildOverlay()

    this.keys = {
      up: this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.UP),
      down: this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.DOWN),
      left: this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.LEFT),
      right: this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.RIGHT),
      space: this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.SPACE),
    }

    this.subscribe()

    // 大厅转场过来的首个 game_start（避免订阅前丢失该条消息）
    if (data?.map) this.handleGameStart(data.map, data.players)
  }

  // —— 构建 UI ——

  private buildHud(): void {
    const c = CLIENT_CONFIG
    this.add.rectangle(0, 0, Number(this.game.config.width), c.hudHeight, c.colors.hudBg).setOrigin(0, 0)
    this.hudRoom = makeText(this, 14, c.hudHeight / 2, '', '16px').setOrigin(0, 0.5)
    this.hudStatus = makeText(this, Number(this.game.config.width) - 14, c.hudHeight / 2, '对局中', '16px').setOrigin(1, 0.5)
  }

  private buildOverlay(): void {
    const c = CLIENT_CONFIG
    const W = Number(this.game.config.width)
    const H = Number(this.game.config.height)
    const dim = this.add.rectangle(0, 0, W, H, 0x000000, 0.72).setOrigin(0, 0)
    this.overlayTitle = makeText(this, W / 2, H / 2 - 70, '', '34px', '#ffd43b')
    this.overlayHint = makeText(this, W / 2, H / 2 - 20, '', '16px')
    this.playAgainBtn = makeButton(this, W / 2, H / 2 + 50, 220, 56, '再来一局', () => this.requestPlayAgain(), 0x2f6b3a)
    this.overlay = this.add.container(0, 0, [dim, this.overlayTitle, this.overlayHint, this.playAgainBtn]).setVisible(false)
    this.overlay.setDepth(100)
  }

  // —— 订阅 ——

  private subscribe(): void {
    this.net.on('game_start', (raw) => {
      const m = raw as Extract<S2CMessage, { t: 'game_start' }>
      this.handleGameStart(m.map, m.players)
    })
    this.net.on('snapshot', (raw) => this.handleSnapshot(raw as Snapshot))
    this.net.on('game_over', (raw) => {
      const m = raw as Extract<S2CMessage, { t: 'game_over' }>
      this.handleGameOver(m.winnerId)
    })
    this.net.on('error', (raw) => {
      const m = raw as Extract<S2CMessage, { t: 'error' }>
      this.hudStatus.setText('错误：' + m.code)
    })
    this.net.onStatus((status) => {
      if (status === 'reconnecting') this.hudStatus.setText('断线重连中…')
      else if (status === 'disconnected') this.hudStatus.setText('连接已断开')
      else if (status === 'playing') this.hudStatus.setText('对局中')
      else if (status === 'over') this.hudStatus.setText('结算')
    })
  }

  // —— 开局 / 重置 ——

  private handleGameStart(map: MapGrid, players: PlayerPublic[]): void {
    this.heldDir = 'none'
    this.renderFrame = 0
    this.targetRenderFrame = 0
    this.occupied = new Set()
    this.buffer = new SnapshotBuffer(this.syncCfg)
    this.clearDynamic()

    this.loadMap(map)
    this.ensurePlayerSprites(players)

    const me = players.find((p) => p.id === this.myId)
    const spawn = me?.pos ?? map.spawns[0] ?? { x: 1, y: 1 }
    this.local = { cell: { ...spawn }, dir: 'none', moveCooldownMs: 0, trapped: false, alive: true, connected: true }
    const sprite = this.playerSprites.get(this.myId)
    if (sprite) {
      sprite.body.setPosition((spawn.x + 0.5) * this.ts, this.mapY + (spawn.y + 0.5) * this.ts)
      sprite.body.setVisible(true)
      sprite.trapped.setVisible(false)
    }

    this.overlay.setVisible(false)
    this.hudRoom.setText('房间 ' + (this.net.session?.code ?? ''))
    this.hudStatus.setText('对局中')
  }

  private loadMap(map: MapGrid): void {
    // 重建前先清理旧的动态箱子（箱子直接挂在场景上，不在 staticLayer 内）
    for (const img of this.crates.values()) img.destroy()
    this.crates.clear()
    this.map = map
    this.staticLayer?.destroy(true)
    this.staticLayer = this.add.container(0, 0)

    for (let y = 0; y < map.height; y++) {
      for (let x = 0; x < map.width; x++) {
        const t = map.tiles[y * map.width + x]
        const px = (x + 0.5) * this.ts
        const py = this.mapY + (y + 0.5) * this.ts
        const checker = (x + y) % 2 === 0 ? 'floor' : 'floor_alt'
        this.staticLayer.add(this.add.image(px, py, checker))
        if (t === TileKind.SolidWall) this.staticLayer.add(this.add.image(px, py, 'wall'))
        else if (t === TileKind.Crate) {
          const img = this.add.image(px, py, 'crate')
          this.crates.set(cellKey(x, y), img)
        }
      }
    }
  }

  private clearDynamic(): void {
    for (const img of this.crates.values()) img.destroy()
    for (const img of this.bombs.values()) img.destroy()
    for (const img of this.blasts.values()) img.destroy()
    for (const s of this.playerSprites.values()) {
      s.body.destroy()
      s.trapped.destroy()
    }
    this.crates.clear()
    this.bombs.clear()
    this.blasts.clear()
    this.playerSprites.clear()
  }

  private ensurePlayerSprites(players: PlayerPublic[]): void {
    for (const p of players) {
      if (this.playerSprites.has(p.id)) continue
      const idx = this.playerIndex(p.id)
      const tint = CLIENT_CONFIG.playerPalette[idx % CLIENT_CONFIG.playerPalette.length]
      const body = this.add.image(0, 0, 'player').setTint(tint).setDepth(5)
      const trapped = this.add.image(0, 0, 'trapped').setDepth(6).setVisible(false)
      this.playerSprites.set(p.id, { body, trapped })
    }
  }

  private playerIndex(id: string): number {
    let h = 0
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
    return h
  }

  // —— 快照 ——

  private handleSnapshot(s: Snapshot): void {
    if (!this.map) return

    // 重连 / 全量恢复：整体重建地图与成员，并清空断线前的旧快照缓冲
    if (s.map) {
      this.loadMap(s.map)
      this.ensurePlayerSprites(s.players)
      this.buffer = new SnapshotBuffer(this.syncCfg)
      this.renderFrame = 0
      this.targetRenderFrame = 0
    }

    // 增量箱子破坏
    if (s.mapDiff && s.mapDiff.length > 0) {
      const changed = applyMapDiff(this.map, s.mapDiff)
      for (const c of changed) {
        this.crates.get(cellKey(c.x, c.y))?.destroy()
        this.crates.delete(cellKey(c.x, c.y))
      }
    }

    this.buffer.push(s)
    this.occupied = occupiedCells(s, this.myId)
    this.targetRenderFrame = this.buffer.renderFrame()

    const me = s.players.find((p) => p.id === this.myId)
    if (me && this.local) {
      this.local = reconcileLocal(
        this.local,
        { pos: me.pos, alive: me.alive, trapped: me.trapped, connected: me.connected },
        this.map,
        this.occupied,
      )
    }
  }

  // —— 结算 ——

  private handleGameOver(winnerId: string | null): void {
    let title: string
    if (winnerId === 'draw') title = '平局'
    else if (winnerId === this.myId) title = '你赢了！'
    else title = '玩家 ' + (winnerId ?? '').slice(0, 4) + ' 获胜'
    this.overlayTitle.setText(title)
    this.overlayHint.setText('')
    this.playAgainBtn.setVisible(true)
    this.overlay.setVisible(true)
    this.hudStatus.setText('结算')
  }

  private requestPlayAgain(): void {
    this.net.playAgain()
    this.playAgainBtn.setVisible(false)
    this.overlayHint.setText('已请求再来一局，等待服务端…')
  }

  // —— 输入 ——

  private readInput(): void {
    const k = this.keys
    let dir: Dir = 'none'
    if (k.left.isDown) dir = 'left'
    else if (k.right.isDown) dir = 'right'
    else if (k.up.isDown) dir = 'up'
    else if (k.down.isDown) dir = 'down'
    const bomb = Phaser.Input.Keyboard.JustDown(k.space)

    const dirChanged = dir !== this.heldDir
    const canAct = this.local !== null && this.local.alive && !this.local.trapped && this.local.connected
    if (canAct && (dirChanged || bomb)) {
      this.net.sendInput(dir, bomb)
    }
    this.heldDir = dir
    if (this.local) this.local.dir = dir
  }

  // —— 每帧更新 ——

  update(_time: number, delta: number): void {
    if (!this.map || !this.local) return
    this.readInput()

    const snap = this.buffer.latest()
    if (!snap) return

    // 推进渲染帧（20Hz 追逐 latest-1），供远端插值
    if (this.targetRenderFrame > this.renderFrame) {
      this.renderFrame = Math.min(this.targetRenderFrame, this.renderFrame + delta / this.syncCfg.tickMs)
    }

    this.updateLocal(delta, snap)
    this.updateRemote()
    this.renderBombsBlasts(snap)
  }

  private updateLocal(delta: number, snap: Snapshot): void {
    if (!this.local) return
    // 仅对局中推进本地预测；结算/重连期间冻结本地角色（跟随权威快照）。
    if (this.net.status === 'playing') {
      this.local = tryPredictMove(this.local, this.map!, this.occupied, delta, this.syncCfg)
    }
    const local = this.local
    const sprite = this.playerSprites.get(this.myId)
    if (!sprite) return

    const alive = local.alive
    sprite.body.setVisible(alive)
    sprite.trapped.setVisible(alive && local.trapped)
    sprite.body.setAlpha(local.connected ? 1 : 0.45)
    sprite.body.setTint(local.trapped ? 0x99ccff : 0xffffff)
    sprite.body.setRotation(DIR_ROTATION[local.dir])
    if (local.trapped) sprite.trapped.setAlpha(0.7 + 0.3 * Math.sin(this.time.now / 120))
    else sprite.trapped.setAlpha(1)

    // 像素平滑走向预测格中心（固定速度，绝不瞬移）
    const tx = (local.cell.x + 0.5) * this.ts
    const ty = this.mapY + (local.cell.y + 0.5) * this.ts
    const step = this.speedPxPerMs * delta
    const dx = tx - sprite.body.x
    const dy = ty - sprite.body.y
    const dist = Math.hypot(dx, dy)
    if (dist <= step || dist < 0.5) {
      sprite.body.setPosition(tx, ty)
    } else {
      sprite.body.x += (dx / dist) * step
      sprite.body.y += (dy / dist) * step
    }
    sprite.trapped.setPosition(sprite.body.x, sprite.body.y)
  }

  private updateRemote(): void {
    const sample = sampleSnapshot(this.buffer.snapshots, this.renderFrame)
    if (!sample) return
    const { a, b, alpha } = sample
    const amap = new Map(a.players.map((p) => [p.id, p]))
    const bmap = b ? new Map(b.players.map((p) => [p.id, p])) : new Map<string, PlayerPublic>()
    const latest = this.buffer.latest()
    const lmap = latest ? new Map(latest.players.map((p) => [p.id, p])) : new Map<string, PlayerPublic>()

    for (const [id, sprite] of this.playerSprites) {
      if (id === this.myId) continue
      const cur = lmap.get(id)
      if (!cur || !cur.alive) {
        sprite.body.setVisible(false)
        sprite.trapped.setVisible(false)
        continue
      }
      sprite.body.setVisible(true)
      const pos = interpolatePlayer(amap.get(id), bmap.get(id), alpha)
      if (pos) sprite.body.setPosition((pos.x + 0.5) * this.ts, this.mapY + (pos.y + 0.5) * this.ts)
      sprite.body.setAlpha(cur.connected ? 1 : 0.45)
      sprite.body.setTint(cur.trapped ? 0x99ccff : 0xffffff)
      sprite.body.setRotation(DIR_ROTATION[this.inferDir(amap.get(id), bmap.get(id))])
      sprite.trapped.setPosition(sprite.body.x, sprite.body.y)
      sprite.trapped.setVisible(cur.trapped)
    }
  }

  // 由两帧位置推断朝向（用于旋转指示）
  private inferDir(a: PlayerPublic | undefined, b: PlayerPublic | undefined): Dir {
    if (!a || !b) return 'none'
    const dx = b.pos.x - a.pos.x
    const dy = b.pos.y - a.pos.y
    if (dx > 0) return 'right'
    if (dx < 0) return 'left'
    if (dy > 0) return 'down'
    if (dy < 0) return 'up'
    return 'none'
  }

  private renderBombsBlasts(snap: Snapshot): void {
    // 水泡
    const seenBombs = new Set<string>()
    for (const b of snap.bombs) {
      seenBombs.add(b.id)
      let img = this.bombs.get(b.id)
      if (!img) {
        img = this.add.image(0, 0, 'bomb').setDepth(4)
        this.bombs.set(b.id, img)
      }
      img.setPosition((b.pos.x + 0.5) * this.ts, this.mapY + (b.pos.y + 0.5) * this.ts)
      const remain = b.explodeFrame - snap.frame
      img.setScale(remain <= 10 ? 1.15 + 0.08 * Math.sin(this.time.now / 60) : 1)
    }
    for (const [id, img] of this.bombs) {
      if (!seenBombs.has(id)) {
        img.destroy()
        this.bombs.delete(id)
      }
    }

    // 水流
    const seenBlasts = new Set<string>()
    for (const bl of snap.blasts) {
      const key = cellKey(bl.pos.x, bl.pos.y)
      seenBlasts.add(key)
      let img = this.blasts.get(key)
      if (!img) {
        img = this.add.image(0, 0, 'blast').setDepth(3).setAlpha(CLIENT_CONFIG.blastAlpha)
        this.blasts.set(key, img)
      }
      img.setPosition((bl.pos.x + 0.5) * this.ts, this.mapY + (bl.pos.y + 0.5) * this.ts)
    }
    for (const [key, img] of this.blasts) {
      if (!seenBlasts.has(key)) {
        img.destroy()
        this.blasts.delete(key)
      }
    }
  }
}
