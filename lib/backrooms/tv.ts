import { CELL, isWall, cellToWorld } from "./maze"
import { makeRng } from "./rng"
import { distanceField, type CellCoord } from "./nav"

// ---------------------------------------------------------------------------
// The broadcast: three CRTs against a wall. Tune each to its channel and the
// three screens line up into one picture. Wrong channels are static; one off
// shows a ghost of the picture, so it can be found by feel.
// ---------------------------------------------------------------------------

export const TV_COUNT = 3
export const CHANNELS = 10

export interface TvState {
  /** centre of the row, on the wall face, and the wall's outward normal */
  x: number
  z: number
  nx: number
  nz: number
  channels: number[]
  solved: boolean
}

/** Target channels come from the world seed — nothing to save. */
export function tvTargets(seed: number): number[] {
  const rng = makeRng(seed ^ 0x7e1e7e1e)
  return Array.from({ length: TV_COUNT }, () => Math.floor(rng() * CHANNELS))
}

/** Place the row against a wall a short walk from `origin`. Starting channels never match. */
export function layoutTvs(
  origin: CellCoord,
  minSteps: number,
  maxSteps: number,
  targets: number[],
  rng: () => number,
  /** cells to stay out of (e.g. the fuse box's blackout) */
  avoid: (x: number, z: number) => boolean = () => false,
): TvState | null {
  const field = distanceField(origin, maxSteps + 2)
  const cands: { cx: number; cy: number; dx: number; dy: number }[] = []
  for (const [k, d] of field) {
    if (d < minSteps || d > maxSteps) continue
    const [cx, cy] = k.split(",").map(Number)
    const here = cellToWorld(cx, cy)
    if (avoid(here.x, here.z)) continue
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      // need a full wall behind, and open cells either side so the row fits
      const side = dy !== 0 ? [1, 0] : [0, 1]
      if (isWall(cx + dx, cy + dy) && !isWall(cx + side[0], cy + side[1]) && !isWall(cx - side[0], cy - side[1]))
        cands.push({ cx, cy, dx, dy })
    }
  }
  if (!cands.length) return null
  const c = cands[Math.floor(rng() * cands.length)]
  const w = cellToWorld(c.cx, c.cy)
  return {
    x: w.x + c.dx * (CELL / 2 - 0.45),
    z: w.z + c.dy * (CELL / 2 - 0.45),
    nx: -c.dx,
    nz: -c.dy,
    channels: targets.map((t) => (t + 3 + Math.floor(rng() * 5)) % CHANNELS),
    solved: false,
  }
}

export function isTvState(v: unknown): v is TvState {
  const t = v as TvState | null
  const num = (n: unknown) => typeof n === "number" && Number.isFinite(n)
  return (
    !!t &&
    num(t.x) &&
    num(t.z) &&
    num(t.nx) &&
    num(t.nz) &&
    Array.isArray(t.channels) &&
    t.channels.length === TV_COUNT &&
    t.channels.every((c) => Number.isInteger(c) && c >= 0 && c < CHANNELS) &&
    typeof t.solved === "boolean"
  )
}

/**
 * The picture the three screens make together: a hallway receding into the
 * yellow, a figure standing at the far end, and the camera's own timestamp.
 */
export function drawBroadcast(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = "#2a2410"
  ctx.fillRect(0, 0, w, h)
  const cx = w / 2
  const cy = h * 0.46
  // walls / floor / ceiling in one-point perspective
  const vw = w * 0.07
  const vh = h * 0.16
  const quad = (pts: number[], color: string) => {
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.moveTo(pts[0], pts[1])
    for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1])
    ctx.closePath()
    ctx.fill()
  }
  quad([0, 0, w, 0, cx + vw, cy - vh, cx - vw, cy - vh], "#c9bd7c") // ceiling
  quad([0, h, w, h, cx + vw, cy + vh, cx - vw, cy + vh], "#8f7d38") // floor
  quad([0, 0, cx - vw, cy - vh, cx - vw, cy + vh, 0, h], "#b5a04c") // left wall
  quad([w, 0, cx + vw, cy - vh, cx + vw, cy + vh, w, h], "#a8933f") // right wall
  quad([cx - vw, cy - vh, cx + vw, cy - vh, cx + vw, cy + vh, cx - vw, cy + vh], "#6b5e26") // far end
  // ceiling lights receding
  for (let i = 0; i < 5; i++) {
    const t = 1 - i / 5
    const y = cy - vh - (h * 0.46 - vh) * t * t + 2
    const lw = (w * 0.18 * t * t + 4) / 2
    ctx.fillStyle = `rgba(255,252,230,${0.5 + t * 0.5})`
    ctx.fillRect(cx - lw, y, lw * 2, 2 + t * 4)
  }
  // the figure at the end of the hall
  ctx.fillStyle = "#060504"
  ctx.fillRect(cx - 3, cy - vh * 0.7, 6, vh * 1.7)
  ctx.beginPath()
  ctx.arc(cx, cy - vh * 0.8, 3.2, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillRect(cx - 5, cy - vh * 0.5, 2, vh * 1.1)
  ctx.fillRect(cx + 3, cy - vh * 0.5, 2, vh * 1.1)
  // camcorder overlay
  ctx.fillStyle = "rgba(255,255,255,0.85)"
  ctx.font = "bold 10px monospace"
  ctx.fillText("● REC", 8, 14)
  ctx.fillText("DEC.17 1996  03:14", w - 128, h - 8)
}
