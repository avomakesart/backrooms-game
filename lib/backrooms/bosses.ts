import * as THREE from "three"
import type { AudioEngine } from "./audio"
import { worldToCell, cellToWorld, isWall } from "./maze"
import { Navigator, lineOfSight, moveWithWalls, pickReachableCell } from "./nav"
import type { DifficultyParams } from "./difficulty"
import type { VoiceLine } from "./voices"

// ---------------------------------------------------------------------------
// Boss encounters. Each tape the player recovers wakes something up.
//
//   1. THE HOWLER        — hunts by sound. Survive until it loses interest.
//   2. THE GRIN          — lives in the dark it brings. Burn it with the flashlight.
//   3. THE STRETCHED MAN — only moves when unobserved. Reach the exit.
// ---------------------------------------------------------------------------

export interface BossContext {
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  /** player feet position (y = 0) */
  player: THREE.Vector3
  audio: AudioEngine
  rng: () => number
  /** 0..1 — how much noise the player is making right now */
  noise(): number
  /** true if the point is on screen and not hidden behind a wall */
  isObserved(p: THREE.Vector3): boolean
  /** true if the point is inside the lit flashlight cone */
  inFlashlight(p: THREE.Vector3): boolean
  damagePlayer(amount: number, from: THREE.Vector3): void
  fx(o: { glitch?: number; distort?: number; shake?: number }): void
  setDarkness(v: number): void
  setStatic(v: number): void
  event(label: string): void
  diff: DifficultyParams
  /** player velocity on the XZ plane, m/s */
  velocity: THREE.Vector3
  /** camera forward flattened to XZ, unit length */
  facing: THREE.Vector3
  /** exit door position once it exists */
  exit(): THREE.Vector3 | null
  /** play a voice line from a world position */
  voice(lines: VoiceLine[], from: THREE.Vector3): void
  /** centre of the lit refuge if `p` is inside it (restored fuse-box zone) */
  safeZone(p: THREE.Vector3): THREE.Vector3 | null
}

export type BossBarTone = "time" | "hp" | "exit"

export interface BossHud {
  name: string
  label: string
  value: number // 0..1
  tone: BossBarTone
}

export abstract class Boss {
  readonly group = new THREE.Group()
  finished = false
  abstract readonly name: string
  abstract readonly subtitle: string
  abstract readonly hint: string

  protected pos = new THREE.Vector3()
  protected nav = new Navigator(18)
  protected tmp = new THREE.Vector3()
  protected dir = new THREE.Vector3()

  constructor(protected ctx: BossContext) {
    ctx.scene.add(this.group)
  }

  abstract update(dt: number, t: number): void
  abstract hud(): BossHud

  /** where the player will be in `secs` seconds if they keep moving (clamped to open space) */
  protected predictPlayer(secs: number, out = new THREE.Vector3()) {
    const { player, velocity } = this.ctx
    out.set(player.x + velocity.x * secs, 0, player.z + velocity.z * secs)
    const c = worldToCell(out.x, out.z)
    if (isWall(c.cx, c.cy)) out.copy(player)
    return out
  }

  protected distToPlayer() {
    return Math.hypot(this.ctx.player.x - this.pos.x, this.ctx.player.z - this.pos.z)
  }

  protected faceTowards(x: number, z: number, lerp = 1) {
    const target = Math.atan2(x - this.pos.x, z - this.pos.z)
    let d = target - this.group.rotation.y
    d = Math.atan2(Math.sin(d), Math.cos(d))
    this.group.rotation.y += d * Math.min(1, lerp)
  }

  /** Place the boss on a reachable cell `min..max` steps from the player, preferably off-screen. */
  protected placeNearPlayer(minSteps: number, maxSteps: number): boolean {
    const origin = worldToCell(this.ctx.player.x, this.ctx.player.z)
    let fallback: THREE.Vector3 | null = null
    for (let i = 0; i < 12; i++) {
      const c = pickReachableCell(origin, minSteps, maxSteps, this.ctx.rng)
      if (!c) continue
      const { x, z } = cellToWorld(c.cx, c.cy)
      const p = new THREE.Vector3(x, 1.4, z)
      if (!fallback) fallback = p
      if (!this.ctx.isObserved(p)) {
        this.pos.set(x, 0, z)
        this.group.position.copy(this.pos)
        return true
      }
    }
    if (fallback) {
      this.pos.set(fallback.x, 0, fallback.z)
      this.group.position.copy(this.pos)
      return true
    }
    return false
  }

  /** Place the boss somewhere the player is looking right now, for a reveal. */
  protected placeInView(minSteps: number, maxSteps: number): boolean {
    const origin = worldToCell(this.ctx.player.x, this.ctx.player.z)
    for (let i = 0; i < 16; i++) {
      const c = pickReachableCell(origin, minSteps, maxSteps, this.ctx.rng)
      if (!c) return false
      const { x, z } = cellToWorld(c.cx, c.cy)
      if (this.ctx.isObserved(new THREE.Vector3(x, 1.6, z))) {
        this.pos.set(x, 0, z)
        this.group.position.copy(this.pos)
        return true
      }
    }
    return false
  }

  dispose() {
    this.ctx.scene.remove(this.group)
    this.group.traverse((o) => {
      const m = o as THREE.Mesh
      m.geometry?.dispose()
      const mat = m.material as THREE.Material | THREE.Material[] | undefined
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose())
      else if (mat) {
        const map = (mat as THREE.MeshBasicMaterial).map
        map?.dispose()
        mat.dispose()
      }
    })
  }
}

// small helper: a limb segment whose pivot sits at its top end
function limb(length: number, radiusTop: number, radiusBottom: number, mat: THREE.Material) {
  const geo = new THREE.CylinderGeometry(radiusTop, radiusBottom, length, 6)
  geo.translate(0, -length / 2, 0)
  return new THREE.Mesh(geo, mat)
}

