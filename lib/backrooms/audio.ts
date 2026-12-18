// Fully procedural audio. No external assets — every sound is synthesized with
// the Web Audio API so the dread layers (buzz, HVAC, drones, whispers, chase)
// can be mixed and modulated in real time. The one exception is optional
// recorded voice lines (see voices.ts), which fall back to synthesis.

import { bedUrl, voiceUrls, type VoiceLine } from "./voices"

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

  // ---------- voices ----------

  /** decoded takes per line; empty array = known missing (use synth) */
  private voiceCache = new Map<VoiceLine, AudioBuffer[]>()
  private voiceLoading = new Map<VoiceLine, Promise<AudioBuffer[]>>()
  private lastVoiceAt = 0

  private loadVoice(id: VoiceLine): Promise<AudioBuffer[]> {
    const cached = this.voiceCache.get(id)
    if (cached) return Promise.resolve(cached)
    const pending = this.voiceLoading.get(id)
    if (pending) return pending
    const ctx = this.ctx!
    const p = voiceUrls(id)
      .then((urls) =>
        Promise.all(
          urls.map(async (url) => {
            try {
              const res = await fetch(url)
              if (!res.ok) return null
              return await ctx.decodeAudioData(await res.arrayBuffer())
            } catch {
              return null
            }
          }),
        ),
      )
      .then((bufs) => {
        const ok = bufs.filter((b): b is AudioBuffer => !!b)
        this.voiceCache.set(id, ok)
        this.voiceLoading.delete(id)
        return ok
      })
    this.voiceLoading.set(id, p)
    return p
  }

  /** Warm the cache so the first line isn't late. */
  preloadVoices(ids: VoiceLine[]) {
    if (!this.ctx) return
    ids.forEach((id) => void this.loadVoice(id))
  }

  /**
   * Speak a line from somewhere in the world.
   * pan: -1 (left) .. 1 (right). distance in metres (muffles + quiets it).
   */
  async voice(id: VoiceLine, pan = 0, distance = 6) {
    if (!this.ctx || !this.master || !this.reverbSend) return
    const ctx = this.ctx
    // never talk over itself
    if (ctx.currentTime - this.lastVoiceAt < 2.5) return
    this.lastVoiceAt = ctx.currentTime

    const takes = await this.loadVoice(id)
    if (!this.ctx) return
    const near = Math.max(0, Math.min(1, 1 - distance / 30))

    // shared chain: muffled with distance, panned, mostly dry when close / wet when far
    const out = ctx.createGain()
    out.gain.value = 0.25 + near * 0.9
    const lp = ctx.createBiquadFilter()
    lp.type = "lowpass"
    lp.frequency.value = 900 + near * 4200
    const hp = ctx.createBiquadFilter()
    hp.type = "highpass"
    hp.frequency.value = 140
    const panner = ctx.createStereoPanner()
    panner.pan.value = Math.max(-1, Math.min(1, pan))
    const dry = ctx.createGain()
    dry.gain.value = 0.35 + near * 0.5
    const wet = ctx.createGain()
    wet.gain.value = 0.9 - near * 0.4
    out.connect(hp)
    hp.connect(lp)
    lp.connect(panner)
    panner.connect(dry)
    panner.connect(wet)
    dry.connect(this.master)
    wet.connect(this.reverbSend)

    if (!takes.length) {
      this.babble(out, id === "whisper" ? 2.2 : 0.9 + Math.random() * 0.6)
      return
    }

    let buf = takes[Math.floor(Math.random() * takes.length)]
    // sometimes it's played backwards — wrong in a way that's hard to place
    if (Math.random() < 0.12) buf = this.reversed(buf)
    const now = ctx.currentTime
    const rate = 0.8 + Math.random() * 0.12 // pitched down, never quite the same
    let t = now
    // occasional tape-stutter on the first syllable
    if (Math.random() < 0.3) {
      for (let i = 0; i < 2; i++) {
        const s = ctx.createBufferSource()
        s.buffer = buf
        s.playbackRate.value = rate
        s.connect(out)
        s.start(t, 0, 0.12)
        t += 0.12 / rate + 0.03
      }
    }
    const src = ctx.createBufferSource()
    src.buffer = buf
    src.playbackRate.value = rate
    // slow pitch wobble, like a warped tape
    const wob = ctx.createOscillator()
    wob.frequency.value = 0.6 + Math.random()
    const wobGain = ctx.createGain()
    wobGain.gain.value = 18
    wob.connect(wobGain)
    wobGain.connect(src.detune)
    src.connect(out)
    src.start(t)
    wob.start(t)
    wob.stop(t + buf.duration / rate + 0.1)
  }

  private reversed(buf: AudioBuffer) {
    const ctx = this.ctx!
    const r = ctx.createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate)
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const src = buf.getChannelData(c)
      const dst = r.getChannelData(c)
      for (let i = 0; i < src.length; i++) dst[i] = src[src.length - 1 - i]
    }
    return r
  }

  /** Fallback: syllable-shaped breathy noise through moving formants — speech-like, no words. */
  private babble(out: AudioNode, duration: number) {
    const ctx = this.ctx!
    const now = ctx.currentTime
    const src = this.noiseSource(false)
    // brown noise is too dark for breath; tilt it up
    const tilt = ctx.createBiquadFilter()
    tilt.type = "highshelf"
    tilt.frequency.value = 1500
    tilt.gain.value = 18
    const env = ctx.createGain()
    env.gain.value = 0
    const f1 = ctx.createBiquadFilter()
    const f2 = ctx.createBiquadFilter()
    f1.type = f2.type = "bandpass"
    f1.Q.value = 6
    f2.Q.value = 8
    src.connect(tilt)
    tilt.connect(f1)
    tilt.connect(f2)
    f1.connect(env)
    f2.connect(env)
    env.connect(out)
    // vowel-ish formant pairs
    const vowels = [
      [700, 1200],
      [400, 2000],
      [300, 870],
      [600, 1700],
      [500, 1000],
    ]
    let t = now
    while (t < now + duration) {
      const syl = 0.1 + Math.random() * 0.16
      const [a, b] = vowels[Math.floor(Math.random() * vowels.length)]
      f1.frequency.setTargetAtTime(a, t, 0.03)
      f2.frequency.setTargetAtTime(b, t, 0.03)
      env.gain.setTargetAtTime(0.5 + Math.random() * 0.5, t, 0.02)
      env.gain.setTargetAtTime(0.02, t + syl * 0.7, 0.03)
      t += syl + (Math.random() < 0.2 ? 0.15 : 0.03)
    }
    env.gain.setTargetAtTime(0, t, 0.05)
    src.start(now)
    src.stop(t + 0.3)
  }

  // ---------- murmur bed ----------

  private murmur: { gain: GainNode; filter: BiquadFilterNode } | null = null
  private murmurLoading = false
  private murmurLevel = -1

  /**
   * Voices "behind the walls". level 0..1 — also opens up the muffling, so at
   * high levels it sounds like it's in the room with you. No-op without a recording.
   */
  setMurmur(level: number) {
    if (!this.ctx) return
    level = Math.max(0, Math.min(1, level))
    if (!this.murmur) {
      if (level > 0 && !this.murmurLoading) void this.loadMurmur()
      return
    }
    if (Math.abs(level - this.murmurLevel) < 0.01) return
    this.murmurLevel = level
    const t = this.ctx.currentTime
    this.murmur.gain.gain.setTargetAtTime(level * 0.55, t, 0.8)
    this.murmur.filter.frequency.setTargetAtTime(500 + level * 2200, t, 0.8)
  }

  private async loadMurmur() {
    this.murmurLoading = true
    const ctx = this.ctx!
    try {
      const url = await bedUrl("murmur")
      if (!url) return
      const res = await fetch(url)
      if (!res.ok) return
      const buf = await ctx.decodeAudioData(await res.arrayBuffer())
      if (this.ctx !== ctx || !this.master || !this.reverbSend) return
      const src = ctx.createBufferSource()
      src.buffer = buf
      src.loop = true
      // skip the MP3 encoder padding at both ends so the loop point is seamless
      src.loopStart = 0.06
      src.loopEnd = buf.duration - 0.06
      const filter = ctx.createBiquadFilter()
      filter.type = "lowpass"
      filter.frequency.value = 500
      const gain = ctx.createGain()
      gain.gain.value = 0
      // it drifts slowly from side to side — you can never tell which wall it's behind
      const pan = ctx.createStereoPanner()
      const lfo = ctx.createOscillator()
      lfo.frequency.value = 0.04
      const lfoDepth = ctx.createGain()
      lfoDepth.gain.value = 0.7
      lfo.connect(lfoDepth)
      lfoDepth.connect(pan.pan)
      src.connect(filter)
      filter.connect(gain)
      gain.connect(pan)
      pan.connect(this.master)
      pan.connect(this.reverbSend)
      src.start(ctx.currentTime, Math.random() * buf.duration * 0.8)
      lfo.start()
      this.murmur = { gain, filter }
      this.murmurLevel = -1
    } catch {
      // missing/undecodable — stay silent
    } finally {
      this.murmurLoading = false
    }
  }

  // ---------- puzzle sfx ----------

  /** Short keypad / switch beep. */
  keyBeep() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.035, now)
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.08)
    g.connect(this.master!)
    const o = ctx.createOscillator()
    o.type = "square"
    o.frequency.value = 1320
    o.connect(g)
    o.start(now)
    o.stop(now + 0.09)
  }

  /** Harsh error buzzer — loud on purpose. */
  buzzer() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, now)
    g.gain.linearRampToValueAtTime(0.09, now + 0.01)
    g.gain.setValueAtTime(0.09, now + 0.55)
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.7)
    g.connect(this.master!)
    g.connect(this.reverbSend!)
    for (const f of [110, 116]) {
      const o = ctx.createOscillator()
      o.type = "sawtooth"
      o.frequency.value = f
      o.connect(g)
      o.start(now)
      o.stop(now + 0.72)
    }
  }

  /** Lock releases: two rising tones and a heavy clunk. */
  unlock() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    ;[880, 1320].forEach((f, i) => {
      const t0 = now + i * 0.12
      const g = ctx.createGain()
      g.gain.setValueAtTime(0.04, t0)
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.2)
      g.connect(this.master!)
      const o = ctx.createOscillator()
      o.type = "sine"
      o.frequency.value = f
      o.connect(g)
      o.start(t0)
      o.stop(t0 + 0.22)
    })
    setTimeout(() => this.thump(), 300)
  }

  /** Breaker thrown: clunk, then the hum of every tube in the zone spinning up. */
  powerUp() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    this.thump()
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, now + 0.2)
    g.gain.linearRampToValueAtTime(0.08, now + 1.4)
    g.gain.exponentialRampToValueAtTime(0.001, now + 3.2)
    g.connect(this.master!)
    g.connect(this.reverbSend!)
    const o = ctx.createOscillator()
    o.type = "sawtooth"
    o.frequency.setValueAtTime(30, now + 0.2)
    o.frequency.exponentialRampToValueAtTime(120, now + 1.4)
    const f = ctx.createBiquadFilter()
    f.type = "lowpass"
    f.frequency.value = 900
    o.connect(f)
    f.connect(g)
    o.start(now + 0.2)
    o.stop(now + 3.3)
    for (let i = 0; i < 6; i++) setTimeout(() => this.flickerPop(), 250 + i * 140 + Math.random() * 80)
  }

  /** A single water drip somewhere in the dark. */
  drip() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.025 + Math.random() * 0.03, now)
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.25)
    const pan = ctx.createStereoPanner()
    pan.pan.value = Math.random() * 2 - 1
    g.connect(pan)
    pan.connect(this.reverbSend!)
    pan.connect(this.master!)
    const o = ctx.createOscillator()
    o.type = "sine"
    const f = 900 + Math.random() * 900
    o.frequency.setValueAtTime(f, now)
    o.frequency.exponentialRampToValueAtTime(f * 0.45, now + 0.12)
    o.connect(g)
    o.start(now)
    o.stop(now + 0.26)
  }

  /** Broadcast test tone: a flat 1 kHz beep that cuts off too abruptly. */
  testTone() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, now)
    g.gain.linearRampToValueAtTime(0.05, now + 0.02)
    g.gain.setValueAtTime(0.05, now + 2.2)
    g.gain.linearRampToValueAtTime(0, now + 2.21)
    g.connect(this.master!)
    const o = ctx.createOscillator()
    o.type = "sine"
    o.frequency.value = 1000
    o.connect(g)
    o.start(now)
    o.stop(now + 2.3)
  }

  /** A footstep that isn't yours: softer, further, a beat behind. */
  followStep() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const g = ctx.createGain()
    g.gain.setValueAtTime(0, now)
    g.gain.linearRampToValueAtTime(0.045, now + 0.006)
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.2)
    const pan = ctx.createStereoPanner()
    pan.pan.value = (Math.random() - 0.5) * 0.6
    g.connect(pan)
    pan.connect(this.master!)
    pan.connect(this.reverbSend!)
    const src = this.noiseSource(false)
    const f = ctx.createBiquadFilter()
    f.type = "lowpass"
    f.frequency.value = 260
    src.connect(f)
    f.connect(g)
    src.start(now)
    src.stop(now + 0.22)
  }

  /** Lo-fi elevator music drifting from somewhere, warped like an old tape, ending in a tape-stop. */
  muzak(pan = 0) {
    if (!this.ctx || !this.master || !this.reverbSend) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const dur = 22
    const out = ctx.createGain()
    out.gain.setValueAtTime(0, now)
    out.gain.linearRampToValueAtTime(0.032, now + 4)
    out.gain.setValueAtTime(0.032, now + dur - 2)
    out.gain.linearRampToValueAtTime(0, now + dur)
    const lp = ctx.createBiquadFilter()
    lp.type = "lowpass"
    lp.frequency.value = 1100
    const p = ctx.createStereoPanner()
    p.pan.value = Math.max(-1, Math.min(1, pan))
    out.connect(lp)
    lp.connect(p)
    p.connect(this.master)
    p.connect(this.reverbSend)
    // shared wow/flutter on every voice
    const wow = ctx.createOscillator()
    wow.frequency.value = 0.5
    const wowG = ctx.createGain()
    wowG.gain.value = 22
    wow.connect(wowG)
    // Fmaj7 – Em7 – Dm7 – Cmaj7, a bossa-ish loop
    const chords = [
      [174.6, 220, 261.6, 329.6],
      [164.8, 196, 246.9, 293.7],
      [146.8, 174.6, 220, 261.6],
      [130.8, 164.8, 196, 246.9],
    ]
    const bar = 2.4
    const end = now + dur
    for (let t = now, k = 0; t < end - 0.5; t += bar, k++) {
      const chord = chords[k % chords.length]
      chord.forEach((f, n) => {
        const o = ctx.createOscillator()
        o.type = n === 0 ? "triangle" : "sine"
        o.frequency.value = n === 0 ? f / 2 : f
        wowG.connect(o.detune)
        const g = ctx.createGain()
        g.gain.setValueAtTime(0, t)
        g.gain.linearRampToValueAtTime(n === 0 ? 0.5 : 0.22, t + 0.05)
        g.gain.exponentialRampToValueAtTime(0.01, t + bar * 0.95)
        // the tape slows to a stop at the very end
        if (t + bar > end - 2) {
          o.frequency.setValueAtTime(n === 0 ? f / 2 : f, Math.max(t, end - 2))
          o.frequency.exponentialRampToValueAtTime((n === 0 ? f / 2 : f) * 0.4, end)
        }
        o.connect(g)
        g.connect(out)
        o.start(t)
        o.stop(Math.min(end, t + bar))
      })
    }
    wow.start(now)
    wow.stop(end)
  }

  /** Short rewind squeal for a time skip. */
  rewind() {
    if (!this.ctx) return
    const ctx = this.ctx
    const now = ctx.currentTime
    const o = ctx.createOscillator()
    o.type = "sawtooth"
    o.frequency.setValueAtTime(2400, now)
    o.frequency.exponentialRampToValueAtTime(400, now + 0.6)
    const f = ctx.createBiquadFilter()
    f.type = "bandpass"
    f.frequency.value = 1500
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.025, now)
    g.gain.linearRampToValueAtTime(0, now + 0.62)
    o.connect(f)
    f.connect(g)
    g.connect(this.master!)
    o.start(now)
    o.stop(now + 0.65)
  }

  /** A voice on a tape, through a small TV speaker: babble band-limited to a cheap cone. */
  tapeVoice(duration: number, distance = 3) {
    if (!this.ctx || !this.master) return
    const ctx = this.ctx
    const out = ctx.createGain()
    out.gain.value = 0.55 * Math.max(0.1, 1 - distance / 25)
    const hp = ctx.createBiquadFilter()
    hp.type = "highpass"
    hp.frequency.value = 450
    const lp = ctx.createBiquadFilter()
    lp.type = "lowpass"
    lp.frequency.value = 2600
    out.connect(hp)
    hp.connect(lp)
    lp.connect(this.master)
    lp.connect(this.reverbSend!)
    this.babble(out, duration)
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
      const x = i / 128 - 1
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
    this.voiceCache.clear()
    this.murmur = null
    this.murmurLevel = -1
    this.voiceLoading.clear()
    this.started = false
  }
}
