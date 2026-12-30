/** Minimum interval between two `ACTIVITY_PING` messages. */
export const ACTIVITY_PING_INTERVAL_MS = 30_000

/** Interval of the `KEEPALIVE` message while the document is visible. */
export const KEEPALIVE_INTERVAL_MS = 20_000

/**
 * Returns a function that answers `true` at most once per `intervalMs`
 * (the first call always passes).
 */
export function createThrottle(intervalMs: number, now: () => number = Date.now): () => boolean {
  let last = Number.NEGATIVE_INFINITY
  return () => {
    const t = now()
    if (t - last < intervalMs) return false
    last = t
    return true
  }
}

let sink: (() => void) | null = null

/**
 * Registers the function that reports user activity to the background
 * (installed by `useSessionEvents`). Pass `null` to unregister.
 */
export function setActivitySink(fn: (() => void) | null): void {
  sink = fn
}

/**
 * Reports real user activity (search, opening a bookmark). Throttling and the
 * unlocked check live in the sink, so callers may call this freely.
 */
export function notifyActivity(): void {
  sink?.()
}
