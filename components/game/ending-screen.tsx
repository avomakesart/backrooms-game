"use client"

import { useEffect, useState } from "react"

interface EndingScreenProps {
  onDone: () => void
}

export function EndingScreen({ onDone }: EndingScreenProps) {
  const [show, setShow] = useState(false)

  useEffect(() => {
    const t1 = setTimeout(() => setShow(true), 1400)
    const t2 = setTimeout(() => onDone(), 9000)
    return () => {
      clearTimeout(t1)
      clearTimeout(t2)
    }
  }, [onDone])

  return (
    <div className="crt fixed inset-0 flex items-center justify-center bg-black font-mono">
      <div className="absolute left-6 top-6 flex items-center gap-2 text-amber-100/60">
        <span className="h-3 w-3 animate-pulse rounded-full bg-red-600" />
        <span className="text-xs tracking-widest">REC</span>
      </div>
      {show && (
        <h1 className="vhs-text vhs-flicker text-balance px-6 text-center text-3xl uppercase tracking-[0.25em] text-amber-100/85 md:text-5xl">
          You shouldn&apos;t have left.
        </h1>
      )}
    </div>
  )
}
