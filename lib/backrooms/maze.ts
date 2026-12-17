import { hash2, fbm } from "./rng"

// World units. A "cell" is one square of the grid.
export const CELL = 4
export const WALL_HEIGHT = 3.0

export type Theme = "office" | "pool" | "red" | "playroom" | "tv" | "open"

export interface CellInfo {
  wall: boolean
  dark: boolean // darker section (some lights dead)
  theme: Theme
  special: boolean // part of a rare special sector
  /** what a wall cell looks like: plain wall / concrete column / shelving rack (Level 1) */
  kind?: "wall" | "rack"
}

// ---------------------------------------------------------------------------
// Levels. Each level is a different pure function of (seed, cell).
// ---------------------------------------------------------------------------

export type LevelId = 0 | 1
let LEVEL: LevelId = 0

export function setLevel(level: LevelId) {
  if (level !== LEVEL) cellCache.clear()
  LEVEL = level
}

export function getLevel(): LevelId {
  return LEVEL
}

const mod = (a: number, n: number) => ((a % n) + n) % n

/**
 * Level 1 — a concrete warehouse: a regular grid of massive columns, long
 * shelving aisles in some districts, and sparse partition walls elsewhere.
 */
function level1Cell(cx: number, cy: number): CellInfo {
  const district = fbm(cx * 0.035, cy * 0.035, 1111)
  let wall = false
  let kind: CellInfo["kind"] = "wall"
  if (mod(cx, 3) === 0 && mod(cy, 3) === 0) {
    wall = true // column
  } else if (district > 0.52 && mod(cy, 4) === 2 && mod(cx, 7) !== 0) {
    wall = true // shelving row, with a cross-aisle every 7 cells
    kind = "rack"
  } else {
    const d = 0.02 + fbm(cx * 0.05, cy * 0.05, 2222) * 0.12
    wall = hash2(cx, cy, 3) < d
  }
  const dark = fbm(cx * 0.06, cy * 0.06, 4444) > 0.62
  return { wall, dark, theme: "office", special: false, kind }
}

// Sectors are coarse regions used to occasionally drop a themed "special" room.
const SECTOR = 11

export interface SectorInfo {
  theme: Theme
  special: boolean
  // center cell of the sector
  cx: number
  cy: number
}

export function getSector(sx: number, sy: number): SectorInfo {
  const r = hash2(sx, sy, 5051)
  let theme: Theme = "office"
  let special = false
  // < ~1% of sectors are special themed rooms
  if (r > 0.992) {
    special = true
    const pick = hash2(sx, sy, 9090)
    if (pick < 0.22) theme = "pool"
    else if (pick < 0.44) theme = "red"
    else if (pick < 0.64) theme = "playroom"
    else if (pick < 0.82) theme = "tv"
    else theme = "open"
  }
  return { theme, special, cx: sx * SECTOR + ((SECTOR / 2) | 0), cy: sy * SECTOR + ((SECTOR / 2) | 0) }
}

export function sectorOf(cx: number, cy: number) {
  return { sx: Math.floor(cx / SECTOR), sy: Math.floor(cy / SECTOR) }
}

// Region density modulation: produces large open rooms, tight corridors,
// and everything between. Lower density = more open.
function densityAt(cx: number, cy: number): number {
  const rd = fbm(cx * 0.035, cy * 0.035, 7)
  return 0.05 + rd * 0.3 // ~0.05 (open) .. 0.35 (dense)
}

const cellCache = new Map<string, CellInfo>()

export function getCell(cx: number, cy: number): CellInfo {
  const key = cx + "," + cy
  const cached = cellCache.get(key)
  if (cached) return cached

  if (LEVEL === 1) {
    const info = level1Cell(cx, cy)
    if (cellCache.size > 20000) cellCache.clear()
    cellCache.set(key, info)
    return info
  }

  const { sx, sy } = sectorOf(cx, cy)
  const sector = getSector(sx, sy)

  let wall = false
  let theme: Theme = "office"
  let special = false
  let dark = false

  if (sector.special) {
    special = true
    theme = sector.theme
    // local coordinates inside the sector
    const lx = cx - sx * SECTOR
    const ly = cy - sy * SECTOR
    // a hollow themed room: solid border, open interior
    const onBorder = lx === 0 || ly === 0 || lx === SECTOR - 1 || ly === SECTOR - 1
    if (theme === "open") {
      wall = false // infinite open office feel: no interior walls at all
    } else if (theme === "pool") {
      // pool: open with a sunken look (no walls inside, border has gaps)
      wall = onBorder && hash2(cx, cy, 21) > 0.35
    } else if (theme === "red") {
      // red emergency hallway: narrow corridor down the middle
      wall = !(lx >= SECTOR / 2 - 1 && lx <= SECTOR / 2 + 1)
      if (ly === 0 || ly === SECTOR - 1) wall = true
    } else {
      // playroom / tv room: mostly open with a doorway in the border
      const door = lx === ((SECTOR / 2) | 0) && (ly === 0 || ly === SECTOR - 1)
      wall = onBorder && !door
    }
  } else {
    // Standard office space.
    const d = densityAt(cx, cy)
    // Regular support pillars give the iconic office look.
    const pillar = cx % 5 === 0 && cy % 5 === 0 && hash2(cx, cy, 33) > 0.25
    wall = pillar || hash2(cx, cy, 1) < d
    // darker sections
    dark = fbm(cx * 0.05, cy * 0.05, 99) > 0.74
  }

  const info: CellInfo = { wall, dark, theme, special }
  if (cellCache.size > 20000) cellCache.clear()
  cellCache.set(key, info)
  return info
}

// Guarantee the spawn area (origin) is open so the player never starts boxed in.
export function isSpawnSafe(cx: number, cy: number) {
  return Math.abs(cx) <= 1 && Math.abs(cy) <= 1
}

export function isWall(cx: number, cy: number): boolean {
  if (isSpawnSafe(cx, cy)) return false
  return getCell(cx, cy).wall
}

export function worldToCell(x: number, z: number) {
  return { cx: Math.floor(x / CELL + 0.5), cy: Math.floor(z / CELL + 0.5) }
}

export function cellToWorld(cx: number, cy: number) {
  return { x: cx * CELL, z: cy * CELL }
}

export function clearMazeCache() {
  cellCache.clear()
}
