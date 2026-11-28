// 启动场景：生成占位纹理后进入大厅。

import Phaser from 'phaser'
import { generateTextures } from '../render/textures'

export class BootScene extends Phaser.Scene {
  constructor() {
    super('BootScene')
  }

  create(): void {
    generateTextures(this)
    this.scene.start('LobbyScene')
  }
}