// ===========================================================================
// 1. THE HOWLER
// ===========================================================================

type HowlerState = "stalk" | "sniff" | "chase" | "windup" | "lunge" | "recover" | "retreat" | "leave"

export class Howler extends Boss {
  readonly name = "THE HOWLER"
  readonly subtitle = "it hunts by sound"
  readonly hint = "walk or crouch to stay quiet · break line of sight"

  private readonly duration = 50
  private elapsed = 0
  private state: HowlerState = "stalk"
  private stateTimer = 0
  private lastHeard = new THREE.Vector3()
  private howlTimer = 3
  private gait = 0
  private lungeDir = new THREE.Vector3()
  private legs: { hip: THREE.Object3D; knee: THREE.Object3D; phase: number }[] = []
  private predicted = new THREE.Vector3()
  /** nightmare: alternates between tracking you and cutting you off */
  private ambush = false
  private jaw!: THREE.Mesh
  private mouthGlow!: THREE.MeshBasicMaterial
  private body!: THREE.Group

  constructor(ctx: BossContext) {
    super(ctx)
    this.build()
    this.placeNearPlayer(6, 9)
    this.lastHeard.copy(ctx.player)
    ctx.audio.howl(1)
  }

  private build() {
    const skin = new THREE.MeshStandardMaterial({ color: 0x15120e, roughness: 0.5, metalness: 0.1 })
    const bone = new THREE.MeshStandardMaterial({ color: 0x2a241c, roughness: 0.8 })
    this.body = new THREE.Group()
    this.body.scale.setScalar(1.15)
    this.group.add(this.body)

    // torso: long, emaciated, arched
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.26, 1.2, 4, 10), skin)
    torso.rotation.x = Math.PI / 2
    torso.position.set(0, 1.05, 0)
    torso.scale.set(0.85, 1, 1.15)
    this.body.add(torso)
    // spine ridge
    for (let i = 0; i < 9; i++) {
      const v = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.14, 4), bone)
      v.position.set(0, 1.32 + Math.sin((i / 8) * Math.PI) * 0.05, -0.65 + i * 0.16)
      this.body.add(v)
    }
    // ribs
    for (let i = 0; i < 5; i++) {
      const rib = new THREE.Mesh(new THREE.TorusGeometry(0.27, 0.02, 4, 10, Math.PI), bone)
      rib.position.set(0, 1.03, 0.05 + i * 0.12)
      rib.rotation.set(0, Math.PI / 2, Math.PI)
      rib.scale.set(1, 1.15, 1)
      this.body.add(rib)
    }

    // neck + head reaching forward, low
    const neck = limb(0.6, 0.12, 0.09, skin)
    neck.position.set(0, 1.15, 0.7)
    neck.rotation.x = -Math.PI / 2.6
    this.body.add(neck)
    const head = new THREE.Group()
    head.position.set(0, 0.95, 1.25)
    this.body.add(head)
    const skull = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.62, 7), skin)
    skull.rotation.x = Math.PI / 2
    skull.position.z = 0.18
    head.add(skull)
    this.mouthGlow = new THREE.MeshBasicMaterial({ color: 0x400000, toneMapped: false })
    const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.03, 0.45), this.mouthGlow)
    mouth.position.set(0, -0.06, 0.2)
    head.add(mouth)
    this.jaw = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.5, 6), skin)
    this.jaw.geometry.translate(0, 0.25, 0)
    this.jaw.rotation.x = Math.PI / 2
    this.jaw.position.set(0, -0.08, -0.02)
    head.add(this.jaw)
    // a cluster of pale eyes
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0xf4ecd0, toneMapped: false })
    for (const [x, y, z] of [
      [-0.07, 0.05, 0.05],
      [0.07, 0.05, 0.05],
      [-0.05, 0.08, -0.06],
      [0.05, 0.08, -0.06],
    ]) {
      const e = new THREE.Mesh(new THREE.SphereGeometry(0.022, 6, 6), eyeMat)
      e.position.set(x, y, z)
      head.add(e)
    }

    // four spindly legs
    const hips: [number, number, number][] = [
      [-0.2, 1.0, 0.55],
      [0.2, 1.0, 0.55],
      [-0.2, 1.0, -0.6],
      [0.2, 1.0, -0.6],
    ]
    hips.forEach(([x, y, z], i) => {
      const hip = new THREE.Group()
      hip.position.set(x, y, z)
      this.body.add(hip)
      const upper = limb(0.62, 0.07, 0.04, skin)
      hip.add(upper)
      const knee = new THREE.Group()
      knee.position.y = -0.62
      hip.add(knee)
      const lower = limb(0.66, 0.04, 0.02, skin)
      knee.add(lower)
      const claw = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.16, 4), bone)
      claw.position.set(0, -0.68, 0.05)
      claw.rotation.x = Math.PI / 2.2
      knee.add(claw)
      this.legs.push({ hip, knee, phase: [0, Math.PI, Math.PI * 0.5, Math.PI * 1.5][i] })
    })
  }

  private setState(s: HowlerState) {
    this.state = s
    this.stateTimer = 0
  }

  update(dt: number) {
    const ctx = this.ctx
    this.elapsed += dt
    this.stateTimer += dt
    const dist = this.distToPlayer()
    const eye = this.tmp.set(this.pos.x, 1.0, this.pos.z)
    const sees = dist < 16 && lineOfSight(eye, ctx.player)
    const hearRange = (5 + ctx.noise() * 26) * ctx.diff.hearing
    const smart = ctx.diff.smart
    const spd = ctx.diff.monsterSpeed

    if (this.elapsed >= this.duration && this.state !== "leave") {
      this.setState("leave")
      ctx.audio.howl(0.8)
      ctx.event("it lost interest")
    }

    let speed = 0
    let target: THREE.Vector3 | null = null

    switch (this.state) {
      case "stalk": {
        if (sees || dist < hearRange) {
          this.lastHeard.copy(ctx.player)
          if (sees && dist < 14) {
            this.setState("chase")
            ctx.audio.growl()
            break
          }
        }
        target = this.lastHeard
        speed = 3.4 * spd
        if (Math.hypot(this.lastHeard.x - this.pos.x, this.lastHeard.z - this.pos.z) < 1.5) this.setState("sniff")
        this.howlTimer -= dt
        if (this.howlTimer <= 0) {
          this.howlTimer = 9 + ctx.rng() * 6
          ctx.audio.howl(THREE.MathUtils.clamp(1.4 - dist / 40, 0.25, 1))
        }
        break
      }
      case "sniff": {
        if (sees || dist < hearRange) {
          this.lastHeard.copy(ctx.player)
          this.setState(sees ? "chase" : "stalk")
          break
        }
        if (this.stateTimer > 1.8 * ctx.diff.reaction) {
          if (smart) {
            // it reasons about where you're going: alternate between your trail and a cut-off point ahead of you
            this.ambush = !this.ambush
            if (this.ambush) {
              const ahead = this.tmp.copy(ctx.facing).multiplyScalar(9).add(ctx.player)
              const c = worldToCell(ahead.x, ahead.z)
              this.lastHeard.copy(isWall(c.cx, c.cy) ? ctx.player : ahead)
            } else {
              this.predictPlayer(2.5, this.lastHeard)
            }
          } else {
            // it always drifts toward the player's general area
            const a = ctx.rng() * Math.PI * 2
            const r = 4 + ctx.rng() * 8
            this.lastHeard.set(ctx.player.x + Math.cos(a) * r, 0, ctx.player.z + Math.sin(a) * r)
          }
          this.setState("stalk")
        }
        break
      }
      case "chase": {
        // smart: run at where you'll be, not where you are
        target = smart ? this.predictPlayer(Math.min(0.8, dist / 6), this.predicted) : ctx.player
        speed = 5.1 * spd
        this.lastHeard.copy(ctx.player)
        ctx.fx({ distort: 0.5 })
        if (sees && dist < 3.6) {
          this.setState("windup")
          ctx.audio.growl()
        } else if (!sees && dist > hearRange) {
          // lost sight and can't hear you
          if (this.stateTimer > 2.5) {
            // smart: search where your momentum was carrying you
            if (smart) this.predictPlayer(3, this.lastHeard)
            this.setState("stalk")
          }
        } else {
          this.stateTimer = Math.min(this.stateTimer, 1)
        }
        break
      }
      case "windup": {
        this.faceTowards(ctx.player.x, ctx.player.z, dt * 10)
        if (this.stateTimer > 0.28 * ctx.diff.reaction) {
          const aim = smart ? this.predictPlayer(0.3, this.predicted) : ctx.player
          this.lungeDir.set(aim.x - this.pos.x, 0, aim.z - this.pos.z).normalize()
          this.setState("lunge")
        }
        break
      }
      case "lunge": {
        moveWithWalls(this.pos, this.lungeDir, dt * 10.5 * spd, 0.45)
        if (dist < 1.25) {
          ctx.damagePlayer(34, this.pos)
          ctx.audio.growl()
          this.setState("retreat")
        } else if (this.stateTimer > 0.34) {
          this.setState("recover")
        }
        break
      }
      case "recover": {
        if (this.stateTimer > 1.1 * ctx.diff.reaction) this.setState(sees ? "chase" : "stalk")
        break
      }
      case "retreat": {
        this.dir.set(this.pos.x - ctx.player.x, 0, this.pos.z - ctx.player.z).normalize()
        moveWithWalls(this.pos, this.dir, dt * 5, 0.45)
        speed = 5
        if (this.stateTimer > (smart ? 1.4 : 2.6)) this.setState("stalk")
        break
      }
      case "leave": {
        this.dir.set(this.pos.x - ctx.player.x, 0, this.pos.z - ctx.player.z).normalize()
        moveWithWalls(this.pos, this.dir, dt * 6, 0.45)
        speed = 6
        if (this.stateTimer > 3 || (this.stateTimer > 1 && !ctx.isObserved(eye))) this.finished = true
        break
      }
    }

    if (target && speed > 0) {
      const d = this.nav.direction(this.pos, target, dt, this.dir)
      if (d) {
        moveWithWalls(this.pos, d, dt * speed, 0.45)
        this.faceTowards(this.pos.x + d.x, this.pos.z + d.z, dt * 8)
      }
    } else if (this.state !== "leave" && this.state !== "retreat") {
      this.faceTowards(ctx.player.x, ctx.player.z, dt * 4)
    }

    // ---- animation ----
    this.group.position.lerp(this.pos, Math.min(1, dt * 14))
    const moving = speed > 0 || this.state === "lunge"
    const gaitSpeed = this.state === "lunge" ? 28 : speed * 2.6
    this.gait += dt * (moving ? gaitSpeed : 1.2)
    for (const leg of this.legs) {
      const s = Math.sin(this.gait + leg.phase)
      leg.hip.rotation.x = moving ? s * 0.55 - 0.15 : -0.15 + Math.sin(this.gait * 0.5 + leg.phase) * 0.03
      leg.knee.rotation.x = moving ? 0.6 + Math.max(0, -s) * 0.7 : 0.55
    }
    const crouch = this.state === "windup" ? -0.25 : this.state === "sniff" ? -0.12 : 0
    this.body.position.y = crouch + (moving ? Math.abs(Math.sin(this.gait)) * 0.05 : Math.sin(this.gait) * 0.01)
    this.body.rotation.x = this.state === "sniff" ? 0.18 : this.state === "lunge" ? -0.12 : 0
    const open = this.state === "windup" || this.state === "lunge" || this.state === "chase"
    this.jaw.rotation.x = Math.PI / 2 + (open ? 0.5 + Math.sin(this.gait * 3) * 0.1 : 0.05)
    this.mouthGlow.color.setHex(open ? 0xff2a10 : 0x400000)

    ctx.setStatic(0)
  }

  hud(): BossHud {
    return {
      name: this.name,
      label: "survive",
      value: Math.max(0, 1 - this.elapsed / this.duration),
      tone: "time",
    }
  }
}

