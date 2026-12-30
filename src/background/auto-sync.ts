import { AUTO_SYNC_ALARM, AUTO_SYNC_DELAY_MINUTES } from '../shared/constants'

/**
 * Schedules the debounced background sync. The production scheduler uses a
 * one-shot `chrome.alarms` alarm: creating an alarm with an existing name
 * replaces it, which is exactly the debounce. The alarm wakes the worker when
 * it fires; the service worker's top-level `onAlarm` listener runs the sync.
 */
export interface AutoSyncScheduler {
  schedule(): void
  cancel(): void
}

/** `AutoSyncScheduler` backed by `chrome.alarms`. */
export function createChromeAutoSyncScheduler(): AutoSyncScheduler {
  return {
    schedule() {
      try {
        Promise.resolve(
          chrome.alarms.create(AUTO_SYNC_ALARM, { delayInMinutes: AUTO_SYNC_DELAY_MINUTES }),
        ).catch(() => {})
      } catch {
        // alarms unavailable: the next manual or unlock sync uploads the change
      }
    },
    cancel() {
      try {
        Promise.resolve(chrome.alarms.clear(AUTO_SYNC_ALARM)).catch(() => {})
      } catch {
        // nothing scheduled
      }
    },
  }
}

/** A scheduler that records calls but never fires; for unit tests and Node. */
export function createManualAutoSyncScheduler(): AutoSyncScheduler & { pending: boolean } {
  return {
    pending: false,
    schedule() {
      this.pending = true
    },
    cancel() {
      this.pending = false
    },
  }
}

/** The `chrome.alarms` scheduler inside the extension, a manual one elsewhere. */
export function createDefaultAutoSyncScheduler(): AutoSyncScheduler {
  if (typeof chrome !== 'undefined' && typeof chrome.alarms?.create === 'function') {
    return createChromeAutoSyncScheduler()
  }
  return createManualAutoSyncScheduler()
}
