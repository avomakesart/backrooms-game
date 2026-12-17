import type { LevelId } from "./maze"

// Per-level presentation and rules. Generation lives in maze.ts (cells) and
// props.ts (set dressing); behaviour branches live in the engine.

export interface LevelDef {
  id: LevelId
  name: string
  subtitle: string
  /** the 3 things you collect on this level */
  collectible: { name: string; plural: string }
  objective: string
  /** wall/floor/ceiling tints and light/fog colours for normal (non-special) cells */
  colors: { wall: number; floor: number; ceil: number; light: number; fog: number }
  hemi: { sky: number; ground: number; intensity: number }
  exposure: number
  /** multiplier on fog density */
  fog: number
  /** point light colour + intensity for ceiling fixtures */
  fixture: { color: number; intensity: number; range: number }
  /** is there a ceiling light over this open cell? */
  hasLight(cx: number, cy: number): boolean
}

export const LEVELS: Record<LevelId, LevelDef> = {
  0: {
    id: 0,
    name: "Level 0",
    subtitle: "the lobby",
    collectible: { name: "tape", plural: "tapes" },
    objective: "find the tapes",
    colors: { wall: 0xffffff, floor: 0xffffff, ceil: 0xffffff, light: 0xfff4d2, fog: 0x9a8a4a },
    hemi: { sky: 0xfff1c8, ground: 0x6e5f2a, intensity: 1.15 },
    exposure: 1.05,
    fog: 1,
    fixture: { color: 0xfff2c8, intensity: 9, range: 13 },
    hasLight: (cx, cy) => (cx + cy) % 2 === 0,
  },
  1: {
    id: 1,
    name: "Level 1",
    subtitle: "habitable zone",
    collectible: { name: "keycard", plural: "keycards" },
    objective: "find the keycards",
    colors: { wall: 0xffffff, floor: 0xffffff, ceil: 0xffffff, light: 0xe2eaff, fog: 0x2b3034 },
    hemi: { sky: 0xb8c4d0, ground: 0x2a2c2e, intensity: 0.55 },
    exposure: 1.0,
    fog: 1.35,
    fixture: { color: 0xdce6ff, intensity: 11, range: 14 },
    // long strip lights in every other row, gaps in between
    hasLight: (cx, cy) => ((cy % 2) + 2) % 2 === 0 && ((cx % 3) + 3) % 3 !== 0,
  },
}

export const LAST_LEVEL: LevelId = 1

export function isLevelId(v: unknown): v is LevelId {
  return v === 0 || v === 1
}
