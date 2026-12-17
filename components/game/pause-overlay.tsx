"use client"

interface PauseOverlayProps {
  /** first time in: show a "begin" prompt rather than a pause menu */
  starting?: boolean
  onResume: () => void
  onSettings: () => void
  onQuit: () => void
}

export function PauseOverlay({ starting, onResume, onSettings, onQuit }: PauseOverlayProps) {
  return (
    <div className="crt absolute inset-0 z-40 flex flex-col items-center justify-center bg-black/85 backdrop-blur-sm">
      <div className="flex flex-col items-center gap-8 px-6 text-center">
        <p className="font-mono text-xs uppercase tracking-[0.4em] text-amber-100/40">{starting ? "tape loaded" : "paused"}</p>
        <h2 className="vhs-text font-mono text-2xl font-semibold tracking-widest text-amber-100/80 sm:text-3xl">
          {starting ? "PRESS PLAY" : "STILL HERE"}
        </h2>
        <div className="flex flex-col gap-3">
          <MenuButton onClick={onResume} primary>
            {starting ? "Click to begin" : "Click to look around"}
          </MenuButton>
          <MenuButton onClick={onSettings}>Settings</MenuButton>
          <MenuButton onClick={onQuit}>Leave</MenuButton>
        </div>
        <p className="max-w-xs font-mono text-[11px] leading-relaxed text-amber-100/30">
          WASD move · Mouse look · Shift sprint · Ctrl/C crouch · F flashlight · E use · Esc pause
        </p>
      </div>
    </div>
  )
}

function MenuButton({
  children,
  onClick,
  primary,
}: {
  children: React.ReactNode
  onClick: () => void
  primary?: boolean
}) {
  return (
    <button
      onClick={onClick}
      className={`min-w-56 border px-6 py-3 font-mono text-sm uppercase tracking-[0.25em] transition-colors ${
        primary
          ? "border-amber-200/40 bg-amber-100/10 text-amber-100/90 hover:bg-amber-100/20"
          : "border-amber-100/15 text-amber-100/50 hover:border-amber-100/30 hover:text-amber-100/80"
      }`}
    >
      {children}
    </button>
  )
}