// ===========================================================================
// 2. THE GRIN
// ===========================================================================

function makeGrinTexture() {
  const w = 512
  const h = 320
  const c = document.createElement("canvas")
  c.width = w
  c.height = h
  const ctx = c.getContext("2d")!
  ctx.clearRect(0, 0, w, h)
  ctx.shadowColor = "rgba(255,255,240,0.9)"
  ctx.shadowBlur = 18
  ctx.fillStyle = "#fffdf2"
  // eyes: two hollow, slightly uneven slits
  for (const [x, rx, ry, tilt] of [
    [170, 34, 22, 0.18],
    [342, 30, 25, -0.12],
  ]) {
    ctx.beginPath()
    ctx.ellipse(x, 88, rx, ry, tilt, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.shadowBlur = 0
  ctx.fillStyle = "#000"
  ctx.beginPath()
  ctx.arc(176, 90, 7, 0, Math.PI * 2)
  ctx.arc(336, 92, 6, 0, Math.PI * 2)
  ctx.fill()

  // the grin: a huge crescent
  ctx.shadowColor = "rgba(255,255,240,0.9)"
  ctx.shadowBlur = 20
  ctx.fillStyle = "#fffdf2"
  ctx.beginPath()
  ctx.moveTo(40, 170)
  ctx.quadraticCurveTo(256, 360, 472, 170)
  ctx.quadraticCurveTo(256, 250, 40, 170)
  ctx.fill()
  ctx.shadowBlur = 0
  // teeth separators
  ctx.strokeStyle = "rgba(0,0,0,0.85)"
  ctx.lineWidth = 3
  for (let i = 1; i < 22; i++) {
    const t = i / 22
    const x = 40 + t * 432
    // follow both curves roughly
    const yTop = 170 + Math.sin(t * Math.PI) * 42
    const yBot = 170 + Math.sin(t * Math.PI) * 92
    ctx.beginPath()
    ctx.moveTo(x, yTop)
    ctx.lineTo(x + (t - 0.5) * 6, yBot)
    ctx.stroke()
  }
  // gum line
  ctx.beginPath()
  ctx.moveTo(60, 182)
  ctx.quadraticCurveTo(256, 300, 452, 182)
  ctx.stroke()

  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function makeSmokeTexture() {
  const s = 256
  const c = document.createElement("canvas")
  c.width = c.height = s
  const ctx = c.getContext("2d")!
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2)
  g.addColorStop(0, "rgba(0,0,0,0.95)")
  g.addColorStop(0.5, "rgba(0,0,0,0.75)")
  g.addColorStop(1, "rgba(0,0,0,0)")
  ctx.fillStyle = g
  ctx.fillRect(0, 0, s, s)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

export class Grin extends Boss {
  readonly name = "THE GRIN"
  readonly subtitle = "it brought the dark with it"
  readonly hint = "F flashlight · keep the beam on it"

  private hp = 1
  private face: THREE.Sprite
  private smoke: THREE.Sprite[] = []
  private burnTime = 0
  private flinch = 0
  private giggleTimer = 2
  private dying = 0
  private darkness = 0
  private y = 1.7
  private dodgeSide = 1
  private catchUpTimer = 6

  constructor(ctx: BossContext) {
    super(ctx)
    const faceMat = new THREE.SpriteMaterial({
      map: makeGrinTexture(),
      transparent: true,
      depthWrite: false,
      // the grin shows through walls (the smoke doesn't) — you always know where it's coming from
      depthTest: false,
      toneMapped: false,
      color: new THREE.Color(1.6, 1.6, 1.5),
    })
    this.face = new THREE.Sprite(faceMat)
    this.face.scale.set(1.25, 0.78, 1)
    const smokeTex = makeSmokeTexture()
    for (let i = 0; i < 4; i++) {
      const sm = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: smokeTex, transparent: true, depthWrite: false, opacity: 0.9 }),
      )
      sm.scale.setScalar(2.2 + i * 0.4)
      sm.renderOrder = -1
      this.smoke.push(sm)
      this.group.add(sm)
    }
    this.face.renderOrder = 10
    this.group.add(this.face)
    // it materialises where you're looking
    if (!this.placeInView(2, 4)) this.placeNearPlayer(3, 5)
    ctx.audio.giggle()
    ctx.fx({ glitch: 0.8 })
  }

  update(dt: number, t: number) {
    const ctx = this.ctx
    // the lights die while it's here
    const targetDark = this.dying > 0 ? 0 : 0.9
    this.darkness += (targetDark - this.darkness) * Math.min(1, dt * (this.dying > 0 ? 1.5 : 0.8))
    ctx.setDarkness(this.darkness)

    if (this.dying > 0) {
      this.dying += dt
      const k = Math.min(1, this.dying / 1.4)
      this.face.scale.set(1.25 * (1 + k * 2), 0.78 * (1 - k), 1)
      ;(this.face.material as THREE.SpriteMaterial).opacity = 1 - k
      this.smoke.forEach((s) => ((s.material as THREE.SpriteMaterial).opacity = 0.9 * (1 - k)))
      ctx.fx({ glitch: 0.6 * (1 - k), distort: 0.6 * (1 - k) })
      if (this.dying > 2.2) {
        ctx.setDarkness(0)
        this.finished = true
      }
      return
    }

    const dist = this.distToPlayer()
    const center = this.tmp.set(this.pos.x, this.y, this.pos.z)
    const lit = ctx.inFlashlight(center)

    if (lit) {
      this.burnTime += dt
      this.hp -= dt / 7
      this.flinch = Math.min(1, this.flinch + dt * 4)
      // pushed back by the light
      this.dir.set(this.pos.x - ctx.player.x, 0, this.pos.z - ctx.player.z).normalize()
      this.pos.addScaledVector(this.dir, dt * 1.4)
      if (ctx.diff.smart) {
        // it slides sideways out of the beam instead of just taking it
        this.pos.x += -this.dir.z * this.dodgeSide * dt * 2.3
        this.pos.z += this.dir.x * this.dodgeSide * dt * 2.3
        if (ctx.rng() < dt * 0.6) this.dodgeSide *= -1
      }
      ctx.fx({ glitch: 0.25, distort: 0.35 })
      if (this.burnTime > 0.15 && ctx.rng() < dt * 2.5) ctx.audio.shriek()
      if (this.burnTime > 2.2 * ctx.diff.reaction && this.hp > 0) {
        // it can't stand it — it blinks somewhere else in the dark
        this.blink()
      }
    } else {
      this.burnTime = Math.max(0, this.burnTime - dt * 2)
      this.flinch = Math.max(0, this.flinch - dt * 2)
      // drift through walls toward the player, faster as it gets hurt
      const speed = (2.2 + (1 - this.hp) * 1.2) * ctx.diff.monsterSpeed
      // you can't outrun it: fall too far behind and it's suddenly closer
      this.catchUpTimer -= dt
      if (dist > 20 && this.catchUpTimer <= 0) {
        this.catchUpTimer = 5
        this.placeNearPlayer(2, 3)
        ctx.audio.giggle()
      }
      // smart: it circles round to come at your back
      const tx = ctx.diff.smart && dist > 2.5 ? ctx.player.x - ctx.facing.x * 2.5 : ctx.player.x
      const tz = ctx.diff.smart && dist > 2.5 ? ctx.player.z - ctx.facing.z * 2.5 : ctx.player.z
      this.dir.set(tx - this.pos.x, 0, tz - this.pos.z)
      if (this.dir.lengthSq() > 1e-4) this.pos.addScaledVector(this.dir.normalize(), dt * speed)
    }

    // the restored zone is too bright for it — it hangs at the edge
    const refuge = ctx.safeZone(this.pos)
    if (refuge) {
      this.dir.set(this.pos.x - refuge.x, 0, this.pos.z - refuge.z)
      if (this.dir.lengthSq() < 1e-4) this.dir.set(1, 0, 0)
      this.pos.addScaledVector(this.dir.normalize(), dt * 3.5)
    }

    if (this.hp <= 0) {
      this.dying = 0.0001
      ctx.audio.shriek()
      ctx.audio.thump()
      ctx.event("it burned away")
      return
    }

    if (dist < 1.1 && !refuge) {
      ctx.damagePlayer(30, this.pos)
      ctx.audio.giggle()
      this.blink()
    }

    this.giggleTimer -= dt
    if (this.giggleTimer <= 0) {
      this.giggleTimer = 4 + ctx.rng() * 5
      ctx.audio.giggle()
    }

    // presentation
    this.y = 1.65 + Math.sin(t * 1.3) * 0.08
    this.group.position.set(this.pos.x, 0, this.pos.z)
    const jitter = this.flinch * 0.06
    this.face.position.set((ctx.rng() - 0.5) * jitter, this.y + (ctx.rng() - 0.5) * jitter, 0)
    const stretch = 1 + this.flinch * 0.25 + Math.sin(t * 7) * 0.02
    this.face.scale.set(1.25 * stretch, 0.78 / stretch, 1)
    ;(this.face.material as THREE.SpriteMaterial).opacity = 0.75 + Math.sin(t * 23) * 0.1 + this.flinch * 0.15
    this.smoke.forEach((s, i) => {
      s.position.set(Math.sin(t * 0.7 + i) * 0.15, this.y - 0.1 + Math.cos(t * 0.5 + i * 2) * 0.12, -0.05 * i)
      s.material.rotation = t * 0.1 * (i % 2 ? 1 : -1)
    })
    ctx.fx({ distort: THREE.MathUtils.clamp(1 - dist / 10, 0, 0.6) })
    ctx.setStatic(0)
  }

  private blink() {
    this.burnTime = 0
    this.flinch = 0
    this.ctx.fx({ glitch: 0.9 })
    this.placeNearPlayer(3, 5)
  }

  hud(): BossHud {
    return { name: this.name, label: "burn it with light", value: Math.max(0, this.hp), tone: "hp" }
  }

  dispose() {
    this.ctx.setDarkness(0)
    super.dispose()
  }
}

