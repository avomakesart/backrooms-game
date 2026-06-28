"use client"

import { useEffect, useRef, useState, useCallback } from "react"
import { BackroomsEngine, type EngineSettings } from "@/lib/backrooms/engine"
import { Hud } from "./hud"
import { TouchControls } from "./touch-controls"
import { PauseOverlay } from "./pause-overlay"

interface GameCanvasProps {
  settings: EngineSettings
  onExit: () => void
  onQuit: () => void
  onOpenSettings: () => void
}

export function GameCanvas({ settings, onExit, onQuit, onOpenSettings }: GameCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const engineRef = useRef<BackroomsEngine | null>(null)
  const [locked, setLocked] = useState(false)
  const [isTouch, setIsTouch] = useState(false)
  const [stamina, setStamina] = useState(100)
  const [chasing, setChasing] = useState(false)
  const [eventText, setEventText] = useState<string | null>(null)
  const eventTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // create engine once
  useEffect(() => {
    if (!containerRef.current) return
    const touch = typeof window !== "undefined" && ("ontouchstart" in window || navigator.maxTouchPoints > 0)
    setIsTouch(touch)

    const engine = new BackroomsEngine(containerRef.current, settings, {
      onStamina: (v) => setStamina(v),
      onExit: () => onExit(),
      onChaseChange: (a) => setChasing(a),
      onEvent: (label) => {
        setEventText(label)
        if (eventTimerRef.current) clearTimeout(eventTimerRef.current)
        eventTimerRef.current = setTimeout(() => setEventText(null), 2600)
      },
    })
    engineRef.current = engine
    engine.start()

    const onKeyDown = (e: KeyboardEvent) => engine.onKeyDown(e)
    const onKeyUp = (e: KeyboardEvent) => engine.onKeyUp(e)
    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("keyup", onKeyUp)

    if (touch) {
      // touch devices: run immediately, no pointer lock
      engine.setPaused(false)
      setLocked(true)
    } else {
      engine.setPaused(true)
    }

    return () => {
      window.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("keyup", onKeyUp)
      engine.dispose()
      engineRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // react to settings changes
  useEffect(() => {
    engineRef.current?.updateSettings(settings)
  }, [settings])

  // pointer lock handling (desktop)
  useEffect(() => {
    if (isTouch) return
    const onMove = (e: MouseEvent) => engineRef.current?.onMouseMove(e)
    const onLockChange = () => {
      const isLocked = document.pointerLockElement === containerRef.current
      setLocked(isLocked)
      engineRef.current?.setPaused(!isLocked)
      if (isLocked) {
        document.addEventListener("mousemove", onMove)
      } else {
        document.removeEventListener("mousemove", onMove)
        engineRef.current?.clearKeys()
      }
    }
    document.addEventListener("pointerlockchange", onLockChange)
    return () => {
      document.removeEventListener("pointerlockchange", onLockChange)
      document.removeEventListener("mousemove", onMove)
    }
  }, [isTouch])

  const requestLock = useCallback(() => {
    containerRef.current?.requestPointerLock()
  }, [])

  // touch handlers
  const handleTouchMove = useCallback((x: number, y: number) => {
    engineRef.current?.setTouchMove(x, y)
  }, [])
  const handleLook = useCallback((dx: number, dy: number) => {
    engineRef.current?.applyLook(dx, dy)
  }, [])
  const handleSprint = useCallback((v: boolean) => engineRef.current?.setSprint(v), [])
  const handleCrouch = useCallback((v: boolean) => engineRef.current?.setCrouch(v), [])
  const handleFlashlight = useCallback(() => engineRef.current?.toggleFlashlight(), [])

  return (
    <div className="fixed inset-0 bg-black">
      <div ref={containerRef} className="absolute inset-0 cursor-none" />

      <Hud stamina={stamina} chasing={chasing} />

      {/* event subtitle */}
      {eventText && (
        <div className="pointer-events-none absolute bottom-24 left-1/2 z-30 -translate-x-1/2 font-mono text-sm text-amber-100/40 vhs-text">
          {eventText}
        </div>
      )}

      {isTouch && locked && (
        <TouchControls
          onMove={handleTouchMove}
          onLook={handleLook}
          onSprint={handleSprint}
          onCrouch={handleCrouch}
          onFlashlight={handleFlashlight}
        />
      )}

      {/* desktop: click to lock / pause overlay */}
      {!isTouch && !locked && (
        <PauseOverlay onResume={requestLock} onSettings={onOpenSettings} onQuit={onQuit} />
      )}
    </div>
  )
}
