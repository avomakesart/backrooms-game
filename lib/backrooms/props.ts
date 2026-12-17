import * as THREE from "three"
import { CELL, WALL_HEIGHT, getCell, isWall } from "./maze"
import { hash2 } from "./rng"

// ---------------------------------------------------------------------------
// Set dressing. Placement is a pure function of (seed, cell), so props come
// back identical when a chunk is rebuilt or a save is loaded, and collision can
// query the same specs the renderer uses.
// ---------------------------------------------------------------------------

export type PropKind = "graffiti" | "chair" | "boxes" | "puddle" | "hole" | "door" | "almond" | "cones"

export interface PropSpec {
  kind: PropKind
  /** world position (floor level) */
  x: number
  z: number
  rot: number
  /** collision radius; 0 = walk-through */
  radius: number
  variant: number
  /** for wall-mounted props: outward normal of the wall face (toward the open cell) */
  nx?: number
  nz?: number
  y?: number
  /** stable id, used to remember collected pickups */
  key: string
}

const DIRS: [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
]

const cache = new Map<string, PropSpec[]>()

export function clearPropCache() {
  cache.clear()
}

export function getCellProps(cx: number, cy: number): PropSpec[] {
  const key = cx + "," + cy
  const hit = cache.get(key)
  if (hit) return hit
  const out = computeCellProps(cx, cy)
  if (cache.size > 20000) cache.clear()
  cache.set(key, out)
  return out
}

function computeCellProps(cx: number, cy: number): PropSpec[] {
  const out: PropSpec[] = []
  // nothing in walls, the spawn room, or the hand-built special rooms
  if (isWall(cx, cy) || (Math.abs(cx) <= 1 && Math.abs(cy) <= 1)) return out
  const cell = getCell(cx, cy)
  if (cell.special) return out

  const walls = DIRS.filter(([dx, dy]) => isWall(cx + dx, cy + dy))
  const ox = cx * CELL
  const oz = cy * CELL
  const h = (salt: number) => hash2(cx, cy, salt)
  const pickWall = (salt: number) => walls[Math.floor(h(salt) * walls.length) % walls.length]

  // --- graffiti on an adjacent wall (independent of the main prop) ---
  if (walls.length && h(1201) < 0.085) {
    const [dx, dy] = pickWall(1202)
    const along = (h(1203) - 0.5) * 2.2
    // the face sits half a cell from the centre; normal points back into this cell
    const nx = -dx
    const nz = -dy
    out.push({
      kind: "graffiti",
      x: ox + dx * (CELL / 2 - 0.012) + (dy !== 0 ? along : 0),
      z: oz + dy * (CELL / 2 - 0.012) + (dx !== 0 ? along : 0),
      y: 1.0 + h(1204) * 0.9,
      rot: Math.atan2(nx, nz),
      nx,
      nz,
      radius: 0,
      variant: Math.floor(h(1205) * 1000),
      key: key("g", cx, cy),
    })
  }

  // --- one "main" prop per cell at most ---
  const m = h(1301)
  const jitter = (salt: number, amt: number) => (h(salt) - 0.5) * amt

  if (m < 0.028) {
    // office chair: shoved against a wall facing it, or knocked over in the open
    if (walls.length && h(1302) < 0.6) {
      const [dx, dy] = pickWall(1303)
      out.push({
        kind: "chair",
        x: ox + dx * 1.35 + (dy ? jitter(1304, 1.6) : 0),
        z: oz + dy * 1.35 + (dx ? jitter(1304, 1.6) : 0),
        rot: Math.atan2(dx, dy) + jitter(1305, 0.3),
        radius: 0.38,
        variant: 0,
        key: key("c", cx, cy),
      })
    } else {
      out.push({
        kind: "chair",
        x: ox + jitter(1306, 2),
        z: oz + jitter(1307, 2),
        rot: h(1308) * Math.PI * 2,
        radius: 0.45,
        variant: 1,
        key: key("c", cx, cy),
      })
    }
  } else if (m < 0.05 && walls.length) {
    const [dx, dy] = pickWall(1311)
    out.push({
      kind: "boxes",
      x: ox + dx * 1.45 + (dy ? jitter(1312, 1.8) : 0),
      z: oz + dy * 1.45 + (dx ? jitter(1312, 1.8) : 0),
      rot: Math.atan2(dx, dy) + jitter(1313, 0.4),
      radius: 0.5,
      variant: Math.floor(h(1314) * 3),
      key: key("b", cx, cy),
    })
  } else if (m < 0.085) {
    out.push({
      kind: "puddle",
      x: ox + jitter(1321, 2),
      z: oz + jitter(1322, 2),
      rot: h(1323) * Math.PI,
      radius: 0,
      variant: Math.floor(h(1324) * 1000),
      key: key("p", cx, cy),
    })
  } else if (m < 0.125 && (cx + cy) % 2 !== 0) {
    // a missing ceiling tile with wiring hanging out of the dark (only in cells without a light panel)
    const tile = CELL / 6
    out.push({
      kind: "hole",
      // tiles are centred on odd multiples of half a tile
      x: ox + (Math.floor(h(1331) * 6) - 2.5) * tile,
      z: oz + (Math.floor(h(1332) * 6) - 2.5) * tile,
      rot: 0,
      radius: 0,
      variant: Math.floor(h(1333) * 1000),
      key: key("h", cx, cy),
    })
  } else if (m < 0.127 && walls.length) {
    // a door that opens onto solid wall
    const [dx, dy] = pickWall(1341)
    out.push({
      kind: "door",
      x: ox + dx * (CELL / 2 - 0.02),
      z: oz + dy * (CELL / 2 - 0.02),
      rot: Math.atan2(-dx, -dy),
      nx: -dx,
      nz: -dy,
      radius: 0,
      variant: Math.floor(h(1342) * 3),
      key: key("d", cx, cy),
    })
  } else if (m < 0.142) {
    out.push({
      kind: "almond",
      x: ox + jitter(1351, 2.4),
      z: oz + jitter(1352, 2.4),
      rot: h(1353) * Math.PI * 2,
      radius: 0,
      variant: 0,
      key: key("a", cx, cy),
    })
  } else if (m < 0.152) {
    out.push({
      kind: "cones",
      x: ox + jitter(1361, 2),
      z: oz + jitter(1362, 2),
      rot: h(1363) * Math.PI * 2,
      radius: 0.3,
      variant: Math.floor(h(1364) * 3),
      key: key("k", cx, cy),
    })
  }
  return out
}

