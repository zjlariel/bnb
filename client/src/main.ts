// 客户端入口：创建 Phaser 游戏，注入网络客户端并连接服务端。

import Phaser from 'phaser'
import { NetClient } from './net/client'
import { resolveServerUrl, CLIENT_CONFIG } from './config'
import { BootScene } from './scenes/boot'
import { LobbyScene } from './scenes/lobby'
import { GameScene } from './scenes/game'
import { DEFAULT_CONFIG } from '@bnb/shared'

const width = DEFAULT_CONFIG.mapWidth * CLIENT_CONFIG.tileSize
const height = DEFAULT_CONFIG.mapHeight * CLIENT_CONFIG.tileSize + CLIENT_CONFIG.hudHeight

const game = new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'app',
  width,
  height,
  backgroundColor: '#10131a',
  scale: {
    mode: Phaser.Scale.FIT,
    autoCenter: Phaser.Scale.CENTER_BOTH,
  },
  scene: [BootScene, LobbyScene, GameScene],
})

const net = new NetClient()
game.registry.set('net', net)
net.connect(resolveServerUrl())

// 调试/验证钩子：控制台可执行 window.__bnb.drop() 模拟掉线，观察自动重连与状态恢复
;(window as unknown as { __bnb: { net: NetClient; drop: () => void } }).__bnb = {
  net,
  drop: () => net.simulateDrop(),
}
