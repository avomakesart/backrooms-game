import { makeRng } from "./rng"

// ---------------------------------------------------------------------------
// The people on the tapes. Each Level 0 tape is a recording by someone who got
// stuck down here; it ends on the code to the holding cell they're locked in
// on Level 1. The story state travels between levels and lives in the save.
// ---------------------------------------------------------------------------

export interface StoryState {
  /** 4-digit door code per person, fixed when the run starts */
  codes: string[]
  /** tapes the player has watched to the end (and so knows the code) */
  watched: boolean[]
  /** people let out on Level 1 */
  rescued: boolean[]
}

export type SceneKind = "static" | "hall" | "face" | "warehouse" | "dark" | "door" | "code"

export interface TapeScene {
  kind: SceneKind
  /** seconds */
  dur: number
  caption?: string
}

export interface TapeScript {
  name: string
  label: string
  /** for the "face" shots */
  look: { skin: string; hair: string; shirt: string; hairStyle: "short" | "long" | "cap" }
  stamp: string
  scenes: TapeScene[]
}

export const PEOPLE: TapeScript[] = [
  {
    name: "Dana",
    label: "DANA · DAY 3",
    look: { skin: "#c99a78", hair: "#2a1a10", shirt: "#3a5a7a", hairStyle: "long" },
    stamp: "NOV.02 1996",
    scenes: [
      { kind: "static", dur: 1.2 },
      { kind: "face", dur: 4, caption: "if anyone finds this... my name is Dana." },
      { kind: "hall", dur: 4, caption: "three days. the lights never turn off. the hum never stops." },
      { kind: "face", dur: 4, caption: "there's a level under this one. a warehouse." },
      { kind: "door", dur: 4.5, caption: "they keep us in little rooms down there. you need a keycard." },
      { kind: "face", dur: 3.5, caption: "I wrote my code down so I wouldn't forget. please." },
      { kind: "code", dur: 6 },
    ],
  },
  {
    name: "Marcus",
    label: "MARCUS · NIGHT SHIFT",
    look: { skin: "#7a5038", hair: "#0e0a08", shirt: "#1e2430", hairStyle: "cap" },
    stamp: "JAN.19 1997",
    scenes: [
      { kind: "static", dur: 1 },
      { kind: "warehouse", dur: 4, caption: "this is Marcus. security, B-wing. or it was." },
      { kind: "face", dur: 4, caption: "something down here talks. it used my mother's voice." },
      { kind: "dark", dur: 4.5, caption: "if it asks you anything — anything — don't move." },
      { kind: "face", dur: 4, caption: "I locked myself in a holding cell. code's on the next frame." },
      { kind: "static", dur: 0.6 },
      { kind: "code", dur: 6 },
    ],
  },
  {
    name: "Hollis",
    label: "HOLLIS · SURVEY 9",
    look: { skin: "#d8b79a", hair: "#8a8478", shirt: "#5a4a2a", hairStyle: "short" },
    stamp: "MAR.30 1995",
    scenes: [
      { kind: "static", dur: 1 },
      { kind: "dark", dur: 4.5, caption: "Hollis. survey team nine. the rest of the team is gone." },
      { kind: "hall", dur: 4, caption: "the tall one only moves when you look away. so don't." },
      { kind: "face", dur: 4.5, caption: "I'm in a cell on the level below. I can hear it outside." },
      { kind: "static", dur: 0.8, caption: "if you're watching this, I'm still" },
      { kind: "code", dur: 6 },
    ],
  },
]

export function newStory(seed: number): StoryState {
  const rng = makeRng(seed ^ 0x51a7e5)
  return {
    codes: PEOPLE.map(() => Array.from({ length: 4 }, () => Math.floor(rng() * 10)).join("")),
    watched: PEOPLE.map(() => false),
    rescued: PEOPLE.map(() => false),
  }
}

export function tapeDuration(i: number) {
  return PEOPLE[i].scenes.reduce((a, s) => a + s.dur, 0)
}

export function isStoryState(v: unknown): v is StoryState {
  const s = v as StoryState | null
  const n = PEOPLE.length
  return (
    !!s &&
    Array.isArray(s.codes) &&
    s.codes.length === n &&
    s.codes.every((c) => typeof c === "string" && /^\d{4}$/.test(c)) &&
    Array.isArray(s.watched) &&
    s.watched.length === n &&
    s.watched.every((b) => typeof b === "boolean") &&
    Array.isArray(s.rescued) &&
    s.rescued.length === n &&
    s.rescued.every((b) => typeof b === "boolean")
  )
}

