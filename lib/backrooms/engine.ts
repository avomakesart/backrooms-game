import * as THREE from "three"
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js"
import { RenderPass } from "three/addons/postprocessing/RenderPass.js"
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js"
import { AfterimagePass } from "three/addons/postprocessing/AfterimagePass.js"
import { VHSShader } from "./vhs"
import { AudioEngine } from "./audio"
import {
  CELL,
  WALL_HEIGHT,
  getCell,
  isWall,
  worldToCell,
  cellToWorld,
  getSector,
  sectorOf,
  type Theme,
} from "./maze"
import { hash2, makeRng } from "./rng"

export type Quality = "low" | "medium" | "high"

export interface EngineSettings {
  volume: number
  sensitivity: number
  quality: Quality
  vhs: boolean
  motionBlur: boolean
}

export interface EngineCallbacks {
  onStamina?: (v: number) => void
  onExit?: () => void
  onChaseChange?: (active: boolean) => void
  onEvent?: (label: string) => void
}

const CHUNK = 6 // cells per chunk side

interface Chunk {
  key: string
  group: THREE.Group
  fixtures: THREE.Vector3[]
}

const THEME_COLORS: Record<Theme, { wall: number; floor: number; ceil: number; light: number; fog: number }> = {
  office: { wall: 0xb8a44e, floor: 0x9c8a3e, ceil: 0xcabf7a, light: 0xfff2c0, fog: 0x6f6536 },
  open: { wall: 0xbfaf58, floor: 0xa1903f, ceil: 0xd0c585, light: 0xfff4c8, fog: 0x756a38 },
  pool: { wall: 0x9fb6c4, floor: 0x76a8c0, ceil: 0xcfe0e8, light: 0xeaf6ff, fog: 0x4f7484 },
  red: { wall: 0x6e2424, floor: 0x471616, ceil: 0x7a2a2a, light: 0xff5a4a, fog: 0x3a0e0e },
  playroom: { wall: 0xb88a5a, floor: 0x9a6a3a, ceil: 0xd6c08a, light: 0xffe6b0, fog: 0x5e4628 },
  tv: { wall: 0x7a7458, floor: 0x5e5942, ceil: 0x8a8468, light: 0xcfcab0, fog: 0x3c3a2e },
}

export class BackroomsEngine {
  private container: HTMLElement
  private renderer: THREE.WebGLRenderer
  private scene: THREE.Scene
  private camera: THREE.PerspectiveCamera
  private composer!: EffectComposer
  private vhsPass!: ShaderPass
  private afterimage!: AfterimagePass
  private clock = new THREE.Clock()
  private rafId = 0
  private running = false
  private paused = false

  private settings: EngineSettings
  private callbacks: EngineCallbacks
  audio = new AudioEngine()

  // player state
  private yaw = 0
  private pitch = 0
  private pos = new THREE.Vector3(0, 1.6, 0)
  private velocity = new THREE.Vector3()
  private keys = new Set<string>()
  private touchMove = { x: 0, y: 0 }
  private touchSprint = false
  private touchCrouch = false
  private eyeHeight = 1.6
  private crouching = false
  private stamina = 100
  private bobPhase = 0
  private stepTimer = 0
  private radius = 0.32
  private totalDistance = 0

  // lights
  private ambient!: THREE.HemisphereLight
  private flashlight!: THREE.SpotLight
  private flashlightOn = false
  private dynLights: THREE.PointLight[] = []
  private activeFixtures: THREE.Vector3[] = []

  // world
  private chunks = new Map<string, Chunk>()
  private currentChunk = { cx: Infinity, cy: Infinity }
  private wallMat!: THREE.MeshStandardMaterial
  private floorMat!: THREE.MeshStandardMaterial
  private ceilMat!: THREE.MeshStandardMaterial
  private wallGeo!: THREE.BoxGeometry
  private panelGeo!: THREE.BoxGeometry
  private textures: THREE.Texture[] = []

  // dust
  private dust!: THREE.Points

  // entity
  private entity!: THREE.Group
  private entityActive = false
  private entityState: "lurk" | "peek" | "chase" = "lurk"
  private entityPos = new THREE.Vector3()
  private entityTimer = 0
  private entitySpawnCooldown = 18
  private stareTimer = 0
  private losBrokenTimer = 0
  private chaseIntensity = 0

  // exit
  private exitMesh: THREE.Group | null = null
  private exitPos = new THREE.Vector3()
  private exitFound = false

  // events
  private eventTimer = 6
  private randomSfxTimer = 4
  private distortionTarget = 0
  private glitchTarget = 0
  private rng = makeRng((Math.random() * 1e9) | 0)

  // reusable
  private raycaster = new THREE.Raycaster()
  private tmpV = new THREE.Vector3()
  private frustum = new THREE.Frustum()
  private projScreenMatrix = new THREE.Matrix4()

  constructor(container: HTMLElement, settings: EngineSettings, callbacks: EngineCallbacks) {
    this.container = container
    this.settings = settings
    this.callbacks = callbacks

    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" })
    this.renderer.setClearColor(0x000000)
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    container.appendChild(this.renderer.domElement)

    this.scene = new THREE.Scene()
    this.camera = new THREE.PerspectiveCamera(72, 1, 0.05, 200)
    this.scene.add(this.camera)

    this.buildMaterials()
    this.buildLights()
    this.buildDust()
    this.buildEntity()
    this.setupComposer()
    this.applyQuality()
    this.handleResize()

    window.addEventListener("resize", this.handleResize)
  }

