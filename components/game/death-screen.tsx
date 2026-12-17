"use client"

import { useEffect, useState } from "react"
import type { RunStats } from "@/lib/backrooms/engine"
import { formatTime } from "./format"

interface DeathScreenProps {
  stats: RunStats | null
  onRetry: () => void
  onQuit: () => void
}

export function DeathScreen({ stats, onRetry, onQuit }: DeathScreenProps) {
  const [show, setShow] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setShow(true), 900)
    return () => clearTimeout(t)
  }, [])

  return (
    <div className="crt fixed inset-0 flex flex-col items-center justify-center bg-black font-mono">
      <div className="static-noise pointer-events-none absolute inset-0 opacity-30" />
      <div className="absolute left-6 top-6 text-xs tracking-widest text-amber-100/50">■ STOP</div>
      {show && (
        <div className="relative z-10 flex flex-col items-center gap-6 px-6 text-center">
          <h1 className="vhs-text vhs-flicker text-4xl uppercase tracking-[0.3em] text-red-200/85 md:text-6xl">
            Signal lost
          </h1>
          {stats && (
            <p className="text-xs uppercase tracking-[0.3em] text-amber-100/40">
              level {stats.level} · {formatTime(stats.time)} recorded · {Math.round(stats.distance)} m ·{" "}
              {stats.level === 1 ? "keycards" : "tapes"} {stats.tapes}/3
            </p>
          )}
          <div className="mt-6 flex flex-col gap-3">
            <button
              onClick={onRetry}
              className="min-w-56 border border-amber-200/40 bg-amber-100/10 px-6 py-3 text-sm uppercase tracking-[0.25em] text-amber-100/90 transition-colors hover:bg-amber-100/20"
            >
              Rewind
            </button>
            <button
              onClick={onQuit}
              className="min-w-56 border border-amber-100/15 px-6 py-3 text-sm uppercase tracking-[0.25em] text-amber-100/50 transition-colors hover:border-amber-100/30 hover:text-amber-100/80"
            >
              Eject
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
