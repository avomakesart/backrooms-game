"use client"

import { useState, useCallback } from "react"
import dynamic from "next/dynamic"
import type { EngineSettings, RunStats } from "@/lib/backrooms/engine"
import { TitleScreen } from "@/components/game/title-screen"
import { SettingsScreen } from "@/components/game/settings-screen"
import { EndingScreen } from "@/components/game/ending-screen"
import { DeathScreen } from "@/components/game/death-screen"

// engine touches window/WebGL — load client-only
const GameCanvas = dynamic(() => import("@/components/game/game-canvas").then((m) => m.GameCanvas), {
  ssr: false,
})

type Screen = "title" | "game" | "ending" | "death"

const DEFAULT_SETTINGS: EngineSettings = {
  volume: 0.8,
  sensitivity: 1,
  quality: "high",
  vhs: true,
  motionBlur: true,
}

export default function Page() {
  const [screen, setScreen] = useState<Screen>("title")
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settings, setSettings] = useState<EngineSettings>(DEFAULT_SETTINGS)
  const [stats, setStats] = useState<RunStats | null>(null)
  // bump to force a fresh GameCanvas (new run) on retry
  const [runId, setRunId] = useState(0)

  const quitToTitle = useCallback(() => {
    setSettingsOpen(false)
    setScreen("title")
  }, [])
  const startRun = useCallback(() => {
    setRunId((n) => n + 1)
    setScreen("game")
  }, [])

  return (
    <main className="h-dvh w-screen overflow-hidden bg-black">
      {screen === "title" && (
        <TitleScreen onStart={startRun} onSettings={() => setSettingsOpen(true)} onQuit={quitToTitle} />
      )}

      {/* the game stays mounted while settings are open so the run isn't lost */}
      {screen === "game" && (
        <GameCanvas
          key={runId}
          settings={settings}
          onExit={(s) => {
            setStats(s)
            setScreen("ending")
          }}
          onDeath={(s) => {
            setStats(s)
            setScreen("death")
          }}
          onQuit={quitToTitle}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      )}

      {settingsOpen && (
        <div className="fixed inset-0 z-[60]">
          <SettingsScreen settings={settings} onChange={setSettings} onBack={() => setSettingsOpen(false)} />
        </div>
      )}

      {screen === "ending" && <EndingScreen stats={stats} onDone={quitToTitle} />}
      {screen === "death" && <DeathScreen stats={stats} onRetry={startRun} onQuit={quitToTitle} />}
    </main>
  )
}
