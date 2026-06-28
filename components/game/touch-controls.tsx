"use client"

import { useRef, useState } from "react"

interface TouchControlsProps {
  onMove: (x: number, y: number) => void
  onLook: (dx: number, dy: number) => void
  onSprint: (v: boolean) => void
  onCrouch: (v: boolean) => void
  onFlashlight: () => void
}

const JOY_RADIUS = 56

export function TouchControls({ onMove, onLook, onSprint, onCrouch, onFlashlight }: TouchControlsProps) {
  const joyId = useRef<number | null>(null)
  const joyOrigin = useRef({ x: 0, y: 0 })
  const [knob, setKnob] = useState({ x: 0, y: 0, active: false })
  const lookId = useRef<number | null>(null)
  const lookLast = useRef({ x: 0, y: 0 })
  const [crouch, setCrouch] = useState(false)

  const handleStart = (e: React.TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) {
      if (t.clientX < window.innerWidth / 2 && joyId.current === null) {
        joyId.current = t.identifier
        joyOrigin.current = { x: t.clientX, y: t.clientY }
        setKnob({ x: 0, y: 0, active: true })
      } else if (t.clientX >= window.innerWidth / 2 && lookId.current === null) {
        lookId.current = t.identifier
        lookLast.current = { x: t.clientX, y: t.clientY }
      }
    }
  }

  const handleMove = (e: React.TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier === joyId.current) {
        let dx = t.clientX - joyOrigin.current.x
        let dy = t.clientY - joyOrigin.current.y
        const len = Math.hypot(dx, dy)
        if (len > JOY_RADIUS) {
          dx = (dx / len) * JOY_RADIUS
          dy = (dy / len) * JOY_RADIUS
        }
        setKnob({ x: dx, y: dy, active: true })
        onMove(dx / JOY_RADIUS, dy / JOY_RADIUS)
      } else if (t.identifier === lookId.current) {
        const dx = t.clientX - lookLast.current.x
        const dy = t.clientY - lookLast.current.y
        lookLast.current = { x: t.clientX, y: t.clientY }
        onLook(dx * 1.6, dy * 1.6)
      }
    }
  }

  const handleEnd = (e: React.TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier === joyId.current) {
        joyId.current = null
        setKnob({ x: 0, y: 0, active: false })
        onMove(0, 0)
      } else if (t.identifier === lookId.current) {
        lookId.current = null
      }
    }
  }

  return (
    <div
      className="absolute inset-0 z-30 touch-none select-none"
      onTouchStart={handleStart}
      onTouchMove={handleMove}
      onTouchEnd={handleEnd}
      onTouchCancel={handleEnd}
    >
      {/* movement joystick */}
      <div
        className="absolute bottom-10 left-10 flex items-center justify-center rounded-full border border-amber-100/15 bg-black/20"
        style={{ width: JOY_RADIUS * 2, height: JOY_RADIUS * 2, opacity: knob.active ? 0.9 : 0.4 }}
      >
        <div
          className="rounded-full bg-amber-100/30"
          style={{ width: 44, height: 44, transform: `translate(${knob.x}px, ${knob.y}px)` }}
        />
      </div>

      {/* action buttons */}
      <div className="absolute bottom-10 right-8 flex flex-col gap-3">
        <button
          onPointerDown={() => onSprint(true)}
          onPointerUp={() => onSprint(false)}
          onPointerLeave={() => onSprint(false)}
          className="h-16 w-16 rounded-full border border-amber-100/20 bg-black/30 font-mono text-[10px] uppercase tracking-widest text-amber-100/60 active:bg-amber-100/20"
        >
          Run
        </button>
        <button
          onPointerDown={() => {
            const v = !crouch
            setCrouch(v)
            onCrouch(v)
          }}
          className={`h-16 w-16 rounded-full border font-mono text-[10px] uppercase tracking-widest active:bg-amber-100/20 ${
            crouch ? "border-amber-200/50 bg-amber-100/20 text-amber-100/90" : "border-amber-100/20 bg-black/30 text-amber-100/60"
          }`}
        >
          Crouch
        </button>
        <button
          onPointerDown={onFlashlight}
          className="h-16 w-16 rounded-full border border-amber-100/20 bg-black/30 font-mono text-[10px] uppercase tracking-widest text-amber-100/60 active:bg-amber-100/20"
        >
          Light
        </button>
      </div>
    </div>
  )
}
