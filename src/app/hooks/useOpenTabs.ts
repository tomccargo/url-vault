import { useCallback } from 'react'
import { useStore } from '../store'
import { useMessaging } from './useMessaging'
import { readOpenSettings } from '../utils/openSettings'
import { incognitoBlockedMessage, openFolderTabs, type OpenTabsResult } from '../utils/openTabs'
import { notifyActivity } from '../utils/activity'

/**
 * Builds the one toast for an open action: the blocked-incognito error, the
 * "Opening N tabs…" summary with skipped and failed counts, or an error when
 * nothing could be opened. `successText(n)` words the summary.
 */
export function openResultToast(
  result: OpenTabsResult,
  successText: (opened: number) => string = (n) => `Opening ${n} tab${n !== 1 ? 's' : ''}…`,
): { message: string; type: 'success' | 'error' | 'info' } | null {
  if (result.incognitoBlocked) return { message: incognitoBlockedMessage(), type: 'error' }
  const notes: string[] = []
  if (result.skipped > 0) {
    notes.push(`${result.skipped} skipped (not an http or https link)`)
  }
  if (result.failed > 0) notes.push(`${result.failed} could not be opened`)
  if (result.opened === 0) {
    if (notes.length === 0) return null
    return { message: `Nothing opened: ${notes.join(', ')}.`, type: 'error' }
  }
  const base = successText(result.opened)
  return notes.length > 0
    ? { message: `${base} ${notes.join(', ')}.`, type: 'info' }
    : { message: base, type: 'success' }
}

/**
 * The single path for opening a list of bookmark URLs as tabs: reads the open
 * preferences through `SETTINGS_GET` at call time, honours the incognito
 * access check, skips non-http(s) URLs, and shows one summary toast.
 *
 * Returns `openUrls(urls, successText?)`, resolving to the {@link OpenTabsResult}.
 */
export function useOpenTabs() {
  const { port } = useMessaging()
  const addToast = useStore((s) => s.addToast)

  const openUrls = useCallback(
    async (urls: string[], successText?: (opened: number) => string): Promise<OpenTabsResult> => {
      notifyActivity()
      const settings = await readOpenSettings(port)
      const result = await openFolderTabs(urls, {
        incognito: settings.incognito,
        delaySeconds: settings.delaySeconds,
        background: settings.background,
      })
      const toast = openResultToast(result, successText)
      if (toast) addToast(toast.message, toast.type)
      return result
    },
    [port, addToast],
  )

  return { openUrls }
}