function key(prefix: string, cx: number, cy: number) {
  return `${prefix}:${cx},${cy}`
}

// ---------------------------------------------------------------------------
// Mesh factory — every geometry, material and texture is created once and
// shared across chunks. `isShared` lets the engine skip them on chunk dispose.
// ---------------------------------------------------------------------------

const GRAFFITI: { text: string; size: number; color: string }[] = [
  { text: "IT HEARS YOU", size: 70, color: "40,26,16" },
  { text: "DON'T RUN", size: 86, color: "40,26,16" },
  { text: "KEEP THE LIGHT ON IT", size: 52, color: "40,26,16" },
  { text: "DON'T LOOK AWAY", size: 64, color: "90,18,14" },
  { text: "THE TAPES ARE WRONG", size: 54, color: "40,26,16" },
  { text: "NOT REAL", size: 96, color: "90,18,14" },
  { text: "WHERE IS THE EXIT", size: 56, color: "40,26,16" },
  { text: "I WAS HERE", size: 80, color: "40,26,16" },
  { text: "STOP RECORDING", size: 60, color: "90,18,14" },
  { text: "TURN BACK", size: 84, color: "40,26,16" },
  { text: "DAY 41", size: 90, color: "40,26,16" },
  { text: "→", size: 150, color: "40,26,16" },
  { text: "←", size: 150, color: "40,26,16" },
  { text: "#tally", size: 0, color: "40,26,16" },
  { text: "#hands", size: 0, color: "60,30,20" },
  { text: "#hands", size: 0, color: "70,20,14" },
]

export class PropFactory {
  private geos = new Set<THREE.BufferGeometry>()
  private mats = new Set<THREE.Material>()
  private textures: THREE.Texture[] = []
  private graffitiMats: THREE.MeshStandardMaterial[] = []
  private graffitiGeo: THREE.PlaneGeometry

