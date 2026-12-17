import { CELL, isWall, cellToWorld } from "./maze"
import { makeRng } from "./rng"
import { distanceField, type CellCoord } from "./nav"

// ---------------------------------------------------------------------------
// Exit code + fuse box.
//
// The exit is locked behind a 4-digit code. Each tape reveals one digit (on its
// label); the fourth is shown on the fuse box's display once power is restored,
// which takes three fuses found around the blacked-out zone the box sits in.
// The code is derived from the world seed, so it never needs saving.
// ---------------------------------------------------------------------------

export const CODE_LENGTH = 4
export const FUSES_NEEDED = 3
/** radius of the blacked-out zone around the fuse box, in metres */
export const ZONE_RADIUS = 14

export interface PuzzleState {
  box: { x: number; z: number; nx: number; nz: number }
  fuses: { x: number; z: number; taken: boolean }[]
  restored: boolean
  unlocked: boolean
}

export interface ExitCode {
  digits: number[]
  /** order[i] = which digit position source i reveals (tapes 1..3, then the fuse box) */
  order: number[]
}

export function makeCode(seed: number): ExitCode {
  const rng = makeRng(seed ^ 0x5eed5eed)
  const digits = Array.from({ length: CODE_LENGTH }, () => Math.floor(rng() * 10))
  const order = [0, 1, 2, 3]
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  return { digits, order }
}

/** Which digits the player has seen, as `null` for unknown. */
export function knownDigits(code: ExitCode, tapes: number, restored: boolean): (number | null)[] {
  const known: (number | null)[] = Array(CODE_LENGTH).fill(null)
  for (let i = 0; i < Math.min(tapes, 3); i++) known[code.order[i]] = code.digits[code.order[i]]
  if (restored) known[code.order[3]] = code.digits[code.order[3]]
  return known
}

const DIRS: [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
]

/**
 * Pick a wall-adjacent cell for the fuse box `minSteps..maxSteps` of walking
 * from `origin`, and scatter the fuses around it.
 */
export function layoutPuzzle(
  origin: CellCoord,
  minSteps: number,
  maxSteps: number,
  rng: () => number,
): PuzzleState | null {
  const field = distanceField(origin, maxSteps + 2)
  const boxCells: { cx: number; cy: number; dir: [number, number] }[] = []
  for (const [k, d] of field) {
    if (d < minSteps || d > maxSteps) continue
    const [cx, cy] = k.split(",").map(Number)
    const walls = DIRS.filter(([dx, dy]) => isWall(cx + dx, cy + dy))
    if (walls.length) boxCells.push({ cx, cy, dir: walls[Math.floor(rng() * walls.length)] })
  }
  for (let attempt = 0; attempt < 8 && boxCells.length; attempt++) {
    const pick = boxCells[Math.floor(rng() * boxCells.length)]
    const fuses = scatterFuses({ cx: pick.cx, cy: pick.cy }, rng)
    if (!fuses) continue
    const [dx, dy] = pick.dir
    const w = cellToWorld(pick.cx, pick.cy)
    return {
      box: { x: w.x + dx * (CELL / 2 - 0.09), z: w.z + dy * (CELL / 2 - 0.09), nx: -dx, nz: -dy },
      fuses,
      restored: false,
      unlocked: false,
    }
  }
  return null
}

function scatterFuses(around: CellCoord, rng: () => number): PuzzleState["fuses"] | null {
  const field = distanceField(around, 12)
  const cands: CellCoord[] = []
  for (const [k, d] of field) {
    // inside or just outside the dark zone: findable, but you have to look
    if (d >= 2 && d <= 7) {
      const [cx, cy] = k.split(",").map(Number)
      cands.push({ cx, cy })
    }
  }
  const chosen: CellCoord[] = []
  for (let i = 0; i < 200 && chosen.length < FUSES_NEEDED && cands.length; i++) {
    const c = cands[Math.floor(rng() * cands.length)]
    if (chosen.every((o) => Math.abs(o.cx - c.cx) + Math.abs(o.cy - c.cy) >= 3)) chosen.push(c)
  }
  if (chosen.length < FUSES_NEEDED) return null
  return chosen.map((c) => {
    const w = cellToWorld(c.cx, c.cy)
    return { x: w.x + (rng() - 0.5) * 2, z: w.z + (rng() - 0.5) * 2, taken: false }
  })
}

export function isPuzzleState(v: unknown): v is PuzzleState {
  const p = v as PuzzleState | null
  const num = (n: unknown) => typeof n === "number" && Number.isFinite(n)
  return (
    !!p &&
    !!p.box &&
    num(p.box.x) &&
    num(p.box.z) &&
    num(p.box.nx) &&
    num(p.box.nz) &&
    Array.isArray(p.fuses) &&
    p.fuses.length === FUSES_NEEDED &&
    p.fuses.every((f) => f && num(f.x) && num(f.z) && typeof f.taken === "boolean") &&
    typeof p.restored === "boolean" &&
    typeof p.unlocked === "boolean"
  )
}
