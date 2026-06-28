"use client"

import { useState, useCallback } from "react"
import dynamic from "next/dynamic"
import type { EngineSettings } from "@/lib/backrooms/engine"
import { TitleScreen } from "@/components/game/title-screen"
import { SettingsScreen } from "@/components/game/settings-screen"
import { EndingScreen } from "@/components/game/ending-screen"

// engine touches window/WebGL — load client-only
const GameCanvas = dynamic(() => import("@/components/game/game-canvas").then((m) => m.GameCanvas), {
  ssr: false,
})

type Screen = "title" | "settings" | "game" | "ending"

const DEFAULT_SETTINGS: EngineSettings = {
  volume: 0.8,
  sensitivity: 1,
  quality: "high",
  vhs: true,
  motionBlur: true,
}

export default function Page() {
  const [screen, setScreen] = useState<Screen>("title")
  const [prevScreen, setPrevScreen] = useState<Screen>("title")
  const [settings, setSettings] = useState<EngineSettings>(DEFAULT_SETTINGS)

  const openSettings = useCallback(() => {
    setPrevScreen((p) => (screen === "settings" ? p : screen))
    setScreen("settings")
  }, [screen])

  const closeSettings = useCallback(() => {
    setScreen(prevScreen === "settings" ? "title" : prevScreen)
  }, [prevScreen])

  const quitToTitle = useCallback(() => setScreen("title"), [])

  return (
    <main className="h-dvh w-screen overflow-hidden bg-black">
      {screen === "title" && (
        <TitleScreen onStart={() => setScreen("game")} onSettings={openSettings} onQuit={quitToTitle} />
      )}

      {screen === "settings" && (
        <SettingsScreen settings={settings} onChange={setSettings} onBack={closeSettings} />
      )}

      {screen === "game" && (
        <GameCanvas
          settings={settings}
          onExit={() => setScreen("ending")}
          onQuit={quitToTitle}
          onOpenSettings={openSettings}
        />
      )}

      {screen === "ending" && <EndingScreen onDone={quitToTitle} />}
    </main>
  )
}
