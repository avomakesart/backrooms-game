"use client"

import type { HudState } from "@/lib/backrooms/engine"

interface HudProps {
  state: HudState | null
  chasing: boolean
  hurtFlash: number
  bossIntro: { name: string; subtitle: string } | null
  isTouch: boolean
  onUse: () => void
  onKeypadDigit: (d: number) => void
  onKeypadBack: () => void
  onKeypadClose: () => void
}

export function Hud({
  state,
  chasing,
  hurtFlash,
  bossIntro,
  isTouch,
  onUse,
  onKeypadDigit,
  onKeypadBack,
  onKeypadClose,
}: HudProps) {
  const health = state?.health ?? 100
  const stamina = state?.stamina ?? 100
  const lowHealth = health < 40

  return (
    <>
      {/* vignette / chase tint / low-health pulse */}
      <div
        className="pointer-events-none absolute inset-0 z-20 transition-opacity duration-700"
        style={{
          boxShadow: "inset 0 0 220px 40px rgba(0,0,0,0.85)",
          opacity: chasing ? 1 : 0.6,
          background: chasing ? "radial-gradient(circle, rgba(120,0,0,0) 45%, rgba(90,0,0,0.35) 100%)" : "none",
        }}
      />
      {lowHealth && (
        <div
          className="hud-pulse pointer-events-none absolute inset-0 z-20"
          style={{
            background: `radial-gradient(circle, rgba(0,0,0,0) 35%, rgba(140,0,0,${0.15 + (1 - health / 40) * 0.35}) 100%)`,
          }}
        />
      )}
      {/* hit flash */}
      <div
        className="pointer-events-none absolute inset-0 z-20 bg-red-700 mix-blend-multiply"
        style={{ opacity: hurtFlash * 0.55, transition: "opacity 400ms ease-out" }}
      />

      {/* top-left: camcorder readout */}
      <div className="pointer-events-none absolute left-5 top-5 z-30 font-mono text-[11px] uppercase tracking-[0.25em] text-amber-100/70">
        <div className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-600" />
          <span>REC</span>
          {state?.levelName && <span className="ml-2 text-amber-100/40">· {state.levelName}</span>}
        </div>
        <div className="mt-3 flex items-center gap-2">
          <span className="text-amber-100/45">{state?.collectible ?? "tapes"}</span>
          <span className="flex gap-1">
            {Array.from({ length: state?.tapesTotal ?? 3 }).map((_, i) => (
              <span
                key={i}
                className={`inline-block h-2.5 w-4 border ${
                  i < (state?.tapes ?? 0) ? "border-amber-100/80 bg-amber-100/70" : "border-amber-100/30"
                }`}
              />
            ))}
          </span>
        </div>
        <div className={`mt-2 flex items-center gap-2 ${state && !state.code.length ? "hidden" : ""}`}>
          <span className="text-amber-100/45">code</span>
          <span className="tracking-[0.4em] text-amber-100/80">
            {(state?.code ?? [null, null, null, null]).map((d) => (d === null ? "_" : d)).join("")}
          </span>
        </div>
        {state?.fuses && (
          <div className="mt-2 flex items-center gap-2">
            <span className="text-amber-100/45">fuses</span>
            <span className={state.fuses.restored ? "text-emerald-200/70" : "text-amber-100/80"}>
              {state.fuses.restored ? "power on" : `${state.fuses.have}/${state.fuses.total}`}
            </span>
          </div>
        )}
        <div className="mt-2 text-amber-100/45">{state?.objective ?? "find the tapes"}</div>
        {/* notebook: codes from the tapes you've watched */}
        {state?.notebook.some((n) => n.code || n.rescued) && (
          <div className="mt-4 border-l border-amber-100/20 pl-2 normal-case tracking-[0.15em]">
            {state.notebook.map((n, i) => (
              <div key={i} className={n.rescued ? "text-emerald-200/60 line-through" : "text-amber-100/60"}>
                <span className="inline-block w-16 uppercase">{n.name}</span>
                <span className="tracking-[0.35em]">{n.code ?? "????"}</span>
                {n.rescued && <span className="ml-1 no-underline">✓</span>}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* context prompt */}
      {state?.prompt && !state.keypad && (
        <div className="absolute bottom-36 left-1/2 z-40 -translate-x-1/2 font-mono text-xs uppercase tracking-[0.3em] text-amber-100/80">
          {isTouch ? (
            <button onClick={onUse} className="border border-amber-100/40 bg-black/40 px-5 py-3 active:bg-amber-100/20">
              {state.prompt}
            </button>
          ) : (
            <span className="pointer-events-none">
              <span className="mr-2 border border-amber-100/50 px-1.5 py-0.5">E</span>
              {state.prompt}
            </span>
          )}
        </div>
      )}

      {/* exit keypad */}
      {state?.keypad && (
        <Keypad
          entry={state.keypad.entry}
          status={state.keypad.status}
          isTouch={isTouch}
          onDigit={onKeypadDigit}
          onBack={onKeypadBack}
          onClose={onKeypadClose}
        />
      )}

      {/* top-right: signal finder */}
      {state?.signal && (
        <div className="pointer-events-none absolute right-5 top-5 z-30 flex items-center gap-3 font-mono text-[11px] uppercase tracking-[0.25em] text-amber-100/70">
          <div className="flex items-end gap-[3px]">
            {[0.2, 0.4, 0.6, 0.8, 1].map((th, i) => (
              <span
                key={i}
                className="w-[4px]"
                style={{
                  height: 5 + i * 3,
                  background: state.signal!.strength >= th ? "rgba(254,243,199,0.85)" : "rgba(254,243,199,0.15)",
                }}
              />
            ))}
          </div>
          <div
            className="flex h-7 w-7 items-center justify-center rounded-full border border-amber-100/30"
            style={{ transform: `rotate(${state.signal.angle}rad)` }}
          >
            <span className="block h-0 w-0 border-x-[4px] border-b-[9px] border-x-transparent border-b-amber-100/80" />
          </div>
          <span className="text-amber-100/45">{Math.round(state.signal.distance)} m</span>
        </div>
      )}

      {/* second compass: the VCR / a holding cell you can open */}
      {state?.secondary && (
        <div className="pointer-events-none absolute right-5 top-16 z-30 flex items-center gap-3 font-mono text-[11px] uppercase tracking-[0.25em] text-sky-100/60">
          <div
            className="flex h-6 w-6 items-center justify-center rounded-full border border-sky-100/30"
            style={{ transform: `rotate(${state.secondary.angle}rad)` }}
          >
            <span className="block h-0 w-0 border-x-[3px] border-b-[7px] border-x-transparent border-b-sky-100/80" />
          </div>
          <span>
            {state.secondary.label} · {Math.round(state.secondary.distance)} m
          </span>
        </div>
      )}

      {/* boss bar */}
      {state?.boss && (
        <div className="pointer-events-none absolute left-1/2 top-6 z-30 w-[min(520px,70vw)] -translate-x-1/2 text-center font-mono">
          <div className="vhs-text text-sm uppercase tracking-[0.35em] text-red-200/90">{state.boss.name}</div>
          <div className="mt-2 h-[6px] w-full overflow-hidden border border-red-200/30 bg-black/40">
            <div
              className="h-full transition-[width] duration-150"
              style={{
                width: `${state.boss.value * 100}%`,
                background:
                  state.boss.tone === "hp"
                    ? "rgba(220,40,30,0.9)"
                    : state.boss.tone === "exit"
                      ? "rgba(120,240,170,0.85)"
                      : "rgba(240,225,160,0.85)",
              }}
            />
          </div>
          <div className="mt-1 text-[10px] uppercase tracking-[0.3em] text-amber-100/50">{state.boss.label}</div>
          {state.hint && (
            <div className="mt-1 text-[10px] uppercase tracking-[0.2em] text-amber-100/35">{state.hint}</div>
          )}
        </div>
      )}

      {/* boss title card, film style */}
      {bossIntro && (
        <div className="boss-card pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center bg-black/40">
          <div className="vhs-text vhs-flicker text-balance px-6 text-center font-mono text-4xl font-bold uppercase tracking-[0.3em] text-amber-50/90 md:text-6xl">
            {bossIntro.name}
          </div>
          <div className="mt-4 font-mono text-xs uppercase tracking-[0.5em] text-amber-100/50">
            {bossIntro.subtitle}
          </div>
        </div>
      )}

      {/* bottom-right: camcorder timestamp */}
      {state?.clock && (
        <div className="pointer-events-none absolute bottom-6 right-6 z-30 font-mono text-[11px] uppercase tracking-[0.2em] text-amber-50/70 [text-shadow:0_0_4px_rgba(0,0,0,0.9)]">
          {state.clock}
        </div>
      )}

      {/* bottom-left: vitals */}
      <div className="pointer-events-none absolute bottom-6 left-6 z-30 flex flex-col gap-2 font-mono text-[10px] uppercase tracking-[0.25em] text-amber-100/45">
        <Bar label="vitals" value={health / 100} color={lowHealth ? "rgba(220,60,40,0.9)" : "rgba(240,225,160,0.75)"} />
        <Bar
          label="light"
          value={state?.battery ?? 1}
          color={state?.flashlight ? "rgba(255,250,220,0.9)" : "rgba(240,225,160,0.35)"}
        />
        <div className="transition-opacity duration-500" style={{ opacity: stamina < 99.5 ? 1 : 0 }}>
          <Bar
            label="breath"
            value={stamina / 100}
            color={stamina < 25 ? "rgba(220,90,60,0.85)" : "rgba(240,225,160,0.5)"}
          />
        </div>
      </div>
    </>
  )
}

function Keypad({
  entry,
  status,
  isTouch,
  onDigit,
  onBack,
  onClose,
}: {
  entry: string
  status: "idle" | "wrong" | "ok"
  isTouch: boolean
  onDigit: (d: number) => void
  onBack: () => void
  onClose: () => void
}) {
  const color =
    status === "ok" ? "text-emerald-300" : status === "wrong" ? "text-red-400 animate-pulse" : "text-amber-100/90"
  return (
    <div className="absolute bottom-24 left-1/2 z-50 w-64 -translate-x-1/2 border border-amber-100/25 bg-black/75 p-4 font-mono">
      <div className={`mb-3 text-center text-3xl tracking-[0.5em] ${color}`}>
        {Array.from({ length: 4 }, (_, i) => entry[i] ?? "_").join("")}
      </div>
      <div className="mb-3 text-center text-[10px] uppercase tracking-[0.3em] text-amber-100/40">
        {status === "ok" ? "access granted" : status === "wrong" ? "denied" : "enter code"}
      </div>
      {isTouch ? (
        <div className="grid grid-cols-3 gap-2">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
            <PadKey key={d} label={String(d)} onClick={() => onDigit(d)} />
          ))}
          <PadKey label="✕" onClick={onClose} />
          <PadKey label="0" onClick={() => onDigit(0)} />
          <PadKey label="⌫" onClick={onBack} />
        </div>
      ) : (
        <div className="text-center text-[10px] uppercase leading-relaxed tracking-[0.2em] text-amber-100/40">
          type 0–9 · backspace · E to step away
        </div>
      )}
    </div>
  )
}

function PadKey({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="border border-amber-100/25 py-3 text-lg text-amber-100/80 active:bg-amber-100/20"
    >
      {label}
    </button>
  )
}

function Bar({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-14">{label}</span>
      <div className="h-1 w-28 overflow-hidden bg-white/10">
        <div
          className="h-full transition-[width] duration-150"
          style={{ width: `${Math.max(0, value) * 100}%`, background: color }}
        />
      </div>
    </div>
  )
}