// ===========================================================================
// 3. THE STRETCHED MAN
// ===========================================================================

export class StretchedMan extends Boss {
  readonly name = "THE STRETCHED MAN"
  readonly subtitle = "it moves when you look away"
  readonly hint = "keep it in view · back toward the exit"

  private stare = 0
  private teleportTimer = 6
  private twitch = 0
  private head!: THREE.Group
  private armL!: THREE.Object3D
  private armR!: THREE.Object3D
  private lastObserved = false
  private voiceTimer = 5
  private blockTimer = 8
  /** set by the engine each frame: 0..1 progress toward the exit */
  exitProgress = 0

  constructor(ctx: BossContext) {
    super(ctx)
    this.build()
    this.placeNearPlayer(5, 7)
  }

  private build() {
    const skin = new THREE.MeshStandardMaterial({ color: 0x2e2a24, roughness: 0.9 })
    const dark = new THREE.MeshStandardMaterial({ color: 0x0a0908, roughness: 1 })
    // legs
    for (const x of [-0.11, 0.11]) {
      const leg = limb(1.55, 0.06, 0.035, skin)
      leg.position.set(x, 1.55, 0)
      leg.rotation.z = x * 0.15
      this.group.add(leg)
    }
    // torso — narrow and long, hunched under the ceiling
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.14, 0.85, 4, 8), skin)
    torso.position.set(0, 2.05, 0.08)
    torso.rotation.x = 0.35
    torso.scale.set(1.2, 1, 0.7)
    this.group.add(torso)
    // shoulders
    const shoulders = new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.42, 4, 6), skin)
    shoulders.rotation.z = Math.PI / 2
    shoulders.position.set(0, 2.45, 0.22)
    this.group.add(shoulders)
    // arms hang past the knees
    const mkArm = (x: number) => {
      const a = new THREE.Group()
      a.position.set(x, 2.45, 0.22)
      const upper = limb(1.0, 0.045, 0.03, skin)
      a.add(upper)
      const fore = limb(1.05, 0.03, 0.02, skin)
      fore.position.y = -1.0
      fore.rotation.x = -0.15
      a.add(fore)
      // long fingers
      for (let i = 0; i < 4; i++) {
        const f = limb(0.32, 0.01, 0.005, skin)
        f.position.set(-0.03 + i * 0.02, -2.03, 0.02)
        f.rotation.z = (i - 1.5) * 0.08
        a.add(f)
      }
      this.group.add(a)
      return a
    }
    this.armL = mkArm(-0.24)
    this.armR = mkArm(0.24)
    // neck + bent head pressed against the ceiling
    this.head = new THREE.Group()
    this.head.position.set(0, 2.62, 0.35)
    this.group.add(this.head)
    const neck = limb(0.25, 0.04, 0.05, skin)
    neck.rotation.x = -0.9
    neck.position.set(0, 0.12, -0.12)
    this.head.add(neck)
    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 10), skin)
    skull.scale.set(0.85, 1.25, 0.9)
    this.head.add(skull)
    // faceless — just a black hollow where the face should be
    const hollow = new THREE.Mesh(new THREE.CircleGeometry(0.07, 12), dark)
    hollow.position.set(0, -0.02, 0.135)
    hollow.scale.set(0.7, 1.5, 1)
    this.head.add(hollow)
    this.head.rotation.set(0.5, 0, 0.35)
  }

  update(dt: number, t: number) {
    const ctx = this.ctx
    const dist = this.distToPlayer()
    const observed =
      ctx.isObserved(this.tmp.set(this.pos.x, 1.6, this.pos.z)) ||
      ctx.isObserved(this.tmp.set(this.pos.x, 2.6, this.pos.z))

    if (observed) {
      this.stare += dt
      // staring too long wears you down
      if (this.stare > 3 * ctx.diff.reaction) ctx.damagePlayer(dt * 5, this.pos)
      ctx.fx({ distort: Math.min(0.9, 0.2 + this.stare * 0.12) })
      ctx.setStatic(Math.min(1, 0.25 + this.stare * 0.15) * THREE.MathUtils.clamp(1.2 - dist / 25, 0.2, 1))
      if (!this.lastObserved) ctx.audio.flickerPop()
      // occasional involuntary twitch — it's frozen but not still
      if (ctx.rng() < dt * 0.8) this.twitch = 1
    } else {
      this.stare = Math.max(0, this.stare - dt * 1.5)
      ctx.setStatic(0.08)
      const d = this.nav.direction(this.pos, ctx.player, dt, this.dir)
      if (d) {
        moveWithWalls(this.pos, d, dt * 6.8 * ctx.diff.monsterSpeed, 0.35)
        this.faceTowards(ctx.player.x, ctx.player.z, 1)
      }
      // it talks when you can't see it
      this.voiceTimer -= dt
      if (this.voiceTimer <= 0 && dist < 16) {
        this.voiceTimer = 7 + ctx.rng() * 6
        ctx.voice(["dont_look", "i_see_you", "its_okay", "whisper"], this.pos)
      }
      // smart: once you're closing on the exit, it gets there first
      this.blockTimer -= dt
      const exit = ctx.exit()
      if (ctx.diff.smart && exit && this.blockTimer <= 0) {
        const pToExit = Math.hypot(exit.x - ctx.player.x, exit.z - ctx.player.z)
        const meToExit = Math.hypot(exit.x - this.pos.x, exit.z - this.pos.z)
        if (pToExit < 18 && meToExit > pToExit) {
          this.blockTimer = 12
          const ex = worldToCell(exit.x, exit.z)
          const c = pickReachableCell(ex, 1, 2, ctx.rng)
          if (c) {
            const w = cellToWorld(c.cx, c.cy)
            const p = this.tmp.set(w.x, 1.6, w.z)
            if (!ctx.isObserved(p)) {
              this.pos.set(w.x, 0, w.z)
              ctx.audio.distantFootstep()
            }
          }
        }
      }
      // if it falls behind it simply appears closer
      this.teleportTimer -= dt
      if (this.teleportTimer <= 0 && dist > (ctx.diff.smart ? 14 : 22)) {
        this.teleportTimer = 5 + ctx.rng() * 4
        this.placeNearPlayer(4, 6)
        ctx.audio.distantFootstep()
      }
    }
    this.lastObserved = observed

    if (dist < 1.3) {
      ctx.damagePlayer(45, this.pos)
      ctx.audio.thump()
      ctx.fx({ glitch: 1 })
      this.placeNearPlayer(5, 7)
    }

    // presentation: snap instantly (no lerp) so movement only ever "happens" off-screen
    this.group.position.copy(this.pos)
    this.twitch = Math.max(0, this.twitch - dt * 6)
    this.head.rotation.z = 0.35 + this.twitch * 0.5 * Math.sin(t * 60)
    this.armL.rotation.x = Math.sin(t * 0.3) * 0.03
    this.armR.rotation.x = -Math.sin(t * 0.3) * 0.03 + this.twitch * 0.2
  }

  /** a wrong code at the keypad: it heard that, and it's suddenly much closer */
  alert() {
    this.teleportTimer = 6
    this.placeNearPlayer(2, 3)
    this.ctx.audio.distantFootstep()
    this.ctx.fx({ glitch: 0.8 })
  }

  hud(): BossHud {
    return { name: this.name, label: "reach the exit", value: this.exitProgress, tone: "exit" }
  }
}

