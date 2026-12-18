// Save-game persistence. The engine only produces/consumes `SaveData`; where it
// lives is behind `SaveStore`, so swapping localStorage for a remote DB later
// only means adding another implementation (likely async — see note below).

import { isDifficulty, type Difficulty } from "./difficulty"
import { isPuzzleState, type PuzzleState } from "./puzzle"
import { isLevelId } from "./levels"
import { isTvState, type TvState } from "./tv"
import { isStoryState, type StoryState } from "./story"
import type { LevelId } from "./maze"

export const SAVE_VERSION = 1

export type SavePhase = "explore" | "boss" | "final"

export interface SaveData {
  version: number
  savedAt: number // epoch ms
  seed: number // world seed — the maze is regenerated from it
  player: { x: number; z: number; yaw: number; pitch: number }
  health: number
  battery: number
  tapes: number
  /** "boss"/"final" means an encounter was in progress; it restarts on load */
  phase: SavePhase
  tape: { x: number; z: number } | null
  exit: { x: number; z: number } | null
  time: number
  distance: number
  /** keys of consumed pickups (almond water) */
  pickups: string[]
  difficulty: Difficulty
  /** fuse box / exit code progress; null for saves from before puzzles existed */
  puzzle: PuzzleState | null
  level: LevelId
  /** the broadcast (TV puzzle); null when absent */
  tv: TvState | null
  /** who's on the tapes, which were watched, who got out — carried across levels */
  story: StoryState | null
  /** Level 1 holding cell positions */
  holding: { x: number; z: number; rot: number }[] | null
}

export interface SaveStore {
  load(): SaveData | null
  save(data: SaveData): void
  clear(): void
}

const KEY = "backrooms:save"

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v)
}

function isPoint(v: unknown): v is { x: number; z: number } {
  const p = v as { x?: unknown; z?: unknown } | null
  return !!p && isFiniteNum(p.x) && isFiniteNum(p.z)
}

/** Validate untrusted JSON (old versions, manual edits, corrupted storage). */
export function parseSave(raw: unknown): SaveData | null {
  const d = raw as Partial<SaveData> | null
  if (!d || d.version !== SAVE_VERSION) return null
  const p = d.player as SaveData["player"] | undefined
  if (!p || !isFiniteNum(p.x) || !isFiniteNum(p.z) || !isFiniteNum(p.yaw) || !isFiniteNum(p.pitch)) return null
  if (!isFiniteNum(d.seed) || !isFiniteNum(d.health) || !isFiniteNum(d.battery)) return null
  if (!isFiniteNum(d.tapes) || d.tapes < 0 || d.tapes > 3) return null
  if (d.phase !== "explore" && d.phase !== "boss" && d.phase !== "final") return null
  if (d.tape !== null && !isPoint(d.tape)) return null
  if (d.exit !== null && !isPoint(d.exit)) return null
  return {
    version: SAVE_VERSION,
    savedAt: isFiniteNum(d.savedAt) ? d.savedAt : Date.now(),
    seed: d.seed | 0,
    player: { x: p.x, z: p.z, yaw: p.yaw, pitch: p.pitch },
    health: Math.min(100, Math.max(1, d.health)),
    battery: Math.min(1, Math.max(0, d.battery)),
    tapes: Math.floor(d.tapes),
    phase: d.phase,
    tape: d.tape ?? null,
    exit: d.exit ?? null,
    time: isFiniteNum(d.time) ? d.time : 0,
    distance: isFiniteNum(d.distance) ? d.distance : 0,
    // optional: saves from before pickups existed simply have none consumed
    // saves from before difficulty existed were Normal
    difficulty: isDifficulty(d.difficulty) ? d.difficulty : "normal",
    puzzle: isPuzzleState(d.puzzle) ? d.puzzle : null,
    level: isLevelId(d.level) ? d.level : 0,
    tv: isTvState(d.tv) ? d.tv : null,
    story: isStoryState(d.story) ? d.story : null,
    holding:
      Array.isArray(d.holding) &&
      d.holding.every((h) => h && isFiniteNum(h.x) && isFiniteNum(h.z) && isFiniteNum(h.rot))
        ? d.holding.slice(0, 3)
        : null,
    pickups: Array.isArray(d.pickups) ? d.pickups.filter((k): k is string => typeof k === "string").slice(0, 5000) : [],
  }
}

/**
 * localStorage, not sessionStorage: sessionStorage is wiped when the tab closes,
 * which defeats "come back tomorrow and continue". Storage can throw (Safari
 * private mode, quota, disabled cookies), so every call is guarded.
 */
export class LocalSaveStore implements SaveStore {
  constructor(private key = KEY) {}

  load(): SaveData | null {
    try {
      const raw = window.localStorage.getItem(this.key)
      return raw ? parseSave(JSON.parse(raw)) : null
    } catch {
      return null
    }
  }

  save(data: SaveData) {
    try {
      window.localStorage.setItem(this.key, JSON.stringify(data))
    } catch {
      // storage unavailable — the run simply isn't persisted
    }
  }

  clear() {
    try {
      window.localStorage.removeItem(this.key)
    } catch {}
  }
}

// Note for a future DB-backed store: make the interface async (Promise-returning)
// and keep LocalSaveStore as an offline cache that syncs up when possible.
export const saveStore: SaveStore = new LocalSaveStore()
