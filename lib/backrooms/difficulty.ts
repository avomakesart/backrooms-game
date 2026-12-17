// Difficulty presets. Chosen when a new run starts and stored in the save, so a
// run keeps its difficulty across Continue/Rewind.

export type Difficulty = "easy" | "normal" | "nightmare"

export interface DifficultyParams {
  label: string
  blurb: string
  /** multiplier on every monster's movement speed */
  monsterSpeed: number
  /** multiplier on damage the player takes */
  damage: number
  /** multiplier on how far the Howler can hear you */
  hearing: number
  /** health regen per second once you've been left alone */
  regen: number
  batteryDrain: number
  batteryRecharge: number
  /** fraction of almond water bottles that exist (0..1) */
  almondChance: number
  almondHeal: number
  /** reaction windows (lunge wind-up, grin blink) are multiplied by this */
  reaction: number
  /** enables predictive / flanking / ambush behaviour in the bosses */
  smart: boolean
  /** what a wrong exit code costs: nothing / the Stretched Man comes / it also hurts */
  wrongCode: "none" | "alert" | "hurt"
}

export const DIFFICULTIES: Record<Difficulty, DifficultyParams> = {
  easy: {
    label: "Easy",
    blurb: "slower monsters, more almond water, fast recovery",
    monsterSpeed: 0.85,
    damage: 0.6,
    hearing: 0.7,
    regen: 6,
    batteryDrain: 0.7,
    batteryRecharge: 1.3,
    almondChance: 1,
    almondHeal: 35,
    reaction: 1.4,
    smart: false,
    wrongCode: "none",
  },
  normal: {
    label: "Normal",
    blurb: "the intended experience",
    monsterSpeed: 1,
    damage: 1,
    hearing: 1,
    regen: 4,
    batteryDrain: 1,
    batteryRecharge: 1,
    almondChance: 1,
    almondHeal: 25,
    reaction: 1,
    smart: false,
    wrongCode: "alert",
  },
  nightmare: {
    label: "Nightmare",
    blurb: "they think. they cut you off. no regeneration.",
    monsterSpeed: 1.15,
    damage: 1.35,
    hearing: 1.35,
    regen: 0,
    batteryDrain: 1.6,
    batteryRecharge: 0.6,
    almondChance: 0.45,
    almondHeal: 20,
    reaction: 0.7,
    smart: true,
    wrongCode: "hurt",
  },
}

export function isDifficulty(v: unknown): v is Difficulty {
  return v === "easy" || v === "normal" || v === "nightmare"
}