// ---------------------------------------------------------------------------
// Procedural VHS playback. Draws frame `t` (seconds) of tape `i` into ctx.
// ---------------------------------------------------------------------------

export function drawTapeFrame(ctx: CanvasRenderingContext2D, w: number, h: number, i: number, t: number, code: string) {
  const tape = PEOPLE[i]
  let acc = 0
  let scene = tape.scenes[tape.scenes.length - 1]
  let local = 0
  for (const s of tape.scenes) {
    if (t < acc + s.dur) {
      scene = s
      local = t - acc
      break
    }
    acc += s.dur
  }
  // handheld wobble
  const sx = Math.sin(t * 1.7) * 3 + Math.sin(t * 4.3) * 1.2
  const sy = Math.cos(t * 1.3) * 2 + Math.sin(t * 5.1) * 0.8
  ctx.save()
  ctx.translate(sx, sy)
  switch (scene.kind) {
    case "static":
      drawStatic(ctx, w, h)
      break
    case "hall":
      drawHall(ctx, w, h, "#b5a04c", "#c9bd7c", "#8f7d38", t)
      break
    case "warehouse":
      drawHall(ctx, w, h, "#5d5f60", "#3b3d3f", "#4a4a47", t, true)
      break
    case "dark":
      drawDark(ctx, w, h, t)
      break
    case "door":
      drawDoor(ctx, w, h, t)
      break
    case "face":
      drawFace(ctx, w, h, tape.look, t)
      break
    case "code":
      ctx.restore()
      drawCode(ctx, w, h, tape.name, code, local)
      return
  }
  ctx.restore()
  vhsOverlay(ctx, w, h, t, tape.stamp)
  if (scene.caption) caption(ctx, w, h, scene.caption, local)
}