  // ---------- procedural textures ----------
  private makeTexture(
    base: string,
    draw: (ctx: CanvasRenderingContext2D, s: number) => void,
    repeat = 1,
  ): THREE.Texture {
    const s = 256
    const c = document.createElement("canvas")
    c.width = s
    c.height = s
    const ctx = c.getContext("2d")!
    ctx.fillStyle = base
    ctx.fillRect(0, 0, s, s)
    draw(ctx, s)
    const tex = new THREE.CanvasTexture(c)
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping
    tex.repeat.set(repeat, repeat)
    tex.anisotropy = 4
    tex.colorSpace = THREE.SRGBColorSpace
    this.textures.push(tex)
    return tex
  }

  private buildMaterials() {
    // wallpaper: faint vertical stripes + water stains + damage
    const wallTex = this.makeTexture("#c4b056", (ctx, s) => {
      for (let x = 0; x < s; x += 8) {
        ctx.fillStyle = x % 16 === 0 ? "rgba(0,0,0,0.05)" : "rgba(255,255,255,0.04)"
        ctx.fillRect(x, 0, 4, s)
      }
      // water stains
      for (let i = 0; i < 6; i++) {
        const x = Math.random() * s
        const y = Math.random() * s
        const r = 12 + Math.random() * 40
        const g = ctx.createRadialGradient(x, y, 0, x, y, r)
        g.addColorStop(0, "rgba(60,45,20,0.28)")
        g.addColorStop(1, "rgba(60,45,20,0)")
        ctx.fillStyle = g
        ctx.fillRect(x - r, y - r, r * 2, r * 2)
      }
      // wallpaper damage scuffs
      for (let i = 0; i < 200; i++) {
        ctx.fillStyle = `rgba(0,0,0,${Math.random() * 0.06})`
        ctx.fillRect(Math.random() * s, Math.random() * s, 1, Math.random() * 3)
      }
    })

    const floorTex = this.makeTexture("#a8963f", (ctx, s) => {
      // carpet speckle
      for (let i = 0; i < 9000; i++) {
        const v = Math.random()
        ctx.fillStyle = v > 0.5 ? `rgba(0,0,0,${Math.random() * 0.12})` : `rgba(255,255,255,${Math.random() * 0.07})`
        ctx.fillRect(Math.random() * s, Math.random() * s, 1, 1)
      }
      for (let i = 0; i < 5; i++) {
        const x = Math.random() * s
        const y = Math.random() * s
        const r = 20 + Math.random() * 50
        const g = ctx.createRadialGradient(x, y, 0, x, y, r)
        g.addColorStop(0, "rgba(40,30,12,0.25)")
        g.addColorStop(1, "rgba(40,30,12,0)")
        ctx.fillStyle = g
        ctx.fillRect(x - r, y - r, r * 2, r * 2)
      }
    })
    floorTex.repeat.set(CHUNK, CHUNK)

    const ceilTex = this.makeTexture("#d8cd8e", (ctx, s) => {
      // tile grid
      ctx.strokeStyle = "rgba(0,0,0,0.12)"
      ctx.lineWidth = 2
      for (let i = 0; i <= s; i += s / 4) {
        ctx.beginPath()
        ctx.moveTo(i, 0)
        ctx.lineTo(i, s)
        ctx.moveTo(0, i)
        ctx.lineTo(s, i)
        ctx.stroke()
      }
      // discoloration
      for (let i = 0; i < 8; i++) {
        const x = Math.random() * s
        const y = Math.random() * s
        const r = 15 + Math.random() * 45
        const g = ctx.createRadialGradient(x, y, 0, x, y, r)
        g.addColorStop(0, "rgba(90,70,30,0.3)")
        g.addColorStop(1, "rgba(90,70,30,0)")
        ctx.fillStyle = g
        ctx.fillRect(x - r, y - r, r * 2, r * 2)
      }
    })
    ceilTex.repeat.set(CHUNK, CHUNK)

    this.wallMat = new THREE.MeshStandardMaterial({ map: wallTex, color: 0xffffff, roughness: 0.95, metalness: 0 })
    this.floorMat = new THREE.MeshStandardMaterial({ map: floorTex, color: 0xffffff, roughness: 1, metalness: 0 })
    this.ceilMat = new THREE.MeshStandardMaterial({ map: ceilTex, color: 0xffffff, roughness: 0.9, metalness: 0 })

    this.wallGeo = new THREE.BoxGeometry(CELL, WALL_HEIGHT, CELL)
    this.panelGeo = new THREE.BoxGeometry(CELL * 0.55, 0.08, CELL * 0.55)
  }

  private buildLights() {
    this.ambient = new THREE.HemisphereLight(0xfff0c0, 0x6b5d2a, 0.95)
    this.scene.add(this.ambient)

    this.flashlight = new THREE.SpotLight(0xfff6e0, 0, 24, Math.PI / 7, 0.4, 1.4)
    this.flashlight.position.set(0, 0, 0)
    this.camera.add(this.flashlight)
    this.flashlight.target.position.set(0, 0, -1)
    this.camera.add(this.flashlight.target)

    for (let i = 0; i < 6; i++) {
      const p = new THREE.PointLight(0xfff2c0, 0, 14, 2)
      this.scene.add(p)
      this.dynLights.push(p)
    }
  }

