"use client"

import { useEffect, useState } from "react"
import type { RunStats } from "@/lib/backrooms/engine"
import { formatTime } from "./format"
import { PEOPLE } from "@/lib/backrooms/story"

interface EndingScreenProps {
  stats: RunStats | null
  onDone: () => void
}

function rescuedNames(stats: RunStats | null) {
  return stats ? PEOPLE.filter((_, i) => stats.story.rescued[i]).map((p) => p.name) : []
}

function headline(stats: RunStats | null) {
  const n = rescuedNames(stats).length
  if (n === PEOPLE.length) return "Nobody stays behind."
  if (n > 0) return "Not everyone made it out."
  return "You shouldn't have left alone."
}

function epilogue(stats: RunStats) {
  const names = rescuedNames(stats)
  const left = PEOPLE.filter((_, i) => !stats.story.rescued[i]).map((p) => p.name)
  const list = (a: string[]) => (a.length <= 1 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`)
  if (!names.length) return `The elevator doors close. Somewhere below, ${list(left)} keep recording.`
  if (!left.length) return `${list(names)} ride up with you. None of you look at the floor numbers.`
  return `${list(names)} ride${names.length === 1 ? "s" : ""} up with you. ${list(left)} ${left.length === 1 ? "is" : "are"} still down there, still recording.`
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
          {headline(stats)}
        </h1>
      )}
      {step >= 2 && stats && (
        <p className="mt-6 max-w-lg text-balance px-6 text-center text-sm leading-relaxed text-amber-100/50">
          {epilogue(stats)}
        </p>
      )}
      {step >= 2 && stats && (
        <p className="mt-8 text-xs uppercase tracking-[0.3em] text-amber-100/40">
          {formatTime(stats.time)} recorded · {Math.round(stats.distance)} m walked · escaped level {stats.level}
        </p>
      )}
    </div>
  )
}
