"use client"

import type { EngineSettings, Quality } from "@/lib/backrooms/engine"

interface SettingsScreenProps {
  settings: EngineSettings
  onChange: (s: EngineSettings) => void
  onBack: () => void
}

export function SettingsScreen({ settings, onChange, onBack }: SettingsScreenProps) {
  const set = (patch: Partial<EngineSettings>) => onChange({ ...settings, ...patch })

  return (
    <div className="crt fixed inset-0 flex items-center justify-center bg-[#0a0a07] font-mono">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_40%,rgba(180,160,70,0.1),transparent_60%)]" />
      <div className="relative z-10 w-full max-w-md px-8">
        <h2 className="vhs-text mb-10 text-center text-3xl uppercase tracking-[0.3em] text-amber-100/90">Settings</h2>

        <div className="flex flex-col gap-7">
          <Slider
            label="Volume"
            value={settings.volume}
            min={0}
            max={1}
            step={0.01}
            display={`${Math.round(settings.volume * 100)}%`}
            onChange={(v) => set({ volume: v })}
          />
          <Slider
            label="Mouse Sensitivity"
            value={settings.sensitivity}
            min={0.2}
            max={3}
            step={0.05}
            display={settings.sensitivity.toFixed(2)}
            onChange={(v) => set({ sensitivity: v })}
          />

          <Segmented
            label="Graphics Quality"
            value={settings.quality}
            options={["low", "medium", "high"]}
            onChange={(v) => set({ quality: v as Quality })}
          />

          <Toggle label="VHS Effect" value={settings.vhs} onChange={(v) => set({ vhs: v })} />
          <Toggle label="Motion Blur" value={settings.motionBlur} onChange={(v) => set({ motionBlur: v })} />
        </div>

        <button
          onClick={onBack}
          className="mt-12 w-full py-3 text-center text-sm uppercase tracking-[0.4em] text-amber-100/55 transition-colors hover:text-amber-100"
        >
          {"< Back"}
        </button>
      </div>
    </div>
  )
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  display: string
  onChange: (v: number) => void
}) {
  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between text-xs uppercase tracking-[0.2em] text-amber-100/60">
        <span>{label}</span>
        <span className="text-amber-100/40">{display}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number.parseFloat(e.target.value))}
        className="h-1 w-full cursor-pointer appearance-none rounded-full bg-amber-100/15 accent-amber-300"
      />
    </div>
  )
}

function Segmented({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: string[]
  onChange: (v: string) => void
}) {
  return (
    <div>
      <div className="mb-2 text-xs uppercase tracking-[0.2em] text-amber-100/60">{label}</div>
      <div className="flex gap-2">
        {options.map((opt) => (
          <button
            key={opt}
            onClick={() => onChange(opt)}
            className={`flex-1 border py-2 text-xs uppercase tracking-widest transition-colors ${
              value === opt
                ? "border-amber-200/50 bg-amber-100/15 text-amber-100/90"
                : "border-amber-100/15 text-amber-100/45 hover:text-amber-100/70"
            }`}
          >
            {opt}
          </button>
        ))}
      </div>
    </div>
  )
}

function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      onClick={() => onChange(!value)}
      className="flex items-center justify-between text-xs uppercase tracking-[0.2em] text-amber-100/60"
    >
      <span>{label}</span>
      <span
        className={`flex h-6 w-12 items-center rounded-full border px-1 transition-colors ${
          value ? "border-amber-200/50 bg-amber-100/20" : "border-amber-100/15 bg-black/30"
        }`}
      >
        <span
          className={`h-4 w-4 rounded-full bg-amber-200/80 transition-transform ${value ? "translate-x-6" : "translate-x-0"}`}
        />
      </span>
    </button>
  )
}