  private buildDust() {
    const count = 600
    const geo = new THREE.BufferGeometry()
    const positions = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 40
      positions[i * 3 + 1] = Math.random() * WALL_HEIGHT
      positions[i * 3 + 2] = (Math.random() - 0.5) * 40
    }
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3))
    const mat = new THREE.PointsMaterial({
      color: 0xfff6d0,
      size: 0.025,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      sizeAttenuation: true,
    })
    this.dust = new THREE.Points(geo, mat)
    this.dust.frustumCulled = false
    this.scene.add(this.dust)
  }

  private buildEntity() {
    this.entity = new THREE.Group()
    const mat = new THREE.MeshStandardMaterial({ color: 0x05060a, roughness: 1, metalness: 0, emissive: 0x000000 })
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 1.5, 4, 8), mat)
    body.position.y = 1.1
    body.scale.set(1, 1.15, 0.7)
    this.entity.add(body)
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.26, 10, 10), mat)
    head.position.y = 2.0
    this.entity.add(head)
    // faint eyes
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0xfff2c0 })
    for (const sx of [-0.09, 0.09]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.035, 6, 6), eyeMat)
      eye.position.set(sx, 2.02, 0.22)
      this.entity.add(eye)
    }
    this.entity.visible = false
    this.scene.add(this.entity)
  }

  private setupComposer() {
    this.composer = new EffectComposer(this.renderer)
    this.composer.addPass(new RenderPass(this.scene, this.camera))
    this.afterimage = new AfterimagePass(0.82)
    this.afterimage.enabled = this.settings.motionBlur
    this.composer.addPass(this.afterimage)
    this.vhsPass = new ShaderPass(VHSShader)
    this.vhsPass.uniforms.enabled.value = this.settings.vhs ? 1 : 0
    this.composer.addPass(this.vhsPass)
  }

  // ---------- chunk world ----------
  private chunkKey(cx: number, cy: number) {
    return cx + "|" + cy
  }

  private buildChunk(ccx: number, ccy: number): Chunk {
    const group = new THREE.Group()
    const fixtures: THREE.Vector3[] = []
    const startX = ccx * CHUNK
    const startY = ccy * CHUNK

    // dominant theme of this chunk (for tinting floor/ceiling/fog of special rooms)
    const midCell = getCell(startX + (CHUNK >> 1), startY + (CHUNK >> 1))
    const theme = midCell.special ? midCell.theme : "office"
    const colors = THEME_COLORS[theme]

    // floor
    const floorGeo = new THREE.PlaneGeometry(CHUNK * CELL, CHUNK * CELL)
    const floorMat = this.floorMat.clone()
    floorMat.color = new THREE.Color(colors.floor)
    const floor = new THREE.Mesh(floorGeo, floorMat)
    floor.rotation.x = -Math.PI / 2
    floor.position.set((startX + CHUNK / 2 - 0.5) * CELL, 0, (startY + CHUNK / 2 - 0.5) * CELL)
    group.add(floor)

    // ceiling
    const ceil = new THREE.Mesh(floorGeo.clone(), (() => {
      const m = this.ceilMat.clone()
      m.color = new THREE.Color(colors.ceil)
      return m
    })())
    ceil.rotation.x = Math.PI / 2
    ceil.position.set((startX + CHUNK / 2 - 0.5) * CELL, WALL_HEIGHT, (startY + CHUNK / 2 - 0.5) * CELL)
    group.add(ceil)

    // gather wall cells + light cells
    const wallMatrices: THREE.Matrix4[] = []
    const wallColors: THREE.Color[] = []
    const panelMatrices: THREE.Matrix4[] = []
    const panelColors: THREE.Color[] = []
    const m = new THREE.Matrix4()
    const wallBaseColor = new THREE.Color(colors.wall)

    for (let ly = 0; ly < CHUNK; ly++) {
      for (let lx = 0; lx < CHUNK; lx++) {
        const cx = startX + lx
        const cy = startY + ly
        const cell = getCell(cx, cy)
        const { x, z } = cellToWorld(cx, cy)
        if (isWall(cx, cy)) {
          m.makeTranslation(x, WALL_HEIGHT / 2, z)
          wallMatrices.push(m.clone())
          const tint = 0.82 + hash2(cx, cy, 700) * 0.3
          wallColors.push(wallBaseColor.clone().multiplyScalar(tint))
        } else {
          // ceiling light on a lattice over open cells
          if (cx % 2 === 0 && cy % 2 === 0) {
            const dead = cell.dark && hash2(cx, cy, 404) > 0.4
            m.makeTranslation(x, WALL_HEIGHT - 0.05, z)
            panelMatrices.push(m.clone())
            const lc = new THREE.Color(colors.light)
            panelColors.push(dead ? lc.multiplyScalar(0.04) : lc.multiplyScalar(0.9))
            if (!dead) fixtures.push(new THREE.Vector3(x, WALL_HEIGHT - 0.2, z))
          }
        }
      }
    }

    if (wallMatrices.length) {
      const wm = this.wallMat.clone()
      const inst = new THREE.InstancedMesh(this.wallGeo, wm, wallMatrices.length)
      inst.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(wallMatrices.length * 3), 3)
      for (let i = 0; i < wallMatrices.length; i++) {
        inst.setMatrixAt(i, wallMatrices[i])
        inst.setColorAt(i, wallColors[i])
      }
      inst.castShadow = false
      inst.receiveShadow = false
      group.add(inst)
    }

    if (panelMatrices.length) {
      const pm = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })
      const inst = new THREE.InstancedMesh(this.panelGeo, pm, panelMatrices.length)
      inst.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(panelMatrices.length * 3), 3)
      for (let i = 0; i < panelMatrices.length; i++) {
        inst.setMatrixAt(i, panelMatrices[i])
        inst.setColorAt(i, panelColors[i])
      }
      group.add(inst)
    }

    // special-room props
    if (theme === "tv") this.addTVRoom(group, startX, startY)
    if (theme === "playroom") this.addPlayroom(group, startX, startY)
    if (theme === "pool") this.addPool(group, startX, startY)

    this.scene.add(group)
    return { key: this.chunkKey(ccx, ccy), group, fixtures }
  }

  private addTVRoom(group: THREE.Group, sx: number, sy: number) {
    const { x, z } = cellToWorld(sx + (CHUNK >> 1), sy + (CHUNK >> 1))
    // chair
    const chair = new THREE.Mesh(
      new THREE.BoxGeometry(0.6, 0.9, 0.6),
      new THREE.MeshStandardMaterial({ color: 0x2a2620, roughness: 1 }),
    )
    chair.position.set(x, 0.45, z + 1)
    group.add(chair)
    // tv playing static
    const tvBody = new THREE.Mesh(
      new THREE.BoxGeometry(1.0, 0.8, 0.8),
      new THREE.MeshStandardMaterial({ color: 0x1a1a18, roughness: 0.8 }),
    )
    tvBody.position.set(x, 0.7, z - 1.5)
    group.add(tvBody)
    const staticTex = this.makeStaticTexture()
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.8, 0.6),
      new THREE.MeshBasicMaterial({ map: staticTex, toneMapped: false }),
    )
    screen.position.set(x, 0.75, z - 1.09)
    group.add(screen)
    const glow = new THREE.PointLight(0xbfcfff, 1.2, 6, 2)
    glow.position.set(x, 0.8, z - 1)
    group.add(glow)
  }

  private makeStaticTexture() {
    const c = document.createElement("canvas")
    c.width = c.height = 64
    const ctx = c.getContext("2d")!
    const img = ctx.createImageData(64, 64)
    for (let i = 0; i < img.data.length; i += 4) {
      const v = Math.random() * 255
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v
      img.data[i + 3] = 255
    }
    ctx.putImageData(img, 0, 0)
    const tex = new THREE.CanvasTexture(c)
    tex.colorSpace = THREE.SRGBColorSpace
    this.textures.push(tex)
    // store for animation
    this.staticTextures.push({ tex, ctx })
    return tex
  }
  private staticTextures: { tex: THREE.CanvasTexture; ctx: CanvasRenderingContext2D }[] = []

  private addPlayroom(group: THREE.Group, sx: number, sy: number) {
    const { x, z } = cellToWorld(sx + (CHUNK >> 1), sy + (CHUNK >> 1))
    const colorsArr = [0xc0392b, 0x2980b9, 0xf1c40f, 0x27ae60]
    for (let i = 0; i < 8; i++) {
      const cube = new THREE.Mesh(
        new THREE.BoxGeometry(0.4, 0.4, 0.4),
        new THREE.MeshStandardMaterial({ color: colorsArr[i % 4], roughness: 0.9 }),
      )
      cube.position.set(x + (Math.random() - 0.5) * 6, 0.2, z + (Math.random() - 0.5) * 6)
      cube.rotation.y = Math.random() * Math.PI
      group.add(cube)
    }
  }

  private addPool(group: THREE.Group, sx: number, sy: number) {
    const { x, z } = cellToWorld(sx + (CHUNK >> 1), sy + (CHUNK >> 1))
    const water = new THREE.Mesh(
      new THREE.PlaneGeometry(CHUNK * CELL * 0.7, CHUNK * CELL * 0.7),
      new THREE.MeshStandardMaterial({
        color: 0x3fa8d8,
        transparent: true,
        opacity: 0.55,
        roughness: 0.15,
        metalness: 0.3,
      }),
    )
    water.rotation.x = -Math.PI / 2
    water.position.set(x, 0.06, z)
    group.add(water)
  }

  private updateChunks() {
    const ccx = Math.floor((this.pos.x / CELL + 0.5) / CHUNK)
    const ccy = Math.floor((this.pos.z / CELL + 0.5) / CHUNK)
    if (ccx === this.currentChunk.cx && ccy === this.currentChunk.cy) return
    this.currentChunk = { cx: ccx, cy: ccy }

    const r = this.chunkRadius
    const needed = new Set<string>()
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const key = this.chunkKey(ccx + dx, ccy + dy)
        needed.add(key)
        if (!this.chunks.has(key)) {
          this.chunks.set(key, this.buildChunk(ccx + dx, ccy + dy))
        }
      }
    }
    // remove far chunks
    for (const [key, chunk] of this.chunks) {
      if (!needed.has(key)) {
        this.disposeChunk(chunk)
        this.chunks.delete(key)
      }
    }
    // rebuild active fixtures list
    this.activeFixtures = []
    for (const chunk of this.chunks.values()) {
      for (const f of chunk.fixtures) this.activeFixtures.push(f)
    }
  }

  private disposeChunk(chunk: Chunk) {
    this.scene.remove(chunk.group)
    chunk.group.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (mesh.geometry && mesh.geometry !== this.wallGeo && mesh.geometry !== this.panelGeo) {
        mesh.geometry.dispose()
      }
      const mat = (mesh as any).material
      if (mat && mat !== this.wallMat && mat !== this.floorMat && mat !== this.ceilMat) {
        if (Array.isArray(mat)) mat.forEach((mm) => mm.dispose())
        else mat.dispose()
      }
    })
  }

  // ---------- collision ----------
  private circleBlocked(x: number, z: number): boolean {
    const r = this.radius
    const minCx = worldToCell(x - r, z - r)
    const maxCx = worldToCell(x + r, z + r)
    for (let cy = minCx.cy; cy <= maxCx.cy; cy++) {
      for (let cx = minCx.cx; cx <= maxCx.cx; cx++) {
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

  // ---------- entity ----------
  private hasLineOfSight(from: THREE.Vector3, to: THREE.Vector3): boolean {
    // DDA across the wall grid
    const x0 = from.x / CELL + 0.5
    const y0 = from.z / CELL + 0.5
    const x1 = to.x / CELL + 0.5
    const y1 = to.z / CELL + 0.5
    const dx = x1 - x0
    const dy = y1 - y0
    const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) * 2)
    for (let i = 1; i < steps; i++) {
      const t = i / steps
      const cx = Math.floor(x0 + dx * t)
      const cy = Math.floor(y0 + dy * t)
      if (isWall(cx, cy)) return false
    }
    return true
  }

  private findOpenCellNear(originX: number, originZ: number, minR: number, maxR: number): THREE.Vector3 | null {
    for (let attempt = 0; attempt < 30; attempt++) {
      const ang = this.rng() * Math.PI * 2
      const dist = minR + this.rng() * (maxR - minR)
      const wx = originX + Math.cos(ang) * dist
      const wz = originZ + Math.sin(ang) * dist
      const { cx, cy } = worldToCell(wx, wz)
      if (!isWall(cx, cy)) {
        const { x, z } = cellToWorld(cx, cy)
        return new THREE.Vector3(x, 0, z)
      }
    }
    return null
  }

  private spawnEntity() {
    const spot = this.findOpenCellNear(this.pos.x, this.pos.z, 16, 30)
    if (!spot) return
    // prefer somewhere currently out of sight for a "it was always there" feel
    this.entityPos.copy(spot)
    this.entity.position.copy(spot)
    this.entity.visible = true
    this.entityActive = true
    this.entityState = "lurk"
    this.entityTimer = 0
    this.stareTimer = 0
    this.losBrokenTimer = 0
    this.callbacks.onEvent?.("a figure")
    this.audio.distantFootstep()
  }

  private despawnEntity() {
    this.entity.visible = false
    this.entityActive = false
    this.entitySpawnCooldown = 16 + this.rng() * 26
    this.setChase(0)
  }

  private updateEntity(dt: number) {
    if (!this.entityActive) {
      this.entitySpawnCooldown -= dt
      if (this.entitySpawnCooldown <= 0 && this.rng() < 0.4) {
        this.spawnEntity()
      } else if (this.entitySpawnCooldown <= 0) {
        this.entitySpawnCooldown = 8 + this.rng() * 12
      }
      return
    }

    this.entityTimer += dt
    const toPlayer = this.tmpV.copy(this.pos).setY(0).sub(this.entityPos.clone().setY(0))
    const dist = toPlayer.length()
    toPlayer.normalize()

    // face the player
    this.entity.lookAt(this.pos.x, this.entity.position.y, this.pos.z)

    // is the entity visible on screen and roughly centered?
    this.projScreenMatrix.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.projScreenMatrix)
    const headPos = this.tmpV.copy(this.entityPos).setY(1.8)
    const inView = this.frustum.containsPoint(headPos)
    const los = this.hasLineOfSight(this.camera.getWorldPosition(new THREE.Vector3()), this.tmpV.copy(this.entityPos).setY(1.6))
    const seen = inView && los

    // center-of-screen dot product for "staring"
    const camDir = this.camera.getWorldDirection(new THREE.Vector3())
    const toEnt = this.entityPos.clone().setY(1.6).sub(this.camera.getWorldPosition(new THREE.Vector3())).normalize()
    const centered = camDir.dot(toEnt) > 0.93

    if (this.entityState === "lurk") {
      // drift slowly, peek around
      this.entityPos.addScaledVector(toPlayer, dt * 0.4)
      this.entity.position.lerp(this.entityPos, 0.2)

      if (seen && centered) {
        this.stareTimer += dt
        // sometimes vanish when stared at from afar
        if (dist > 18 && this.rng() < dt * 0.5) {
          this.callbacks.onEvent?.("gone")
          this.glitchTarget = 1
          this.despawnEntity()
          return
        }
        if (this.stareTimer > 2.6 || dist < 6) {
          this.entityState = "chase"
          this.callbacks.onChaseChange?.(true)
          this.audio.thump()
        }
      } else {
        this.stareTimer = Math.max(0, this.stareTimer - dt * 0.5)
      }
      if (dist < 6) {
        this.entityState = "chase"
        this.callbacks.onChaseChange?.(true)
        this.audio.thump()
      }
      // occasional whisper while lurking
      if (this.rng() < dt * 0.15) this.audio.whisper()
    } else if (this.entityState === "chase") {
      const speed = 4.2
      // move toward player, attempt to respect walls
      const next = this.entityPos.clone().addScaledVector(toPlayer, dt * speed)
      const { cx, cy } = worldToCell(next.x, next.z)
      if (!isWall(cx, cy)) {
        this.entityPos.copy(next)
      } else {
        // try sliding on one axis
        const altX = this.entityPos.clone()
        altX.x = next.x
        if (!isWall(worldToCell(altX.x, altX.z).cx, worldToCell(altX.x, altX.z).cy)) this.entityPos.copy(altX)
        else {
          const altZ = this.entityPos.clone()
          altZ.z = next.z
          if (!isWall(worldToCell(altZ.x, altZ.z).cx, worldToCell(altZ.x, altZ.z).cy)) this.entityPos.copy(altZ)
        }
      }
      this.entity.position.lerp(this.entityPos, 0.4)

      // chase intensity scales with closeness
      const target = THREE.MathUtils.clamp(1 - (dist - 4) / 24, 0.3, 1)
      this.setChase(target)
      this.distortionTarget = Math.max(this.distortionTarget, target * 0.7)
      this.audio.distantFootstep()

      // escape by breaking line of sight
      if (!los) {
        this.losBrokenTimer += dt
        if (this.losBrokenTimer > 4) {
          this.callbacks.onEvent?.("lost it")
          this.callbacks.onChaseChange?.(false)
          this.despawnEntity()
          return
        }
      } else {
        this.losBrokenTimer = 0
      }

      // caught — soft reset (no death screen, just a violent glitch + relocation)
      if (dist < 1.2) {
        this.glitchTarget = 1
        this.audio.thump()
        this.callbacks.onChaseChange?.(false)
        this.despawnEntity()
      }
    }
  }

  private setChase(v: number) {
    this.chaseIntensity = v
    this.audio.setChase(v)
  }

  // ---------- exit ----------
  private maybeSpawnExit() {
    if (this.exitFound || this.exitMesh) return
    if (this.totalDistance < 500) return
    // rare chance, scaling slowly with how far you've wandered
    const chance = Math.min(0.02, 0.002 + this.totalDistance / 400000)
    if (this.rng() < chance) {
      const spot = this.findOpenCellNear(this.pos.x, this.pos.z, 10, 18)
      if (!spot) return
      this.spawnExit(spot)
    }
  }

  private spawnExit(spot: THREE.Vector3) {
    const g = new THREE.Group()
    // a doorway with bright white light behind it
    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(1.6, 2.6, 0.3),
      new THREE.MeshStandardMaterial({ color: 0x202020, roughness: 1 }),
    )
    frame.position.y = 1.3
    g.add(frame)
    const opening = new THREE.Mesh(
      new THREE.PlaneGeometry(1.0, 2.2),
      new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
    )
    opening.position.set(0, 1.2, 0.18)
    g.add(opening)
    const exitLight = new THREE.PointLight(0xffffff, 3, 16, 2)
    exitLight.position.set(0, 1.5, 1)
    g.add(exitLight)
    // green EXIT sign
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(0.8, 0.25),
      new THREE.MeshBasicMaterial({ color: 0x39ff9e, toneMapped: false }),
    )
    sign.position.set(0, 2.5, 0.2)
    g.add(sign)
    g.position.copy(spot)
    this.exitMesh = g
    this.exitPos.copy(spot)
    this.scene.add(g)
    this.callbacks.onEvent?.("light ahead")
    this.audio.thump()
  }

  private checkExit() {
    if (!this.exitMesh || this.exitFound) return
    const d = this.tmpV.copy(this.pos).setY(0).distanceTo(this.exitPos.clone().setY(0))
    if (d < 1.6) {
      this.exitFound = true
      this.callbacks.onExit?.()
    }
  }

  // ---------- events ----------
  private updateEvents(dt: number) {
    this.eventTimer -= dt
    if (this.eventTimer <= 0) {
      this.eventTimer = 8 + this.rng() * 20
      const r = this.rng()
      if (r < 0.25) {
        this.callbacks.onEvent?.("the lights")
        this.glitchTarget = Math.max(this.glitchTarget, 0.5)
        this.audio.flickerPop()
      } else if (r < 0.45) {
        this.callbacks.onEvent?.("a whisper")
        this.audio.whisper()
      } else if (r < 0.6) {
        this.callbacks.onEvent?.("footsteps")
        this.audio.distantFootstep()
        setTimeout(() => this.audio.distantFootstep(), 360)
        setTimeout(() => this.audio.distantFootstep(), 700)
      } else if (r < 0.72) {
        this.callbacks.onEvent?.("distortion")
        this.distortionTarget = Math.max(this.distortionTarget, 0.6)
      } else if (r < 0.82) {
        this.callbacks.onEvent?.("a sound")
        this.audio.metallic()
      } else if (r < 0.9 && !this.entityActive) {
        this.spawnEntity()
      }
      // else: long silence (nothing)
    }

    this.randomSfxTimer -= dt
    if (this.randomSfxTimer <= 0) {
      this.randomSfxTimer = 5 + this.rng() * 16
      const r = this.rng()
      if (r < 0.4) this.audio.metallic()
      else if (r < 0.7) this.audio.distantFootstep()
      // else silence
    }
  }

  // ---------- main loop ----------
  private updatePlayer(dt: number) {
    const sprintHeld = (this.keys.has("shift") || this.touchSprint) && this.stamina > 1
    this.crouching = this.keys.has("control") || this.touchCrouch

    let forward = 0
    let strafe = 0
    if (this.keys.has("w")) forward += 1
    if (this.keys.has("s")) forward -= 1
    if (this.keys.has("d")) strafe += 1
    if (this.keys.has("a")) strafe -= 1
    // touch joystick
    if (Math.abs(this.touchMove.y) > 0.05) forward += -this.touchMove.y
    if (Math.abs(this.touchMove.x) > 0.05) strafe += this.touchMove.x
    forward = Math.max(-1, Math.min(1, forward))
    strafe = Math.max(-1, Math.min(1, strafe))

    const moving = forward !== 0 || strafe !== 0
    let speed = this.crouching ? 1.7 : 3.0
    if (sprintHeld && !this.crouching && moving) speed = 5.4

    // stamina
    if (sprintHeld && moving && !this.crouching) {
      this.stamina = Math.max(0, this.stamina - dt * 22)
    } else {
      this.stamina = Math.min(100, this.stamina + dt * 12)
    }
    this.callbacks.onStamina?.(this.stamina)

    // direction relative to yaw
    const sinY = Math.sin(this.yaw)
    const cosY = Math.cos(this.yaw)
    let dx = 0
    let dz = 0
    if (moving) {
      // forward vector (-z), strafe (x)
      const len = Math.hypot(forward, strafe) || 1
      const fx = (-sinY * forward + cosY * strafe) / len
      const fz = (-cosY * forward - sinY * strafe) / len
      dx = fx * speed * dt
      dz = fz * speed * dt
    }

    // collision-resolved movement, per axis
    const nx = this.pos.x + dx
    if (!this.circleBlocked(nx, this.pos.z)) this.pos.x = nx
    const nz = this.pos.z + dz
    if (!this.circleBlocked(this.pos.x, nz)) this.pos.z = nz

    this.totalDistance += Math.hypot(dx, dz)

    // head bob + footsteps
    const targetEye = this.crouching ? 1.0 : 1.6
    this.eyeHeight += (targetEye - this.eyeHeight) * Math.min(1, dt * 8)
    if (moving) {
      const bobSpeed = sprintHeld ? 13 : 8
      this.bobPhase += dt * bobSpeed
      this.stepTimer -= dt
      const stepInterval = sprintHeld ? 0.32 : 0.52
      if (this.stepTimer <= 0) {
        this.stepTimer = stepInterval
        this.audio.footstep(this.crouching ? 0.4 : 1)
      }
    } else {
      this.bobPhase += dt * 1.5
    }
    const bobY = moving ? Math.sin(this.bobPhase * 2) * 0.045 : Math.sin(this.bobPhase) * 0.012
    const bobX = moving ? Math.cos(this.bobPhase) * 0.03 : 0

    // apply camera transform
    this.camera.position.set(this.pos.x, this.eyeHeight + bobY, this.pos.z)
    this.camera.rotation.order = "YXZ"
    this.camera.rotation.y = this.yaw
    this.camera.rotation.x = this.pitch
    this.camera.rotation.z = bobX * 0.3 + this.chaseIntensity * Math.sin(this.bobPhase * 3) * 0.02
    // translate slightly for strafe bob
    this.camera.position.x += Math.cos(this.yaw) * bobX
    this.camera.position.z -= Math.sin(this.yaw) * bobX
  }

  private updateLights(dt: number, t: number) {
    // assign nearest fixtures to dynamic point lights, with flicker
    const cam = this.camera.position
    // sort fixtures by distance (cheap: pick nearest by scanning)
    const used: { f: THREE.Vector3; d: number }[] = []
    for (const f of this.activeFixtures) {
      const d = f.distanceToSquared(cam)
      if (d > 18 * 18) continue
      used.push({ f, d })
    }
    used.sort((a, b) => a.d - b.d)
    for (let i = 0; i < this.dynLights.length; i++) {
      const light = this.dynLights[i]
      if (i < used.length) {
        const f = used[i].f
        light.position.copy(f)
        // flicker via hashed noise
        const fl = hash2(Math.round(f.x), Math.round(f.z), 9)
        let intensity = 2.4
        if (fl > 0.86) {
          // flickering fixture
          const blink = Math.sin(t * (12 + fl * 20)) > -0.2 ? 1 : 0.1
          intensity *= blink
          if (blink < 0.5 && this.rng() < dt * 1.5) this.audio.flickerPop()
        }
        light.intensity = intensity * this.qualityLightScale
      } else {
        light.intensity = 0
      }
    }
  }

  private loop = () => {
    if (!this.running) return
    this.rafId = requestAnimationFrame(this.loop)
    if (this.paused) return
    const dt = Math.min(0.05, this.clock.getDelta())
    const t = this.clock.elapsedTime

    this.updatePlayer(dt)
    this.updateChunks()
    this.updateLights(dt, t)
    this.updateEntity(dt)
    this.updateEvents(dt)
    this.maybeSpawnExit()
    this.checkExit()

    // dust follows camera
    this.dust.position.set(
      Math.floor(this.camera.position.x / 40) * 40,
      0,
      Math.floor(this.camera.position.z / 40) * 40,
    )
    const dpos = this.dust.geometry.attributes.position as THREE.BufferAttribute
    for (let i = 0; i < dpos.count; i++) {
      dpos.setY(i, (dpos.getY(i) + dt * 0.05) % WALL_HEIGHT)
    }
    dpos.needsUpdate = true

    // animate TV static
    for (const s of this.staticTextures) {
      if (this.rng() < 0.6) {
        const img = s.ctx.createImageData(64, 64)
        for (let i = 0; i < img.data.length; i += 4) {
          const v = Math.random() * 255
          img.data[i] = img.data[i + 1] = img.data[i + 2] = v
          img.data[i + 3] = 255
        }
        s.ctx.putImageData(img, 0, 0)
        s.tex.needsUpdate = true
      }
    }

    // ease post uniforms
    this.distortionTarget = Math.max(this.chaseIntensity * 0.6, this.distortionTarget * Math.pow(0.4, dt))
    this.glitchTarget *= Math.pow(0.05, dt)
    const u = this.vhsPass.uniforms
    u.time.value = t
    u.distortion.value += (this.distortionTarget - u.distortion.value) * Math.min(1, dt * 6)
    u.glitch.value += (this.glitchTarget - u.glitch.value) * Math.min(1, dt * 10)

    this.composer.render()
  }

  // ---------- public API ----------
  start() {
    if (this.running) return
    this.running = true
    this.paused = false
    this.clock.start()
    this.audio.start()
    this.loop()
  }

  setPaused(p: boolean) {
    this.paused = p
    if (p) this.audio.suspend()
    else this.audio.resume()
  }

  toggleFlashlight() {
    this.flashlightOn = !this.flashlightOn
    this.flashlight.intensity = this.flashlightOn ? 3.2 : 0
  }

  // input ----------
  onKeyDown = (e: KeyboardEvent) => {
    const k = e.key.toLowerCase()
    if (k === "f") this.toggleFlashlight()
    this.keys.add(k === " " ? "space" : k)
  }
  onKeyUp = (e: KeyboardEvent) => {
    const k = e.key.toLowerCase()
    this.keys.delete(k === " " ? "space" : k)
  }
  onMouseMove = (e: MouseEvent) => {
    const s = this.settings.sensitivity * 0.0022
    this.yaw -= e.movementX * s
    this.pitch -= e.movementY * s
    this.pitch = Math.max(-Math.PI / 2 + 0.05, Math.min(Math.PI / 2 - 0.05, this.pitch))
  }

  clearKeys() {
    this.keys.clear()
    this.touchMove = { x: 0, y: 0 }
    this.touchSprint = false
    this.touchCrouch = false
  }

  // touch controls
  setTouchMove(x: number, y: number) {
    this.touchMove.x = x
    this.touchMove.y = y
  }
  setSprint(v: boolean) {
    this.touchSprint = v
  }
  setCrouch(v: boolean) {
    this.touchCrouch = v
  }
  applyLook(dx: number, dy: number) {
    const s = this.settings.sensitivity * 0.0022
    this.yaw -= dx * s
    this.pitch -= dy * s
    this.pitch = Math.max(-Math.PI / 2 + 0.05, Math.min(Math.PI / 2 - 0.05, this.pitch))
  }

  // settings ----------
  private chunkRadius = 3
  private qualityLightScale = 1

  applyQuality() {
    const q = this.settings.quality
    const dpr = Math.min(window.devicePixelRatio, 2)
    if (q === "low") {
      this.renderer.setPixelRatio(dpr * 0.6)
      this.chunkRadius = 2
      this.scene.fog = new THREE.FogExp2(0x6f6536, 0.07)
      this.qualityLightScale = 1.1
      this.dust.visible = false
    } else if (q === "medium") {
      this.renderer.setPixelRatio(dpr * 0.85)
      this.chunkRadius = 3
      this.scene.fog = new THREE.FogExp2(0x6f6536, 0.055)
      this.qualityLightScale = 1
      this.dust.visible = true
    } else {
      this.renderer.setPixelRatio(dpr)
      this.chunkRadius = 4
      this.scene.fog = new THREE.FogExp2(0x6f6536, 0.045)
      this.qualityLightScale = 1
      this.dust.visible = true
    }
    // force chunk rebuild
    this.currentChunk = { cx: Infinity, cy: Infinity }
  }

  updateSettings(s: EngineSettings) {
    const qualityChanged = s.quality !== this.settings.quality
    this.settings = s
    this.audio.setVolume(s.volume)
    this.vhsPass.uniforms.enabled.value = s.vhs ? 1 : 0
    this.afterimage.enabled = s.motionBlur
    if (qualityChanged) this.applyQuality()
  }

  handleResize = () => {
    const w = this.container.clientWidth
    const h = this.container.clientHeight
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(w, h)
    this.composer.setSize(w, h)
    this.vhsPass.uniforms.resolution.value = [w, h]
  }

  dispose() {
    this.running = false
    cancelAnimationFrame(this.rafId)
    window.removeEventListener("resize", this.handleResize)
    for (const chunk of this.chunks.values()) this.disposeChunk(chunk)
    this.chunks.clear()
    this.textures.forEach((t) => t.dispose())
    this.wallGeo.dispose()
    this.panelGeo.dispose()
    this.renderer.dispose()
    this.audio.dispose()
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement)
    }
  }
}
