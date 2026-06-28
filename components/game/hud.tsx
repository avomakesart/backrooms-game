"use client"

interface HudProps {
  stamina: number
  chasing: boolean
}

export function Hud({ stamina, chasing }: HudProps) {
  const show = stamina < 99.5
  return (
    <>
      {/* vignette / chase tint */}
      <div
        className="pointer-events-none absolute inset-0 z-20 transition-opacity duration-700"
        style={{
          boxShadow: "inset 0 0 220px 40px rgba(0,0,0,0.85)",
          opacity: chasing ? 1 : 0.65,
          background: chasing ? "radial-gradient(circle, rgba(120,0,0,0) 45%, rgba(90,0,0,0.35) 100%)" : "none",
        }}
      />

      {/* tiny stamina indicator, bottom-left, fades in only when used */}
      <div
        className="pointer-events-none absolute bottom-6 left-6 z-30 transition-opacity duration-500"
        style={{ opacity: show ? 1 : 0 }}
        aria-hidden={!show}
      >
        <div className="h-1 w-24 overflow-hidden rounded-full bg-white/10">
          <div
            className="h-full rounded-full transition-[width] duration-150"
            style={{
              width: `${stamina}%`,
              backgroundColor: stamina < 25 ? "rgba(220,90,60,0.85)" : "rgba(240,225,160,0.7)",
            }}
          />
        </div>
      </div>
    </>
  )
}
