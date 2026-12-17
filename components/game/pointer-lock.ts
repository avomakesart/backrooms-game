// Browsers only grant pointer lock inside a user gesture. The game canvas mounts
// asynchronously (dynamic import), after the "Start" click has been consumed, so
// we request the lock synchronously from the click handler instead and let the
// canvas pick it up once it's mounted.

let requestedAt = -Infinity

export function isTouchDevice() {
  return typeof window !== "undefined" && ("ontouchstart" in window || navigator.maxTouchPoints > 0)
}

/** Call directly from a click handler that starts gameplay. */
export function requestGameLock() {
  if (typeof document === "undefined" || isTouchDevice()) return
  requestedAt = performance.now()
  try {
    // newer browsers return a promise that rejects if denied — swallow it, the overlay is the fallback
    const p = document.documentElement.requestPointerLock() as unknown as Promise<void> | undefined
    p?.catch?.(() => {})
  } catch {
    // unsupported: the "click to begin" overlay handles it
  }
}

export function lockRecentlyRequested(withinMs = 2000) {
  return performance.now() - requestedAt < withinMs
}