// ===========================================================================
// 4. THE MIMIC (Level 1)
// ===========================================================================

type MimicState = "roam" | "listen" | "hunt" | "recover"

/**
 * Hunts the whole level. Every few seconds it stops and asks a question in a
 * borrowed voice — if you move while it listens (even crouched), or your
 * flashlight is on it, it knows exactly where you are. Gets bolder with each
 * keycard.
 */
export class Mimic extends Boss {
  readonly name = "THE MIMIC"
  readonly subtitle = "it learned to talk"
  readonly hint = "when it asks, don't move · keep your light off it"

  private escalation: number
  private state: MimicState = "roam"
  private stateTimer = 0
  private listenIn = 6
  private listenInterval = 6
  private listenLeft = 0
  private listenTotal = 1
  private fakeOutUsed = false
  private lastKnown = new THREE.Vector3()
  private gait = 0
  private mouth!: THREE.Mesh
  private head!: THREE.Group
  private body!: THREE.Group
  private legs: THREE.Object3D[] = []
  private arms: THREE.Object3D[] = []
  private whisperTimer = 5

  /** true while it's listening — the engine raises the murmur and the HUD warns you */
  get listening() {
    return this.state === "listen"
  }

  constructor(ctx: BossContext, escalation = 1) {
    super(ctx)
    this.escalation = Math.max(1, Math.min(3, escalation))
    this.build()
    this.placeNearPlayer(6, 8)
    this.lastKnown.copy(ctx.player)
    ctx.voice(["hello", "are_you_there"], this.pos)
  }