function drawStatic(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const img = ctx.createImageData(w, h)
  for (let p = 0; p < img.data.length; p += 4) {
    const v = Math.random() * 255
    img.data[p] = img.data[p + 1] = img.data[p + 2] = v
    img.data[p + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
}

function quad(ctx: CanvasRenderingContext2D, pts: number[], color: string) {
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.moveTo(pts[0], pts[1])
  for (let k = 2; k < pts.length; k += 2) ctx.lineTo(pts[k], pts[k + 1])
  ctx.closePath()
  ctx.fill()
}

function drawHall(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  wall: string,
  ceil: string,
  floor: string,
  t: number,
  racks = false,
) {
  const cx = w / 2 + Math.sin(t * 0.4) * 10
  const cy = h * 0.47
  const vw = w * 0.08
  const vh = h * 0.12
  quad(ctx, [-10, -10, w + 10, -10, cx + vw, cy - vh, cx - vw, cy - vh], ceil)
  quad(ctx, [-10, h + 10, w + 10, h + 10, cx + vw, cy + vh, cx - vw, cy + vh], floor)
  quad(ctx, [-10, -10, cx - vw, cy - vh, cx - vw, cy + vh, -10, h + 10], wall)
  quad(ctx, [w + 10, -10, cx + vw, cy - vh, cx + vw, cy + vh, w + 10, h + 10], wall)
  quad(ctx, [cx - vw, cy - vh, cx + vw, cy - vh, cx + vw, cy + vh, cx - vw, cy + vh], "#0d0c08")
  if (racks) {
    ctx.strokeStyle = "#a8481a"
    ctx.lineWidth = 2
    for (let k = 1; k < 6; k++) {
      const f = k / 6
      ctx.beginPath()
      ctx.moveTo(0, h * f)
      ctx.lineTo(cx - vw, cy - vh + 2 * vh * f)
      ctx.moveTo(w, h * f)
      ctx.lineTo(cx + vw, cy - vh + 2 * vh * f)
      ctx.stroke()
    }
  }
  for (let k = 0; k < 6; k++) {
    const f = 1 - k / 6
    const y = cy - vh - (cy - vh) * f * f + 2
    const lw = (w * 0.16 * f * f + 3) / 2
    ctx.fillStyle = `rgba(255,252,235,${0.4 + f * 0.6})`
    ctx.fillRect(cx - lw, y, lw * 2, 2 + f * 5)
  }
  // darkening toward the end of the hall
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, w * 0.7)
  g.addColorStop(0, "rgba(0,0,0,0.55)")
  g.addColorStop(0.4, "rgba(0,0,0,0)")
  ctx.fillStyle = g
  ctx.fillRect(-10, -10, w + 20, h + 20)
}

function drawDark(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
  ctx.fillStyle = "#050505"
  ctx.fillRect(-10, -10, w + 20, h + 20)
  const lx = w / 2 + Math.sin(t * 0.9) * w * 0.25
  const ly = h / 2 + Math.cos(t * 0.7) * h * 0.15
  const g = ctx.createRadialGradient(lx, ly, 0, lx, ly, w * 0.35)
  g.addColorStop(0, "rgba(170,165,140,0.9)")
  g.addColorStop(0.6, "rgba(80,78,66,0.5)")
  g.addColorStop(1, "rgba(0,0,0,0)")
  ctx.fillStyle = g
  ctx.fillRect(-10, -10, w + 20, h + 20)
  // wall seams caught by the beam
  ctx.fillStyle = "rgba(0,0,0,0.25)"
  for (let x = ((t * 15) % 40) - 40; x < w; x += 40) ctx.fillRect(x, 0, 2, h)
}

function drawDoor(ctx: CanvasRenderingContext2D, w: number, h: number, t: number) {
  drawDark(ctx, w, h, t * 0.3)
  const dx = w * 0.32
  const dy = h * 0.12
  ctx.fillStyle = "#5a5c5e"
  ctx.fillRect(dx, dy, w * 0.36, h * 0.82)
  ctx.fillStyle = "#2a2b2c"
  ctx.fillRect(dx + w * 0.12, dy + h * 0.1, w * 0.12, h * 0.12) // window
  ctx.fillStyle = "#151515"
  ctx.fillRect(dx + w * 0.4, dy + h * 0.35, w * 0.06, h * 0.12) // keypad
  ctx.fillStyle = Math.sin(t * 6) > 0 ? "#ff2a1a" : "#5a0a05"
  ctx.fillRect(dx + w * 0.415, dy + h * 0.37, 4, 4)
  ctx.fillStyle = "rgba(20,20,20,0.8)"
  ctx.font = "bold 12px monospace"
  ctx.fillText("HOLDING", dx + w * 0.08, dy + h * 0.32)
}

function drawFace(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  look: TapeScript["look"],
  t: number,
) {
  // lit from below by a flashlight, too close to the lens
  const bg = ctx.createLinearGradient(0, 0, 0, h)
  bg.addColorStop(0, "#1a1810")
  bg.addColorStop(1, "#3a3418")
  ctx.fillStyle = bg
  ctx.fillRect(-10, -10, w + 20, h + 20)
  const cx = w / 2 + Math.sin(t * 0.8) * 6
  const cy = h * 0.5 + Math.sin(t * 2.1) * 2
  // shoulders
  ctx.fillStyle = look.shirt
  ctx.beginPath()
  ctx.ellipse(cx, h + 30, w * 0.42, h * 0.38, 0, Math.PI, 0)
  ctx.fill()
  // neck + head
  ctx.fillStyle = look.skin
  ctx.fillRect(cx - 16, cy + 40, 32, 40)
  ctx.beginPath()
  ctx.ellipse(cx, cy, 52, 66, 0, 0, Math.PI * 2)
  ctx.fill()
  // hair
  ctx.fillStyle = look.hair
  ctx.beginPath()
  if (look.hairStyle === "cap") {
    ctx.ellipse(cx, cy - 34, 58, 34, 0, Math.PI, 0)
    ctx.fill()
    ctx.fillRect(cx - 58, cy - 38, 116, 12)
    ctx.fillRect(cx - 10, cy - 30, 80, 8) // brim
  } else {
    ctx.ellipse(cx, cy - 26, 56, 46, 0, Math.PI, 0)
    ctx.fill()
    if (look.hairStyle === "long") {
      ctx.fillRect(cx - 58, cy - 26, 16, 100)
      ctx.fillRect(cx + 42, cy - 26, 16, 100)
    }
  }
  // underlighting: dark top, bright chin
  const sh = ctx.createLinearGradient(0, cy - 66, 0, cy + 66)
  sh.addColorStop(0, "rgba(0,0,0,0.65)")
  sh.addColorStop(0.55, "rgba(0,0,0,0.1)")
  sh.addColorStop(1, "rgba(255,240,200,0.15)")
  ctx.fillStyle = sh
  ctx.beginPath()
  ctx.ellipse(cx, cy, 52, 66, 0, 0, Math.PI * 2)
  ctx.fill()
  // eyes (blink now and then), mouth moving as they talk
  const blink = Math.sin(t * 2.3) > 0.97
  ctx.fillStyle = "#0a0806"
  for (const ex of [-19, 19]) {
    ctx.beginPath()
    ctx.ellipse(cx + ex, cy - 6, 9, blink ? 1 : 5, 0, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.fillStyle = "rgba(20,8,6,0.85)"
  ctx.beginPath()
  ctx.ellipse(cx, cy + 34, 12, 3 + Math.abs(Math.sin(t * 11)) * 5, 0, 0, Math.PI * 2)
  ctx.fill()
}

function drawCode(ctx: CanvasRenderingContext2D, w: number, h: number, name: string, code: string, local: number) {
  ctx.fillStyle = "#0b1ea8"
  ctx.fillRect(0, 0, w, h)
  ctx.fillStyle = "#e8ecff"
  ctx.font = "bold 14px monospace"
  ctx.fillText("▶ PLAY", 14, 22)
  ctx.textAlign = "center"
  ctx.font = "bold 16px monospace"
  ctx.fillText(`HOLDING CELL · ${name.toUpperCase()}`, w / 2, h * 0.36)
  // digits type themselves out
  const shown = Math.min(4, Math.floor(local / 0.5))
  ctx.font = "bold 58px monospace"
  ctx.fillText(
    code
      .split("")
      .map((d, k) => (k < shown ? d : "_"))
      .join(" "),
    w / 2,
    h * 0.66,
  )
  ctx.textAlign = "left"
  // faint tracking line
  ctx.fillStyle = "rgba(255,255,255,0.06)"
  ctx.fillRect(0, ((local * 60) % (h + 20)) - 10, w, 6)
}

function vhsOverlay(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, stamp: string) {
  // scanlines + speckle
  ctx.fillStyle = "rgba(0,0,0,0.18)"
  for (let y = 0; y < h; y += 3) ctx.fillRect(0, y, w, 1)
  for (let k = 0; k < 80; k++) {
    ctx.fillStyle = `rgba(255,255,255,${Math.random() * 0.25})`
    ctx.fillRect(Math.random() * w, Math.random() * h, 2, 1)
  }
  // a tracking band that rolls through now and then
  const band = (t * 40) % (h * 3)
  if (band < h) {
    ctx.fillStyle = "rgba(255,255,255,0.07)"
    ctx.fillRect(0, band, w, 12)
  }
  ctx.fillStyle = "rgba(255,255,255,0.85)"
  ctx.font = "bold 12px monospace"
  ctx.fillText("● REC", 12, 20)
  ctx.textAlign = "right"
  const secs = Math.floor(t)
  ctx.fillText(`${stamp}  0:${String(Math.floor(secs / 60)).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")}`, w - 12, 20)
  ctx.textAlign = "left"
}

function caption(ctx: CanvasRenderingContext2D, w: number, h: number, text: string, local: number) {
  // words appear as they're "spoken"
  const words = text.split(" ")
  const visible = words.slice(0, Math.max(1, Math.ceil(local * 3.2))).join(" ")
  ctx.font = "bold 13px monospace"
  const lines: string[] = []
  let line = ""
  for (const word of visible.split(" ")) {
    const next = line ? line + " " + word : word
    if (ctx.measureText(next).width > w - 30) {
      lines.push(line)
      line = word
    } else line = next
  }
  if (line) lines.push(line)
  const lh = 16
  const top = h - 14 - lines.length * lh
  ctx.fillStyle = "rgba(0,0,0,0.6)"
  ctx.fillRect(8, top - 4, w - 16, lines.length * lh + 8)
  ctx.fillStyle = "#fffbe8"
  ctx.textAlign = "center"
  lines.forEach((l, k) => ctx.fillText(l, w / 2, top + 11 + k * lh))
  ctx.textAlign = "left"
}
