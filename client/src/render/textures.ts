// 占位素材：用 Phaser Graphics 程序化生成全部纹理，首版不依赖外部图片/音频。
// 尺寸与配色集中取自 CLIENT_CONFIG。

import Phaser from 'phaser'
import { CLIENT_CONFIG } from '../config'

export function generateTextures(scene: Phaser.Scene): void {
  const ts = CLIENT_CONFIG.tileSize
  const c = CLIENT_CONFIG.colors
  const pr = CLIENT_CONFIG.playerRadius
  const br = CLIENT_CONFIG.bombRadius

  // 地板（两种明度，棋盘格）
  if (!scene.textures.exists('floor')) {
    const g = scene.make.graphics({ x: 0, y: 0 }, false)
    g.fillStyle(c.floor, 1).fillRect(0, 0, ts, ts)
    g.lineStyle(1, c.floorAlt, 0.6).strokeRect(0, 0, ts, ts)
    g.generateTexture('floor', ts, ts)
    g.destroy()
  }
  if (!scene.textures.exists('floor_alt')) {
    const g = scene.make.graphics({ x: 0, y: 0 }, false)
    g.fillStyle(c.floorAlt, 1).fillRect(0, 0, ts, ts)
    g.lineStyle(1, c.floor, 0.5).strokeRect(0, 0, ts, ts)
    g.generateTexture('floor_alt', ts, ts)
    g.destroy()
  }

  // 固定墙（不可破坏）
  if (!scene.textures.exists('wall')) {
    const g = scene.make.graphics({ x: 0, y: 0 }, false)
    g.fillStyle(c.wall, 1).fillRect(0, 0, ts, ts)
    g.fillStyle(c.wallTop, 1).fillRect(2, 2, ts - 4, ts - 4)
    g.fillStyle(c.wall, 1).fillRect(6, 6, ts - 12, ts - 12)
    g.generateTexture('wall', ts, ts)
    g.destroy()
  }

  // 可破坏箱
  if (!scene.textures.exists('crate')) {
    const g = scene.make.graphics({ x: 0, y: 0 }, false)
    g.fillStyle(c.crate, 1).fillRect(1, 1, ts - 2, ts - 2)
    g.fillStyle(c.crateInner, 1).fillRect(4, 4, ts - 8, ts - 8)
    g.lineStyle(2, c.crate, 1).lineBetween(ts / 2, 4, ts / 2, ts - 4)
    g.lineBetween(4, ts / 2, ts - 4, ts / 2)
    g.generateTexture('crate', ts, ts)
    g.destroy()
  }

  // 水泡
  if (!scene.textures.exists('bomb')) {
    const g = scene.make.graphics({ x: 0, y: 0 }, false)
    g.fillStyle(c.bomb, 1).fillCircle(ts / 2, ts / 2, br)
    g.fillStyle(c.bombHighlight, 1).fillCircle(ts / 2 - 3, ts / 2 - 3, br / 2.4)
    g.generateTexture('bomb', ts, ts)
    g.destroy()
  }

  // 水流（单格占位，渲染时整体设半透明）
  if (!scene.textures.exists('blast')) {
    const g = scene.make.graphics({ x: 0, y: 0 }, false)
    g.fillStyle(c.blast, 1).fillRoundedRect(2, 2, ts - 4, ts - 4, 8)
    g.fillStyle(c.blastEdge, 0.9).fillRoundedRect(ts / 2 - 4, ts / 2 - 4, 8, 8, 3)
    g.generateTexture('blast', ts, ts)
    g.destroy()
  }

  // 角色（白色圆 + 顶部朝向缺口，按玩家色 tint + 旋转表示朝向）
  const pw = pr * 2 + 6
  if (!scene.textures.exists('player')) {
    const g = scene.make.graphics({ x: 0, y: 0 }, false)
    g.fillStyle(0xffffff, 1).fillCircle(pw / 2, pw / 2, pr)
    g.fillStyle(0x20242c, 1).fillTriangle(pw / 2 - 4, 3, pw / 2 + 4, 3, pw / 2, 11)
    g.lineStyle(2, 0xffffff, 1).strokeCircle(pw / 2, pw / 2, pr)
    g.generateTexture('player', pw, pw)
    g.destroy()
  }

  // 受困指示（半透明气泡）
  if (!scene.textures.exists('trapped')) {
    const g = scene.make.graphics({ x: 0, y: 0 }, false)
    g.fillStyle(c.trapped, 0.35).fillCircle(pw / 2, pw / 2, pr + 6)
    g.lineStyle(2, c.trapped, 0.9).strokeCircle(pw / 2, pw / 2, pr + 6)
    g.generateTexture('trapped', pw, pw)
    g.destroy()
  }
}
