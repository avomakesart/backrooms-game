"use client"

import { useEffect, useState } from "react"
import type { LevelId } from "@/lib/backrooms/maze"
import { LEVELS } from "@/lib/backrooms/levels"

interface LevelTransitionProps {
  level: LevelId
  /** must start the run from the click itself (pointer lock needs the gesture) */
  onEnter: () => void
}

export function LevelTransition({ level, onEnter }: LevelTransitionProps) {
  const [step, setStep] = useState(0)
  useEffect(() => {
    const t1 = setTimeout(() => setStep(1), 1200)
    const t2 = setTimeout(() => setStep(2), 3200)
    return () => {
      clearTimeout(t1)
      clearTimeout(t2)
    }
  }, [])
  const def = LEVELS[level]

  return (
    <div className="crt fixed inset-0 flex flex-col items-center justify-center bg-black font-mono">
      <div className="static-noise pointer-events-none absolute inset-0 opacity-20" />
      <div className="absolute left-6 top-6 flex items-center gap-2 text-amber-100/60">
        <span className="h-3 w-3 animate-pulse rounded-full bg-red-600" />
        <span className="text-xs tracking-widest">REC</span>
      </div>
      {/* content sits above the CRT overlay so the button is clickable */}
      <div className="relative z-10 flex flex-col items-center">
        <p className="mb-6 text-xs uppercase tracking-[0.4em] text-amber-100/40">you noclipped again</p>
        {step >= 1 && (
          <>
            <h1 className="vhs-text vhs-flicker text-5xl uppercase tracking-[0.3em] text-slate-100/85 md:text-7xl">
              {def.name}
            </h1>
            <p className="mt-4 text-sm uppercase tracking-[0.5em] text-slate-200/50">{def.subtitle}</p>
          </>
        )}
        {step >= 2 && (
          <div className="mt-12 flex flex-col items-center gap-4">
            <p className="max-w-sm text-balance text-center text-[11px] uppercase leading-relaxed tracking-[0.25em] text-red-200/45">
              Find 3 {def.collectible.plural}. The people from the tapes are locked in down here. Something here learned
              to talk.
            </p>
            <button
              onClick={onEnter}
              className="min-w-56 border border-amber-200/40 bg-amber-100/10 px-6 py-3 text-sm uppercase tracking-[0.25em] text-amber-100/90 transition-colors hover:bg-amber-100/20"
            >
              Keep recording
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
