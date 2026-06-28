// Deterministic hashing + value noise so the infinite world is consistent
// no matter which direction the player wanders. Everything is seeded by the
// integer cell coordinates, so re-visiting an area regenerates identically.

let WORLD_SEED = 1337

export function setWorldSeed(seed: number) {
  WORLD_SEED = seed | 0
}

export function getWorldSeed() {
  return WORLD_SEED
}

// Fast integer hash -> float in [0,1)
export function hash2(x: number, y: number, salt = 0): number {
  let h = (x | 0) * 374761393 + (y | 0) * 668265263 + WORLD_SEED * 2147483647 + salt * 1274126177
  h = (h ^ (h >>> 13)) * 1274126177
  h = h ^ (h >>> 16)
  // force unsigned
  return (h >>> 0) / 4294967296
}

export function hash3(x: number, y: number, z: number, salt = 0): number {
  return hash2(x * 31 + z * 7, y * 17 + z * 13, salt)
}

function smooth(t: number) {
  return t * t * (3 - 2 * t)
}

// 2D value noise in [0,1]
export function valueNoise(x: number, y: number, salt = 0): number {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = x - x0
  const fy = y - y0
  const a = hash2(x0, y0, salt)
  const b = hash2(x0 + 1, y0, salt)
  const c = hash2(x0, y0 + 1, salt)
  const d = hash2(x0 + 1, y0 + 1, salt)
  const ux = smooth(fx)
  const uy = smooth(fy)
  const top = a + (b - a) * ux
  const bottom = c + (d - c) * ux
  return top + (bottom - top) * uy
}

// Fractal value noise (a couple octaves is plenty for region masking)
export function fbm(x: number, y: number, salt = 0): number {
  let v = 0
  let amp = 0.5
  let freq = 1
  for (let i = 0; i < 3; i++) {
    v += valueNoise(x * freq, y * freq, salt + i * 101) * amp
    amp *= 0.5
    freq *= 2
  }
  return v
}

// Mulberry32 PRNG for transient, non-spatial randomness (events, audio timing)
export function makeRng(seed: number) {
  let a = seed >>> 0
  return function () {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
