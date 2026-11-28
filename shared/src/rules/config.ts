// 全部数值配置，集中为常量，禁止在规则/服务中硬编码。

export interface GameConfig {
  tickMs: number // 固定步长毫秒（20Hz => 50ms）
  snapshotIntervalFrames: number // 每 N 帧广播一次快照（10Hz => 2 帧）
  minPlayers: number
  maxPlayers: number
  maxActiveBombsPerPlayer: number // 放泡额度
  bombFuseFrames: number // 水泡延时（2s => 40 帧）
  blastRangeCells: number // 四向传播格数
  blastFrames: number // 水流存活帧数
  trappedFrames: number // 受困时长（3s => 60 帧）
  disconnectGraceFrames: number // 断线席位保留（10s => 200 帧）
  reconnectTokenTtlMs: number // 重连令牌有效期
  moveFramesPerCell: number // 移动一格所需帧数（移动速度的倒数）
  timeoutFrames: number // 超时平局时长（帧）
  startCountdownFrames: number // 开局倒计时（0 = 立即开局）
  mapWidth: number
  mapHeight: number
  crateProbability: number // 箱子生成概率（[0,1]）
  roomCodeAlphabet: string
  roomCodeLength: number
}

export const DEFAULT_CONFIG: GameConfig = {
  tickMs: 50,
  snapshotIntervalFrames: 2,
  minPlayers: 2,
  maxPlayers: 4,
  maxActiveBombsPerPlayer: 1,
  bombFuseFrames: 40,
  blastRangeCells: 2,
  blastFrames: 12,
  trappedFrames: 60,
  disconnectGraceFrames: 200,
  reconnectTokenTtlMs: 15000,
  moveFramesPerCell: 4,
  timeoutFrames: 3600, // 3 分钟占位值（design.md 中「待实测」，MVP 显式存在以便 E2 可测）
  startCountdownFrames: 0,
  mapWidth: 15,
  mapHeight: 13,
  crateProbability: 0.6,
  roomCodeAlphabet: 'ABCDEFGHJKMNPQRSTUVWXYZ23456789',
  roomCodeLength: 6,
}
