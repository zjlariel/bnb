// 地图格式定义、纯函数校验与种子化地图生成（无随机源进入 step）

import { TileKind, MapGrid, CellCoord } from '../types/state'

export function inBounds(map: MapGrid, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < map.width && y < map.height
}

export function tileAt(map: MapGrid, x: number, y: number): TileKind {
  return map.tiles[y * map.width + x]
}

export function setTile(map: MapGrid, x: number, y: number, t: TileKind): void {
  map.tiles[y * map.width + x] = t
}

export function cellKey(x: number, y: number): string {
  return x + ',' + y
}

export interface ValidationResult {
  ok: boolean
  errors: string[]
}

const NEIGHBORS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [0, 1],
  [-1, 0],
  [1, 0],
]

// 每个出生点至少两条相邻可撤离方向（相邻格为 Empty）
function countExits(map: MapGrid, x: number, y: number): number {
  let n = 0
  for (const [dx, dy] of NEIGHBORS) {
    const nx = x + dx
    const ny = y + dy
    if (inBounds(map, nx, ny) && tileAt(map, nx, ny) === TileKind.Empty) n++
  }
  return n
}

export function validateMap(map: MapGrid, minSpawns = 2): ValidationResult {
  const errors: string[] = []
  if (!Number.isInteger(map.width) || !Number.isInteger(map.height) || map.width <= 0 || map.height <= 0) {
    errors.push('invalid dimensions')
    return { ok: false, errors }
  }
  if (map.tiles.length !== map.width * map.height) {
    errors.push(`tiles length ${map.tiles.length} != ${map.width * map.height}`)
  }
  for (let i = 0; i < map.tiles.length; i++) {
    const t = map.tiles[i]
    if (t !== TileKind.Empty && t !== TileKind.SolidWall && t !== TileKind.Crate) {
      errors.push(`invalid tile value ${t} at index ${i}`)
      break
    }
  }
  if (!Array.isArray(map.spawns) || map.spawns.length < minSpawns) {
    errors.push(`spawns count ${map.spawns ? map.spawns.length : 0} < ${minSpawns}`)
  }
  const seen = new Set<string>()
  for (const s of map.spawns || []) {
    if (!inBounds(map, s.x, s.y)) {
      errors.push(`spawn out of bounds (${s.x},${s.y})`)
      continue
    }
    if (tileAt(map, s.x, s.y) !== TileKind.Empty) {
      errors.push(`spawn not empty (${s.x},${s.y})`)
      continue
    }
    const key = cellKey(s.x, s.y)
    if (seen.has(key)) errors.push(`duplicate spawn (${s.x},${s.y})`)
    seen.add(key)
    const exits = countExits(map, s.x, s.y)
    if (exits < 2) errors.push(`spawn (${s.x},${s.y}) has ${exits} exits (<2)`)
  }
  return { ok: errors.length === 0, errors }
}

// mulberry32：确定性 PRNG（仅用于 step 之外的地图生成）
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// 经典泡泡堂布局：固定墙边框 + 偶偶交点柱 + 种子化箱子；四角出生点，保护出生点及邻格不放箱子。
export function generateMap(width: number, height: number, seed: number, crateProbability: number): MapGrid {
  if (width % 2 === 0) width += 1
  if (height % 2 === 0) height += 1
  if (width < 7) width = 7
  if (height < 7) height = 7

  const tiles = new Array<TileKind>(width * height).fill(TileKind.Empty)
  const map: MapGrid = { width, height, tiles, spawns: [] }

  for (let x = 0; x < width; x++) {
    setTile(map, x, 0, TileKind.SolidWall)
    setTile(map, x, height - 1, TileKind.SolidWall)
  }
  for (let y = 0; y < height; y++) {
    setTile(map, 0, y, TileKind.SolidWall)
    setTile(map, width - 1, y, TileKind.SolidWall)
  }
  for (let x = 2; x < width - 1; x += 2) {
    for (let y = 2; y < height - 1; y += 2) {
      setTile(map, x, y, TileKind.SolidWall)
    }
  }

  const spawns: CellCoord[] = [
    { x: 1, y: 1 },
    { x: width - 2, y: 1 },
    { x: 1, y: height - 2 },
    { x: width - 2, y: height - 2 },
  ]
  map.spawns = spawns

  const protectedCells = new Set<string>()
  for (const s of spawns) {
    protectedCells.add(cellKey(s.x, s.y))
    for (const [dx, dy] of NEIGHBORS) {
      const nx = s.x + dx
      const ny = s.y + dy
      if (inBounds(map, nx, ny)) protectedCells.add(cellKey(nx, ny))
    }
  }

  const rng = mulberry32(seed)
  for (let x = 1; x < width - 1; x++) {
    for (let y = 1; y < height - 1; y++) {
      if (tileAt(map, x, y) !== TileKind.Empty) continue
      if (protectedCells.has(cellKey(x, y))) continue
      if (rng() < crateProbability) setTile(map, x, y, TileKind.Crate)
    }
  }

  return map
}
