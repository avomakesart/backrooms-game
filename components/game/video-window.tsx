"use client"

import { useEffect, useRef } from "react"
import { PEOPLE } from "@/lib/backrooms/story"

interface VideoWindowProps {
  tape: number
  /** the engine draws the tape into its own canvas; we just mirror it, larger */
  getCanvas: () => HTMLCanvasElement | null
}

/** Playback mirrored big enough to read — the game keeps running behind it. */
export function VideoWindow({ tape, getCanvas }: VideoWindowProps) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    let raf = 0
    const draw = () => {
      const src = getCanvas()
      const dst = ref.current?.getContext("2d")
      if (src && dst) dst.drawImage(src, 0, 0, dst.canvas.width, dst.canvas.height)
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [getCanvas])

  return (
    <div className="pointer-events-none absolute right-5 top-1/2 z-30 -translate-y-1/2 border border-amber-100/20 bg-black/70 p-2 font-mono">
      <canvas ref={ref} width={320} height={240} className="block h-[180px] w-[240px] md:h-[240px] md:w-[320px]" />
      <div className="mt-1 text-[10px] uppercase tracking-[0.3em] text-amber-100/40">
        tape {tape + 1} · {PEOPLE[tape].label.split(" · ")[1]}
      </div>
    </div>
  )
}
