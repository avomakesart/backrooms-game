"use client"

import { useEffect, useRef, useState, useCallback } from "react"
import { BackroomsEngine, type EngineSettings, type HudState, type RunStats } from "@/lib/backrooms/engine"
import { saveStore, type SaveData } from "@/lib/backrooms/save"
import type { Difficulty } from "@/lib/backrooms/difficulty"
import type { LevelId } from "@/lib/backrooms/maze"
import type { StoryState } from "@/lib/backrooms/story"
import { VideoWindow } from "./video-window"
import { Hud } from "./hud"
import { TouchControls } from "./touch-controls"
import { PauseOverlay } from "./pause-overlay"
import { isTouchDevice, lockRecentlyRequested } from "./pointer-lock"

interface GameCanvasProps {
  settings: EngineSettings
  /** resume from this save; null starts a fresh run */
  initialSave: SaveData | null
  /** used for new runs; a save carries its own */
  difficulty: Difficulty
  /** level for new runs (a save carries its own), and stats carried over from the previous level */
  level: LevelId
  carry: { time: number; distance: number; story?: StoryState } | null
  onExit: (stats: RunStats) => void
  onDeath: (stats: RunStats) => void
  onQuit: () => void
  onOpenSettings: () => void
}

export function GameCanvas({
  settings,
  initialSave,
  difficulty,
  level,
  carry,
  onExit,
  onDeath,
  onQuit,
  onOpenSettings,
}: GameCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const engineRef = useRef<BackroomsEngine | null>(null)
  const [locked, setLocked] = useState(false)
  // true while a lock requested by the Start/Continue click is still settling — avoids flashing the overlay
  const [awaitingLock, setAwaitingLock] = useState(() => lockRecentlyRequested())
  const [started, setStarted] = useState(false)
  const [isTouch, setIsTouch] = useState(false)
  const [hud, setHud] = useState<HudState | null>(null)
  const [chasing, setChasing] = useState(false)
  const [hurtFlash, setHurtFlash] = useState(0)
  const [bossIntro, setBossIntro] = useState<{ name: string; subtitle: string } | null>(null)
  const [eventText, setEventText] = useState<string | null>(null)
  const eventTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const introTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hurtTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // keep the latest callbacks without recreating the engine
  const cbRef = useRef({ onExit, onDeath })
  cbRef.current = { onExit, onDeath }

  useEffect(() => {
    if (!containerRef.current) return
    const touch = isTouchDevice()
    setIsTouch(touch)

    const engine = new BackroomsEngine(
      containerRef.current,
      settings,
      {
        onSave: (data) => saveStore.save(data),
        onHud: (s) => setHud(s),
        onExit: (stats) => {
        // give the cursor back — the next screen has buttons
        if (document.pointerLockElement) document.exitPointerLock()
        cbRef.current.onExit(stats)
      },
        onDeath: (stats) => {
          if (document.pointerLockElement) document.exitPointerLock()
          cbRef.current.onDeath(stats)
        },
        onChaseChange: (a) => setChasing(a),
        onDamage: () => {
          setHurtFlash(1)
          if (hurtTimerRef.current) clearTimeout(hurtTimerRef.current)
          hurtTimerRef.current = setTimeout(() => setHurtFlash(0), 120)
        },
        onBossIntro: (name, subtitle) => {
          setBossIntro({ name, subtitle })
          if (introTimerRef.current) clearTimeout(introTimerRef.current)
          introTimerRef.current = setTimeout(() => setBossIntro(null), 3400)
        },
        onEvent: (label) => {
          setEventText(label)
          if (eventTimerRef.current) clearTimeout(eventTimerRef.current)
          eventTimerRef.current = setTimeout(() => setEventText(null), 2600)
        },
      },
      initialSave,
      difficulty,
      level,
      carry,
    )
    engineRef.current = engine
    if (process.env.NODE_ENV === "development") {
      ;(window as unknown as { __engine?: BackroomsEngine }).__engine = engine
    }
    engine.start()

    const onKeyDown = (e: KeyboardEvent) => engine.onKeyDown(e)
    const onKeyUp = (e: KeyboardEvent) => engine.onKeyUp(e)
    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("keyup", onKeyUp)

    // persist when the tab is hidden or closed (mobile browsers rarely fire unload)
    const onHide = () => {
      if (document.visibilityState === "hidden") engine.saveNow()
    }
    const onUnload = () => engine.saveNow()
    document.addEventListener("visibilitychange", onHide)
    window.addEventListener("pagehide", onUnload)

    if (touch) {
      engine.setPaused(false)
      setLocked(true)
    } else {
      engine.setPaused(true)
    }

    return () => {
      window.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("keyup", onKeyUp)
      document.removeEventListener("visibilitychange", onHide)
      window.removeEventListener("pagehide", onUnload)
      for (const r of [eventTimerRef, introTimerRef, hurtTimerRef]) if (r.current) clearTimeout(r.current)
      engine.dispose()
      engineRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    engineRef.current?.updateSettings(settings)
  }, [settings])

  useEffect(() => {
    if (isTouch) return
    const onMove = (e: MouseEvent) => engineRef.current?.onMouseMove(e)
    const onLockChange = () => {
      // the lock may be held by the page root (requested from the Start click) or by the canvas
      const isLocked = document.pointerLockElement !== null
      setLocked(isLocked)
      if (isLocked) {
        setStarted(true)
        setAwaitingLock(false)
      }
      engineRef.current?.setPaused(!isLocked)
      if (isLocked) {
        document.addEventListener("mousemove", onMove)
      } else {
        document.removeEventListener("mousemove", onMove)
        engineRef.current?.clearKeys()
      }
    }
    document.addEventListener("pointerlockchange", onLockChange)
    // the lock may already be active by the time we mount
    onLockChange()
    // if it was denied or never arrives, fall back to the click-to-begin overlay
    const fallback = setTimeout(() => setAwaitingLock(false), 1500)
    return () => {
      clearTimeout(fallback)
      document.removeEventListener("pointerlockchange", onLockChange)
      document.removeEventListener("mousemove", onMove)
    }
  }, [isTouch])

  const requestLock = useCallback(() => {
    engineRef.current?.audio.resume()
    containerRef.current?.requestPointerLock()
  }, [])

  const handleTouchMove = useCallback((x: number, y: number) => engineRef.current?.setTouchMove(x, y), [])
  const handleLook = useCallback((dx: number, dy: number) => engineRef.current?.applyLook(dx, dy), [])
  const handleSprint = useCallback((v: boolean) => engineRef.current?.setSprint(v), [])
  const handleCrouch = useCallback((v: boolean) => engineRef.current?.setCrouch(v), [])
  const handleFlashlight = useCallback(() => engineRef.current?.toggleFlashlight(), [])
  const handleUse = useCallback(() => engineRef.current?.interact(), [])
  const getVideoCanvas = useCallback(() => engineRef.current?.getVideoCanvas() ?? null, [])
  const handleKeypadDigit = useCallback((d: number) => engineRef.current?.keypadPress(d), [])
  const handleKeypadBack = useCallback(() => engineRef.current?.keypadBackspace(), [])
  const handleKeypadClose = useCallback(() => engineRef.current?.closeKeypad(), [])

  return (
    <div className="fixed inset-0 bg-black">
      <div ref={containerRef} className="absolute inset-0 cursor-none" />

      <Hud
        state={hud}
        chasing={chasing}
        hurtFlash={hurtFlash}
        bossIntro={bossIntro}
        isTouch={isTouch}
        onUse={handleUse}
        onKeypadDigit={handleKeypadDigit}
        onKeypadBack={handleKeypadBack}
        onKeypadClose={handleKeypadClose}
      />

      {hud?.video && <VideoWindow tape={hud.video.tape} getCanvas={getVideoCanvas} />}

      {eventText && (
        <div className="vhs-text pointer-events-none absolute bottom-24 left-1/2 z-30 -translate-x-1/2 font-mono text-sm uppercase tracking-[0.3em] text-amber-100/50">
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

      {!isTouch && !locked && !awaitingLock && (
        <PauseOverlay starting={!started} onResume={requestLock} onSettings={onOpenSettings} onQuit={onQuit} />
      )}
    </div>
  )
}
