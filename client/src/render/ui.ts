// 简易 UI 组件：按钮与文本，供大厅 / 结算复用（占位样式）。

import Phaser from 'phaser'
import { CLIENT_CONFIG } from '../config'

export function makeButton(
  scene: Phaser.Scene,
  x: number,
  y: number,
  w: number,
  h: number,
  label: string,
  onClick: () => void,
  tint = 0x2b3446,
): Phaser.GameObjects.Container {
  const bg = scene.add
    .rectangle(0, 0, w, h, tint, 1)
    .setStrokeStyle(2, 0x5d6f92)
    .setInteractive({ useHandCursor: true })
  const txt = scene.add
    .text(0, 0, label, { fontSize: '20px', color: CLIENT_CONFIG.colors.text, fontFamily: CLIENT_CONFIG.fontFamily })
    .setOrigin(0.5)
  bg.on('pointerover', () => bg.setFillStyle(0x3a4660))
  bg.on('pointerout', () => bg.setFillStyle(tint))
  bg.on('pointerdown', () => onClick())
  return scene.add.container(x, y, [bg, txt])
}

export function makeText(
  scene: Phaser.Scene,
  x: number,
  y: number,
  text: string,
  size = '18px',
  color: string = CLIENT_CONFIG.colors.text,
): Phaser.GameObjects.Text {
  return scene.add.text(x, y, text, { fontSize: size, color, fontFamily: CLIENT_CONFIG.fontFamily }).setOrigin(0.5)
}
