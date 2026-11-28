// 客户端集中配置：渲染尺寸、颜色、网络与同步参数。
// 与玩法相关的数值（步长、移动速度、爆炸帧数等）一律从 shared 契约导入，杜绝漂移；
// 纯客户端侧参数（瓦片像素、插值缓冲、重连退避、占位配色）集中在此。

import { DEFAULT_CONFIG, TileKind } from '@bnb/shared'

// 复用 shared 的瓦片枚举（Empty=0 / SolidWall=1 / Crate=2）
export const TILE_KIND = TileKind

// 复用 shared 的玩法数值，按需派生客户端侧量
const moveFramesPerCell = DEFAULT_CONFIG.moveFramesPerCell
const tickMs = DEFAULT_CONFIG.tickMs

const TILE_SIZE = 40
// 本地角色像素移动速度：一格耗时 = moveFramesPerCell * tickMs 毫秒
const msPerCell = moveFramesPerCell * tickMs

export const CLIENT_CONFIG = {
  // —— 渲染 ——
  tileSize: TILE_SIZE,
  hudHeight: 56,
  playerRadius: 15,
  bombRadius: 13,
  blastAlpha: 0.55,

  // —— 同步 ——
  interpDelayFrames: 1, // 远端角色渲染延迟（帧，10Hz 下 1 帧 ≈ 100ms）
  bufferFrames: 24, // 快照缓冲长度（帧）
  localPixelSpeed: TILE_SIZE / (msPerCell / 1000), // 本地角色像素速度 px/s

  // —— 重连 ——
  reconnect: {
    initialDelayMs: 400,
    maxDelayMs: 2000,
    backoffFactor: 2,
    maxAttempts: 6,
    totalDeadlineMs: 9000, // 需小于断线宽限 10s 与令牌 TTL 15s
  },

  // —— 占位配色 ——
  colors: {
    floor: 0x1d2230,
    floorAlt: 0x242a3a,
    wall: 0x4a5a7a,
    wallTop: 0x5d6f92,
    crate: 0x8a5a2b,
    crateInner: 0xa9713a,
    bomb: 0x1a1d24,
    bombHighlight: 0x3a4254,
    blast: 0xffa63d,
    blastEdge: 0xff7a1a,
    trapped: 0x45b8ff,
    hudBg: 0x0d1017,
    text: '#e6e6e6',
    danger: '#ff6b6b',
  },

  playerPalette: [0xff5a5a, 0x4dabf7, 0x51cf66, 0xffd43b],

  // —— 占位 UI 文案 ——
  fontFamily: 'system-ui, sans-serif',
} as const

// 服务端地址解析：URL 查询参数 ?server=… 优先，其次 VITE_SERVER_URL 环境变量，最后默认本机 :3000
export function resolveServerUrl(): string {
  const qs = new URLSearchParams(window.location.search)
  const fromQuery = qs.get('server')
  if (fromQuery) return fromQuery
  const fromEnv = import.meta.env.VITE_SERVER_URL as string | undefined
  if (fromEnv) return fromEnv
  return 'ws://localhost:3000'
}
