"use client"

import { useState, useCallback, useEffect } from "react"
import dynamic from "next/dynamic"
import type { EngineSettings, RunStats } from "@/lib/backrooms/engine"
import { saveStore, type SaveData } from "@/lib/backrooms/save"
import type { Difficulty } from "@/lib/backrooms/difficulty"
import { TitleScreen } from "@/components/game/title-screen"
import { SettingsScreen } from "@/components/game/settings-screen"
import { EndingScreen } from "@/components/game/ending-screen"
import { DeathScreen } from "@/components/game/death-screen"
import { requestGameLock } from "@/components/game/pointer-lock"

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
  const [initialSave, setInitialSave] = useState<SaveData | null>(null)
  const [difficulty, setDifficulty] = useState<Difficulty>("normal")
  // read storage after mount so server and client render the same markup
  const [savedRun, setSavedRun] = useState<SaveData | null>(null)

  const refreshSave = useCallback(() => setSavedRun(saveStore.load()), [])
  useEffect(() => {
    refreshSave()
  }, [refreshSave])

  const quitToTitle = useCallback(() => {
    setSettingsOpen(false)
    refreshSave()
    setScreen("title")
  }, [refreshSave])

  const launch = useCallback((save: SaveData | null) => {
    // must run inside the click that started the run — see pointer-lock.ts
    requestGameLock()
    setInitialSave(save)
    setRunId((n) => n + 1)
    setScreen("game")
  }, [])
  const newGame = useCallback(
    (d: Difficulty) => {
      saveStore.clear()
      setDifficulty(d)
      launch(null)
    },
    [launch],
  )
  // continue / rewind: resume from the last autosave or checkpoint
  const continueRun = useCallback(() => launch(saveStore.load()), [launch])

  return (
    <main className="h-dvh w-screen overflow-hidden bg-black">
      {screen === "title" && (
        <TitleScreen
          savedRun={savedRun}
          onContinue={continueRun}
          onStart={newGame}
          onSettings={() => setSettingsOpen(true)}
          onQuit={quitToTitle}
        />
      )}

      {/* the game stays mounted while settings are open so the run isn't lost */}
      {screen === "game" && (
        <GameCanvas
          key={runId}
          settings={settings}
          initialSave={initialSave}
          difficulty={difficulty}
          onExit={(s) => {
            // the run is over — nothing left to continue
            saveStore.clear()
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
      {screen === "death" && <DeathScreen stats={stats} onRetry={continueRun} onQuit={quitToTitle} />}
    </main>
  )
}