  private chairParts!: { geo: THREE.BufferGeometry; mat: THREE.Material; m: THREE.Matrix4 }[]
  private box!: { geo: THREE.BoxGeometry; mat: THREE.MeshStandardMaterial }
  private puddleGeo: THREE.CircleGeometry
  private puddleMat: THREE.MeshStandardMaterial
  private holeGeo: THREE.PlaneGeometry
  private holeMat: THREE.MeshBasicMaterial
  private tileMat: THREE.MeshStandardMaterial
  private wireGeo: THREE.CylinderGeometry
  private wireMats: THREE.MeshStandardMaterial[]
  private door!: { slab: THREE.BoxGeometry; frame: THREE.BoxGeometry; knob: THREE.SphereGeometry; mats: THREE.MeshStandardMaterial[]; frameMat: THREE.MeshStandardMaterial; knobMat: THREE.MeshStandardMaterial }
  private bottle!: { body: THREE.CylinderGeometry; cap: THREE.CylinderGeometry; label: THREE.CylinderGeometry; bodyMat: THREE.Material; capMat: THREE.Material; labelMat: THREE.Material }
  private cone!: { geo: THREE.ConeGeometry; base: THREE.BoxGeometry; mat: THREE.Material; stripe: THREE.CylinderGeometry; stripeMat: THREE.Material }

  constructor(private anisotropy = 4) {
    this.graffitiGeo = this.g(new THREE.PlaneGeometry(1, 1))
    GRAFFITI.forEach((g) => this.graffitiMats.push(this.m(this.makeGraffitiMaterial(g))))
    this.buildChair()
    this.buildBox()
    this.puddleGeo = this.g(new THREE.CircleGeometry(1, 20))
    this.puddleMat = this.m(
      new THREE.MeshStandardMaterial({
        color: 0x2a2208,
        roughness: 0.05,
        metalness: 0.2,
        transparent: true,
        opacity: 0.62,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      }),
    )
    this.holeGeo = this.g(new THREE.PlaneGeometry(CELL / 6 - 0.03, CELL / 6 - 0.03))
    this.holeMat = this.m(new THREE.MeshBasicMaterial({ color: 0x000000 }))
    this.tileMat = this.m(new THREE.MeshStandardMaterial({ color: 0xcfc59a, roughness: 0.95, side: THREE.DoubleSide }))
    this.wireGeo = this.g(new THREE.CylinderGeometry(0.008, 0.008, 1, 4).translate(0, -0.5, 0))
    this.wireMats = [0x111111, 0x6b1a12, 0x1a3a6b].map((c) => this.m(new THREE.MeshStandardMaterial({ color: c, roughness: 0.6 })))
    this.buildDoor()
    this.buildBottle()
    this.buildCones()
  }

  isShared(o: THREE.BufferGeometry | THREE.Material) {
    return this.geos.has(o as THREE.BufferGeometry) || this.mats.has(o as THREE.Material)
  }

  build(spec: PropSpec): THREE.Object3D | null {
    switch (spec.kind) {
      case "graffiti":
        return this.buildGraffiti(spec)
      case "chair":
        return this.placeChair(spec)
      case "boxes":
        return this.placeBoxes(spec)
      case "puddle":
        return this.placePuddle(spec)
      case "hole":
        return this.placeHole(spec)
      case "door":
        return this.placeDoor(spec)
      case "almond":
        return this.placeBottle(spec)
      case "cones":
        return this.placeCones(spec)
    }
  }

  dispose() {
    this.geos.forEach((g) => g.dispose())
    this.mats.forEach((m) => m.dispose())
    this.textures.forEach((t) => t.dispose())
  }

  // ---- helpers ----
  private g<T extends THREE.BufferGeometry>(geo: T): T {
    this.geos.add(geo)
    return geo
  }
  private m<T extends THREE.Material>(mat: T): T {
    this.mats.add(mat)
    return mat
  }
  private tex(c: HTMLCanvasElement) {
    const t = new THREE.CanvasTexture(c)
    t.colorSpace = THREE.SRGBColorSpace
    t.anisotropy = this.anisotropy
    this.textures.push(t)
    return t
  }

