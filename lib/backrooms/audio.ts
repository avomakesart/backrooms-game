// Fully procedural audio. No external assets — every sound is synthesized with
// the Web Audio API so the dread layers (buzz, HVAC, drones, whispers, chase)
// can be mixed and modulated in real time.

export class AudioEngine {
  private ctx: AudioContext | null = null
  private master: GainNode | null = null
  private ambientGain: GainNode | null = null
  private reverb: ConvolverNode | null = null
  private noiseBuffer: AudioBuffer | null = null
  private started = false
  private volume = 0.8

  // long-lived nodes
  private chaseGain: GainNode | null = null
  private chaseOsc1: OscillatorNode | null = null
  private chaseOsc2: OscillatorNode | null = null
  private breathGain: GainNode | null = null
  private droneGain: GainNode | null = null

  async resume() {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as any).webkitAudioContext
      this.ctx = new AC()
      this.buildGraph()
    }
    if (this.ctx.state === "suspended") await this.ctx.resume()
    // the ambience graph can only be built once a context exists (after a user gesture)
    if (!this.started) this.start()
  }

  private makeNoise() {
    const ctx = this.ctx!
    const len = ctx.sampleRate * 2
    const buf = ctx.createBuffer(1, len, ctx.sampleRate)
    const data = buf.getChannelData(0)
    let last = 0
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1
      // brown-ish noise
      last = (last + 0.02 * white) / 1.02
      data[i] = last * 3.0
    }
    this.noiseBuffer = buf
  }

  private makeReverb() {
    const ctx = this.ctx!
    const len = ctx.sampleRate * 2.5
    const buf = ctx.createBuffer(2, len, ctx.sampleRate)
    for (let c = 0; c < 2; c++) {
      const data = buf.getChannelData(c)
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.8)
      }
    }
    const conv = ctx.createConvolver()
    conv.buffer = buf
    this.reverb = conv
  }

  private buildGraph() {
    const ctx = this.ctx!
    this.makeNoise()
    this.makeReverb()

    this.master = ctx.createGain()
    this.master.gain.value = this.volume
    this.master.connect(ctx.destination)

    this.ambientGain = ctx.createGain()
    this.ambientGain.gain.value = 1
    this.ambientGain.connect(this.master)

    // reverb send
    const revGain = ctx.createGain()
    revGain.gain.value = 0.5
    this.reverb!.connect(revGain)
    revGain.connect(this.master)
    this.reverbSend = revGain
  }

  private reverbSend: GainNode | null = null

  private noiseSource(loop = true) {
    const ctx = this.ctx!
    const src = ctx.createBufferSource()
    src.buffer = this.noiseBuffer
    src.loop = loop
    return src
  }

  start() {
    if (!this.ctx || this.started) return
    this.started = true
    const ctx = this.ctx
    const now = ctx.currentTime

    // --- Fluorescent buzz: 120hz hum + harmonic, amplitude modulated ---
    const buzz = ctx.createGain()
    buzz.gain.value = 0.04
    buzz.connect(this.ambientGain!)
    const hum1 = ctx.createOscillator()
    hum1.type = "sawtooth"
    hum1.frequency.value = 120
    const hum2 = ctx.createOscillator()
    hum2.type = "sine"
    hum2.frequency.value = 60
    const buzzFilter = ctx.createBiquadFilter()
    buzzFilter.type = "bandpass"
    buzzFilter.frequency.value = 1000
    buzzFilter.Q.value = 0.6
    hum1.connect(buzzFilter)
    hum2.connect(buzz)
    buzzFilter.connect(buzz)
    // flicker AM
    const buzzLfo = ctx.createOscillator()
    buzzLfo.frequency.value = 0.7
    const buzzLfoGain = ctx.createGain()
    buzzLfoGain.gain.value = 0.015
    buzzLfo.connect(buzzLfoGain)
    buzzLfoGain.connect(buzz.gain)
    hum1.start(now)
    hum2.start(now)
    buzzLfo.start(now)

    // --- HVAC ventilation: filtered brown noise, slow swell ---
    const hvac = ctx.createGain()
    hvac.gain.value = 0.05
    hvac.connect(this.ambientGain!)
    const hvacSrc = this.noiseSource()
    const hvacFilter = ctx.createBiquadFilter()
    hvacFilter.type = "lowpass"
    hvacFilter.frequency.value = 320
    hvacSrc.connect(hvacFilter)
    hvacFilter.connect(hvac)
    const hvacLfo = ctx.createOscillator()
    hvacLfo.frequency.value = 0.05
    const hvacLfoGain = ctx.createGain()
    hvacLfoGain.gain.value = 0.025
    hvacLfo.connect(hvacLfoGain)
    hvacLfoGain.connect(hvac.gain)
    hvacSrc.start(now)
    hvacLfo.start(now)

    // --- Deep ambient drone (two detuned low oscillators) ---
    this.droneGain = ctx.createGain()
    this.droneGain.gain.value = 0.03
    this.droneGain.connect(this.ambientGain!)
    const d1 = ctx.createOscillator()
    d1.type = "sine"
    d1.frequency.value = 48
    const d2 = ctx.createOscillator()
    d2.type = "sine"
    d2.frequency.value = 49.5
    const droneFilter = ctx.createBiquadFilter()
    droneFilter.type = "lowpass"
    droneFilter.frequency.value = 200
    d1.connect(droneFilter)
    d2.connect(droneFilter)
    droneFilter.connect(this.droneGain)
    d1.start(now)
    d2.start(now)

    // --- Chase layer (dormant until intensity raised) ---
    this.chaseGain = ctx.createGain()
    this.chaseGain.gain.value = 0
    this.chaseGain.connect(this.master!)
    this.chaseOsc1 = ctx.createOscillator()
    this.chaseOsc1.type = "sawtooth"
    this.chaseOsc1.frequency.value = 55
    this.chaseOsc2 = ctx.createOscillator()
    this.chaseOsc2.type = "sawtooth"
    this.chaseOsc2.frequency.value = 58.3
    const chaseFilter = ctx.createBiquadFilter()
    chaseFilter.type = "lowpass"
    chaseFilter.frequency.value = 600
    this.chaseOsc1.connect(chaseFilter)
    this.chaseOsc2.connect(chaseFilter)
    chaseFilter.connect(this.chaseGain)
    this.chaseOsc1.start(now)
    this.chaseOsc2.start(now)

    // --- Breathing layer (chase only) ---
    this.breathGain = ctx.createGain()
    this.breathGain.gain.value = 0
    this.breathGain.connect(this.master!)
    const breathSrc = this.noiseSource()
    const breathFilter = ctx.createBiquadFilter()
    breathFilter.type = "bandpass"
    breathFilter.frequency.value = 500
    breathFilter.Q.value = 1.2
    breathSrc.connect(breathFilter)
    breathFilter.connect(this.breathGain)
    const breathLfo = ctx.createOscillator()
    breathLfo.type = "sine"
    breathLfo.frequency.value = 0.45 // ~breaths per second
    const breathLfoGain = ctx.createGain()
    breathLfoGain.gain.value = 1
    breathLfo.connect(breathLfoGain)
    // gate the breath gain via lfo (handled by setChase scaling)
    this.breathLfoGain = breathLfoGain
    breathSrc.start(now)
    breathLfo.start(now)
  }

  private breathLfoGain: GainNode | null = null

  setVolume(v: number) {
    this.volume = v
    if (this.master) this.master.gain.setTargetAtTime(v, this.ctx!.currentTime, 0.1)
  }

  // One footstep — short filtered thump.
  footstep(intensity = 1) {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0, now)
    g.gain.linearRampToValueAtTime(0.06 * intensity, now + 0.005)
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16)
    g.connect(this.ambientGain!)
    const src = this.noiseSource(false)
    const f = ctx.createBiquadFilter()
    f.type = "lowpass"
    f.frequency.value = 220
    src.connect(f)
    f.connect(g)
    src.start(now)
    src.stop(now + 0.18)
  }

  // Distant footstep that "may not belong to the player".
  distantFootstep() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, now)
    g.gain.linearRampToValueAtTime(0.03, now + 0.01)
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.25)
    g.connect(this.reverbSend!)
    const src = this.noiseSource(false)
    const f = ctx.createBiquadFilter()
    f.type = "bandpass"
    f.frequency.value = 180
    src.connect(f)
    f.connect(g)
    src.start(now)
    src.stop(now + 0.3)
  }

  // Random metallic clank in the distance.
  metallic() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0, now)
    g.gain.linearRampToValueAtTime(0.05, now + 0.005)
    g.gain.exponentialRampToValueAtTime(0.001, now + 1.2)
    g.connect(this.reverbSend!)
    const base = 400 + Math.random() * 1200
    for (let i = 0; i < 3; i++) {
      const o = ctx.createOscillator()
      o.type = "triangle"
      o.frequency.value = base * (1 + i * 1.37)
      o.connect(g)
      o.start(now)
      o.stop(now + 1.2)
    }
  }

  // Invisible whisper — modulated band of noise.
  whisper() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const dur = 1.5 + Math.random() * 1.5
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, now)
    g.gain.linearRampToValueAtTime(0.035, now + 0.4)
    g.gain.linearRampToValueAtTime(0.0, now + dur)
    g.connect(this.reverbSend!)
    const src = this.noiseSource(false)
    const f = ctx.createBiquadFilter()
    f.type = "bandpass"
    f.frequency.value = 1600
    f.Q.value = 5
    // sweep the formant for a vocal feel
    f.frequency.linearRampToValueAtTime(900, now + dur)
    src.connect(f)
    f.connect(g)
    src.start(now)
    src.stop(now + dur + 0.1)
  }

  // Deep distant thump / impact for special moments.
  thump() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0, now)
    g.gain.linearRampToValueAtTime(0.12, now + 0.01)
    g.gain.exponentialRampToValueAtTime(0.001, now + 1.5)
    g.connect(this.master!)
    const o = ctx.createOscillator()
    o.type = "sine"
    o.frequency.setValueAtTime(80, now)
    o.frequency.exponentialRampToValueAtTime(30, now + 1.2)
    o.connect(g)
    o.start(now)
    o.stop(now + 1.5)
  }

  // Light buzz pop when a fixture flickers nearby.
  flickerPop() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.04, now)
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.08)
    g.connect(this.ambientGain!)
    const o = ctx.createOscillator()
    o.type = "square"
    o.frequency.value = 2200
    o.connect(g)
    o.start(now)
    o.stop(now + 0.09)
  }

  // intensity 0..1 — ramps up chase music, breathing.
  setChase(intensity: number) {
    if (!this.ctx) return
    const t = this.ctx.currentTime
    if (this.chaseGain) this.chaseGain.gain.setTargetAtTime(intensity * 0.14, t, 0.4)
    if (this.breathLfoGain && this.breathGain) {
      this.breathGain.gain.setTargetAtTime(intensity * 0.05, t, 0.3)
    }
    // detune the chase as it intensifies
    if (this.chaseOsc2) this.chaseOsc2.frequency.setTargetAtTime(58.3 + intensity * 8, t, 0.5)
  }

  // ---------- boss / gameplay sfx ----------

  private staticGain: GainNode | null = null

  /** Continuous radio-static bed, 0..1 — used for tape proximity and the final boss. */
  setStatic(level: number) {
    if (!this.ctx || !this.noiseBuffer) return
    const ctx = this.ctx
    if (!this.staticGain) {
      this.staticGain = ctx.createGain()
      this.staticGain.gain.value = 0
      const src = ctx.createBufferSource()
      // white noise reads more like "static" than the brown ambience buffer
      const len = ctx.sampleRate
      const buf = ctx.createBuffer(1, len, ctx.sampleRate)
      const d = buf.getChannelData(0)
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1
      src.buffer = buf
      src.loop = true
      const hp = ctx.createBiquadFilter()
      hp.type = "highpass"
      hp.frequency.value = 2500
      src.connect(hp)
      hp.connect(this.staticGain)
      this.staticGain.connect(this.master!)
      src.start()
    }
    this.staticGain.gain.setTargetAtTime(Math.max(0, Math.min(1, level)) * 0.05, ctx.currentTime, 0.15)
  }

  /** VHS cassette clunk + rewind chirp. */
  tapePickup() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.1, now)
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.25)
    g.connect(this.master!)
    const src = this.noiseSource(false)
    const f = ctx.createBiquadFilter()
    f.type = "lowpass"
    f.frequency.value = 900
    src.connect(f)
    f.connect(g)
    src.start(now)
    src.stop(now + 0.3)
    // rewind whine
    const o = ctx.createOscillator()
    o.type = "square"
    o.frequency.setValueAtTime(300, now + 0.2)
    o.frequency.exponentialRampToValueAtTime(2400, now + 1.1)
    const og = ctx.createGain()
    og.gain.setValueAtTime(0, now + 0.2)
    og.gain.linearRampToValueAtTime(0.018, now + 0.3)
    og.gain.linearRampToValueAtTime(0, now + 1.15)
    const of = ctx.createBiquadFilter()
    of.type = "bandpass"
    of.frequency.value = 1200
    o.connect(of)
    of.connect(og)
    og.connect(this.master!)
    o.start(now + 0.2)
    o.stop(now + 1.2)
  }

  /** Two quick gulps — drinking almond water. */
  drink() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    for (const off of [0, 0.28]) {
      const t0 = now + off
      const g = ctx.createGain()
      g.gain.setValueAtTime(0, t0)
      g.gain.linearRampToValueAtTime(0.08, t0 + 0.02)
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.18)
      g.connect(this.master!)
      const o = ctx.createOscillator()
      o.type = "sine"
      o.frequency.setValueAtTime(220, t0)
      o.frequency.exponentialRampToValueAtTime(90, t0 + 0.15)
      o.connect(g)
      o.start(t0)
      o.stop(t0 + 0.2)
    }
  }

  /** Player takes a hit — crunchy distorted impact. */
  hit() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.25, now)
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.6)
    const shaper = ctx.createWaveShaper()
    const curve = new Float32Array(256)
    for (let i = 0; i < 256; i++) {
      const x = (i / 128) - 1
      curve[i] = Math.tanh(x * 8)
    }
    shaper.curve = curve
    const src = this.noiseSource(false)
    const f = ctx.createBiquadFilter()
    f.type = "lowpass"
    f.frequency.setValueAtTime(3000, now)
    f.frequency.exponentialRampToValueAtTime(120, now + 0.5)
    src.connect(f)
    f.connect(shaper)
    shaper.connect(g)
    g.connect(this.master!)
    src.start(now)
    src.stop(now + 0.6)
    this.thump()
  }

  /** Long, wavering animal howl that bends out of tune. */
  howl(distanceGain = 1) {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const dur = 2.4
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, now)
    g.gain.linearRampToValueAtTime(0.07 * distanceGain, now + 0.5)
    g.gain.linearRampToValueAtTime(0.05 * distanceGain, now + 1.6)
    g.gain.linearRampToValueAtTime(0, now + dur)
    g.connect(this.reverbSend!)
    g.connect(this.master!)
    for (const det of [0, 7, -11]) {
      const o = ctx.createOscillator()
      o.type = "sawtooth"
      o.detune.value = det
      o.frequency.setValueAtTime(220, now)
      o.frequency.linearRampToValueAtTime(520, now + 0.6)
      o.frequency.linearRampToValueAtTime(470, now + 1.6)
      o.frequency.exponentialRampToValueAtTime(160, now + dur)
      const vib = ctx.createOscillator()
      vib.frequency.value = 6
      const vibG = ctx.createGain()
      vibG.gain.value = 14
      vib.connect(vibG)
      vibG.connect(o.frequency)
      const f = ctx.createBiquadFilter()
      f.type = "bandpass"
      f.frequency.value = 900
      f.Q.value = 3
      o.connect(f)
      f.connect(g)
      o.start(now)
      vib.start(now)
      o.stop(now + dur)
      vib.stop(now + dur)
    }
  }

  /** Low growl / snarl, used on lunges. */
  growl() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, now)
    g.gain.linearRampToValueAtTime(0.14, now + 0.05)
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.8)
    g.connect(this.master!)
    const src = this.noiseSource(false)
    const f = ctx.createBiquadFilter()
    f.type = "bandpass"
    f.frequency.value = 140
    f.Q.value = 2
    const am = ctx.createOscillator()
    am.frequency.value = 38
    const amG = ctx.createGain()
    amG.gain.value = 0.08
    am.connect(amG)
    amG.connect(g.gain)
    src.connect(f)
    f.connect(g)
    src.start(now)
    am.start(now)
    src.stop(now + 0.9)
    am.stop(now + 0.9)
  }

  /** High, broken giggle chirps. */
  giggle() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    for (let i = 0; i < 5; i++) {
      const t0 = now + i * (0.09 + Math.random() * 0.05)
      const o = ctx.createOscillator()
      o.type = "triangle"
      o.frequency.setValueAtTime(700 + Math.random() * 300, t0)
      o.frequency.exponentialRampToValueAtTime(420, t0 + 0.08)
      const g = ctx.createGain()
      g.gain.setValueAtTime(0, t0)
      g.gain.linearRampToValueAtTime(0.03, t0 + 0.01)
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.09)
      o.connect(g)
      g.connect(this.reverbSend!)
      o.start(t0)
      o.stop(t0 + 0.1)
    }
  }

  /** Dissonant swell for a boss entrance. */
  stinger() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, now)
    g.gain.linearRampToValueAtTime(0.09, now + 1.2)
    g.gain.exponentialRampToValueAtTime(0.001, now + 4)
    g.connect(this.master!)
    g.connect(this.reverbSend!)
    for (const fr of [55, 58.3, 82.4, 87.3, 116.5]) {
      const o = ctx.createOscillator()
      o.type = "sawtooth"
      o.frequency.value = fr
      const f = ctx.createBiquadFilter()
      f.type = "lowpass"
      f.frequency.setValueAtTime(200, now)
      f.frequency.linearRampToValueAtTime(1400, now + 1.2)
      f.frequency.linearRampToValueAtTime(300, now + 4)
      o.connect(f)
      f.connect(g)
      o.start(now)
      o.stop(now + 4)
    }
    this.thump()
  }

  /** Shriek when the grin is burned by the flashlight. */
  shriek() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, now)
    g.gain.linearRampToValueAtTime(0.05, now + 0.03)
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.7)
    g.connect(this.reverbSend!)
    g.connect(this.master!)
    const o = ctx.createOscillator()
    o.type = "sawtooth"
    o.frequency.setValueAtTime(1800, now)
    o.frequency.exponentialRampToValueAtTime(600, now + 0.7)
    const f = ctx.createBiquadFilter()
    f.type = "bandpass"
    f.frequency.value = 2000
    f.Q.value = 4
    o.connect(f)
    f.connect(g)
    o.start(now)
    o.stop(now + 0.75)
  }

  suspend() {
    this.ctx?.suspend()
  }

  dispose() {
    try {
      this.ctx?.close()
    } catch {}
    this.ctx = null
    this.staticGain = null
    this.started = false
  }
}
