"use client"

import { useEffect, useState } from "react"
import type { SaveData } from "@/lib/backrooms/save"
import { formatTime } from "./format"

interface TitleScreenProps {
  savedRun: SaveData | null
  onContinue: () => void
  onStart: () => void
  onSettings: () => void
  onQuit: () => void
}

export function TitleScreen({ savedRun, onContinue, onStart, onSettings, onQuit }: TitleScreenProps) {
  const [time, setTime] = useState("")

  useEffect(() => {
    const tick = () => {
      const d = new Date()
      const hh = String(d.getHours()).padStart(2, "0")
      const mm = String(d.getMinutes()).padStart(2, "0")
      const ss = String(d.getSeconds()).padStart(2, "0")
      setTime(`${hh}:${mm}:${ss}`)
    }
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [])

  return (
    <div className="crt fixed inset-0 flex flex-col items-center justify-center bg-[#0a0a07] font-mono">
      {/* faint yellow wallpaper wash */}
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_40%,rgba(180,160,70,0.12),transparent_60%)]" />

      {/* REC indicator */}
      <div className="absolute left-6 top-6 flex items-center gap-2 text-amber-100/70">
        <span className="h-3 w-3 animate-pulse rounded-full bg-red-600" />
        <span className="text-xs tracking-widest">REC</span>
      </div>
      <div className="absolute right-6 top-6 text-xs tracking-widest text-amber-100/70">{time}</div>
      <div className="absolute bottom-6 left-6 text-xs tracking-widest text-amber-100/50">SP · LP · EP</div>
      <div className="absolute bottom-6 right-6 text-xs tracking-widest text-amber-100/50">▶ PLAY</div>

      <div className="relative z-10 flex flex-col items-center">
        <p className="mb-3 text-xs uppercase tracking-[0.5em] text-amber-100/40 vhs-flicker">level 0</p>
        <h1 className="title-jitter vhs-text text-balance text-center text-6xl font-bold uppercase tracking-tight text-amber-100/90 md:text-8xl">
          The Backrooms
        </h1>
        <p className="mt-4 max-w-md text-balance text-center text-sm leading-relaxed text-amber-100/40">
          You noclipped out of reality. The hum of fluorescent lights stretches on forever.
        </p>
        <p className="mt-3 max-w-md text-balance text-center text-[11px] uppercase leading-relaxed tracking-[0.25em] text-red-200/40">
          Recover 3 tapes. Each one wakes something up.
        </p>

        <div className="mt-12 flex flex-col items-center gap-1">
          {savedRun && (
            <>
              <MenuButton label="Continue" onClick={onContinue} />
              <p className="-mt-1 mb-2 text-[10px] uppercase tracking-[0.3em] text-amber-100/30">
                tape {savedRun.tapes}/3 · {formatTime(savedRun.time)} recorded
              </p>
            </>
          )}
          <MenuButton label={savedRun ? "New Game" : "Start Game"} onClick={onStart} />
          <MenuButton label="Settings" onClick={onSettings} />
          <MenuButton label="Quit" onClick={onQuit} />
        </div>
      </div>

      <p className="absolute bottom-16 left-1/2 -translate-x-1/2 text-center text-[10px] uppercase tracking-[0.3em] text-amber-100/25">
        wear headphones · play in the dark
      </p>
    </div>
  )
}

function MenuButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="group flex items-center gap-3 px-6 py-2 text-lg uppercase tracking-[0.3em] text-amber-100/55 transition-colors hover:text-amber-100"
    >
      <span className="opacity-0 transition-opacity group-hover:opacity-100">{">"}</span>
      {label}
    </button>
  )
}
