import { isAllowedBookmarkUrl } from '../../core/data/url-policy'

/**
 * Returns the URL and title of the active browser tab, or `null` when the
 * active tab cannot be bookmarked (e.g. chrome://, about:, extension pages,
 * new-tab pages, or empty tabs).
 *
 * The current window's active tab comes first: in the Firefox sidebar and the
 * Chrome side panel the UI shares the window with the content tab. Only when
 * the UI runs in its own popup window (which has no content tab) does it fall
 * back to the active tab of the last focused normal window — never to another
 * window or a private window that merely happens to have an http(s) tab.
 */
export async function getActiveTabInfo(): Promise<{ url: string; title: string } | null> {
  try {
    const current = await chrome.windows.getCurrent()
    let tab: chrome.tabs.Tab | undefined

    if (current.type === 'popup') {
      const last = await chrome.windows.getLastFocused({ windowTypes: ['normal'] })
      if (last?.id !== undefined && last.incognito === current.incognito) {
        ;[tab] = await chrome.tabs.query({ active: true, windowId: last.id })
      }
    } else {
      ;[tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    }

    const url = tab?.url
    if (!url || !isAllowedBookmarkUrl(url)) return null
    return { url, title: tab?.title || url }
  } catch {
    return null
  }
}
