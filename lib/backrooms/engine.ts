import * as THREE from "three"
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js"
import { RenderPass } from "three/addons/postprocessing/RenderPass.js"
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js"
import { AfterimagePass } from "three/addons/postprocessing/AfterimagePass.js"
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js"
import { OutputPass } from "three/addons/postprocessing/OutputPass.js"
import { VHSShader } from "./vhs"
import { AudioEngine } from "./audio"
import {
  CELL,
  WALL_HEIGHT,
  getCell,
  isWall,
  worldToCell,
  cellToWorld,
  clearMazeCache,
  setLevel,
  type LevelId,
  type Theme,
} from "./maze"
import { LEVELS, type LevelDef } from "./levels"
import { CHANNELS, TV_COUNT, drawBroadcast, layoutTvs, tvTargets, type TvState } from "./tv"
import { PEOPLE, drawTapeFrame, newStory, tapeDuration, type StoryState } from "./story"
import { hash2, makeRng, setWorldSeed } from "./rng"
import { SAVE_VERSION, type SaveData } from "./save"
import { PropFactory, clearPropCache, getCellProps } from "./props"
import { DIFFICULTIES, type Difficulty, type DifficultyParams } from "./difficulty"
import type { VoiceLine } from "./voices"
import {
  FUSES_NEEDED,
  ZONE_RADIUS,
  knownDigits,
  layoutPuzzle,
  makeCode,
  type ExitCode,
  type PuzzleState,
} from "./puzzle"
import { distanceField, lineOfSight, pickReachableCell } from "./nav"
import { Boss, Grin, Howler, Mimic, StretchedMan, type BossContext, type BossHud } from "./bosses"

export type Quality = "low" | "medium" | "high"

export interface EngineSettings {
  volume: number
  sensitivity: number
  quality: Quality
  vhs: boolean
  motionBlur: boolean
}

export interface RunStats {
  time: number
  distance: number
  tapes: number
  level: LevelId
  difficulty: Difficulty
  story: StoryState
}

export interface HudState {
  health: number
  stamina: number
  battery: number
  flashlight: boolean
  tapes: number
  tapesTotal: number
  /** strength 0..1, angle in radians relative to view (0 = straight ahead, + = right) */
  signal: { strength: number; angle: number; distance: number } | null
  boss: BossHud | null
  objective: string
  hint: string | null
  /** exit code digits the player has found (null = unknown) */
  code: (number | null)[]
  fuses: { have: number; total: number; restored: boolean } | null
  /** context action near an interactable (E on desktop, USE button on touch) */
  prompt: string | null
  keypad: { entry: string; status: KeypadStatus } | null
  levelName: string
  collectible: string
  clock: string
  /** second compass: the VCR while you carry unwatched tapes, or a cell whose code you know */
  secondary: { label: string; distance: number; angle: number } | null
  notebook: { name: string; code: string | null; rescued: boolean }[]
  /** a tape is playing and you're close enough to watch */
  video: { tape: number } | null
}

export type KeypadStatus = "idle" | "wrong" | "ok"

export interface EngineCallbacks {
  onHud?: (s: HudState) => void
  onExit?: (stats: RunStats) => void
  onDeath?: (stats: RunStats) => void
  onChaseChange?: (active: boolean) => void
  onEvent?: (label: string) => void
  onDamage?: (amount: number) => void
  onBossIntro?: (name: string, subtitle: string) => void
  /** fired on autosave, checkpoints (tape pickup, boss defeated) and pause */
  onSave?: (data: SaveData) => void
}

const AUTOSAVE_INTERVAL = 15

const CHUNK = 6 // cells per chunk side
const TAPES_TOTAL = 3
const PANEL_HDR = 2.6 // light panels render above 1.0 so bloom picks them up

interface Fixture {
  pos: THREE.Vector3
  flicker: number // 0..1 hash; > FLICKER_T means this tube flickers
}
const FLICKER_T = 0.86

interface Chunk {
  key: string
  group: THREE.Group
  fixtures: Fixture[]
  flickerPanels: { mesh: THREE.InstancedMesh; index: number; base: THREE.Color; fixture: Fixture }[]
  pickups: { key: string; obj: THREE.Object3D; x: number; z: number }[]
}

const THEME_COLORS: Record<Theme, { wall: number; floor: number; ceil: number; light: number; fog: number }> = {
  office: { wall: 0xffffff, floor: 0xffffff, ceil: 0xffffff, light: 0xfff4d2, fog: 0x9a8a4a },
  open: { wall: 0xfff6e0, floor: 0xf4ecd0, ceil: 0xffffff, light: 0xfff6dc, fog: 0x958a52 },
  pool: { wall: 0xb9d6e6, floor: 0x9cc8dc, ceil: 0xe2f0f6, light: 0xeaf6ff, fog: 0x5b8597 },
  red: { wall: 0x8a3030, floor: 0x5a1c1c, ceil: 0x8a3434, light: 0xff6a55, fog: 0x4a1210 },
  playroom: { wall: 0xe0b588, floor: 0xc08a56, ceil: 0xf0dcb0, light: 0xffe6b0, fog: 0x7a5a34 },
  tv: { wall: 0x9a9478, floor: 0x7a7458, ceil: 0xaaa488, light: 0xd8d4c0, fog: 0x4a4838 },
}

export class BackroomsEngine {
  private container: HTMLElement
  private renderer: THREE.WebGLRenderer
  private scene: THREE.Scene
  private camera: THREE.PerspectiveCamera
  private composer!: EffectComposer
  private vhsPass!: ShaderPass
  private afterimage!: AfterimagePass
  private bloom!: UnrealBloomPass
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
  private feet = new THREE.Vector3()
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
  private playTime = 0
  private noise = 0
  private health = 100
  private invuln = 0
  private sinceHit = 99
  private dead = false
  private shake = 0
  private kick = 0

  // lights
  private ambient!: THREE.HemisphereLight
  private flashlight!: THREE.SpotLight
  private flashlightOn = false
  private battery = 1
  private dynLights: THREE.PointLight[] = []
  private activeFixtures: Fixture[] = []
  private darkness = 0
  private globalFlicker = 0
  /** seconds left on a "voices behind the walls" swell */
  private murmurEvent = 0

  // world
  private chunks = new Map<string, Chunk>()
  private currentChunk = { cx: Infinity, cy: Infinity }
  private wallMat!: THREE.MeshStandardMaterial
  private floorMat!: THREE.MeshStandardMaterial
  private ceilMat!: THREE.MeshStandardMaterial
  private panelMat!: THREE.MeshBasicMaterial
  private wallGeo!: THREE.BoxGeometry
  private panelGeo!: THREE.BoxGeometry
  private textures: THREE.Texture[] = []
  private fogColor = new THREE.Color(THEME_COLORS.office.fog)
  private fogTarget = new THREE.Color(THEME_COLORS.office.fog)
  private level: LevelId = 0
  private levelDef: LevelDef = LEVELS[0]
  /** Level 1 shelving racks use their own look */
  private rackMat: THREE.MeshStandardMaterial | null = null

  // dust
  private dust!: THREE.Points

  // ambient lurker (exploration only)
  private entity!: THREE.Group
  private entityActive = false
  private entityState: "lurk" | "chase" = "lurk"
  private entityPos = new THREE.Vector3()
  private entitySpawnCooldown = 30
  private stareTimer = 0
  private losBrokenTimer = 0
  private chaseIntensity = 0

  // objective
  private phase: "explore" | "boss" | "final" = "explore"
  private tapes = 0
  private tape: THREE.Group | null = null
  private tapeLed: THREE.MeshBasicMaterial | null = null
  private tapePos = new THREE.Vector3()
  private tapeSpawnDelay = 2
  private boss: Boss | null = null
  private bossDelay = 0
  private pendingBoss: (() => Boss) | null = null
  private objective = "find the tapes"
  private hint: string | null = null
  private hudTimer = 0

  // exit
  private exitMesh: THREE.Group | null = null
  private exitPos = new THREE.Vector3()
  private exitStartDist = 1
  private exitFound = false

  // events
  private eventTimer = 10
  private randomSfxTimer = 4
  private distortionTarget = 0
  private glitchTarget = 0
  private rng = makeRng((Math.random() * 1e9) | 0)

  // reusable
  private tmpV = new THREE.Vector3()
  private camWorld = new THREE.Vector3()
  private camDir = new THREE.Vector3()
  private frustum = new THREE.Frustum()
  private projScreenMatrix = new THREE.Matrix4()

  private bossCtx: BossContext
  private seed: number
  private difficulty: Difficulty
  private diff: DifficultyParams
  private velocity = new THREE.Vector3()
  // puzzle
  private code: ExitCode
  private puzzle: PuzzleState | null = null
  private puzzleGroup = new THREE.Group()
  private fuseMeshes: (THREE.Object3D | null)[] = []
  private boxDisplay: { ctx: CanvasRenderingContext2D; tex: THREE.CanvasTexture; mat: THREE.MeshBasicMaterial } | null =
    null
  private bossDarkness = 0
  private prompt: string | null = null
  /** target: -1 = the exit door, otherwise a Level 1 holding cell */
  private keypad = { open: false, entry: "", status: "idle" as KeypadStatus, timer: 0, target: -1 }
  private exitDoor: THREE.Object3D | null = null
  private exitLight: THREE.PointLight | null = null
  private keypadLed: THREE.MeshBasicMaterial | null = null
  private doorOpen = 0
  /** Level 1 exit */
  private elevator: {
    state: "idle" | "called" | "open"
    timer: number
    doors: [THREE.Object3D, THREE.Object3D]
    button: THREE.MeshBasicMaterial
    display: { ctx: CanvasRenderingContext2D; tex: THREE.CanvasTexture }
    shown: string
  } | null = null
  /** how long the player has hidden in the refuge during the Grin; too long and it kills the breaker */
  private refugeTime = 0
  private refugeDown = 0
  // the broadcast (TV puzzle)
  private tv: TvState | null = null
  private tvTargets: number[] = []
  private tvGroup = new THREE.Group()
  private tvScreens: { ctx: CanvasRenderingContext2D; tex: THREE.CanvasTexture; osd: number }[] = []
  private tvPicture: HTMLCanvasElement | null = null
  private tvLight: THREE.PointLight | null = null
  private tvDrawTimer = 0
  private tvScareTimer = 0
  /** spare battery pack from the broadcast: the flashlight lasts twice as long */
  private batteryBonus = false
  private tapeStaticLevel = 0
  // the people on the tapes
  private story: StoryState = newStory(0)
  private vcr: {
    x: number
    z: number
    ctx: CanvasRenderingContext2D
    canvas: HTMLCanvasElement
    tex: THREE.CanvasTexture
    clockMat: THREE.MeshBasicMaterial
    playing: number
    t: number
    scene: number
    drawTimer: number
    shown: number
  } | null = null
  private holding: { x: number; z: number; rot: number }[] | null = null
  private cells: {
    x: number
    z: number
    rot: number
    hinge: THREE.Object3D
    led: THREE.MeshBasicMaterial
    inside: THREE.MeshBasicMaterial
    person: THREE.Object3D
    light: THREE.PointLight
    open: number
    leave: number
  }[] = []
  // liminal touches
  /** camcorder clock drift — time skips push it backwards */
  private clockOffset = 0
  /** while > 0, something walks a step behind you */
  private followTimer = 0
  private wasMoving = false
  private facing = new THREE.Vector3(0, 0, -1)
  private props: PropFactory
  /** almond water already drunk — persisted so it doesn't respawn */
  private collected = new Set<string>()
  private tapeStatic: { tex: THREE.CanvasTexture; ctx: CanvasRenderingContext2D } | null = null
  private autosaveTimer = AUTOSAVE_INTERVAL

  constructor(
    container: HTMLElement,
    settings: EngineSettings,
    callbacks: EngineCallbacks,
    save: SaveData | null = null,
    difficulty: Difficulty = "normal",
    level: LevelId = 0,
    /** time/distance carried over from the previous level */
    carry: { time: number; distance: number; story?: StoryState } | null = null,
  ) {
    this.level = save ? save.level : level
    this.levelDef = LEVELS[this.level]
    setLevel(this.level)
    this.fogColor.setHex(this.levelDef.colors.fog)
    this.fogTarget.setHex(this.levelDef.colors.fog)
    if (carry) {
      this.playTime = carry.time
      this.totalDistance = carry.distance
    }
    this.difficulty = save ? save.difficulty : difficulty
    this.diff = DIFFICULTIES[this.difficulty]
    // the maze is a pure function of the seed, so it must be set before anything is built
    this.seed = save ? save.seed : (Math.random() * 2 ** 31) | 0
    this.code = makeCode(this.seed)
    // the story starts with the run; later levels inherit it (a save carries its own, see restore)
    this.story = carry?.story ? structuredClone(carry.story) : newStory(this.seed)
    this.objective = this.levelDef.objective
    setWorldSeed(this.seed)
    clearMazeCache()
    clearPropCache()

    this.container = container
    this.settings = settings
    this.callbacks = callbacks

    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" })
    this.renderer.setClearColor(0x000000)
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = this.levelDef.exposure
    container.appendChild(this.renderer.domElement)

    this.scene = new THREE.Scene()
    this.camera = new THREE.PerspectiveCamera(72, 1, 0.05, 200)
    this.scene.add(this.camera)

    this.buildMaterials()
    this.props = new PropFactory(Math.min(8, this.renderer.capabilities.getMaxAnisotropy()))
    this.buildLights()
    this.buildDust()
    this.buildEntity()
    this.setupComposer()
    this.applyQuality()
    this.handleResize()

    this.bossCtx = this.makeBossContext()
    if (save) this.restore(save)
    // new runs (and saves from before puzzles existed) get a fresh fuse box near the player
    if (!this.puzzle && this.level === 0) this.puzzle = this.layoutPuzzleNear(8, 12)
    this.scene.add(this.puzzleGroup)
    this.buildPuzzleMeshes()
    this.tvTargets = tvTargets(this.seed)
    if (!this.tv && this.level === 0)
      // somewhere lit: never inside the fuse box's blackout
      this.tv =
        layoutTvs(worldToCell(this.pos.x, this.pos.z), 5, 10, this.tvTargets, this.rng, (x, z) =>
          this.puzzle ? Math.hypot(x - this.puzzle.box.x, z - this.puzzle.box.z) < ZONE_RADIUS + 6 : false,
        ) ?? layoutTvs(worldToCell(this.pos.x, this.pos.z), 4, 12, this.tvTargets, this.rng)
    this.batteryBonus = !!this.tv?.solved
    this.scene.add(this.tvGroup)
    this.buildTvMeshes()
    this.buildVcr()
    if (this.level === 1 && !this.holding) this.holding = this.layoutHolding()
    this.buildHoldingCells()

    window.addEventListener("resize", this.handleResize)
  }

  // ---------- procedural textures ----------
  private canvas(w: number, h: number) {
    const c = document.createElement("canvas")
    c.width = w
    c.height = h
    return { c, ctx: c.getContext("2d")! }
  }

