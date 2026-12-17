"use client"

import { useEffect, useState } from "react"
import type { RunStats } from "@/lib/backrooms/engine"
import { formatTime } from "./format"

interface EndingScreenProps {
  stats: RunStats | null
  onDone: () => void
}

export function EndingScreen({ stats, onDone }: EndingScreenProps) {
  const [step, setStep] = useState(0)

  useEffect(() => {
    const t1 = setTimeout(() => setStep(1), 1400)
    const t2 = setTimeout(() => setStep(2), 4200)
    const t3 = setTimeout(() => onDone(), 14000)
    return () => {
      clearTimeout(t1)
      clearTimeout(t2)
      clearTimeout(t3)
    }
  }, [onDone])

  return (
    <div className="crt fixed inset-0 flex flex-col items-center justify-center bg-black font-mono" onClick={onDone}>
      <div className="absolute left-6 top-6 flex items-center gap-2 text-amber-100/60">
        <span className="h-3 w-3 animate-pulse rounded-full bg-red-600" />
        <span className="text-xs tracking-widest">REC</span>
      </div>
      {step >= 1 && (
        <h1 className="vhs-text vhs-flicker text-balance px-6 text-center text-3xl uppercase tracking-[0.25em] text-amber-100/85 md:text-5xl">
          You shouldn&apos;t have left.
        </h1>
      )}
      {step >= 2 && stats && (
        <p className="mt-8 text-xs uppercase tracking-[0.3em] text-amber-100/40">
          {formatTime(stats.time)} recorded · {Math.round(stats.distance)} m walked · escaped level {stats.level}
        </p>
      )}
    </div>
  )
}