  private build() {
    const skin = new THREE.MeshStandardMaterial({ color: 0xcfc6b2, roughness: 0.55 })
    const dark = new THREE.MeshBasicMaterial({ color: 0x050403 })
    this.body = new THREE.Group()
    this.group.add(this.body)
    // legs (pivot at hip)
    for (const x of [-0.13, 0.13]) {
      const hip = new THREE.Group()
      hip.position.set(x, 1.0, 0)
      const thigh = limb(0.55, 0.07, 0.05, skin)
      hip.add(thigh)
      const shin = limb(0.5, 0.05, 0.035, skin)
      shin.position.y = -0.55
      shin.rotation.x = -0.25
      hip.add(shin)
      this.body.add(hip)
      this.legs.push(hip)
    }
    // torso hunched forward
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.16, 0.6, 4, 8), skin)
    torso.position.set(0, 1.4, 0.12)
    torso.rotation.x = 0.55
    torso.scale.set(1.15, 1, 0.75)
    this.body.add(torso)
    // ribs showing through
    const ribMat = new THREE.MeshStandardMaterial({ color: 0xb3a890, roughness: 0.6 })
    for (let i = 0; i < 4; i++) {
      const r = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.012, 4, 10, Math.PI), ribMat)
      r.position.set(0, 1.32 + i * 0.09, 0.08 + i * 0.05)
      r.rotation.set(0.55 - Math.PI / 2, 0, 0)
      this.body.add(r)
    }
    // arms hang past the knees
    for (const x of [-0.26, 0.26]) {
      const sh = new THREE.Group()
      sh.position.set(x, 1.66, 0.3)
      const up = limb(0.62, 0.045, 0.035, skin)
      sh.add(up)
      const fore = limb(0.66, 0.035, 0.025, skin)
      fore.position.y = -0.62
      fore.rotation.x = -0.2
      sh.add(fore)
      for (let i = 0; i < 4; i++) {
        const f = limb(0.22, 0.008, 0.004, skin)
        f.position.set(-0.03 + i * 0.02, -1.3, 0.03)
        f.rotation.z = (i - 1.5) * 0.12
        sh.add(f)
      }
      this.body.add(sh)
      this.arms.push(sh)
    }
    // head: smooth, eyeless; the mouth is the only feature
    this.head = new THREE.Group()
    this.head.position.set(0, 1.84, 0.42)
    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.15, 14, 12), skin)
    skull.scale.set(0.85, 1.2, 0.95)
    this.head.add(skull)
    this.mouth = new THREE.Mesh(new THREE.CircleGeometry(0.05, 14), dark)
    this.mouth.position.set(0, -0.06, 0.142)
    this.mouth.scale.set(0.8, 1.2, 1)
    this.head.add(this.mouth)
    this.body.add(this.head)
  }

  /** another keycard: it gets faster and listens more often */
  escalate() {
    this.escalation = Math.min(3, this.escalation + 1)
    this.ctx.fx({ glitch: 0.6 })
    this.ctx.voice(["come_back", "i_see_you"], this.pos)
    this.listenIn = Math.min(this.listenIn, 3)
  }

  /** a loud noise (the elevator button): it heads straight for it and listens soon */
  alert() {
    this.lastKnown.copy(this.ctx.player)
    this.listenIn = Math.min(this.listenIn, 2)
    if (this.state === "recover") this.state = "roam"
  }

  private setState(s: MimicState) {
    this.state = s
    this.stateTimer = 0
  }

  private nextInterval() {
    const ranges = [
      [9, 13],
      [7, 10],
      [5, 8],
    ][this.escalation - 1]
    const v = ranges[0] + this.ctx.rng() * (ranges[1] - ranges[0])
    return v * (this.ctx.diff.smart ? 0.85 : 1) * Math.max(0.8, this.ctx.diff.reaction)
  }

  update(dt: number, t: number) {
    const ctx = this.ctx
    this.stateTimer += dt
    const dist = this.distToPlayer()
    const spd = ctx.diff.monsterSpeed
    let moveTarget: THREE.Vector3 | null = null
    let speed = 0

    switch (this.state) {
      case "roam": {
        moveTarget = this.lastKnown
        speed = (2.3 + 0.35 * this.escalation) * spd
        // it drifts toward you without knowing exactly where you are
        if (Math.hypot(this.lastKnown.x - this.pos.x, this.lastKnown.z - this.pos.z) < 1.5) {
          const a = ctx.rng() * Math.PI * 2
          const r = 5 + ctx.rng() * 6
          this.lastKnown.set(ctx.player.x + Math.cos(a) * r, 0, ctx.player.z + Math.sin(a) * r)
        }
        this.listenIn -= dt
        // nightmare: up close it stops to listen almost at once
        if (ctx.diff.smart && dist < 9) this.listenIn = Math.min(this.listenIn, 0.6)
        if (this.listenIn <= 0) {
          this.listenTotal = (3 + this.escalation * 0.35) * (ctx.diff.smart ? 1.2 : 1)
          this.listenLeft = this.listenTotal
          this.fakeOutUsed = false
          this.setState("listen")
          ctx.voice(["hello", "are_you_there", "help_me", "come_back"], this.pos)
        }
        this.whisperTimer -= dt
        if (this.whisperTimer <= 0 && dist < 18) {
          this.whisperTimer = 8 + ctx.rng() * 8
          ctx.voice(["whisper"], this.pos)
        }
        break
      }
      case "listen": {
        this.listenLeft -= dt
        // a short grace period so the question is a warning, not a trap
        if (this.stateTimer > 0.45 * ctx.diff.reaction) {
          const moving = Math.hypot(ctx.velocity.x, ctx.velocity.z) > 0.35
          const lit = ctx.inFlashlight(this.tmp.set(this.pos.x, 1.7, this.pos.z))
          if (dist < 26 && (moving || lit)) {
            this.lastKnown.copy(ctx.player)
            this.setState("hunt")
            ctx.audio.growl()
            ctx.voice(["i_see_you"], this.pos)
            ctx.fx({ glitch: 0.7, shake: 0.4 })
            break
          }
        }
        if (this.listenLeft <= 0) {
          // nightmare: it goes quiet... but keeps listening a little longer
          if (ctx.diff.smart && !this.fakeOutUsed && ctx.rng() < 0.5) {
            this.fakeOutUsed = true
            this.listenLeft = 1.3
          } else {
            this.listenInterval = this.nextInterval()
            this.listenIn = this.listenInterval
            this.setState("roam")
          }
        }
        break
      }
      case "hunt": {
        moveTarget = ctx.player
        speed = 6 * spd * (1 + 0.05 * this.escalation)
        ctx.fx({ distort: 0.5 })
        const sees = lineOfSight(this.tmp.set(this.pos.x, 1.6, this.pos.z), ctx.player)
        if (sees) this.lastKnown.copy(ctx.player)
        if (this.stateTimer > 7 || (!sees && this.stateTimer > 3)) {
          this.listenInterval = this.nextInterval() * 0.6
          this.listenIn = this.listenInterval
          this.setState("roam")
        }
        break
      }
      case "recover": {
        this.dir.set(this.pos.x - ctx.player.x, 0, this.pos.z - ctx.player.z).normalize()
        moveWithWalls(this.pos, this.dir, dt * 3 * spd, 0.4)
        if (this.stateTimer > 2.5) {
          this.listenInterval = this.nextInterval()
          this.listenIn = this.listenInterval
          this.setState("roam")
        }
        break
      }
    }

    if (moveTarget && speed > 0) {
      const d = this.nav.direction(this.pos, moveTarget, dt, this.dir)
      if (d) {
        moveWithWalls(this.pos, d, dt * speed, 0.4)
        this.faceTowards(this.pos.x + d.x, this.pos.z + d.z, dt * 8)
      }
    } else if (this.state === "listen") {
      // it turns its head toward the room, not toward you
      this.faceTowards(this.lastKnown.x, this.lastKnown.z, dt * 1.5)
    }

    if (dist < 1.35 && this.state !== "recover") {
      ctx.damagePlayer(this.state === "hunt" ? 40 : 30, this.pos)
      this.setState("recover")
    }

    // ---- animation ----
    this.group.position.copy(this.pos)
    const moving = speed > 0
    this.gait += dt * (moving ? speed * 2.4 : 0.8)
    this.legs.forEach((leg, i) => (leg.rotation.x = moving ? Math.sin(this.gait + i * Math.PI) * 0.5 : 0))
    this.arms.forEach((arm, i) => {
      arm.rotation.x = moving ? -Math.sin(this.gait + i * Math.PI) * 0.35 : Math.sin(t * 0.7 + i) * 0.04
      if (this.state === "hunt") arm.rotation.x = -0.9 + Math.sin(this.gait * 2 + i) * 0.2
    })
    this.body.position.y = moving ? Math.abs(Math.sin(this.gait)) * 0.04 : 0
    this.body.rotation.x = this.state === "hunt" ? 0.25 : 0
    // listening: slow head tilts, mouth hanging open
    const speaking = this.state === "listen" && this.stateTimer < 1.6
    this.head.rotation.z = this.state === "listen" ? Math.sin(t * 1.3) * 0.45 : Math.sin(t * 9) * 0.04
    const open = this.state === "hunt" ? 2.4 : speaking ? 1.6 + Math.sin(t * 18) * 0.5 : 1
    this.mouth.scale.set(0.8, 1.2 * open, 1)
  }

  hud(): BossHud {
    if (this.state === "listen")
      return { name: this.name, label: "it's listening — don't move", value: this.listenLeft / this.listenTotal, tone: "hp" }
    if (this.state === "hunt") return { name: this.name, label: "it found you — run", value: 1, tone: "hp" }
    return {
      name: this.name,
      label: "keep moving",
      value: Math.max(0, this.listenIn / Math.max(0.1, this.listenInterval)),
      tone: "time",
    }
  }
}