  // ---- graffiti ----
  private makeGraffitiMaterial(g: { text: string; size: number; color: string }) {
    const c = document.createElement("canvas")
    c.width = 512
    c.height = 256
    const ctx = c.getContext("2d")!
    const ink = (a: number) => `rgba(${g.color},${a})`
    if (g.text === "#tally") {
      ctx.strokeStyle = ink(0.8)
      ctx.lineCap = "round"
      ctx.lineWidth = 6
      let x = 30
      for (let group = 0; group < 7; group++) {
        for (let i = 0; i < 4; i++) {
          ctx.beginPath()
          ctx.moveTo(x + i * 14 + Math.random() * 3, 60 + Math.random() * 8)
          ctx.lineTo(x + i * 14 + Math.random() * 4, 190 + Math.random() * 10)
          ctx.stroke()
        }
        ctx.beginPath()
        ctx.moveTo(x - 6, 170)
        ctx.lineTo(x + 54, 80)
        ctx.stroke()
        x += 68
      }
    } else if (g.text === "#hands") {
      // smeared handprints sliding down the wall
      for (let i = 0; i < 3; i++) {
        const hx = 100 + i * 150 + Math.random() * 30
        const hy = 90 + Math.random() * 50
        ctx.fillStyle = ink(0.55)
        ctx.beginPath()
        ctx.ellipse(hx, hy + 30, 34, 40, 0, 0, Math.PI * 2)
        ctx.fill()
        for (let f = 0; f < 4; f++) {
          ctx.beginPath()
          ctx.ellipse(hx - 27 + f * 18, hy - 22 - (f === 1 || f === 2 ? 10 : 0), 8, 24, (f - 1.5) * 0.12, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.beginPath()
        ctx.ellipse(hx + 40, hy + 18, 9, 20, -0.8, 0, Math.PI * 2)
        ctx.fill()
        // drag marks
        const grad = ctx.createLinearGradient(0, hy + 60, 0, 256)
        grad.addColorStop(0, ink(0.4))
        grad.addColorStop(1, ink(0))
        ctx.fillStyle = grad
        ctx.fillRect(hx - 28, hy + 50, 50, 256 - hy - 50)
      }
    } else {
      ctx.save()
      ctx.translate(256, 128)
      ctx.rotate((Math.random() - 0.5) * 0.12)
      ctx.font = `900 ${g.size}px "Arial Black", Impact, sans-serif`
      ctx.textAlign = "center"
      ctx.textBaseline = "middle"
      // scrawl: draw the text several times with jitter for an uneven paint edge
      for (let i = 0; i < 4; i++) {
        ctx.fillStyle = ink(0.32)
        ctx.fillText(g.text, (Math.random() - 0.5) * 4, (Math.random() - 0.5) * 4)
      }
      const w = Math.min(480, ctx.measureText(g.text).width)
      ctx.restore()
      // paint drips
      ctx.fillStyle = ink(0.6)
      for (let i = 0; i < 9; i++) {
        const x = 256 - w / 2 + Math.random() * w
        const y = 128 + g.size * 0.3
        const len = 15 + Math.random() * 70
        ctx.fillRect(x, y, 2 + Math.random() * 3, len)
        ctx.beginPath()
        ctx.arc(x + 2, y + len, 3, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    return new THREE.MeshStandardMaterial({
      map: this.tex(c),
      transparent: true,
      depthWrite: false,
      roughness: 0.85,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    })
  }

  private buildGraffiti(spec: PropSpec) {
    const mat = this.graffitiMats[spec.variant % this.graffitiMats.length]
    const mesh = new THREE.Mesh(this.graffitiGeo, mat)
    const isHands = GRAFFITI[spec.variant % GRAFFITI.length].text === "#hands"
    const s = isHands ? 1.6 : 2.2
    mesh.scale.set(s, s / 2, 1)
    mesh.position.set(spec.x, spec.y ?? 1.4, spec.z)
    mesh.rotation.y = spec.rot
    return mesh
  }

  // ---- chair ----
  private buildChair() {
    const fabric = this.m(new THREE.MeshStandardMaterial({ color: 0x2c2c33, roughness: 0.95 }))
    const plastic = this.m(new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.5, metalness: 0.2 }))
    const parts: { geo: THREE.BufferGeometry; mat: THREE.Material; m: THREE.Matrix4 }[] = []
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, m: THREE.Matrix4) => parts.push({ geo: this.g(geo), mat, m })
    add(new THREE.BoxGeometry(0.5, 0.08, 0.48), fabric, new THREE.Matrix4().makeTranslation(0, 0.5, 0))
    add(
      new THREE.BoxGeometry(0.46, 0.55, 0.07),
      fabric,
      new THREE.Matrix4().makeRotationX(-0.12).setPosition(0, 0.85, -0.24),
    )
    add(new THREE.CylinderGeometry(0.03, 0.03, 0.38, 6), plastic, new THREE.Matrix4().makeTranslation(0, 0.28, 0))
    const leg = new THREE.BoxGeometry(0.035, 0.03, 0.3)
    leg.translate(0, 0, 0.15)
    this.g(leg)
    for (let i = 0; i < 5; i++) {
      parts.push({
        geo: leg,
        mat: plastic,
        m: new THREE.Matrix4().makeRotationY((i / 5) * Math.PI * 2).setPosition(0, 0.06, 0),
      })
    }
    for (const x of [-0.27, 0.27])
      add(new THREE.BoxGeometry(0.04, 0.04, 0.32), plastic, new THREE.Matrix4().makeTranslation(x, 0.68, 0.02))
    this.chairParts = parts
  }

  private placeChair(spec: PropSpec) {
    const g = new THREE.Group()
    const inner = new THREE.Group()
    for (const p of this.chairParts) {
      const mesh = new THREE.Mesh(p.geo, p.mat)
      mesh.applyMatrix4(p.m)
      inner.add(mesh)
    }
    g.add(inner)
    if (spec.variant === 1) {
      // knocked over on its side
      inner.rotation.z = Math.PI / 2
      inner.position.set(0.5, 0.25, 0)
    }
    g.position.set(spec.x, 0, spec.z)
    // chairs against walls face the wall — the seat back is toward you
    g.rotation.y = spec.rot
    return g
  }

  // ---- cardboard boxes ----
  private buildBox() {
    const c = document.createElement("canvas")
    c.width = c.height = 128
    const ctx = c.getContext("2d")!
    ctx.fillStyle = "#a07c48"
    ctx.fillRect(0, 0, 128, 128)
    for (let i = 0; i < 1500; i++) {
      ctx.fillStyle = `rgba(60,40,15,${Math.random() * 0.12})`
      ctx.fillRect(Math.random() * 128, Math.random() * 128, 1, 1)
    }
    ctx.fillStyle = "rgba(200,180,130,0.55)"
    ctx.fillRect(56, 0, 16, 128)
    ctx.fillStyle = "rgba(40,30,20,0.6)"
    ctx.font = "bold 14px monospace"
    ctx.fillText("FILES", 10, 30)
    ctx.fillText("1987", 10, 46)
    const g = this.g(new THREE.BoxGeometry(1, 1, 1))
    g.translate(0, 0.5, 0)
    this.box = { geo: g, mat: this.m(new THREE.MeshStandardMaterial({ map: this.tex(c), roughness: 1 })) }
  }

  private placeBoxes(spec: PropSpec) {
    const g = new THREE.Group()
    const layouts: [number, number, number, number, number, number, number][][] = [
      // x, y, z, w, h, d, rotY
      [
        [0, 0, 0, 0.6, 0.45, 0.45, 0],
        [0.05, 0.45, 0.02, 0.5, 0.4, 0.4, 0.2],
      ],
      [
        [-0.3, 0, 0, 0.55, 0.42, 0.45, 0.1],
        [0.32, 0, 0.05, 0.5, 0.5, 0.45, -0.15],
        [-0.25, 0.42, 0, 0.5, 0.38, 0.4, -0.25],
      ],
      [
        [0, 0, 0, 0.7, 0.5, 0.5, 0],
        [0, 0.5, 0, 0.6, 0.45, 0.45, 0.1],
        [0.02, 0.95, 0, 0.45, 0.35, 0.4, -0.2],
      ],
    ]
    for (const [x, y, z, w, h, d, r] of layouts[spec.variant % layouts.length]) {
      const b = new THREE.Mesh(this.box.geo, this.box.mat)
      b.scale.set(w, h, d)
      b.position.set(x, y, z)
      b.rotation.y = r
      g.add(b)
    }
    g.position.set(spec.x, 0, spec.z)
    g.rotation.y = spec.rot
    return g
  }

  // ---- wet carpet ----
  private placePuddle(spec: PropSpec) {
    const mesh = new THREE.Mesh(this.puddleGeo, this.puddleMat)
    mesh.rotation.x = -Math.PI / 2
    mesh.rotation.z = spec.rot
    const v = spec.variant / 1000
    mesh.scale.set(0.6 + v * 0.9, 0.4 + (1 - v) * 0.7, 1)
    mesh.position.set(spec.x, 0.004, spec.z)
    return mesh
  }

  // ---- missing ceiling tile ----
  private placeHole(spec: PropSpec) {
    const g = new THREE.Group()
    const hole = new THREE.Mesh(this.holeGeo, this.holeMat)
    hole.rotation.x = Math.PI / 2
    hole.position.y = WALL_HEIGHT - 0.004
    g.add(hole)
    const v = spec.variant
    // the fallen tile, hanging by one edge or on the floor
    const tile = new THREE.Mesh(this.holeGeo, this.tileMat)
    if (v % 2 === 0) {
      const pivot = new THREE.Group()
      pivot.position.set(-(CELL / 12), WALL_HEIGHT - 0.01, 0)
      pivot.rotation.z = -1.1 - (v % 7) * 0.05
      tile.rotation.x = Math.PI / 2
      tile.position.x = CELL / 12
      pivot.add(tile)
      g.add(pivot)
    } else {
      tile.rotation.x = -Math.PI / 2
      tile.rotation.z = (v % 10) * 0.3
      tile.position.set(0.4, 0.012, 0.3)
      g.add(tile)
    }
    // wires
    const n = 2 + (v % 3)
    for (let i = 0; i < n; i++) {
      const w = new THREE.Mesh(this.wireGeo, this.wireMats[(v + i) % this.wireMats.length])
      w.position.set(((v * (i + 3)) % 9) / 9 * 0.5 - 0.25, WALL_HEIGHT, (((v >> 2) * (i + 1)) % 9) / 9 * 0.5 - 0.25)
      w.scale.y = 0.4 + (((v >> i) % 7) / 7) * 0.9
      w.rotation.set(((v % 5) - 2) * 0.08, 0, ((i % 3) - 1) * 0.12)
      g.add(w)
    }
    g.position.set(spec.x, 0, spec.z)
    return g
  }

  // ---- door to nowhere ----
  private buildDoor() {
    const c = document.createElement("canvas")
    c.width = 128
    c.height = 256
    const ctx = c.getContext("2d")!
    ctx.fillStyle = "#7a6446"
    ctx.fillRect(0, 0, 128, 256)
    for (let y = 0; y < 256; y += 2) {
      ctx.fillStyle = `rgba(40,25,10,${Math.random() * 0.12})`
      ctx.fillRect(0, y, 128, 1)
    }
    // panel insets
    ctx.strokeStyle = "rgba(30,20,8,0.35)"
    ctx.lineWidth = 3
    ctx.strokeRect(16, 18, 96, 96)
    ctx.strokeRect(16, 134, 96, 104)
    const wood = this.m(new THREE.MeshStandardMaterial({ map: this.tex(c), roughness: 0.8 }))
    const grey = this.m(new THREE.MeshStandardMaterial({ color: 0x8a8a82, roughness: 0.6 }))
    const dark = this.m(new THREE.MeshStandardMaterial({ color: 0x3a3226, roughness: 0.8 }))
    this.door = {
      slab: this.g(new THREE.BoxGeometry(0.9, 2.05, 0.05)),
      frame: this.g(new THREE.BoxGeometry(1, 1, 1)),
      knob: this.g(new THREE.SphereGeometry(0.035, 8, 8)),
      mats: [wood, grey, dark],
      frameMat: this.m(new THREE.MeshStandardMaterial({ color: 0x5e5240, roughness: 0.8 })),
      knobMat: this.m(new THREE.MeshStandardMaterial({ color: 0xb8a878, roughness: 0.3, metalness: 0.8 })),
    }
  }

  private placeDoor(spec: PropSpec) {
    const g = new THREE.Group()
    const d = this.door
    const slab = new THREE.Mesh(d.slab, d.mats[spec.variant % d.mats.length])
    slab.position.set(0, 1.025, 0.03)
    g.add(slab)
    for (const [w, h, x, y] of [
      [0.07, 2.12, -0.49, 1.06],
      [0.07, 2.12, 0.49, 1.06],
      [1.05, 0.07, 0, 2.12],
    ]) {
      const f = new THREE.Mesh(d.frame, d.frameMat)
      f.scale.set(w, h, 0.06)
      f.position.set(x, y, 0.03)
      g.add(f)
    }
    const knob = new THREE.Mesh(d.knob, d.knobMat)
    knob.position.set(0.36, 1.0, 0.08)
    g.add(knob)
    g.position.set(spec.x, 0, spec.z)
    g.rotation.y = spec.rot
    return g
  }

  // ---- almond water ----
  private buildBottle() {
    this.bottle = {
      body: this.g(new THREE.CylinderGeometry(0.038, 0.04, 0.2, 10).translate(0, 0.1, 0)),
      cap: this.g(new THREE.CylinderGeometry(0.016, 0.016, 0.03, 8).translate(0, 0.225, 0)),
      label: this.g(new THREE.CylinderGeometry(0.0405, 0.0405, 0.07, 10, 1, true).translate(0, 0.1, 0)),
      bodyMat: this.m(
        new THREE.MeshStandardMaterial({ color: 0xf2ead0, roughness: 0.15, transparent: true, opacity: 0.75 }),
      ),
      capMat: this.m(new THREE.MeshStandardMaterial({ color: 0x2a5a9a, roughness: 0.4 })),
      // faintly self-lit so it reads as something worth picking up
      labelMat: this.m(new THREE.MeshStandardMaterial({ color: 0xd8c27a, emissive: 0x4a3a10, roughness: 0.6 })),
    }
  }

  private placeBottle(spec: PropSpec) {
    const g = new THREE.Group()
    const b = this.bottle
    g.add(new THREE.Mesh(b.body, b.bodyMat), new THREE.Mesh(b.cap, b.capMat), new THREE.Mesh(b.label, b.labelMat))
    g.position.set(spec.x, 0, spec.z)
    g.rotation.y = spec.rot
    g.scale.setScalar(1.5)
    g.userData.pickup = spec.key
    return g
  }

  // ---- wet floor cones ----
  private buildCones() {
    this.cone = {
      geo: this.g(new THREE.ConeGeometry(0.13, 0.55, 12).translate(0, 0.3, 0)),
      base: this.g(new THREE.BoxGeometry(0.3, 0.03, 0.3).translate(0, 0.015, 0)),
      mat: this.m(new THREE.MeshStandardMaterial({ color: 0xd9a21a, roughness: 0.5 })),
      stripe: this.g(new THREE.CylinderGeometry(0.06, 0.075, 0.07, 12, 1, true).translate(0, 0.3, 0)),
      stripeMat: this.m(new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.6 })),
    }
  }

  private placeCones(spec: PropSpec) {
    const g = new THREE.Group()
    const c = this.cone
    const count = 1 + (spec.variant % 3)
    for (let i = 0; i < count; i++) {
      const one = new THREE.Group()
      one.add(new THREE.Mesh(c.geo, c.mat), new THREE.Mesh(c.base, c.mat), new THREE.Mesh(c.stripe, c.stripeMat))
      one.position.set(i * 0.45 - 0.2, 0, (i % 2) * 0.3)
      // one of them knocked over
      if (i === 1) {
        one.rotation.z = Math.PI / 2
        one.position.y = 0.13
      }
      g.add(one)
    }
    g.position.set(spec.x, 0, spec.z)
    g.rotation.y = spec.rot
    return g
  }
}
