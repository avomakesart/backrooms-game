import * as THREE from "three"
import { CELL, isWall, worldToCell, cellToWorld } from "./maze"

// Grid BFS navigation over the infinite maze. Searches are bounded to a
// square window around the origin so cost stays predictable (~1-2k nodes).

const DIRS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
]

export interface CellCoord {
  cx: number
  cy: number
}

/**
 * Breadth-first distance field from `origin` (in cells), limited to `radius`.
 * Returns a map "cx,cy" -> steps.
 */
export function distanceField(origin: CellCoord, radius: number): Map<string, number> {
  const dist = new Map<string, number>()
  const queue: CellCoord[] = [origin]
  dist.set(origin.cx + "," + origin.cy, 0)
  let head = 0
  while (head < queue.length) {
    const c = queue[head++]
    const d = dist.get(c.cx + "," + c.cy)!
    for (const [dx, dy] of DIRS) {
      const nx = c.cx + dx
      const ny = c.cy + dy
      if (Math.abs(nx - origin.cx) > radius || Math.abs(ny - origin.cy) > radius) continue
      const k = nx + "," + ny
      if (dist.has(k) || isWall(nx, ny)) continue
      dist.set(k, d + 1)
      queue.push({ cx: nx, cy: ny })
    }
  }
  return dist
}

/** Pick a reachable open cell whose path distance from origin is within [minSteps, maxSteps]. */
export function pickReachableCell(
  origin: CellCoord,
  minSteps: number,
  maxSteps: number,
  rng: () => number,
): CellCoord | null {
  const field = distanceField(origin, maxSteps + 2)
  const candidates: CellCoord[] = []
  for (const [k, d] of field) {
    if (d >= minSteps && d <= maxSteps) {
      const [cx, cy] = k.split(",").map(Number)
      candidates.push({ cx, cy })
    }
  }
  if (!candidates.length) {
    // fall back to the farthest thing we can reach
    let best: CellCoord | null = null
    let bestD = -1
    for (const [k, d] of field) {
      if (d > bestD) {
        bestD = d
        const [cx, cy] = k.split(",").map(Number)
        best = { cx, cy }
      }
    }
    return bestD >= 2 ? best : null
  }
  return candidates[Math.floor(rng() * candidates.length)]
}

/**
 * Steers an agent toward a moving target through the grid. Re-plans a few
 * times per second by following the downhill gradient of a distance field
 * rooted at the target.
 */
export class Navigator {
  private field: Map<string, number> | null = null
  private fieldOrigin: CellCoord = { cx: Infinity, cy: Infinity }
  private replanTimer = 0
  constructor(private radius = 16) {}

  /** Returns a unit XZ direction (y = 0) toward the target, or null if unreachable. */
  direction(from: THREE.Vector3, target: THREE.Vector3, dt: number, out = new THREE.Vector3()): THREE.Vector3 | null {
    const tc = worldToCell(target.x, target.z)
    this.replanTimer -= dt
    if (!this.field || this.replanTimer <= 0 || tc.cx !== this.fieldOrigin.cx || tc.cy !== this.fieldOrigin.cy) {
      this.field = distanceField(tc, this.radius)
      this.fieldOrigin = tc
      this.replanTimer = 0.35
    }
    const fc = worldToCell(from.x, from.z)
    if (fc.cx === tc.cx && fc.cy === tc.cy) {
      out.set(target.x - from.x, 0, target.z - from.z)
      return out.lengthSq() > 1e-6 ? out.normalize() : null
    }
    const here = this.field.get(fc.cx + "," + fc.cy)
    if (here === undefined) {
      // we're outside the field (or inside a wall) — go straight at it
      out.set(target.x - from.x, 0, target.z - from.z)
      return out.lengthSq() > 1e-6 ? out.normalize() : null
    }
    let best: CellCoord | null = null
    let bestD = here
    for (const [dx, dy] of DIRS) {
      const d = this.field.get(fc.cx + dx + "," + (fc.cy + dy))
      if (d !== undefined && d < bestD) {
        bestD = d
        best = { cx: fc.cx + dx, cy: fc.cy + dy }
      }
    }
    if (!best) return null
    const { x, z } = cellToWorld(best.cx, best.cy)
    // aim at the shared edge first so we don't clip corners, then the centre
    const cur = cellToWorld(fc.cx, fc.cy)
    const offX = from.x - cur.x
    const offZ = from.z - cur.z
    const lateral = best.cx !== fc.cx ? offZ : offX
    if (Math.abs(lateral) > CELL * 0.22) {
      // re-centre across the corridor before moving through the opening
      if (best.cx !== fc.cx) out.set((x - from.x) * 0.25, 0, cur.z - from.z)
      else out.set(cur.x - from.x, 0, (z - from.z) * 0.25)
    } else {
      out.set(x - from.x, 0, z - from.z)
    }
    return out.lengthSq() > 1e-6 ? out.normalize() : null
  }
}

/** Move a point along `dir` by `dist`, sliding along walls. Returns true if it moved. */
export function moveWithWalls(pos: THREE.Vector3, dir: THREE.Vector3, dist: number, radius = 0.4): boolean {
  const nx = pos.x + dir.x * dist
  const nz = pos.z + dir.z * dist
  let moved = false
  if (!blocked(nx, pos.z, radius)) {
    pos.x = nx
    moved = true
  }
  if (!blocked(pos.x, nz, radius)) {
    pos.z = nz
    moved = true
  }
  return moved
}

export function blocked(x: number, z: number, r: number): boolean {
  const a = worldToCell(x - r, z - r)
  const b = worldToCell(x + r, z + r)
  for (let cy = a.cy; cy <= b.cy; cy++) {
    for (let cx = a.cx; cx <= b.cx; cx++) {
      if (!isWall(cx, cy)) continue
      const { x: wx, z: wz } = cellToWorld(cx, cy)
      const half = CELL / 2
      const dx = Math.max(Math.abs(x - wx) - half, 0)
      const dz = Math.max(Math.abs(z - wz) - half, 0)
      if (dx * dx + dz * dz < r * r) return true
    }
  }
  return false
}

/** Grid line-of-sight test (XZ only). */
export function lineOfSight(from: THREE.Vector3, to: THREE.Vector3): boolean {
  const x0 = from.x / CELL + 0.5
  const y0 = from.z / CELL + 0.5
  const x1 = to.x / CELL + 0.5
  const y1 = to.z / CELL + 0.5
  const dx = x1 - x0
  const dy = y1 - y0
  const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) * 3)
  for (let i = 1; i < steps; i++) {
    const t = i / steps
    if (isWall(Math.floor(x0 + dx * t), Math.floor(y0 + dy * t))) return false
  }
  return true
}