  private toTexture(c: HTMLCanvasElement, repeatX = 1, repeatY = 1, srgb = true) {
    const tex = new THREE.CanvasTexture(c)
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping
    tex.repeat.set(repeatX, repeatY)
    tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy())
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace
    this.textures.push(tex)
    return tex
  }

  private noisePixels(ctx: CanvasRenderingContext2D, w: number, h: number, amount: number) {
    const img = ctx.getImageData(0, 0, w, h)
    const d = img.data
    for (let i = 0; i < d.length; i += 4) {
      const n = (Math.random() - 0.5) * amount
      d[i] += n
      d[i + 1] += n
      d[i + 2] += n * 0.8
    }
    ctx.putImageData(img, 0, 0)
  }

  private stain(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, alpha: number) {
    // irregular blotch built from overlapping soft circles, with a darker rim
    for (let i = 0; i < 7; i++) {
      const ox = x + (Math.random() - 0.5) * r
      const oy = y + (Math.random() - 0.5) * r * 0.8
      const rr = r * (0.35 + Math.random() * 0.5)
      const g = ctx.createRadialGradient(ox, oy, rr * 0.2, ox, oy, rr)
      g.addColorStop(0, `rgba(${color},${alpha * 0.6})`)
      g.addColorStop(0.8, `rgba(${color},${alpha})`)
      g.addColorStop(1, `rgba(${color},0)`)
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.arc(ox, oy, rr, 0, Math.PI * 2)
      ctx.fill()
    }
  }

  private buildMaterials() {
    if (this.level === 1) return this.buildWarehouseMaterials()
    // --- wallpaper: the classic mono-yellow with thin stripes + faint motif ---
    // One texture spans a full 4m x 3m wall face, so keep a 4:3 canvas.
    const W = 512
    const H = 384
    const wall = this.canvas(W, H)
    {
      const ctx = wall.ctx
      ctx.fillStyle = "#c8b35c"
      ctx.fillRect(0, 0, W, H)
      // vertical stripe pairs
      for (let x = 0; x < W; x += 32) {
        ctx.fillStyle = "rgba(120,96,30,0.16)"
        ctx.fillRect(x, 0, 2, H)
        ctx.fillStyle = "rgba(255,240,180,0.10)"
        ctx.fillRect(x + 3, 0, 1, H)
        ctx.fillStyle = "rgba(120,96,30,0.08)"
        ctx.fillRect(x + 16, 0, 1, H)
      }
      // small diamond motif between stripes
      ctx.fillStyle = "rgba(130,104,40,0.13)"
      for (let y = 10; y < H; y += 22) {
        for (let x = 8; x < W; x += 32) {
          const ox = x + ((y / 22) % 2 ? 8 : 0)
          ctx.beginPath()
          ctx.moveTo(ox, y - 4)
          ctx.lineTo(ox + 3, y)
          ctx.lineTo(ox, y + 4)
          ctx.lineTo(ox - 3, y)
          ctx.fill()
        }
      }
      // grime toward the floor, water damage from the ceiling
      const floorGrime = ctx.createLinearGradient(0, H * 0.7, 0, H)
      floorGrime.addColorStop(0, "rgba(70,55,20,0)")
      floorGrime.addColorStop(1, "rgba(70,55,20,0.28)")
      ctx.fillStyle = floorGrime
      ctx.fillRect(0, 0, W, H)
      const ceilGrime = ctx.createLinearGradient(0, 0, 0, H * 0.15)
      ceilGrime.addColorStop(0, "rgba(80,62,25,0.25)")
      ceilGrime.addColorStop(1, "rgba(80,62,25,0)")
      ctx.fillStyle = ceilGrime
      ctx.fillRect(0, 0, W, H)
      for (let i = 0; i < 3; i++) {
        const x = Math.random() * W
        // drip streaks from the top
        const len = 60 + Math.random() * 150
        const g = ctx.createLinearGradient(0, 0, 0, len)
        g.addColorStop(0, "rgba(90,68,24,0.3)")
        g.addColorStop(1, "rgba(90,68,24,0)")
        ctx.fillStyle = g
        ctx.fillRect(x, 0, 6 + Math.random() * 18, len)
      }
      // baseboard
      ctx.fillStyle = "#7c6a33"
      ctx.fillRect(0, H - 14, W, 14)
      ctx.fillStyle = "rgba(255,240,190,0.22)"
      ctx.fillRect(0, H - 14, W, 2)
      ctx.fillStyle = "rgba(0,0,0,0.35)"
      ctx.fillRect(0, H - 2, W, 2)
      // panel seams every half wall
      ctx.fillStyle = "rgba(90,70,25,0.18)"
      ctx.fillRect(W / 2 - 1, 0, 2, H - 14)
      this.noisePixels(ctx, W, H, 10)
    }
    const wallTex = this.toTexture(wall.c)

    // --- carpet: damp, mottled, slightly fibrous ---
    const S = 512
    const carpet = this.canvas(S, S)
    {
      const ctx = carpet.ctx
      ctx.fillStyle = "#a99448"
      ctx.fillRect(0, 0, S, S)
      // broad, low-contrast mottling (tiles every 4m, so nothing that reads as a repeated shape)
      for (let i = 0; i < 40; i++) {
        const x = Math.random() * S
        const y = Math.random() * S
        const r = 20 + Math.random() * 60
        const g = ctx.createRadialGradient(x, y, 0, x, y, r)
        const dark = Math.random() > 0.4
        g.addColorStop(0, dark ? "rgba(70,58,22,0.07)" : "rgba(255,240,180,0.05)")
        g.addColorStop(1, "rgba(0,0,0,0)")
        ctx.fillStyle = g
        ctx.fillRect(x - r, y - r, r * 2, r * 2)
      }
      // directional fibres
      for (let i = 0; i < 5000; i++) {
        const x = Math.random() * S
        const y = Math.random() * S
        ctx.fillStyle = Math.random() > 0.5 ? "rgba(60,48,15,0.10)" : "rgba(255,240,180,0.06)"
        ctx.fillRect(x, y, 1, 2 + Math.random() * 3)
      }
      this.noisePixels(ctx, S, S, 26)
    }
    const carpetTex = this.toTexture(carpet.c, CHUNK, CHUNK)

    // --- ceiling: 6x6 acoustic tiles per cell with T-bar grid ---
    const ceil = this.canvas(S, S)
    {
      const ctx = ceil.ctx
      ctx.fillStyle = "#e0d7a8"
      ctx.fillRect(0, 0, S, S)
      // perforations
      for (let i = 0; i < 9000; i++) {
        ctx.fillStyle = `rgba(80,70,40,${Math.random() * 0.22})`
        ctx.fillRect(Math.random() * S, Math.random() * S, 1, 1)
      }
      this.stain(ctx, Math.random() * S, Math.random() * S, 30 + Math.random() * 30, "120,92,40", 0.07)
      const step = S / 6
      ctx.fillStyle = "#cfc59a"
      for (let i = 0; i <= 6; i++) {
        ctx.fillRect(i * step - 3, 0, 6, S)
        ctx.fillRect(0, i * step - 3, S, 6)
      }
      ctx.fillStyle = "rgba(0,0,0,0.18)"
      for (let i = 0; i <= 6; i++) {
        ctx.fillRect(i * step + 3, 0, 1, S)
        ctx.fillRect(0, i * step + 3, S, 1)
      }
      this.noisePixels(ctx, S, S, 8)
    }
    const ceilTex = this.toTexture(ceil.c, CHUNK, CHUNK)

    // --- light panel: prismatic diffuser inside a metal frame ---
    const panel = this.canvas(128, 256)
    {
      const ctx = panel.ctx
      ctx.fillStyle = "#fffbe8"
      ctx.fillRect(0, 0, 128, 256)
      ctx.fillStyle = "rgba(200,190,150,0.35)"
      for (let y = 0; y < 256; y += 6) ctx.fillRect(0, y, 128, 1)
      for (let x = 0; x < 128; x += 6) ctx.fillRect(x, 0, 1, 256)
      // tubes glowing through the diffuser
      for (const x of [36, 92]) {
        const g = ctx.createLinearGradient(x - 22, 0, x + 22, 0)
        g.addColorStop(0, "rgba(255,255,255,0)")
        g.addColorStop(0.5, "rgba(255,255,255,0.7)")
        g.addColorStop(1, "rgba(255,255,255,0)")
        ctx.fillStyle = g
        ctx.fillRect(x - 22, 10, 44, 236)
      }
      ctx.strokeStyle = "#6e6650"
      ctx.lineWidth = 10
      ctx.strokeRect(0, 0, 128, 256)
    }
    const panelTex = this.toTexture(panel.c)

    this.wallMat = new THREE.MeshStandardMaterial({
      map: wallTex,
      bumpMap: wallTex,
      bumpScale: 0.6,
      roughness: 0.92,
      metalness: 0,
    })
    this.floorMat = new THREE.MeshStandardMaterial({
      map: carpetTex,
      bumpMap: carpetTex,
      bumpScale: 1.4,
      roughness: 1,
      metalness: 0,
    })
    this.ceilMat = new THREE.MeshStandardMaterial({
      map: ceilTex,
      bumpMap: ceilTex,
      bumpScale: 0.8,
      roughness: 0.95,
      metalness: 0,
    })
    this.panelMat = new THREE.MeshBasicMaterial({ map: panelTex, color: 0xffffff, toneMapped: false })
    this.panelMat.color.setScalar(PANEL_HDR)

    this.wallGeo = new THREE.BoxGeometry(CELL, WALL_HEIGHT, CELL)
    this.panelGeo = new THREE.BoxGeometry(1.25, 0.04, 2.5)
  }

  /** Level 1: board-formed concrete, steel shelving, sealed concrete floor, strip lights. */
  private buildWarehouseMaterials() {
    const W = 512
    const H = 384
    // --- concrete wall with a hazard band at the foot ---
    const wall = this.canvas(W, H)
    {
      const ctx = wall.ctx
      ctx.fillStyle = "#8b8a84"
      ctx.fillRect(0, 0, W, H)
      for (let i = 0; i < 30; i++) {
        const x = Math.random() * W
        const y = Math.random() * H
        const r = 20 + Math.random() * 70
        const g = ctx.createRadialGradient(x, y, 0, x, y, r)
        const dark = Math.random() > 0.4
        g.addColorStop(0, dark ? "rgba(40,40,36,0.12)" : "rgba(255,255,250,0.06)")
        g.addColorStop(1, "rgba(0,0,0,0)")
        ctx.fillStyle = g
        ctx.fillRect(x - r, y - r, r * 2, r * 2)
      }
      // formwork seams + tie holes
      ctx.fillStyle = "rgba(30,30,28,0.25)"
      ctx.fillRect(0, H / 3, W, 2)
      ctx.fillRect(0, (2 * H) / 3, W, 2)
      ctx.fillRect(W / 2, 0, 2, H)
      for (let x = W / 8; x < W; x += W / 4)
        for (let y = H / 6; y < H; y += H / 3) {
          ctx.fillStyle = "rgba(20,20,18,0.55)"
          ctx.beginPath()
          ctx.arc(x, y, 4, 0, Math.PI * 2)
          ctx.fill()
        }
      // rust/water streaks from above
      for (let i = 0; i < 6; i++) {
        const x = Math.random() * W
        const len = 80 + Math.random() * 200
        const g = ctx.createLinearGradient(0, 0, 0, len)
        g.addColorStop(0, "rgba(70,50,30,0.35)")
        g.addColorStop(1, "rgba(70,50,30,0)")
        ctx.fillStyle = g
        ctx.fillRect(x, 0, 3 + Math.random() * 10, len)
      }
      // yellow/black hazard band
      const band = 26
      ctx.save()
      ctx.beginPath()
      ctx.rect(0, H - band, W, band)
      ctx.clip()
      ctx.fillStyle = "#c9a227"
      ctx.fillRect(0, H - band, W, band)
      ctx.fillStyle = "#1a1a18"
      for (let x = -band; x < W + band; x += 32) {
        ctx.beginPath()
        ctx.moveTo(x, H)
        ctx.lineTo(x + 16, H)
        ctx.lineTo(x + 16 + band, H - band)
        ctx.lineTo(x + band, H - band)
        ctx.fill()
      }
      ctx.restore()
      ctx.fillStyle = "rgba(0,0,0,0.3)"
      ctx.fillRect(0, H - band - 2, W, 2)
      this.noisePixels(ctx, W, H, 22)
    }
    // --- steel shelving rack, stocked unevenly ---
    const rack = this.canvas(W, H)
    {
      const ctx = rack.ctx
      ctx.fillStyle = "#151412"
      ctx.fillRect(0, 0, W, H)
      const shelves = [H - 18, H * 0.68, H * 0.38, H * 0.1]
      for (let i = 0; i < shelves.length - 1; i++) {
        const floorY = shelves[i]
        const ceilY = shelves[i + 1] + 14
        let x = 26
        while (x < W - 40) {
          const w = 50 + Math.random() * 90
          if (Math.random() < 0.22) {
            x += w // gap
            continue
          }
          const h = Math.min(floorY - ceilY - 6, 40 + Math.random() * 70)
          const tone = 110 + Math.random() * 50
          ctx.fillStyle = `rgb(${tone},${tone * 0.78},${tone * 0.5})`
          ctx.fillRect(x, floorY - h, Math.min(w, W - 30 - x), h)
          ctx.fillStyle = "rgba(220,200,150,0.35)"
          ctx.fillRect(x + w * 0.45, floorY - h, 8, h)
          ctx.fillStyle = "rgba(0,0,0,0.25)"
          ctx.fillRect(x, floorY - h, 3, h)
          x += w + 4
        }
      }
      // orange beams + uprights
      ctx.fillStyle = "#c2561e"
      for (const y of shelves) ctx.fillRect(0, y - 4, W, 12)
      for (const x of [0, W / 2 - 9, W - 18]) ctx.fillRect(x, 0, 18, H)
      ctx.fillStyle = "rgba(0,0,0,0.35)"
      for (const y of shelves) ctx.fillRect(0, y + 8, W, 3)
      // upright punch holes
      ctx.fillStyle = "#3a1a08"
      for (const x of [0, W / 2 - 9, W - 18]) for (let y = 6; y < H; y += 14) ctx.fillRect(x + 7, y, 4, 6)
      this.noisePixels(ctx, W, H, 14)
    }
    // --- sealed concrete floor: joints at the cell edge, oil stains ---
    const S = 512
    const floor = this.canvas(S, S)
    {
      const ctx = floor.ctx
      ctx.fillStyle = "#6a6a66"
      ctx.fillRect(0, 0, S, S)
      for (let i = 0; i < 40; i++) {
        const x = Math.random() * S
        const y = Math.random() * S
        const r = 30 + Math.random() * 80
        const g = ctx.createRadialGradient(x, y, 0, x, y, r)
        g.addColorStop(0, Math.random() > 0.5 ? "rgba(20,20,18,0.12)" : "rgba(255,255,255,0.05)")
        g.addColorStop(1, "rgba(0,0,0,0)")
        ctx.fillStyle = g
        ctx.fillRect(x - r, y - r, r * 2, r * 2)
      }
      this.stain(ctx, Math.random() * S, Math.random() * S, 40, "15,12,8", 0.12)
      ctx.fillStyle = "rgba(10,10,10,0.5)"
      ctx.fillRect(0, 0, S, 3)
      ctx.fillRect(0, 0, 3, S)
      this.noisePixels(ctx, S, S, 18)
    }
    // --- ceiling: corrugated deck with a beam ---
    const ceil = this.canvas(S, S)
    {
      const ctx = ceil.ctx
      ctx.fillStyle = "#3b3d3f"
      ctx.fillRect(0, 0, S, S)
      for (let x = 0; x < S; x += 32) {
        ctx.fillStyle = "rgba(255,255,255,0.05)"
        ctx.fillRect(x, 0, 14, S)
        ctx.fillStyle = "rgba(0,0,0,0.2)"
        ctx.fillRect(x + 14, 0, 4, S)
      }
      ctx.fillStyle = "#26282a"
      ctx.fillRect(0, S / 2 - 18, S, 36)
      this.noisePixels(ctx, S, S, 12)
    }
    // --- strip light ---
    const strip = this.canvas(32, 256)
    {
      const ctx = strip.ctx
      ctx.fillStyle = "#f4f8ff"
      ctx.fillRect(0, 0, 32, 256)
      ctx.fillStyle = "#555a60"
      ctx.fillRect(0, 0, 32, 10)
      ctx.fillRect(0, 246, 32, 10)
    }

    const wallTex = this.toTexture(wall.c)
    const rackTex = this.toTexture(rack.c)
    const floorTex = this.toTexture(floor.c, CHUNK, CHUNK)
    const ceilTex = this.toTexture(ceil.c, CHUNK, CHUNK)
    this.wallMat = new THREE.MeshStandardMaterial({ map: wallTex, bumpMap: wallTex, bumpScale: 1.2, roughness: 0.9 })
    this.rackMat = new THREE.MeshStandardMaterial({ map: rackTex, bumpMap: rackTex, bumpScale: 1.5, roughness: 0.7 })
    // a little sheen so the strip lights smear across the floor like it's damp
    this.floorMat = new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.45, metalness: 0.05 })
    this.ceilMat = new THREE.MeshStandardMaterial({ map: ceilTex, roughness: 0.8, metalness: 0.3 })
    this.panelMat = new THREE.MeshBasicMaterial({ map: this.toTexture(strip.c), color: 0xffffff, toneMapped: false })
    this.panelMat.color.setScalar(PANEL_HDR)
    this.wallGeo = new THREE.BoxGeometry(CELL, WALL_HEIGHT, CELL)
    this.panelGeo = new THREE.BoxGeometry(0.22, 0.05, 3.4)
  }

  private buildLights() {
    const hemi = this.levelDef.hemi
    this.ambient = new THREE.HemisphereLight(hemi.sky, hemi.ground, hemi.intensity)
    this.scene.add(this.ambient)

    this.flashlight = new THREE.SpotLight(0xfff6e0, 0, 30, Math.PI / 7.5, 0.45, 1.6)
    this.flashlight.position.set(0.15, -0.15, 0)
    this.camera.add(this.flashlight)
    this.flashlight.target.position.set(0, 0, -1)
    this.camera.add(this.flashlight.target)

    for (let i = 0; i < 8; i++) {
      const fx = this.levelDef.fixture
      const p = new THREE.PointLight(fx.color, 0, fx.range, 1.6)
      this.scene.add(p)
      this.dynLights.push(p)
    }
  }

  private buildDust() {
    const count = 700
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
      size: 0.02,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
      sizeAttenuation: true,
    })
    this.dust = new THREE.Points(geo, mat)
    this.dust.frustumCulled = false
    this.scene.add(this.dust)
  }

  private buildEntity() {
    // the thin silhouette that sometimes watches you between encounters
    this.entity = new THREE.Group()
    const mat = new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 1, metalness: 0 })
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 1.3, 4, 8), mat)
    body.position.y = 1.15
    body.scale.set(1.1, 1.1, 0.6)
    this.entity.add(body)
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 10), mat)
    head.position.y = 2.15
    head.scale.set(1, 1.2, 1)
    this.entity.add(head)
    for (const x of [-0.26, 0.26]) {
      const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.05, 1.1, 3, 6), mat)
      arm.position.set(x, 1.15, 0)
      arm.rotation.z = x > 0 ? -0.05 : 0.05
      this.entity.add(arm)
    }
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0xfff2c0, toneMapped: false })
    for (const sx of [-0.06, 0.06]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.022, 6, 6), eyeMat)
      eye.position.set(sx, 2.17, 0.16)
      this.entity.add(eye)
    }
    this.entity.visible = false
    this.scene.add(this.entity)
  }

  private setupComposer() {
    this.composer = new EffectComposer(this.renderer)
    this.composer.addPass(new RenderPass(this.scene, this.camera))
    this.bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.28, 0.3, 0.95)
    this.composer.addPass(this.bloom)
    this.afterimage = new AfterimagePass(0.55)
    this.afterimage.enabled = this.settings.motionBlur
    this.composer.addPass(this.afterimage)
    // tone mapping + sRGB conversion (this was missing — the image stayed in linear space and looked black)
    this.composer.addPass(new OutputPass())
    this.vhsPass = new ShaderPass(VHSShader)
    this.vhsPass.uniforms.enabled.value = this.settings.vhs ? 1 : 0
    this.composer.addPass(this.vhsPass)
  }

  // ---------- chunk world ----------
  /** Set dressing for a cell, minus the cells reserved for the TV row and the fuse box. */
  private propsAt(cx: number, cy: number) {
    const reserved = (p: { x: number; z: number } | null | undefined) => {
      if (!p) return false
      const c = worldToCell(p.x, p.z)
      return c.cx === cx && c.cy === cy
    }
    if (reserved(this.tv) || reserved(this.puzzle?.box)) return []
    return getCellProps(cx, cy)
  }

  /** "office" means "this level's normal look"; special rooms keep their own palette */
  private themeColors(theme: Theme) {
    return theme === "office" ? this.levelDef.colors : THEME_COLORS[theme]
  }

  private chunkKey(cx: number, cy: number) {
    return cx + "|" + cy
  }

  private buildChunk(ccx: number, ccy: number): Chunk {
    const group = new THREE.Group()
    const fixtures: Fixture[] = []
    const flickerPanels: Chunk["flickerPanels"] = []
    const startX = ccx * CHUNK
    const startY = ccy * CHUNK

    const midCell = getCell(startX + (CHUNK >> 1), startY + (CHUNK >> 1))
    const theme = midCell.special ? midCell.theme : "office"
    const colors = this.themeColors(theme)

    const floorGeo = new THREE.PlaneGeometry(CHUNK * CELL, CHUNK * CELL)
    const floorMat = this.floorMat.clone()
    floorMat.color = new THREE.Color(colors.floor)
    const floor = new THREE.Mesh(floorGeo, floorMat)
    floor.rotation.x = -Math.PI / 2
    floor.position.set((startX + CHUNK / 2 - 0.5) * CELL, 0, (startY + CHUNK / 2 - 0.5) * CELL)
    group.add(floor)

    const ceilMat = this.ceilMat.clone()
    ceilMat.color = new THREE.Color(colors.ceil)
    const ceil = new THREE.Mesh(floorGeo.clone(), ceilMat)
    ceil.rotation.x = Math.PI / 2
    ceil.position.set((startX + CHUNK / 2 - 0.5) * CELL, WALL_HEIGHT, (startY + CHUNK / 2 - 0.5) * CELL)
    group.add(ceil)

    const wallMatrices: THREE.Matrix4[] = []
    const wallColors: THREE.Color[] = []
    const rackMatrices: THREE.Matrix4[] = []
    const panels: { m: THREE.Matrix4; c: THREE.Color; fixture: Fixture | null }[] = []
    const m = new THREE.Matrix4()
    const wallBaseColor = new THREE.Color(colors.wall)
    const lightColor = new THREE.Color(colors.light)

    for (let ly = 0; ly < CHUNK; ly++) {
      for (let lx = 0; lx < CHUNK; lx++) {
        const cx = startX + lx
        const cy = startY + ly
        const cell = getCell(cx, cy)
        const { x, z } = cellToWorld(cx, cy)
        if (isWall(cx, cy) && cell.kind === "rack" && this.rackMat) {
          m.makeTranslation(x, WALL_HEIGHT / 2, z)
          rackMatrices.push(m.clone())
        } else if (isWall(cx, cy)) {
          m.makeTranslation(x, WALL_HEIGHT / 2, z)
          wallMatrices.push(m.clone())
          const tint = 0.86 + hash2(cx, cy, 700) * 0.2
          wallColors.push(wallBaseColor.clone().multiplyScalar(tint))
        } else if (this.levelDef.hasLight(cx, cy) || cell.special) {
          // a light panel over most open cells (checkerboard keeps it from feeling tiled)
          const dead =
            (cell.dark && hash2(cx, cy, 404) > 0.35) || hash2(cx, cy, 405) > 0.93 || this.inBlackout(x, z)
          // Level 1 strips all run the same way, like a real warehouse
          const rot = this.level === 1 ? 0 : hash2(cx, cy, 77) > 0.5 ? Math.PI / 2 : 0
          m.makeRotationY(rot).setPosition(x, WALL_HEIGHT - 0.02, z)
          const c = dead ? new THREE.Color(0x1a1810) : lightColor.clone()
          let fixture: Fixture | null = null
          if (!dead) {
            fixture = { pos: new THREE.Vector3(x, WALL_HEIGHT - 0.25, z), flicker: hash2(cx, cy, 9) }
            fixtures.push(fixture)
          }
          panels.push({ m: m.clone(), c, fixture })
        }
      }
    }

    if (rackMatrices.length && this.rackMat) {
      const inst = new THREE.InstancedMesh(this.wallGeo, this.rackMat, rackMatrices.length)
      rackMatrices.forEach((mm, i) => inst.setMatrixAt(i, mm))
      group.add(inst)
    }

    if (wallMatrices.length) {
      const inst = new THREE.InstancedMesh(this.wallGeo, this.wallMat, wallMatrices.length)
      for (let i = 0; i < wallMatrices.length; i++) {
        inst.setMatrixAt(i, wallMatrices[i])
        inst.setColorAt(i, wallColors[i])
      }
      group.add(inst)
    }

    if (panels.length) {
      const inst = new THREE.InstancedMesh(this.panelGeo, this.panelMat, panels.length)
      panels.forEach((p, i) => {
        inst.setMatrixAt(i, p.m)
        inst.setColorAt(i, p.c)
        if (p.fixture && p.fixture.flicker > FLICKER_T) {
          flickerPanels.push({ mesh: inst, index: i, base: p.c.clone(), fixture: p.fixture })
        }
      })
      group.add(inst)
    }

    // set dressing
    const pickups: Chunk["pickups"] = []
    for (let ly = 0; ly < CHUNK; ly++) {
      for (let lx = 0; lx < CHUNK; lx++) {
        for (const spec of this.propsAt(startX + lx, startY + ly)) {
          if (spec.kind === "almond" && this.collected.has(spec.key)) continue
          // fewer bottles on harder difficulties (deterministic per bottle)
          if (spec.kind === "almond" && hash2(Math.round(spec.x * 10), Math.round(spec.z * 10), 4242) > this.diff.almondChance)
            continue
          const obj = this.props.build(spec)
          if (!obj) continue
          group.add(obj)
          if (spec.kind === "almond") pickups.push({ key: spec.key, obj, x: spec.x, z: spec.z })
        }
      }
    }

    if (theme === "tv") this.addTVRoom(group, startX, startY)
    if (theme === "playroom") this.addPlayroom(group, startX, startY)
    if (theme === "pool") this.addPool(group, startX, startY)

    this.scene.add(group)
    return { key: this.chunkKey(ccx, ccy), group, fixtures, flickerPanels, pickups }
  }

  private addTVRoom(group: THREE.Group, sx: number, sy: number) {
    const { x, z } = cellToWorld(sx + (CHUNK >> 1), sy + (CHUNK >> 1))
    const chair = new THREE.Mesh(
      new THREE.BoxGeometry(0.6, 0.9, 0.6),
      new THREE.MeshStandardMaterial({ color: 0x2a2620, roughness: 1 }),
    )
    chair.position.set(x, 0.45, z + 1)
    group.add(chair)
    const tvBody = new THREE.Mesh(
      new THREE.BoxGeometry(1.0, 0.8, 0.8),
      new THREE.MeshStandardMaterial({ color: 0x1a1a18, roughness: 0.8 }),
    )
    tvBody.position.set(x, 0.7, z - 1.5)
    group.add(tvBody)
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.8, 0.6),
      new THREE.MeshBasicMaterial({ map: this.makeStaticTexture(), toneMapped: false }),
    )
    screen.position.set(x, 0.75, z - 1.09)
    group.add(screen)
    const glow = new THREE.PointLight(0xbfcfff, 4, 6, 2)
    glow.position.set(x, 0.8, z - 0.8)
    group.add(glow)
  }

  private staticTextures: { tex: THREE.CanvasTexture; ctx: CanvasRenderingContext2D }[] = []
  private makeStaticTexture() {
    const { c, ctx } = this.canvas(64, 64)
    const tex = new THREE.CanvasTexture(c)
    tex.colorSpace = THREE.SRGBColorSpace
    this.textures.push(tex)
    this.staticTextures.push({ tex, ctx })
    return tex
  }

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
      new THREE.MeshStandardMaterial({ color: 0x3fa8d8, transparent: true, opacity: 0.55, roughness: 0.1, metalness: 0.3 }),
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
        if (!this.chunks.has(key)) this.chunks.set(key, this.buildChunk(ccx + dx, ccy + dy))
      }
    }
    for (const [key, chunk] of this.chunks) {
      if (!needed.has(key)) {
        this.disposeChunk(chunk)
        this.chunks.delete(key)
      }
    }
    this.activeFixtures = []
    for (const chunk of this.chunks.values()) for (const f of chunk.fixtures) this.activeFixtures.push(f)
  }

  private disposeChunk(chunk: Chunk) {
    this.scene.remove(chunk.group)
    chunk.group.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (
        mesh.geometry &&
        mesh.geometry !== this.wallGeo &&
        mesh.geometry !== this.panelGeo &&
        !this.props.isShared(mesh.geometry)
      )
        mesh.geometry.dispose()
      const mat = (mesh as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined
      const shared = [this.wallMat, this.floorMat, this.ceilMat, this.panelMat, this.rackMat] as THREE.Material[]
      const keep = (mm: THREE.Material) => shared.includes(mm) || this.props.isShared(mm)
      if (Array.isArray(mat)) mat.forEach((mm) => !keep(mm) && mm.dispose())
      else if (mat && !keep(mat)) mat.dispose()
      if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose()
    })
  }

  // ---------- collision ----------
  private circleBlocked(x: number, z: number): boolean {
    const r = this.radius
    // holding cells are solid concrete
    for (const c of this.cells) {
      const rr = 1.3 + r
      if ((x - c.x) ** 2 + (z - c.z) ** 2 < rr * rr) return true
    }
    // a locked exit is solid
    if (this.exitMesh && !this.exitUnlocked()) {
      const rr = (this.level === 1 ? 1.25 : 0.75) + r
      if ((x - this.exitPos.x) ** 2 + (z - this.exitPos.z) ** 2 < rr * rr) return true
    }
    const minC = worldToCell(x - r, z - r)
    const maxC = worldToCell(x + r, z + r)
    for (let cy = minC.cy; cy <= maxC.cy; cy++) {
      for (let cx = minC.cx; cx <= maxC.cx; cx++) {
        if (!isWall(cx, cy)) {
          // solid props (chairs, boxes, cones)
          for (const p of this.propsAt(cx, cy)) {
            if (p.radius <= 0) continue
            const rr = p.radius + r
            if ((x - p.x) ** 2 + (z - p.z) ** 2 < rr * rr) return true
          }
          continue
        }
        const { x: wx, z: wz } = cellToWorld(cx, cy)
        const half = CELL / 2
        const dx = Math.max(Math.abs(x - wx) - half, 0)
        const dz = Math.max(Math.abs(z - wz) - half, 0)
        if (dx * dx + dz * dz < r * r) return true
      }
    }
    return false
  }

  // ---------- visibility helpers ----------
  private updateViewInfo() {
    this.camera.updateMatrixWorld()
    this.projScreenMatrix.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.projScreenMatrix)
    this.camera.getWorldPosition(this.camWorld)
    this.camera.getWorldDirection(this.camDir)
  }

  private isObserved(p: THREE.Vector3) {
    return this.frustum.containsPoint(p) && lineOfSight(this.camWorld, p)
  }

  private inFlashlight(p: THREE.Vector3) {
    if (!this.flashlightOn || this.battery <= 0) return false
    const to = this.tmpV.copy(p).sub(this.camWorld)
    const d = to.length()
    if (d > 20) return false
    const cos = to.divideScalar(d).dot(this.camDir)
    // slightly generous cone so it feels fair
    return cos > Math.cos(Math.PI / 7.5 + 0.06) && lineOfSight(this.camWorld, p)
  }

  private makeBossContext(): BossContext {
    return {
      scene: this.scene,
      camera: this.camera,
      player: this.feet,
      audio: this.audio,
      rng: this.rng,
      noise: () => this.noise,
      isObserved: (p) => this.isObserved(p),
      inFlashlight: (p) => this.inFlashlight(p),
      damagePlayer: (amount, from) => this.damage(amount, from),
      fx: ({ glitch, distort, shake }) => {
        if (glitch) this.glitchTarget = Math.max(this.glitchTarget, glitch)
        if (distort) this.distortionTarget = Math.max(this.distortionTarget, distort)
        if (shake) this.shake = Math.max(this.shake, shake)
      },
      setDarkness: (v) => (this.bossDarkness = v),
      safeZone: (p) => this.safeZoneAt(p),
      setStatic: (v) => this.audio.setStatic(v),
      event: (l) => this.callbacks.onEvent?.(l),
      diff: this.diff,
      velocity: this.velocity,
      facing: this.facing,
      exit: () => (this.exitMesh ? this.exitPos : null),
      voice: (lines, from) => this.speak(lines, from),
    }
  }

  // ---------- voices ----------
  /** Play one of `lines` as if it came from `from` (panned + muffled by distance). */
  private speak(lines: VoiceLine[], from: THREE.Vector3) {
    const dx = from.x - this.pos.x
    const dz = from.z - this.pos.z
    const d = Math.hypot(dx, dz) || 1
    // camera right on XZ is (cos yaw, -sin yaw)
    const pan = (dx * Math.cos(this.yaw) - dz * Math.sin(this.yaw)) / d
    const id = lines[Math.floor(this.rng() * lines.length)]
    void this.audio.voice(id, pan, d)
  }

  /** the murmur bed follows whatever is going on: darkness, the final boss, a chase */
  private updateMurmur(dt: number) {
    this.murmurEvent = Math.max(0, this.murmurEvent - dt)
    let level = this.murmurEvent > 0 ? 0.45 : 0
    level = Math.max(level, this.darkness * 0.75)
    if (this.boss instanceof StretchedMan) level = Math.max(level, 0.35)
    if (this.boss instanceof Mimic) level = Math.max(level, this.boss.listening ? 0.55 : 0.12)
    if (this.entityActive && this.entityState === "chase") level = Math.max(level, 0.3)
    this.audio.setMurmur(this.dead ? 0 : level)
  }

  // ---------- health ----------
  private damage(amount: number, _from: THREE.Vector3) {
    if (this.dead) return
    const continuous = amount < 5 // per-frame drain (staring) ignores i-frames
    if (!continuous && this.invuln > 0) return
    this.health = Math.max(0, this.health - amount * this.diff.damage)
    this.sinceHit = 0
    if (!continuous) {
      this.invuln = 1.3
      this.glitchTarget = 1
      this.shake = 1
      this.kick = 0.12
      this.audio.hit()
      this.callbacks.onDamage?.(amount)
    }
    if (this.health <= 0) this.die()
  }

  private die() {
    this.dead = true
    this.glitchTarget = 1
    this.distortionTarget = 1
    this.audio.setStatic(1)
    this.audio.setChase(0)
    setTimeout(() => this.callbacks.onDeath?.(this.stats()), 900)
  }

  private stats(): RunStats {
    return {
      time: this.playTime,
      distance: this.totalDistance,
      tapes: this.tapes,
      level: this.level,
      difficulty: this.difficulty,
      story: structuredClone(this.story),
    }
  }

  // ---------- ambient lurker ----------
  private findOpenCellNear(originX: number, originZ: number, minR: number, maxR: number): THREE.Vector3 | null {
    for (let attempt = 0; attempt < 30; attempt++) {
      const ang = this.rng() * Math.PI * 2
      const dist = minR + this.rng() * (maxR - minR)
      const { cx, cy } = worldToCell(originX + Math.cos(ang) * dist, originZ + Math.sin(ang) * dist)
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
    this.entityPos.copy(spot)
    this.entity.position.copy(spot)
    this.entity.visible = true
    this.entityActive = true
    this.entityState = "lurk"
    this.stareTimer = 0
    this.losBrokenTimer = 0
    this.callbacks.onEvent?.("a figure")
    this.speak(["hello", "are_you_there", "help_me"], spot)
    this.audio.distantFootstep()
  }

  /** The watching figure, placed close behind the player (used by the broadcast). */
  private spawnEntityBehind() {
    for (const dist of [7, 6, 5, 9]) {
      const x = this.pos.x - this.facing.x * dist
      const z = this.pos.z - this.facing.z * dist
      const c = worldToCell(x, z)
      if (isWall(c.cx, c.cy)) continue
      const { x: wx, z: wz } = cellToWorld(c.cx, c.cy)
      this.entityPos.set(wx, 0, wz)
      this.entity.position.copy(this.entityPos)
      this.entity.visible = true
      this.entityActive = true
      this.entityState = "lurk"
      this.stareTimer = 0
      this.losBrokenTimer = 0
      this.audio.thump()
      this.speak(["i_see_you", "hello"], this.entityPos)
      return
    }
  }

  private despawnEntity() {
    this.entity.visible = false
    this.entityActive = false
    this.entitySpawnCooldown = 20 + this.rng() * 30
    if (this.chaseIntensity > 0) this.callbacks.onChaseChange?.(false)
    this.setChase(0)
  }

  private updateEntity(dt: number) {
    // the watching figure belongs to Level 0
    if (this.phase !== "explore" || this.level !== 0) {
      if (this.entityActive) this.despawnEntity()
      return
    }
    if (!this.entityActive) {
      this.entitySpawnCooldown -= dt
      if (this.entitySpawnCooldown <= 0) {
        if (this.rng() < 0.4) this.spawnEntity()
        else this.entitySpawnCooldown = 8 + this.rng() * 12
      }
      return
    }

    const toPlayer = this.tmpV.set(this.pos.x - this.entityPos.x, 0, this.pos.z - this.entityPos.z)
    const dist = toPlayer.length()
    toPlayer.normalize()
    this.entity.lookAt(this.pos.x, this.entity.position.y, this.pos.z)

    const head = new THREE.Vector3(this.entityPos.x, 1.8, this.entityPos.z)
    const seen = this.isObserved(head)
    const toEnt = head.clone().sub(this.camWorld).normalize()
    const centered = this.camDir.dot(toEnt) > 0.93

    if (this.entityState === "lurk") {
      this.entityPos.addScaledVector(toPlayer, dt * 0.4)
      this.entity.position.lerp(this.entityPos, 0.2)
      if (seen && centered) {
        this.stareTimer += dt
        if (dist > 18 && this.rng() < dt * 0.5) {
          this.callbacks.onEvent?.("gone")
          this.glitchTarget = 1
          this.despawnEntity()
          return
        }
      } else {
        this.stareTimer = Math.max(0, this.stareTimer - dt * 0.5)
      }
      if (this.stareTimer > 2.6 || dist < 6) {
        this.entityState = "chase"
        this.callbacks.onChaseChange?.(true)
        this.speak(["come_back", "i_see_you"], this.entityPos)
        this.audio.thump()
      }
      if (this.rng() < dt * 0.15) this.audio.whisper()
      if (this.rng() < dt * 0.06) this.speak(["hello", "help_me", "whisper"], this.entityPos)
    } else {
      const next = this.entityPos.clone().addScaledVector(toPlayer, dt * 4.2)
      const c = worldToCell(next.x, next.z)
      if (!isWall(c.cx, c.cy)) this.entityPos.copy(next)
      this.entity.position.lerp(this.entityPos, 0.4)
      const target = THREE.MathUtils.clamp(1 - (dist - 4) / 24, 0.3, 1)
      this.setChase(target)
      if (this.rng() < dt * 3) this.audio.distantFootstep()
      if (!lineOfSight(this.camWorld, head)) {
        this.losBrokenTimer += dt
        if (this.losBrokenTimer > 4) {
          this.callbacks.onEvent?.("lost it")
          this.despawnEntity()
          return
        }
      } else this.losBrokenTimer = 0
      if (dist < 1.2) {
        // the lurker only scares — it vanishes on contact
        this.glitchTarget = 1
        this.audio.thump()
        this.despawnEntity()
      }
    }
  }

  private setChase(v: number) {
    this.chaseIntensity = v
    this.audio.setChase(v)
  }

  // ---------- pickups ----------
  private updatePickups(t: number) {
    for (const chunk of this.chunks.values()) {
      for (let i = chunk.pickups.length - 1; i >= 0; i--) {
        const p = chunk.pickups[i]
        // slow bob so bottles catch the eye
        p.obj.position.y = 0.02 + Math.sin(t * 2 + p.x) * 0.015
        if ((this.pos.x - p.x) ** 2 + (this.pos.z - p.z) ** 2 > 0.9 * 0.9) continue
        chunk.group.remove(p.obj)
        chunk.pickups.splice(i, 1)
        this.collected.add(p.key)
        this.health = Math.min(100, this.health + this.diff.almondHeal)
        this.audio.drink()
        this.callbacks.onEvent?.("almond water")
      }
    }
  }

  // ---------- tapes / bosses / exit ----------
  private spawnTape(at?: { x: number; z: number }) {
    let x: number
    let z: number
    if (at) {
      x = at.x
      z = at.z
    } else {
      const origin = worldToCell(this.pos.x, this.pos.z)
      const c = pickReachableCell(origin, 7, 11, this.rng)
      if (!c) return
      const w = cellToWorld(c.cx, c.cy)
      x = w.x + (this.rng() - 0.5) * 1.5
      z = w.z + (this.rng() - 0.5) * 1.5
    }
    const g = new THREE.Group()
    if (this.level === 1) {
      this.buildKeycardTerminal(g)
      g.position.set(x, 0, z)
      g.rotation.y = Math.atan2(this.pos.x - x, this.pos.z - z)
      this.tape = g
      this.tapePos.copy(g.position)
      this.scene.add(g)
      return
    }
    // an old CRT left on the floor, playing static — visible from far down a corridor
    const tv = new THREE.Mesh(
      new THREE.BoxGeometry(0.62, 0.5, 0.52),
      new THREE.MeshStandardMaterial({ color: 0x24221d, roughness: 0.6 }),
    )
    tv.position.y = 0.25
    g.add(tv)
    const st = this.canvas(64, 48)
    const stTex = new THREE.CanvasTexture(st.c)
    stTex.colorSpace = THREE.SRGBColorSpace
    this.tapeStatic = { tex: stTex, ctx: st.ctx }
    this.staticTextures.push(this.tapeStatic)
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.46, 0.35),
      new THREE.MeshBasicMaterial({ map: stTex, color: new THREE.Color(1.8, 1.8, 2), toneMapped: false }),
    )
    screen.position.set(0, 0.27, 0.262)
    g.add(screen)
    const tvGlow = new THREE.PointLight(0xbfd0ff, 2.2, 6, 1.8)
    tvGlow.position.set(0, 0.6, 1.0)
    g.add(tvGlow)
    // cassette on top
    const top = new THREE.Group()
    top.position.y = 0.5
    top.rotation.y = 0.35
    g.add(top)
    const shell = new THREE.Mesh(
      new THREE.BoxGeometry(0.38, 0.05, 0.22),
      new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.5 }),
    )
    shell.position.y = 0.025
    top.add(shell)
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(0.26, 0.09),
      new THREE.MeshStandardMaterial({ color: 0xe8e2cc, roughness: 0.9 }),
    )
    label.rotation.x = -Math.PI / 2
    label.position.set(0, 0.051, -0.03)
    top.add(label)
    this.tapeLed = new THREE.MeshBasicMaterial({ color: 0xff2020, toneMapped: false })
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 8), this.tapeLed)
    led.position.set(0.13, 0.08, 0.07)
    top.add(led)
    const glow = new THREE.PointLight(0xff3020, 3, 5, 2)
    glow.position.y = 0.9
    g.add(glow)
    g.position.set(x, 0, z)
    // screen faces roughly back toward where the player was when it appeared
    g.rotation.y = Math.atan2(this.pos.x - x, this.pos.z - z) + (this.rng() - 0.5) * 0.8
    this.tape = g
    this.tapePos.copy(g.position)
    this.scene.add(g)
  }

  /** Level 1 collectible: a security terminal with a keycard in its slot, screen glowing green. */
  private buildKeycardTerminal(g: THREE.Group) {
    const metal = new THREE.MeshStandardMaterial({ color: 0x4a4d50, roughness: 0.5, metalness: 0.7 })
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.0, 0.12), metal)
    post.position.y = 0.5
    g.add(post)
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.28, 0.14), metal)
    head.position.y = 1.12
    head.rotation.x = -0.25
    g.add(head)
    this.tapeLed = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.1, 2.4, 0.6), toneMapped: false })
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.15), this.tapeLed)
    screen.position.set(0, 1.135, 0.075)
    screen.rotation.x = -0.25
    g.add(screen)
    const card = new THREE.Mesh(
      new THREE.BoxGeometry(0.085, 0.054, 0.004),
      new THREE.MeshStandardMaterial({ color: 0xe8ecef, roughness: 0.4 }),
    )
    card.position.set(0.1, 1.3, 0.02)
    card.rotation.set(-0.25, 0, 0.1)
    g.add(card)
    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(0.086, 0.012, 0.005),
      new THREE.MeshStandardMaterial({ color: 0x1f4fa8 }),
    )
    stripe.position.copy(card.position)
    stripe.position.y += 0.012
    stripe.rotation.copy(card.rotation)
    g.add(stripe)
    const glow = new THREE.PointLight(0x30ff80, 2.5, 6, 1.8)
    glow.position.set(0, 1.2, 0.5)
    g.add(glow)
  }

  private removeTape() {
    if (!this.tape) return
    this.scene.remove(this.tape)
    this.tape.traverse((o) => {
      const m = o as THREE.Mesh
      m.geometry?.dispose()
      ;(m.material as THREE.Material | undefined)?.dispose?.()
    })
    this.tape = null
    this.tapeLed = null
    if (this.tapeStatic) {
      this.staticTextures = this.staticTextures.filter((s) => s !== this.tapeStatic)
      this.tapeStatic.tex.dispose()
      this.tapeStatic = null
    }
  }

  private collectTape() {
    this.removeTape()
    this.tapes++
    this.audio.tapePickup()
    this.audio.setStatic(0)
    this.glitchTarget = 1
    if (this.level === 1) {
      this.callbacks.onEvent?.(`keycard ${this.tapes}/${TAPES_TOTAL}`)
      if (this.tapes >= TAPES_TOTAL) {
        this.phase = "final"
        this.spawnExit()
      }
      // the Mimic wakes with the first card and stays; every card after makes it worse
      if (this.boss instanceof Mimic) this.boss.escalate()
      else if (!this.pendingBoss) this.queueBoss(this.bossForTapes(this.tapes))
      this.emitSave()
      return
    }
    this.callbacks.onEvent?.(`tape ${this.tapes}/${TAPES_TOTAL} · the label reads ${this.codeString()}`)
    if (this.tapes >= TAPES_TOTAL) {
      this.spawnExit()
      // if the fuse box is somewhere you'll never find it again, the power problem follows you
      if (this.puzzle && !this.puzzle.restored) {
        const far = Math.hypot(this.pos.x - this.puzzle.box.x, this.pos.z - this.puzzle.box.z) > 110
        if (far) this.relocatePuzzle()
      }
    }
    this.queueBoss(this.bossForTapes(this.tapes))
    // checkpoint: reloading puts you right before this encounter
    this.emitSave()
  }

  private bossForTapes(n: number): () => Boss {
    const ctx = this.bossCtx
    if (this.level === 1) return () => new Mimic(ctx, n)
    if (n === 1) return () => new Howler(ctx)
    if (n === 2) return () => new Grin(ctx)
    return () => new StretchedMan(ctx)
  }

  private queueBoss(make: () => Boss) {
    // on Level 1 the hunter roams while you keep collecting, so the phase stays "explore"
    if (this.level === 0) this.phase = this.tapes >= TAPES_TOTAL ? "final" : "boss"
    else if (this.tapes >= TAPES_TOTAL) this.phase = "final"
    this.pendingBoss = make
    this.bossDelay = 2.2
    this.objective = "something heard that"
    this.hint = null
    this.audio.thump()
  }

  private updateObjective(dt: number, t: number) {
    // start a queued boss after a short beat of silence
    if (this.pendingBoss) {
      this.bossDelay -= dt
      if (this.bossDelay <= 0) {
        this.boss = this.pendingBoss()
        this.pendingBoss = null
        this.callbacks.onBossIntro?.(this.boss.name, this.boss.subtitle)
        this.audio.stinger()
        this.glitchTarget = 1
        this.objective = this.level === 1 ? this.levelDef.objective : this.phase === "final" ? "escape" : "survive"
        this.hint = this.boss.hint
        this.callbacks.onChaseChange?.(true)
      }
    }

    if (this.boss) {
      this.boss.update(dt, t)
      if (this.boss instanceof StretchedMan && this.exitMesh) {
        const d = this.feet.distanceTo(this.tmpV.set(this.exitPos.x, 0, this.exitPos.z))
        this.boss.exitProgress = THREE.MathUtils.clamp(1 - d / this.exitStartDist, 0, 1)
      }
      if (this.boss.finished) {
        this.boss.dispose()
        this.boss = null
        this.phase = "explore"
        this.objective = this.levelDef.objective
        this.hint = null
        this.bossDarkness = 0
        this.health = Math.min(100, this.health + 35)
        this.tapeSpawnDelay = 4
        this.callbacks.onChaseChange?.(false)
        this.callbacks.onEvent?.("it's quiet again")
        this.emitSave()
      }
      const b = this.boss
      this.setChase(!b ? 0 : b instanceof Mimic ? (b.hud().tone === "hp" ? 0.8 : 0.25) : 0.65)
    }

    if (this.phase === "explore") {
      if (!this.tape) {
        this.tapeSpawnDelay -= dt
        if (this.tapeSpawnDelay <= 0) this.spawnTape()
      } else {
        // blink the record LED, and let static grow as you close in
        const d = Math.hypot(this.tapePos.x - this.pos.x, this.tapePos.z - this.pos.z)
        const on = Math.sin(t * 6) > 0
        if (this.level === 1) this.tapeLed?.color.setRGB(0.1, on ? 2.4 : 0.6, on ? 0.6 : 0.15)
        else this.tapeLed?.color.setScalar(0).setRGB(on ? 3 : 0.3, 0.05, 0.05)
        // wandered too far: the signal jumps somewhere closer
        if (d > 75) {
          this.removeTape()
          this.spawnTape()
          this.callbacks.onEvent?.("the signal moved")
        }
        this.tapeStaticLevel =
          this.level === 0 ? Math.pow(THREE.MathUtils.clamp(1 - d / 30, 0, 1), 2) * 0.7 : 0
        if (d < 1.3) this.collectTape()
      }
    }

    if (this.exitMesh) {
      const sign = this.exitMesh.userData.sign as THREE.MeshBasicMaterial | undefined
      sign?.color.setRGB(0.25, Math.sin(t * 3) > -0.6 ? 2.2 : 0.4, 0.8)
      this.checkExit()
    }
  }

  private spawnExit(at?: { x: number; z: number }) {
    if (this.level === 1) return this.spawnElevator(at)
    let spot: THREE.Vector3
    if (at) {
      spot = new THREE.Vector3(at.x, 0, at.z)
    } else {
      const origin = worldToCell(this.pos.x, this.pos.z)
      const c = pickReachableCell(origin, 9, 13, this.rng) ?? pickReachableCell(origin, 3, 9, this.rng)
      if (!c) return
      spot = new THREE.Vector3(cellToWorld(c.cx, c.cy).x, 0, cellToWorld(c.cx, c.cy).z)
    }
    const g = new THREE.Group()
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x3a3428, roughness: 0.8 })
    for (const [w, h, x, y] of [
      [0.12, 2.3, -0.62, 1.15],
      [0.12, 2.3, 0.62, 1.15],
      [1.36, 0.14, 0, 2.33],
    ]) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.25), frameMat)
      b.position.set(x, y, 0)
      g.add(b)
    }
    const opening = new THREE.Mesh(
      new THREE.PlaneGeometry(1.12, 2.2),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(4, 4, 3.8), toneMapped: false, side: THREE.DoubleSide }),
    )
    opening.position.set(0, 1.1, -0.04)
    g.add(opening)
    const exitLight = new THREE.PointLight(0xffffff, 30, 18, 1.6)
    exitLight.position.set(0, 1.5, 0.8)
    g.add(exitLight)
    this.exitLight = exitLight
    // locked steel door on a hinge, light leaking round its edges
    const hinge = new THREE.Group()
    hinge.position.set(-0.56, 0, 0.04)
    const slab = new THREE.Mesh(
      new THREE.BoxGeometry(1.1, 2.18, 0.05),
      new THREE.MeshStandardMaterial({ color: 0x6d6a60, roughness: 0.5, metalness: 0.6 }),
    )
    slab.position.set(0.56, 1.1, 0)
    hinge.add(slab)
    const handle = new THREE.Mesh(
      new THREE.BoxGeometry(0.04, 0.2, 0.05),
      new THREE.MeshStandardMaterial({ color: 0x2a2a28, metalness: 0.8, roughness: 0.3 }),
    )
    handle.position.set(0.98, 1.05, 0.05)
    hinge.add(handle)
    g.add(hinge)
    this.exitDoor = hinge
    // keypad on the frame
    const pad = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.24, 0.05),
      new THREE.MeshStandardMaterial({ color: 0x1c1c1a, roughness: 0.6 }),
    )
    pad.position.set(0.8, 1.25, 0.12)
    g.add(pad)
    this.keypadLed = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 0.1, 0.05), toneMapped: false })
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.015, 8, 8), this.keypadLed)
    led.position.set(0.8, 1.34, 0.15)
    g.add(led)
    if (this.exitUnlocked()) this.doorOpen = 1
    const signMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.25, 2.2, 0.8), toneMapped: false })
    const sign = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.2, 0.06), signMat)
    sign.position.set(0, 2.62, 0)
    g.add(sign)
    g.userData.sign = signMat
    g.position.copy(spot)
    g.rotation.y = Math.atan2(this.pos.x - spot.x, this.pos.z - spot.z)
    this.exitMesh = g
    this.exitPos.copy(spot)
    this.exitStartDist = Math.max(8, Math.hypot(spot.x - this.pos.x, spot.z - this.pos.z))
    this.scene.add(g)
  }

  /** Level 1 exit: a freestanding elevator shaft. Call it, then survive until it arrives. */
  private spawnElevator(at?: { x: number; z: number }) {
    let x: number
    let z: number
    if (at) {
      x = at.x
      z = at.z
    } else {
      const origin = worldToCell(this.pos.x, this.pos.z)
      const c = pickReachableCell(origin, 9, 13, this.rng) ?? pickReachableCell(origin, 3, 9, this.rng)
      if (!c) return
      ;({ x, z } = cellToWorld(c.cx, c.cy))
    }
    const g = new THREE.Group()
    const steel = new THREE.MeshStandardMaterial({ color: 0x8a8d90, roughness: 0.35, metalness: 0.85 })
    const shaft = new THREE.Mesh(
      new THREE.BoxGeometry(2.4, WALL_HEIGHT, 1.8),
      new THREE.MeshStandardMaterial({ color: 0x55575a, roughness: 0.9 }),
    )
    shaft.position.set(0, WALL_HEIGHT / 2, -0.92)
    g.add(shaft)
    // lit cabin behind the doors
    const cabin = new THREE.Mesh(
      new THREE.PlaneGeometry(1.2, 2.2),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 3, 2.6), toneMapped: false }),
    )
    cabin.position.set(0, 1.1, 0.005)
    g.add(cabin)
    // frame
    for (const [w, h, fx, fy] of [
      [0.12, 2.35, -0.66, 1.17],
      [0.12, 2.35, 0.66, 1.17],
      [1.44, 0.14, 0, 2.3],
    ]) {
      const f = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.08), steel)
      f.position.set(fx, fy, 0.04)
      g.add(f)
    }
    const doors: THREE.Object3D[] = []
    for (const side of [-1, 1]) {
      const d = new THREE.Mesh(new THREE.BoxGeometry(0.6, 2.2, 0.04), steel)
      d.position.set(side * 0.3, 1.1, 0.03)
      g.add(d)
      doors.push(d)
    }
    // call button
    const plate = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.22, 0.03), steel)
    plate.position.set(0.92, 1.2, 0.03)
    g.add(plate)
    const button = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.4, 0.25, 0.05), toneMapped: false })
    const btn = new THREE.Mesh(new THREE.CircleGeometry(0.03, 12), button)
    btn.position.set(0.92, 1.2, 0.05)
    g.add(btn)
    // floor indicator
    const disp = this.canvas(128, 48)
    const dispTex = new THREE.CanvasTexture(disp.c)
    dispTex.colorSpace = THREE.SRGBColorSpace
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.42, 0.16),
      new THREE.MeshBasicMaterial({ map: dispTex, color: new THREE.Color(1.6, 1.6, 1.6), toneMapped: false }),
    )
    screen.position.set(0, 2.52, 0.05)
    g.add(screen)
    const light = new THREE.PointLight(0xfff2d8, 0, 14, 1.6)
    light.position.set(0, 2, 0.6)
    g.add(light)
    this.exitLight = light

    g.position.set(x, 0, z)
    // doors (+z) face where the player is standing
    g.rotation.y = Math.atan2(this.pos.x - x, this.pos.z - z)
    this.exitMesh = g
    this.exitPos.set(x, 0, z)
    this.exitStartDist = Math.max(8, Math.hypot(x - this.pos.x, z - this.pos.z))
    this.elevator = {
      state: "idle",
      timer: 0,
      doors: [doors[0], doors[1]],
      button,
      display: { ctx: disp.ctx, tex: dispTex },
      shown: "",
    }
    this.drawElevatorDisplay("B9")
    this.scene.add(g)
  }

  private drawElevatorDisplay(text: string) {
    const e = this.elevator
    if (!e || e.shown === text) return
    e.shown = text
    const ctx = e.display.ctx
    ctx.fillStyle = "#080606"
    ctx.fillRect(0, 0, 128, 48)
    ctx.fillStyle = "#ff8a2a"
    ctx.font = "bold 34px monospace"
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    ctx.fillText(text, 64, 26)
    e.display.tex.needsUpdate = true
  }

  private callElevator() {
    const e = this.elevator
    if (!e || e.state !== "idle") return
    e.state = "called"
    // harder difficulties make you wait longer
    e.timer = this.difficulty === "easy" ? 7 : this.difficulty === "nightmare" ? 13 : 10
    e.button.color.setRGB(3, 1.6, 0.3)
    this.audio.keyBeep()
    this.audio.powerUp()
    this.callbacks.onEvent?.("it's coming down")
    // the whole floor heard that
    if (this.boss instanceof Mimic) this.boss.alert()
    this.emitSave()
  }

  private updateElevator(dt: number) {
    const e = this.elevator
    if (!e) return
    if (e.state === "called") {
      e.timer -= dt
      const floor = Math.max(1, Math.ceil(e.timer / 1.4))
      this.drawElevatorDisplay(`▼${floor}`)
      if (e.timer <= 0) {
        e.state = "open"
        this.drawElevatorDisplay("L1")
        this.audio.unlock()
        this.callbacks.onEvent?.("ding")
      }
    }
    // doors slide apart
    const open = e.state === "open" ? 1 : 0
    this.doorOpen += (open - this.doorOpen) * Math.min(1, dt * 2)
    e.doors[0].position.x = -0.3 - this.doorOpen * 0.58
    e.doors[1].position.x = 0.3 + this.doorOpen * 0.58
    if (this.exitLight) this.exitLight.intensity = this.doorOpen * 14
  }

  private checkExit() {
    if (!this.exitMesh || this.exitFound || this.dead || !this.exitUnlocked()) return
    const d = Math.hypot(this.pos.x - this.exitPos.x, this.pos.z - this.exitPos.z)
    if (d < 1.5) {
      this.exitFound = true
      this.audio.setStatic(0)
      this.callbacks.onExit?.(this.stats())
    }
  }

  // ---------- puzzle: fuse box + exit code ----------
  private inBlackout(x: number, z: number) {
    const p = this.puzzle
    return !!p && !p.restored && Math.hypot(x - p.box.x, z - p.box.z) < ZONE_RADIUS
  }

  private safeZoneAt(pt: THREE.Vector3): THREE.Vector3 | null {
    const p = this.puzzle
    if (!p || !p.restored || this.refugeDown > 0) return null
    return Math.hypot(pt.x - p.box.x, pt.z - p.box.z) < ZONE_RADIUS ? new THREE.Vector3(p.box.x, 0, p.box.z) : null
  }

  private exitUnlocked() {
    if (this.level === 1) return this.elevator?.state === "open"
    // no puzzle (couldn't be laid out) means a plain unlocked exit
    return !this.puzzle || this.puzzle.unlocked
  }

  private codeString() {
    return knownDigits(this.code, this.tapes, !!this.puzzle?.restored)
      .map((d) => (d === null ? "_" : String(d)))
      .join(" ")
  }

  private fusesHave() {
    return this.puzzle ? this.puzzle.fuses.filter((f) => f.taken).length : 0
  }

  private layoutPuzzleNear(minSteps: number, maxSteps: number) {
    return layoutPuzzle(worldToCell(this.pos.x, this.pos.z), minSteps, maxSteps, this.rng)
  }

  /** Move the whole fuse puzzle near the player, keeping how many fuses were found. */
  private relocatePuzzle() {
    const have = this.fusesHave()
    const fresh = this.layoutPuzzleNear(5, 9)
    if (!fresh) return
    fresh.fuses.forEach((f, i) => (f.taken = i < have))
    this.puzzle = fresh
    this.buildPuzzleMeshes()
    this.rebuildChunks()
    this.callbacks.onEvent?.("the power hums somewhere close")
  }

  private rebuildChunks() {
    for (const chunk of this.chunks.values()) this.disposeChunk(chunk)
    this.chunks.clear()
    this.currentChunk = { cx: Infinity, cy: Infinity }
  }

  private buildPuzzleMeshes() {
    // clear previous
    for (const child of [...this.puzzleGroup.children]) {
      this.puzzleGroup.remove(child)
      child.traverse((o) => {
        const m = o as THREE.Mesh
        m.geometry?.dispose()
        const mats = ([] as THREE.Material[]).concat((m.material as THREE.Material | THREE.Material[]) ?? [])
        for (const mat of mats) {
          ;(mat as THREE.MeshBasicMaterial).map?.dispose()
          mat.dispose()
        }
      })
    }
    this.fuseMeshes = []
    this.boxDisplay = null
    const p = this.puzzle
    if (!p) return

    // ---- fuse box on the wall ----
    const box = new THREE.Group()
    const front = this.canvas(128, 192)
    {
      const ctx = front.ctx
      ctx.fillStyle = "#77786f"
      ctx.fillRect(0, 0, 128, 192)
      for (let i = 0; i < 600; i++) {
        ctx.fillStyle = `rgba(60,45,30,${Math.random() * 0.15})`
        ctx.fillRect(Math.random() * 128, Math.random() * 192, 2, 2)
      }
      // warning sticker
      ctx.fillStyle = "#e6b81e"
      ctx.beginPath()
      ctx.moveTo(64, 104)
      ctx.lineTo(92, 152)
      ctx.lineTo(36, 152)
      ctx.closePath()
      ctx.fill()
      ctx.fillStyle = "#111"
      ctx.font = "bold 30px sans-serif"
      ctx.textAlign = "center"
      ctx.fillText("!", 64, 146)
      ctx.font = "bold 11px monospace"
      ctx.fillText("PANEL B-0", 64, 176)
      ctx.strokeStyle = "rgba(0,0,0,0.4)"
      ctx.lineWidth = 4
      ctx.strokeRect(2, 2, 124, 188)
    }
    const frontTex = new THREE.CanvasTexture(front.c)
    frontTex.colorSpace = THREE.SRGBColorSpace
    const cabinet = new THREE.Mesh(
      new THREE.BoxGeometry(0.5, 0.75, 0.16),
      [
        ...Array(4).fill(new THREE.MeshStandardMaterial({ color: 0x6a6b63, roughness: 0.6, metalness: 0.5 })),
        new THREE.MeshStandardMaterial({ map: frontTex, roughness: 0.6, metalness: 0.4 }),
        new THREE.MeshStandardMaterial({ color: 0x6a6b63 }),
      ],
    )
    cabinet.position.set(0, 1.45, 0.08)
    box.add(cabinet)
    // three fuse sockets; filled once power is restored
    for (let i = 0; i < FUSES_NEEDED; i++) {
      const sock = new THREE.Mesh(
        new THREE.CylinderGeometry(0.03, 0.03, 0.06, 8),
        new THREE.MeshStandardMaterial({
          color: p.restored ? 0xe8e0c8 : 0x111111,
          emissive: p.restored ? 0x6a3000 : 0x000000,
        }),
      )
      sock.rotation.x = Math.PI / 2
      sock.position.set(-0.12 + i * 0.12, 1.66, 0.17)
      box.add(sock)
    }
    // the display that shows the last digit once powered
    const disp = this.canvas(256, 80)
    const dispTex = new THREE.CanvasTexture(disp.c)
    dispTex.colorSpace = THREE.SRGBColorSpace
    const dispMat = new THREE.MeshBasicMaterial({ map: dispTex, toneMapped: false })
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.11), dispMat)
    screen.position.set(0, 1.53, 0.162)
    box.add(screen)
    this.boxDisplay = { ctx: disp.ctx, tex: dispTex, mat: dispMat }
    this.drawBoxDisplay()
    box.position.set(p.box.x, 0, p.box.z)
    box.rotation.y = Math.atan2(p.box.nx, p.box.nz)
    this.puzzleGroup.add(box)

    // ---- fuses on the floor ----
    const fuseBody = new THREE.CylinderGeometry(0.028, 0.028, 0.11, 10)
    const fuseCap = new THREE.CylinderGeometry(0.032, 0.032, 0.025, 10)
    const ceramic = new THREE.MeshStandardMaterial({ color: 0xf1ead8, emissive: 0x5a2a00, roughness: 0.4 })
    const metal = new THREE.MeshStandardMaterial({ color: 0xb0a070, metalness: 0.9, roughness: 0.3 })
    for (const f of p.fuses) {
      if (f.taken) {
        this.fuseMeshes.push(null)
        continue
      }
      const g = new THREE.Group()
      const body = new THREE.Mesh(fuseBody, ceramic)
      g.add(body)
      for (const y of [-0.065, 0.065]) {
        const cap = new THREE.Mesh(fuseCap, metal)
        cap.position.y = y
        g.add(cap)
      }
      g.rotation.z = Math.PI / 2
      g.position.set(f.x, 0.04, f.z)
      this.puzzleGroup.add(g)
      this.fuseMeshes.push(g)
    }
  }

  private drawBoxDisplay() {
    const d = this.boxDisplay
    if (!d || !this.puzzle) return
    const ctx = d.ctx
    ctx.fillStyle = "#050605"
    ctx.fillRect(0, 0, 256, 80)
    if (this.puzzle.restored) {
      // only the box's own digit is shown, in its position
      const pos = this.code.order[3]
      ctx.font = "bold 54px monospace"
      ctx.textAlign = "center"
      ctx.textBaseline = "middle"
      for (let i = 0; i < 4; i++) {
        ctx.fillStyle = i === pos ? "#ff3b2a" : "rgba(255,59,42,0.15)"
        ctx.fillText(i === pos ? String(this.code.digits[pos]) : "8", 40 + i * 58, 42)
      }
      d.mat.color.setScalar(2.2)
    } else {
      d.mat.color.setScalar(1)
    }
    d.tex.needsUpdate = true
  }

  private restorePower() {
    const p = this.puzzle
    if (!p || p.restored) return
    p.restored = true
    this.audio.powerUp()
    this.globalFlicker = 1.4
    this.glitchTarget = Math.max(this.glitchTarget, 0.4)
    this.buildPuzzleMeshes()
    this.rebuildChunks()
    this.callbacks.onEvent?.(`power restored · the display reads ${this.codeString()}`)
    this.emitSave()
  }

  /** E / USE: fuse box, keypad. */
  interact() {
    if (this.dead || this.paused) return
    if (this.keypad.open) {
      this.closeKeypad()
      return
    }
    if (this.nearVcr() && this.vcr!.playing < 0 && this.nextUnwatched() >= 0) {
      this.insertTape()
      return
    }
    if (this.level === 1) {
      const ci = this.nearestCell()
      if (ci >= 0) {
        if (this.tapes === 0) {
          this.audio.buzzer()
          this.callbacks.onEvent?.("the reader wants a keycard")
        } else {
          this.keypad = { open: true, entry: "", status: "idle", timer: 0, target: ci }
          this.audio.keyBeep()
        }
        return
      }
    }
    const tvi = this.nearestTv()
    if (tvi >= 0) {
      this.tuneTv(tvi)
      return
    }
    const p = this.puzzle
    if (p && !p.restored && Math.hypot(this.pos.x - p.box.x, this.pos.z - p.box.z) < 1.9) {
      if (this.fusesHave() >= FUSES_NEEDED) this.restorePower()
      else {
        this.audio.buzzer()
        this.callbacks.onEvent?.(`it needs ${FUSES_NEEDED} fuses · you have ${this.fusesHave()}`)
      }
      return
    }
    if (this.level === 1) {
      if (this.elevator?.state === "idle" && this.nearExit(2.8)) this.callElevator()
      return
    }
    if (this.exitMesh && !this.exitUnlocked() && this.nearExit(2.3)) {
      this.keypad = { open: true, entry: "", status: "idle", timer: 0, target: -1 }
      this.audio.keyBeep()
    }
  }

  private nearExit(r: number) {
    return !!this.exitMesh && Math.hypot(this.pos.x - this.exitPos.x, this.pos.z - this.exitPos.z) < r
  }

  keypadPress(digit: number) {
    const k = this.keypad
    if (!k.open || k.status !== "idle" || k.entry.length >= 4) return
    k.entry += String(digit)
    this.audio.keyBeep()
    if (k.entry.length === 4) this.submitCode()
  }

  keypadBackspace() {
    if (this.keypad.open && this.keypad.status === "idle") this.keypad.entry = this.keypad.entry.slice(0, -1)
  }

  closeKeypad() {
    this.keypad.open = false
  }

  private submitCode() {
    const k = this.keypad
    if (k.target >= 0) {
      if (k.entry === this.story.codes[k.target]) {
        k.status = "ok"
        k.timer = 1.1
        this.rescue(k.target)
      } else {
        k.status = "wrong"
        k.timer = 0.9
        this.audio.buzzer()
        this.glitchTarget = Math.max(this.glitchTarget, 0.6)
        if (this.diff.wrongCode !== "none" && this.boss instanceof Mimic) this.boss.alert()
        if (this.diff.wrongCode === "hurt") this.damage(15, this.pos)
      }
      return
    }
    if (k.entry === this.code.digits.join("")) {
      k.status = "ok"
      k.timer = 1.1
      if (this.puzzle) this.puzzle.unlocked = true
      this.audio.unlock()
      this.keypadLed?.color.setRGB(0.1, 3, 0.4)
      this.callbacks.onEvent?.("unlocked")
      this.emitSave()
    } else {
      k.status = "wrong"
      k.timer = 0.9
      this.audio.buzzer()
      this.glitchTarget = Math.max(this.glitchTarget, 0.6)
      // wrong codes are loud
      const pen = this.diff.wrongCode
      if (pen !== "none" && this.boss instanceof StretchedMan) this.boss.alert()
      if (pen === "hurt") this.damage(15, this.exitPos)
    }
  }

  private updatePuzzle(dt: number, t: number) {
    const p = this.puzzle
    this.prompt = null
    // keypad result timers (exit door and holding cells alike)
    const kp = this.keypad
    if (kp.open && kp.status !== "idle") {
      kp.timer -= dt
      if (kp.timer <= 0) {
        if (kp.status === "ok") kp.open = false
        kp.status = "idle"
        kp.entry = ""
      }
    }
    if (this.level === 1) {
      this.updateElevator(dt)
      const ci = this.nearestCell()
      if (ci >= 0 && !this.keypad.open) this.prompt = this.tapes === 0 ? `holding ${ci + 1} · needs a keycard` : `holding ${ci + 1} · swipe card`
      else if (this.elevator?.state === "idle" && this.nearExit(2.8)) this.prompt = "call elevator"
      return
    }
    if (!p) return

    // fuses
    p.fuses.forEach((f, i) => {
      const mesh = this.fuseMeshes[i]
      if (f.taken || !mesh) return
      mesh.position.y = 0.04 + Math.sin(t * 2.5 + i) * 0.01
      mesh.rotation.y += dt * 0.6
      if ((this.pos.x - f.x) ** 2 + (this.pos.z - f.z) ** 2 < 1.1 * 1.1) {
        f.taken = true
        this.puzzleGroup.remove(mesh)
        this.fuseMeshes[i] = null
        this.audio.metallic()
        this.audio.keyBeep()
        this.callbacks.onEvent?.(`fuse ${this.fusesHave()}/${FUSES_NEEDED}`)
      }
    })

    const k = this.keypad

    // door swings open once unlocked
    if (this.exitDoor) {
      const target = this.exitUnlocked() ? 1 : 0
      this.doorOpen += (target - this.doorOpen) * Math.min(1, dt * 2.5)
      this.exitDoor.rotation.y = -this.doorOpen * 1.9
      if (this.exitLight) this.exitLight.intensity = 6 + this.doorOpen * 16
    }

    // hiding from the Grin in the light only works for so long
    this.refugeDown = Math.max(0, this.refugeDown - dt)
    if (this.boss instanceof Grin && this.safeZoneAt(this.pos)) {
      this.refugeTime += dt
      if (this.refugeTime > 20) {
        this.refugeTime = 0
        this.refugeDown = 15
        this.globalFlicker = 1.2
        this.audio.buzzer()
        this.audio.giggle()
        this.callbacks.onEvent?.("it found the breaker")
      }
    } else {
      this.refugeTime = Math.max(0, this.refugeTime - dt)
    }

    // prompts
    const dBox = Math.hypot(this.pos.x - p.box.x, this.pos.z - p.box.z)
    if (!p.restored && dBox < 1.9) {
      this.prompt =
        this.fusesHave() >= FUSES_NEEDED ? "insert fuses" : `fuse box · ${this.fusesHave()}/${FUSES_NEEDED} fuses`
    } else if (this.exitMesh && !this.exitUnlocked() && !k.open && this.nearExit(2.3)) {
      this.prompt = "use keypad"
    }
  }

  // ---------- the broadcast (TV puzzle) ----------
  private tvWorldPos(i: number) {
    const t = this.tv!
    // viewer's right when facing the wall is (nz, -nx); TV 0 is on the left
    const off = (i - 1) * 1.0
    return { x: t.x + t.nz * off, z: t.z - t.nx * off }
  }

  private nearestTv() {
    if (!this.tv || this.tv.solved) return -1
    let best = -1
    let bestD = 1.7
    for (let i = 0; i < TV_COUNT; i++) {
      const p = this.tvWorldPos(i)
      const d = Math.hypot(this.pos.x - p.x, this.pos.z - p.z)
      if (d < bestD) {
        bestD = d
        best = i
      }
    }
    return best
  }

  private buildTvMeshes() {
    for (const child of [...this.tvGroup.children]) {
      this.tvGroup.remove(child)
      child.traverse((o) => {
        const m = o as THREE.Mesh
        m.geometry?.dispose()
        const mats = ([] as THREE.Material[]).concat((m.material as THREE.Material | THREE.Material[]) ?? [])
        mats.forEach((mat) => {
          ;(mat as THREE.MeshBasicMaterial).map?.dispose()
          mat.dispose()
        })
      })
    }
    this.tvScreens = []
    this.tvLight = null
    const t = this.tv
    if (!t) return
    const pic = this.canvas(384, 96)
    drawBroadcast(pic.ctx, 384, 96)
    this.tvPicture = pic.c

    const row = new THREE.Group()
    row.position.set(t.x, 0, t.z)
    row.rotation.y = Math.atan2(t.nx, t.nz)
    const bench = new THREE.Mesh(
      new THREE.BoxGeometry(3.3, 0.4, 0.6),
      new THREE.MeshStandardMaterial({ color: 0x4a3a26, roughness: 0.9 }),
    )
    bench.position.y = 0.2
    row.add(bench)
    const plastic = new THREE.MeshStandardMaterial({ color: 0x26241f, roughness: 0.6 })
    for (let i = 0; i < TV_COUNT; i++) {
      // local +x is the viewer's right, so screen 0 (left third of the picture) sits at -x
      const x = (i - 1) * 1.0
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.52, 0.54), plastic)
      body.position.set(x, 0.66, 0)
      body.rotation.y = (i - 1) * -0.06
      row.add(body)
      const sc = this.canvas(128, 96)
      const tex = new THREE.CanvasTexture(sc.c)
      tex.colorSpace = THREE.SRGBColorSpace
      const screen = new THREE.Mesh(
        new THREE.PlaneGeometry(0.5, 0.375),
        new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(1.5, 1.5, 1.6), toneMapped: false }),
      )
      screen.position.set(0, 0, 0.272)
      body.add(screen)
      this.tvScreens.push({ ctx: sc.ctx, tex, osd: 0 })
    }
    // a scrawl on the wall above them
    const note = this.canvas(1024, 128)
    note.ctx.font = '900 64px "Arial Black", Impact, sans-serif'
    note.ctx.textAlign = "center"
    note.ctx.textBaseline = "middle"
    // squeeze to fit whatever font the browser picked
    const tw = note.ctx.measureText("WHAT ARE THEY SHOWING?").width
    note.ctx.setTransform(Math.min(1, 980 / tw), 0, 0, 1, 512 * (1 - Math.min(1, 980 / tw)), 0)
    for (let k = 0; k < 3; k++) {
      note.ctx.fillStyle = "rgba(40,26,16,0.35)"
      note.ctx.fillText("WHAT ARE THEY SHOWING?", 512 + (Math.random() - 0.5) * 3, 64 + (Math.random() - 0.5) * 3)
    }
    const noteTex = new THREE.CanvasTexture(note.c)
    noteTex.colorSpace = THREE.SRGBColorSpace
    const noteMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(3.2, 0.4),
      new THREE.MeshStandardMaterial({
        map: noteTex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      }),
    )
    noteMesh.position.set(0, 1.85, -0.43)
    row.add(noteMesh)
    this.tvLight = new THREE.PointLight(0x9fb4ff, 3, 7, 1.8)
    this.tvLight.position.set(0, 1, 1)
    row.add(this.tvLight)
    this.tvGroup.add(row)
  }

  private tuneTv(i: number) {
    const t = this.tv
    if (!t || t.solved) return
    t.channels[i] = (t.channels[i] + 1) % CHANNELS
    this.tvScreens[i].osd = 1.6
    this.audio.keyBeep()
    this.audio.flickerPop()
    if (t.channels.every((c, k) => c === this.tvTargets[k])) this.solveTv()
  }

  private solveTv() {
    const t = this.tv!
    t.solved = true
    this.batteryBonus = true
    this.battery = 1
    // the picture finishes itself — with a message
    if (this.tvPicture) {
      const ctx = this.tvPicture.getContext("2d")!
      ctx.fillStyle = "rgba(0,0,0,0.45)"
      ctx.fillRect(0, 36, 384, 26)
      ctx.fillStyle = "#ff3a2a"
      ctx.font = "bold 20px monospace"
      ctx.textAlign = "center"
      ctx.fillText("IT IS BEHIND YOU", 192, 56)
      ctx.textAlign = "left"
    }
    this.audio.testTone()
    this.glitchTarget = Math.max(this.glitchTarget, 0.5)
    this.callbacks.onEvent?.("the broadcast · a spare battery pack falls out")
    this.tvScareTimer = 5
    this.emitSave()
  }

  private updateTv(dt: number) {
    const tv = this.tv
    let tvStatic = 0
    if (tv) {
      const d = Math.hypot(this.pos.x - tv.x, this.pos.z - tv.z)
      tvStatic = tv.solved ? 0 : Math.pow(THREE.MathUtils.clamp(1 - d / 12, 0, 1), 2) * 0.5
      if (this.tvLight) this.tvLight.intensity = (2 + Math.random() * 2.5) * (1 - this.darkness * 0.7)
      // redraw screens ~15 fps, and only when close enough to matter
      this.tvDrawTimer -= dt
      if (this.tvDrawTimer <= 0 && d < 30) {
        this.tvDrawTimer = 1 / 15
        this.drawTvScreens(1 / 15)
      }
      const pending = this.nextUnwatched()
      if (this.nearVcr() && this.vcr!.playing < 0 && pending >= 0) this.prompt = `insert tape ${pending + 1}`
      const i = this.nearestTv()
      if (i >= 0 && !this.prompt) this.prompt = `change channel · CH ${String(tv.channels[i]).padStart(2, "0")}`
    }
    if (!this.tape) this.tapeStaticLevel = 0
    // static bed: the nearer of the tape and the TVs (bosses drive it themselves)
    if (!this.boss && !this.pendingBoss) this.audio.setStatic(Math.max(this.tapeStaticLevel, tvStatic))

    // after the broadcast: it was telling the truth
    if (this.tvScareTimer > 0) {
      this.tvScareTimer -= dt
      if (this.tvScareTimer <= 0 && this.level === 0 && this.phase === "explore" && !this.boss) {
        this.spawnEntityBehind()
      }
    }
  }

  private drawTvScreens(elapsed: number) {
    const tv = this.tv
    if (!tv || !this.tvPicture) return
    for (let i = 0; i < TV_COUNT; i++) {
      const s = this.tvScreens[i]
      const ctx = s.ctx
      const off = Math.abs(tv.channels[i] - this.tvTargets[i])
      const dist = Math.min(off, CHANNELS - off)
      const clear = tv.solved || dist === 0
      if (!clear) {
        const img = ctx.createImageData(128, 96)
        for (let p = 0; p < img.data.length; p += 4) {
          const v = Math.random() * 255
          img.data[p] = img.data[p + 1] = img.data[p + 2] = v
          img.data[p + 3] = 255
        }
        ctx.putImageData(img, 0, 0)
      }
      // one channel off: a ghost of the picture through the snow
      if (clear || dist === 1) {
        ctx.globalAlpha = clear ? 1 : 0.5
        ctx.drawImage(this.tvPicture, i * 128, 0, 128, 96, 0, 0, 128, 96)
        ctx.globalAlpha = 1
      }
      if (clear) {
        // a little life in it: rolling bar + sparse noise
        const bar = ((performance.now() / 20) % 120) - 12
        ctx.fillStyle = "rgba(255,255,255,0.06)"
        ctx.fillRect(0, bar, 128, 10)
        for (let k = 0; k < 40; k++) {
          ctx.fillStyle = `rgba(255,255,255,${Math.random() * 0.3})`
          ctx.fillRect(Math.random() * 128, Math.random() * 96, 2, 1)
        }
      }
      if (s.osd > 0) {
        s.osd -= elapsed
        ctx.fillStyle = "#3dff6a"
        ctx.font = "bold 16px monospace"
        ctx.fillText(`CH ${String(tv.channels[i]).padStart(2, "0")}`, 8, 20)
      }
      s.tex.needsUpdate = true
    }
  }

  // ---------- the tapes' story: VCR (Level 0) and holding cells (Level 1) ----------

  /** next collected tape that hasn't been watched yet, or -1 */
  private nextUnwatched() {
    if (this.level !== 0) return -1
    for (let i = 0; i < Math.min(this.tapes, PEOPLE.length); i++) if (!this.story.watched[i]) return i
    return -1
  }

  private buildVcr() {
    const tv = this.tv
    if (!tv || this.level !== 0) return
    // the station sits to the right of the TV bench, along the same wall
    const off = 2.4
    const x = tv.x + tv.nz * off
    const z = tv.z - tv.nx * off
    const g = new THREE.Group()
    g.position.set(x, 0, z)
    g.rotation.y = Math.atan2(tv.nx, tv.nz) - 0.25
    const metal = new THREE.MeshStandardMaterial({ color: 0x3a3c3e, roughness: 0.4, metalness: 0.7 })
    // AV cart
    for (const y of [0.15, 0.62]) {
      const shelf = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.04, 0.6), metal)
      shelf.position.y = y
      g.add(shelf)
    }
    for (const [lx, lz] of [
      [-0.44, -0.27],
      [0.44, -0.27],
      [-0.44, 0.27],
      [0.44, 0.27],
    ]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.64, 0.03), metal)
      leg.position.set(lx, 0.32, lz)
      g.add(leg)
    }
    // VCR deck with a blinking 12:00
    const deck = new THREE.Mesh(
      new THREE.BoxGeometry(0.46, 0.09, 0.34),
      new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.5 }),
    )
    deck.position.set(0, 0.215, 0)
    g.add(deck)
    const clockMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.2, 2.2, 0.6), toneMapped: false })
    const clock = new THREE.Mesh(new THREE.PlaneGeometry(0.08, 0.025), clockMat)
    clock.position.set(0.14, 0.22, 0.171)
    g.add(clock)
    const slot = new THREE.Mesh(
      new THREE.PlaneGeometry(0.2, 0.025),
      new THREE.MeshBasicMaterial({ color: 0x050505 }),
    )
    slot.position.set(-0.08, 0.22, 0.171)
    g.add(slot)
    // the big TV
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(0.82, 0.64, 0.62),
      new THREE.MeshStandardMaterial({ color: 0x2b2924, roughness: 0.6 }),
    )
    body.position.set(0, 0.96, -0.02)
    g.add(body)
    const sc = this.canvas(320, 240)
    const tex = new THREE.CanvasTexture(sc.c)
    tex.colorSpace = THREE.SRGBColorSpace
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.66, 0.495),
      new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(1.5, 1.5, 1.6), toneMapped: false }),
    )
    screen.position.set(0, 0.96, 0.292)
    g.add(screen)
    this.tvGroup.add(g)
    this.vcr = { x, z, ctx: sc.ctx, canvas: sc.c, tex, clockMat, playing: -1, t: 0, scene: -1, drawTimer: 0, shown: -1 }
    this.drawVcrIdle()
  }

  private drawVcrIdle() {
    const v = this.vcr
    if (!v) return
    const ctx = v.ctx
    // blue input screen, like every VCR ever
    ctx.fillStyle = "#0b1ea8"
    ctx.fillRect(0, 0, 320, 240)
    ctx.fillStyle = "#e8ecff"
    ctx.font = "bold 16px monospace"
    ctx.fillText("VIDEO 1", 16, 28)
    ctx.textAlign = "center"
    const pending = this.nextUnwatched()
    ctx.fillText(pending >= 0 ? "INSERT TAPE" : this.tapes > 0 ? "NO TAPE" : "NO SIGNAL", 160, 130)
    ctx.textAlign = "left"
    v.tex.needsUpdate = true
  }

  private nearVcr() {
    return !!this.vcr && Math.hypot(this.pos.x - this.vcr.x, this.pos.z - this.vcr.z) < 1.9
  }

  private insertTape() {
    const v = this.vcr
    const i = this.nextUnwatched()
    if (!v || i < 0 || v.playing >= 0) return
    v.playing = i
    v.t = 0
    v.scene = -1
    this.audio.tapePickup()
    this.callbacks.onEvent?.(`playing tape ${i + 1}`)
  }

  private updateVcr(dt: number, t: number) {
    const v = this.vcr
    if (!v) return
    v.clockMat.color.setRGB(0.2, Math.sin(t * 4) > 0 ? 2.2 : 0.3, 0.6)
    if (v.playing < 0) return
    const i = v.playing
    v.t += dt
    const dur = tapeDuration(i)
    // speech for each captioned scene, through a small TV speaker
    let acc = 0
    PEOPLE[i].scenes.forEach((s, k) => {
      if (v.t >= acc && v.t < acc + s.dur && v.scene !== k) {
        v.scene = k
        const near = Math.hypot(this.pos.x - v.x, this.pos.z - v.z)
        if (s.caption && s.kind !== "static" && near < 25) this.audio.tapeVoice(s.dur * 0.85, near)
        if (s.kind === "static" && near < 25) this.audio.flickerPop()
      }
      acc += s.dur
    })
    v.drawTimer -= dt
    if (v.drawTimer <= 0) {
      v.drawTimer = 1 / 20
      drawTapeFrame(v.ctx, 320, 240, i, Math.min(v.t, dur - 0.01), this.story.codes[i])
      v.tex.needsUpdate = true
    }
    if (v.t >= dur) {
      v.playing = -1
      v.shown = i
      this.story.watched[i] = true
      this.callbacks.onEvent?.(`${PEOPLE[i].name}'s code noted · ${this.story.codes[i]}`)
      this.emitSave()
    }
  }

  /** for the HUD's big playback window */
  getVideoCanvas() {
    return this.vcr?.canvas ?? null
  }

  // ---- Level 1 holding cells ----
  private layoutHolding(): { x: number; z: number; rot: number }[] {
    const origin = worldToCell(this.pos.x, this.pos.z)
    const field = distanceField(origin, 14)
    const cands: { cx: number; cy: number }[] = []
    for (const [k, d] of field) {
      if (d < 5 || d > 12) continue
      const [cx, cy] = k.split(",").map(Number)
      // keep cell + its 4 neighbours open so the booth never seals a corridor
      if ([[1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dy]) => !isWall(cx + dx, cy + dy))) cands.push({ cx, cy })
    }
    const chosen: { cx: number; cy: number }[] = []
    for (let n = 0; n < 400 && chosen.length < PEOPLE.length && cands.length; n++) {
      const c = cands[Math.floor(this.rng() * cands.length)]
      if (chosen.every((o) => Math.abs(o.cx - c.cx) + Math.abs(o.cy - c.cy) >= 5)) chosen.push(c)
    }
    return chosen.map((c) => {
      const w = cellToWorld(c.cx, c.cy)
      return { x: w.x, z: w.z, rot: Math.atan2(this.pos.x - w.x, this.pos.z - w.z) }
    })
  }

  private buildHoldingCells() {
    this.cells = []
    const spots = this.holding
    if (!spots) return
    spots.forEach((h, i) => {
      const g = new THREE.Group()
      g.position.set(h.x, 0, h.z)
      g.rotation.y = h.rot
      const concrete = new THREE.MeshStandardMaterial({ color: 0x6c6c68, roughness: 0.95 })
      const booth = new THREE.Mesh(new THREE.BoxGeometry(2.2, WALL_HEIGHT, 2.2), concrete)
      booth.position.y = WALL_HEIGHT / 2
      g.add(booth)
      // stencil over the door
      const sign = this.canvas(256, 64)
      sign.ctx.fillStyle = "rgba(20,20,20,0.8)"
      sign.ctx.font = "bold 34px monospace"
      sign.ctx.textAlign = "center"
      sign.ctx.fillText(`HOLDING ${i + 1}`, 128, 44)
      const signTex = new THREE.CanvasTexture(sign.c)
      signTex.colorSpace = THREE.SRGBColorSpace
      const signMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(1.0, 0.25),
        new THREE.MeshStandardMaterial({ map: signTex, transparent: true, depthWrite: false }),
      )
      signMesh.position.set(0, 2.35, 1.102)
      g.add(signMesh)
      // dark doorway behind the door, lit once it's open
      const inside = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.02, 0.02, 0.02) })
      const opening = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 2.05), inside)
      opening.position.set(0, 1.03, 1.101)
      g.add(opening)
      const hinge = new THREE.Group()
      hinge.position.set(-0.45, 0, 1.13)
      const door = new THREE.Mesh(
        new THREE.BoxGeometry(0.9, 2.05, 0.05),
        new THREE.MeshStandardMaterial({ color: 0x5d6062, roughness: 0.45, metalness: 0.7 }),
      )
      door.position.set(0.45, 1.03, 0)
      hinge.add(door)
      const window = new THREE.Mesh(
        new THREE.PlaneGeometry(0.22, 0.16),
        new THREE.MeshBasicMaterial({ color: 0x0c0d0e }),
      )
      window.position.set(0.45, 1.6, 0.027)
      hinge.add(window)
      g.add(hinge)
      // card reader + keypad
      const panel = new THREE.Mesh(
        new THREE.BoxGeometry(0.16, 0.26, 0.05),
        new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.6 }),
      )
      panel.position.set(0.7, 1.25, 1.12)
      g.add(panel)
      const led = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 0.1, 0.05), toneMapped: false })
      const ledMesh = new THREE.Mesh(new THREE.SphereGeometry(0.014, 8, 8), led)
      ledMesh.position.set(0.7, 1.35, 1.15)
      g.add(ledMesh)
      // their code scratched into the side of the booth — one digit worn away
      g.add(this.makeScratchedCode(this.story.codes[i], i))
      // the person, waiting in the dark
      const person = this.makePerson(i)
      person.position.set(0, 0, 0.6)
      person.visible = false
      g.add(person)
      const light = new THREE.PointLight(0xffe2b0, 0, 5, 1.8)
      light.position.set(0, 2, 0.4)
      g.add(light)
      this.tvGroup.add(g)
      const rescued = this.story.rescued[i]
      this.cells.push({ x: h.x, z: h.z, rot: h.rot, hinge, led, inside, person, light, open: rescued ? 1 : 0, leave: rescued ? 99 : -1 })
      if (rescued) led.color.setRGB(0.1, 3, 0.4)
    })
  }

  /**
   * Someone scratched the code into the concrete with a key. One digit is gone,
   * so without the tape it's a 1-in-10 guess — and wrong guesses are loud.
   */
  private makeScratchedCode(code: string, i: number) {
    const missing = (code.charCodeAt(0) + code.charCodeAt(3) + i) % 4
    const c = this.canvas(512, 192)
    const ctx = c.ctx
    ctx.lineCap = "round"
    // jittery multi-pass strokes read as scratches rather than paint
    const scratch = (pts: [number, number][]) => {
      // dark groove with a pale lip, readable lit or unlit
      for (let pass = 0; pass < 3; pass++) {
        ctx.strokeStyle = pass === 2 ? "rgba(230,226,212,0.35)" : `rgba(18,17,15,${0.55 + pass * 0.2})`
        ctx.lineWidth = 5 - pass * 1.5
        ctx.beginPath()
        pts.forEach(([x, y], k) => {
          const jx = x + (Math.random() - 0.5) * 3
          const jy = y + (Math.random() - 0.5) * 3
          if (k === 0) ctx.moveTo(jx, jy)
          else ctx.lineTo(jx, jy)
        })
        ctx.stroke()
      }
    }
    ctx.font = "bold 92px monospace"
    ctx.textBaseline = "middle"
    code.split("").forEach((d, k) => {
      const x = 40 + k * 112
      if (k === missing) {
        // gouged out
        for (let n = 0; n < 9; n++) scratch([[x - 4 + n * 7, 60], [x + 18 + n * 6, 140]])
        scratch([[x - 6, 85], [x + 70, 105]])
        return
      }
      // the digit itself, traced a few times like someone went over it
      for (let pass = 0; pass < 3; pass++) {
        ctx.fillStyle = `rgba(18,17,15,${0.35 + pass * 0.2})`
        ctx.fillText(d, x + (Math.random() - 0.5) * 4, 100 + (Math.random() - 0.5) * 4)
      }
      ctx.fillStyle = "rgba(230,226,212,0.3)"
      ctx.fillText(d, x - 2, 98)
    })
    // tally marks underneath — days waited
    for (let n = 0; n < 9; n++) scratch([[60 + n * 14, 165], [62 + n * 14, 188]])
    scratch([[50, 182], [190, 168]])
    const tex = new THREE.CanvasTexture(c.c)
    tex.colorSpace = THREE.SRGBColorSpace
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1.2, 0.45),
      new THREE.MeshStandardMaterial({
        map: tex,
        transparent: true,
        depthWrite: false,
        roughness: 0.9,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      }),
    )
    // on the booth's right-hand side wall, at eye height
    mesh.position.set(1.102, 1.45, 0.1)
    mesh.rotation.y = Math.PI / 2
    return mesh
  }

  private makePerson(i: number) {
    const look = PEOPLE[i].look
    const g = new THREE.Group()
    const shirt = new THREE.MeshStandardMaterial({ color: look.shirt, roughness: 0.9 })
    const skin = new THREE.MeshStandardMaterial({ color: look.skin, roughness: 0.7 })
    const pants = new THREE.MeshStandardMaterial({ color: 0x2a2a2e, roughness: 0.9 })
    const hair = new THREE.MeshStandardMaterial({ color: look.hair, roughness: 0.9 })
    for (const x of [-0.1, 0.1]) {
      const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.07, 0.7, 3, 6), pants)
      leg.position.set(x, 0.45, 0)
      g.add(leg)
    }
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.45, 4, 8), shirt)
    torso.position.y = 1.15
    torso.scale.set(1.1, 1, 0.7)
    g.add(torso)
    for (const x of [-0.25, 0.25]) {
      const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.05, 0.55, 3, 6), shirt)
      arm.position.set(x, 1.1, 0)
      g.add(arm)
    }
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 10), skin)
    head.position.y = 1.58
    head.scale.set(0.9, 1.1, 0.95)
    g.add(head)
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.125, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), hair)
    cap.position.y = 1.6
    g.add(cap)
    return g
  }

  private nearestCell() {
    let best = -1
    let bestD = 1.9
    this.cells.forEach((c, i) => {
      if (this.story.rescued[i]) return
      // the door is on the booth's +z face
      const dx = c.x + Math.sin(c.rot) * 1.2
      const dz = c.z + Math.cos(c.rot) * 1.2
      const d = Math.hypot(this.pos.x - dx, this.pos.z - dz)
      if (d < bestD) {
        bestD = d
        best = i
      }
    })
    return best
  }

  private rescue(i: number) {
    this.story.rescued[i] = true
    const c = this.cells[i]
    c.led.color.setRGB(0.1, 3, 0.4)
    c.leave = 0
    this.audio.unlock()
    this.callbacks.onEvent?.(`${PEOPLE[i].name}: "you watched it... thank you. I'll find the elevator."`)
    // the door clanging open carries
    if (this.boss instanceof Mimic) this.boss.alert()
    this.emitSave()
  }

  private updateCells(dt: number) {
    for (const c of this.cells) {
      if (c.leave < 0) continue
      c.open = Math.min(1, c.open + dt * 1.5)
      c.hinge.rotation.y = -c.open * 1.8
      c.inside.color.setRGB(0.5 * c.open, 0.45 * c.open, 0.35 * c.open)
      c.light.intensity = c.open * 4
      c.leave += dt
      // they step into the doorway, then they're gone — off to the elevator
      c.person.visible = c.leave > 0.4 && c.leave < 3.2
      c.person.position.z = 0.6 + Math.min(1, c.leave / 2) * 0.6
    }
  }

  private secondaryTarget(): HudState["secondary"] {
    const angleTo = (x: number, z: number) => {
      const dx = x - this.pos.x
      const dz = z - this.pos.z
      const fwd = -Math.sin(this.yaw) * dx + -Math.cos(this.yaw) * dz
      const right = Math.cos(this.yaw) * dx - Math.sin(this.yaw) * dz
      return { distance: Math.hypot(dx, dz), angle: Math.atan2(right, fwd) }
    }
    if (this.level === 0 && this.vcr && this.nextUnwatched() >= 0) return { label: "vcr", ...angleTo(this.vcr.x, this.vcr.z) }
    if (this.level === 1) {
      let best: HudState["secondary"] = null
      this.cells.forEach((c, i) => {
        if (this.story.rescued[i] || !this.story.watched[i]) return
        const a = angleTo(c.x, c.z)
        if (!best || a.distance < best.distance) best = { label: PEOPLE[i].name.toLowerCase(), ...a }
      })
      return best
    }
    return null
  }

  private notebook(): HudState["notebook"] {
    return PEOPLE.map((p, i) => ({
      name: this.story.watched[i] ? p.name : `tape ${i + 1}`,
      code: this.story.watched[i] ? this.story.codes[i] : null,
      rescued: this.story.rescued[i],
    }))
  }

  // ---------- events ----------
  private updateEvents(dt: number) {
    this.eventTimer -= dt
    if (this.eventTimer <= 0) {
      this.eventTimer = 8 + this.rng() * 20
      const r = this.rng()
      if (r < 0.25) {
        this.globalFlicker = 0.9
        this.glitchTarget = Math.max(this.glitchTarget, 0.5)
        this.audio.flickerPop()
      } else if (r < 0.27) {
        // the murmuring behind the walls swells, then fades again
        this.murmurEvent = 9 + this.rng() * 7
      } else if (r < 0.33) {
        // a voice with nobody behind it
        const a = this.rng() * Math.PI * 2
        const from = this.tmpV.set(this.pos.x + Math.cos(a) * 25, 0, this.pos.z + Math.sin(a) * 25)
        this.speak(["are_you_there", "whisper", "hello"], from)
      } else if (r < 0.45) {
        this.audio.whisper()
      } else if (r < 0.6) {
        this.audio.distantFootstep()
        setTimeout(() => this.audio.distantFootstep(), 360)
        setTimeout(() => this.audio.distantFootstep(), 700)
      } else if (r < 0.72) {
        this.distortionTarget = Math.max(this.distortionTarget, 0.6)
      } else if (r < 0.82) {
        this.audio.metallic()
      } else if (r < 0.87 && !this.boss) {
        // someone falls into step with you
        this.followTimer = 14 + this.rng() * 10
      } else if (r < 0.91) {
        // music from a room that isn't there
        this.audio.muzak(this.rng() * 1.6 - 0.8)
      } else if (r < 0.94) {
        // the tape skips: minutes go missing (or come back twice)
        this.clockOffset -= 240 + this.rng() * 900
        this.glitchTarget = 1
        this.audio.rewind()
      }
    }

    // Level 1 leaks
    if (this.level === 1 && this.rng() < dt * 0.35) this.audio.drip()

    this.randomSfxTimer -= dt
    if (this.randomSfxTimer <= 0) {
      this.randomSfxTimer = 5 + this.rng() * 16
      const r = this.rng()
      if (r < 0.4) this.audio.metallic()
      else if (r < 0.7) this.audio.distantFootstep()
    }
  }

  // ---------- player ----------
  private updatePlayer(dt: number) {
    const sprintHeld = (this.keys.has("shift") || this.touchSprint) && this.stamina > 1
    this.crouching = this.keys.has("control") || this.keys.has("c") || this.touchCrouch

    let forward = 0
    let strafe = 0
    if (this.keys.has("w") || this.keys.has("arrowup")) forward += 1
    if (this.keys.has("s") || this.keys.has("arrowdown")) forward -= 1
    if (this.keys.has("d") || this.keys.has("arrowright")) strafe += 1
    if (this.keys.has("a") || this.keys.has("arrowleft")) strafe -= 1
    if (Math.abs(this.touchMove.y) > 0.05) forward += -this.touchMove.y
    if (Math.abs(this.touchMove.x) > 0.05) strafe += this.touchMove.x
    // standing at the keypad: hands busy
    if (this.keypad.open) forward = strafe = 0
    forward = Math.max(-1, Math.min(1, forward))
    strafe = Math.max(-1, Math.min(1, strafe))

    const moving = forward !== 0 || strafe !== 0
    const sprinting = sprintHeld && !this.crouching && moving
    let speed = this.crouching ? 1.7 : 3.0
    if (sprinting) speed = 5.4
    this.noise = !moving ? 0 : sprinting ? 1 : this.crouching ? 0.08 : 0.4

    if (sprinting) this.stamina = Math.max(0, this.stamina - dt * 22)
    else this.stamina = Math.min(100, this.stamina + dt * 12)

    const sinY = Math.sin(this.yaw)
    const cosY = Math.cos(this.yaw)
    let dx = 0
    let dz = 0
    if (moving) {
      const len = Math.hypot(forward, strafe) || 1
      dx = ((-sinY * forward + cosY * strafe) / len) * speed * dt
      dz = ((-cosY * forward - sinY * strafe) / len) * speed * dt
    }
    const nx = this.pos.x + dx
    if (!this.circleBlocked(nx, this.pos.z)) this.pos.x = nx
    const nz = this.pos.z + dz
    if (!this.circleBlocked(this.pos.x, nz)) this.pos.z = nz
    this.feet.set(this.pos.x, 0, this.pos.z)
    this.totalDistance += Math.hypot(dx, dz)
    if (dt > 0) this.velocity.set(dx / dt, 0, dz / dt)
    this.facing.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw))

    // health regen when left alone for a while
    this.invuln = Math.max(0, this.invuln - dt)
    this.sinceHit += dt
    if (this.sinceHit > 6 && !this.dead) this.health = Math.min(100, this.health + dt * this.diff.regen)

    // flashlight battery
    if (this.flashlightOn) {
      this.battery = Math.max(0, this.battery - (dt / 75) * this.diff.batteryDrain * (this.batteryBonus ? 0.5 : 1))
      if (this.battery <= 0) {
        this.flashlightOn = false
        this.audio.flickerPop()
        this.callbacks.onEvent?.("battery dead")
      }
    } else {
      this.battery = Math.min(1, this.battery + (dt / 28) * this.diff.batteryRecharge)
    }
    // dying batteries stutter
    const lowFlicker = this.battery < 0.15 && Math.sin(this.playTime * 30) > 0.6 ? 0.2 : 1
    this.flashlight.intensity = this.flashlightOn ? 34 * lowFlicker : 0

    const targetEye = this.crouching ? 1.0 : 1.6
    this.eyeHeight += (targetEye - this.eyeHeight) * Math.min(1, dt * 8)
    if (moving) {
      this.bobPhase += dt * (sprintHeld ? 13 : 8)
      this.stepTimer -= dt
      if (this.stepTimer <= 0) {
        this.stepTimer = sprintHeld ? 0.32 : 0.52
        this.audio.footstep(this.crouching ? 0.4 : 1)
        if (this.followTimer > 0) setTimeout(() => this.audio.followStep(), 220 + this.rng() * 90)
      }
    } else {
      this.bobPhase += dt * 1.5
    }
    // ...and when you stop, it takes one more step before it stops too
    if (this.wasMoving && !moving && this.followTimer > 0) setTimeout(() => this.audio.followStep(), 520)
    this.wasMoving = moving
    this.followTimer = this.boss ? 0 : Math.max(0, this.followTimer - dt)
    const bobY = moving ? Math.sin(this.bobPhase * 2) * 0.045 : Math.sin(this.bobPhase) * 0.012
    const bobX = moving ? Math.cos(this.bobPhase) * 0.03 : 0

    this.shake = Math.max(0, this.shake - dt * 2.5)
    this.kick = Math.max(0, this.kick - dt * 0.6)
    const sh = this.shake * this.shake * 0.03

    this.camera.position.set(this.pos.x, this.eyeHeight + bobY, this.pos.z)
    this.camera.rotation.order = "YXZ"
    this.camera.rotation.y = this.yaw + (this.rng() - 0.5) * sh
    this.camera.rotation.x = this.pitch + this.kick + (this.rng() - 0.5) * sh
    this.camera.rotation.z = bobX * 0.3 + this.chaseIntensity * Math.sin(this.bobPhase * 3) * 0.02
    this.camera.position.x += Math.cos(this.yaw) * bobX
    this.camera.position.z -= Math.sin(this.yaw) * bobX
  }

  private flickerOf(f: Fixture, t: number) {
    if (f.flicker <= FLICKER_T) return 1
    return Math.sin(t * (12 + f.flicker * 20)) + Math.sin(t * 3.1 + f.flicker * 50) > -0.3 ? 1 : 0.08
  }

  private updateLights(dt: number, t: number) {
    // darkness = the Grin's, or the blacked-out fuse-box zone; a restored zone is a refuge from both
    const z = this.puzzle
    const dz = z ? Math.hypot(this.pos.x - z.box.x, this.pos.z - z.box.z) : Infinity
    if (z && !z.restored) {
      const zoneDark = THREE.MathUtils.clamp((ZONE_RADIUS + 4 - dz) / 8, 0, 1) * 0.92
      this.darkness = Math.max(this.bossDarkness, zoneDark)
    } else if (z && dz < ZONE_RADIUS && this.refugeDown <= 0) {
      this.darkness = this.bossDarkness * 0.15
    } else {
      this.darkness = this.bossDarkness
    }

    // global dim from the Grin + random "the lights" events
    this.globalFlicker = Math.max(0, this.globalFlicker - dt)
    const gf = this.globalFlicker > 0 && Math.sin(t * 40) > 0 ? 0.25 : 1
    const lightScale = (1 - this.darkness * 0.95) * gf

    this.ambient.intensity = this.levelDef.hemi.intensity * (1 - this.darkness * 0.93) * (0.6 + 0.4 * gf)
    this.panelMat.color.setScalar(PANEL_HDR * lightScale + 0.02)

    // fog follows the room theme and sinks to black in darkness
    const cell = getCell(worldToCell(this.pos.x, this.pos.z).cx, worldToCell(this.pos.x, this.pos.z).cy)
    this.fogTarget.setHex(this.themeColors(cell.special ? cell.theme : "office").fog)
    this.fogColor.lerp(this.fogTarget, Math.min(1, dt * 1.5))
    const fog = this.scene.fog as THREE.FogExp2
    fog.color.copy(this.fogColor).multiplyScalar(1 - this.darkness * 0.97)
    this.renderer.setClearColor(fog.color)

    const cam = this.camera.position
    const used: { f: Fixture; d: number }[] = []
    for (const f of this.activeFixtures) {
      const d = f.pos.distanceToSquared(cam)
      if (d < 20 * 20) used.push({ f, d })
    }
    used.sort((a, b) => a.d - b.d)
    for (let i = 0; i < this.dynLights.length; i++) {
      const light = this.dynLights[i]
      if (i < this.activeLightCount && i < used.length) {
        const f = used[i].f
        light.position.copy(f.pos)
        const blink = this.flickerOf(f, t)
        if (blink < 0.5 && i < 3 && this.rng() < dt * 1.5) this.audio.flickerPop()
        light.intensity = this.levelDef.fixture.intensity * blink * lightScale * this.qualityLightScale
      } else {
        light.intensity = 0
      }
    }
    // flicker the visible tubes too, not just the light they cast
    for (const chunk of this.chunks.values()) {
      for (const p of chunk.flickerPanels) {
        const b = this.flickerOf(p.fixture, t)
        this.tmpColor.copy(p.base).multiplyScalar(b)
        p.mesh.setColorAt(p.index, this.tmpColor)
        p.mesh.instanceColor!.needsUpdate = true
      }
    }
  }
  private tmpColor = new THREE.Color()

  // ---------- save / load ----------
  snapshot(): SaveData {
    return {
      version: SAVE_VERSION,
      savedAt: Date.now(),
      seed: this.seed,
      player: { x: this.pos.x, z: this.pos.z, yaw: this.yaw, pitch: this.pitch },
      health: this.health,
      battery: this.battery,
      tapes: this.tapes,
      phase: this.phase,
      tape: this.tape ? { x: this.tapePos.x, z: this.tapePos.z } : null,
      exit: this.exitMesh ? { x: this.exitPos.x, z: this.exitPos.z } : null,
      pickups: [...this.collected],
      difficulty: this.difficulty,
      puzzle: this.puzzle ? structuredClone(this.puzzle) : null,
      level: this.level,
      tv: this.tv ? structuredClone(this.tv) : null,
      story: structuredClone(this.story),
      holding: this.holding ? structuredClone(this.holding) : null,
      time: this.playTime,
      distance: this.totalDistance,
    }
  }

  private restore(d: SaveData) {
    this.pos.set(d.player.x, 1.6, d.player.z)
    this.feet.set(d.player.x, 0, d.player.z)
    this.yaw = d.player.yaw
    this.pitch = d.player.pitch
    // never drop the player back into a fight nearly dead
    this.health = d.phase === "explore" ? d.health : Math.max(d.health, 60)
    this.battery = d.battery
    this.tapes = d.tapes
    this.playTime = d.time
    this.totalDistance = d.distance
    this.collected = new Set(d.pickups)
    this.puzzle = d.puzzle ? structuredClone(d.puzzle) : null
    this.tv = d.tv ? structuredClone(d.tv) : null
    if (d.story) this.story = structuredClone(d.story)
    this.holding = d.holding ? structuredClone(d.holding) : null
    if (d.exit) this.spawnExit(d.exit)
    if (this.level === 1) {
      this.phase = d.phase === "final" ? "final" : "explore"
      if (d.tape && this.phase === "explore") this.spawnTape(d.tape)
      if (this.phase === "final" && !this.exitMesh) this.spawnExit()
      if (this.tapes >= 1) {
        this.queueBoss(this.bossForTapes(this.tapes))
        this.bossDelay = 3.5
      }
      return
    }
    if (d.phase === "explore") {
      if (d.tape) this.spawnTape(d.tape)
    } else {
      // boss state isn't serialized — the encounter restarts from its intro
      if (d.phase === "final" && !this.exitMesh) this.spawnExit()
      this.queueBoss(this.bossForTapes(this.tapes))
      this.bossDelay = 3.5
    }
  }

  private emitSave() {
    if (this.dead || this.exitFound) return
    this.autosaveTimer = AUTOSAVE_INTERVAL
    this.callbacks.onSave?.(this.snapshot())
  }

  /** for pause / tab hide / unload */
  saveNow() {
    this.emitSave()
  }

  private pushHud(dt: number) {
    this.hudTimer -= dt
    if (this.hudTimer > 0) return
    this.hudTimer = 0.1
    let signal: HudState["signal"] = null
    // what the signal finder points at: tape → (final) fuses → fuse box → exit
    let target: { x: number; z: number } | null = this.tape ? this.tapePos : null
    const pz = this.puzzle
    if (!target && this.phase === "final") {
      if (pz && !pz.restored) {
        if (this.fusesHave() < FUSES_NEEDED) {
          let best = Infinity
          for (const f of pz.fuses) {
            const d = f.taken ? Infinity : Math.hypot(f.x - this.pos.x, f.z - this.pos.z)
            if (d < best) {
              best = d
              target = f
            }
          }
        } else target = pz.box
      } else if (this.exitMesh) target = this.exitPos
    }
    if (target) {
      const dx = target.x - this.pos.x
      const dz = target.z - this.pos.z
      const d = Math.hypot(dx, dz)
      // camera forward is (-sin yaw, -cos yaw); right is (cos yaw, -sin yaw)
      const fwd = -Math.sin(this.yaw) * dx + -Math.cos(this.yaw) * dz
      const right = Math.cos(this.yaw) * dx - Math.sin(this.yaw) * dz
      signal = { strength: THREE.MathUtils.clamp(1 - d / 50, 0.05, 1), angle: Math.atan2(right, fwd), distance: d }
    }
    this.callbacks.onHud?.({
      health: this.health,
      stamina: this.stamina,
      battery: this.battery,
      flashlight: this.flashlightOn,
      tapes: this.tapes,
      tapesTotal: TAPES_TOTAL,
      signal,
      boss: this.boss ? this.boss.hud() : null,
      objective: this.objectiveText(),
      hint: this.boss instanceof Grin && this.safeZoneAt(this.pos) ? "it's waiting outside the light" : this.hint,
      code: this.level === 0 ? knownDigits(this.code, this.tapes, !!pz?.restored) : [],
      levelName: this.levelDef.name,
      clock: this.clockText(),
      secondary: this.secondaryTarget(),
      notebook: this.notebook(),
      video:
        this.vcr && this.vcr.playing >= 0 && Math.hypot(this.pos.x - this.vcr.x, this.pos.z - this.vcr.z) < 9
          ? { tape: this.vcr.playing }
          : null,
      collectible: this.levelDef.collectible.plural,
      fuses: pz ? { have: this.fusesHave(), total: FUSES_NEEDED, restored: pz.restored } : null,
      prompt: this.prompt,
      keypad: this.keypad.open ? { entry: this.keypad.entry, status: this.keypad.status } : null,
    })
  }

  /** Camcorder timestamp: starts at 3:14 AM and runs with the tape — mostly. */
  private clockText() {
    const day = 24 * 3600
    const secs = ((((3 * 3600 + 14 * 60 + this.playTime + this.clockOffset) % day) + day) % day) | 0
    const h = Math.floor(secs / 3600)
    const m = Math.floor((secs % 3600) / 60)
    const sec = secs % 60
    const h12 = h % 12 === 0 ? 12 : h % 12
    const pad = (n: number) => String(n).padStart(2, "0")
    return `DEC.17 1996  ${h12}:${pad(m)}:${pad(sec)} ${h < 12 ? "AM" : "PM"}`
  }

  private objectiveText() {
    if (this.level === 1 && this.phase === "final") {
      const e = this.elevator
      if (!e || e.state === "idle") return "call the elevator"
      if (e.state === "called") return `hold on · ${Math.ceil(e.timer)}s`
      return "get in"
    }
    if (this.phase !== "final" || this.pendingBoss) return this.objective
    const p = this.puzzle
    if (p && !p.restored) return this.fusesHave() < FUSES_NEEDED ? "find the fuses" : "restore the power"
    if (!this.exitUnlocked()) return "unlock the exit"
    return "get out"
  }

  private loop = () => {
    if (!this.running) return
    this.rafId = requestAnimationFrame(this.loop)
    if (this.paused) return
    const dt = Math.min(0.05, this.clock.getDelta())
    const t = this.clock.elapsedTime

    if (!this.dead) {
      this.playTime += dt
      this.updatePlayer(dt)
      this.updateChunks()
      this.updateViewInfo()
      this.updateEntity(dt)
      this.updateObjective(dt, t)
      this.updatePickups(t)
      this.updatePuzzle(dt, t)
      this.updateTv(dt)
      this.updateVcr(dt, t)
      this.updateCells(dt)
      this.updateEvents(dt)
      this.autosaveTimer -= dt
      if (this.autosaveTimer <= 0) this.emitSave()
    }
    this.updateLights(dt, t)
    this.updateMurmur(dt)
    this.pushHud(dt)

    this.dust.position.set(
      Math.floor(this.camera.position.x / 40) * 40,
      0,
      Math.floor(this.camera.position.z / 40) * 40,
    )
    const dpos = this.dust.geometry.attributes.position as THREE.BufferAttribute
    for (let i = 0; i < dpos.count; i++) dpos.setY(i, (dpos.getY(i) + dt * 0.05) % WALL_HEIGHT)
    dpos.needsUpdate = true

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

    // low health desaturates and warps the picture
    const hurt = 1 - this.health / 100
    this.distortionTarget = Math.max(
      this.chaseIntensity * 0.5,
      hurt * 0.4,
      this.distortionTarget * Math.pow(0.4, dt),
    )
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
    if (p) {
      this.audio.suspend()
      if (this.running) this.emitSave()
    } else {
      this.audio.resume()
      // don't let the pause time leak into the next frame
      this.clock.getDelta()
    }
  }

  toggleFlashlight() {
    if (!this.flashlightOn && this.battery < 0.05) {
      this.audio.flickerPop()
      return
    }
    this.flashlightOn = !this.flashlightOn
    this.audio.flickerPop()
  }

  onKeyDown = (e: KeyboardEvent) => {
    const k = e.key.toLowerCase()
    if (this.keypad.open && !e.repeat) {
      if (/^[0-9]$/.test(k)) return this.keypadPress(Number(k))
      if (k === "backspace") return this.keypadBackspace()
      if (k === "e" || k === "q") return this.closeKeypad()
    }
    if (k === "e" && !e.repeat) this.interact()
    if (k === "f" && !e.repeat) this.toggleFlashlight()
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
  private activeLightCount = 8

  applyQuality() {
    const q = this.settings.quality
    const dpr = Math.min(window.devicePixelRatio, 2)
    if (q === "low") {
      this.renderer.setPixelRatio(dpr * 0.6)
      this.chunkRadius = 2
      this.scene.fog = new THREE.FogExp2(this.fogColor.getHex(), 0.06 * this.levelDef.fog)
      this.qualityLightScale = 1.2
      this.activeLightCount = 4
      this.dust.visible = false
      this.bloom.enabled = false
    } else if (q === "medium") {
      this.renderer.setPixelRatio(dpr * 0.85)
      this.chunkRadius = 3
      this.scene.fog = new THREE.FogExp2(this.fogColor.getHex(), 0.045 * this.levelDef.fog)
      this.qualityLightScale = 1
      this.activeLightCount = 6
      this.dust.visible = true
      this.bloom.enabled = true
    } else {
      this.renderer.setPixelRatio(dpr)
      this.chunkRadius = 4
      this.scene.fog = new THREE.FogExp2(this.fogColor.getHex(), 0.036 * this.levelDef.fog)
      this.qualityLightScale = 1
      this.activeLightCount = 8
      this.dust.visible = true
      this.bloom.enabled = true
    }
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
    this.bloom.resolution.set(w / 2, h / 2)
    this.vhsPass.uniforms.resolution.value = [w, h]
  }

  dispose() {
    this.running = false
    cancelAnimationFrame(this.rafId)
    window.removeEventListener("resize", this.handleResize)
    this.boss?.dispose()
    this.boss = null
    this.removeTape()
    this.tv = null
    this.buildTvMeshes()
    for (const chunk of this.chunks.values()) this.disposeChunk(chunk)
    this.chunks.clear()
    this.textures.forEach((t) => t.dispose())
    this.props.dispose()
    this.wallGeo.dispose()
    this.panelGeo.dispose()
    this.composer.dispose()
    this.renderer.dispose()
    this.audio.dispose()
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement)
    }
  }
}
