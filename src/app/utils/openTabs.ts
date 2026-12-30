import { isAllowedBookmarkUrl } from '../../core/data/url-policy'
import { Platform } from '../../platform/platform'

/** Options controlling how folder tabs are opened. */
export interface OpenFolderTabsOptions {
  /** Open the tabs in an incognito/private window. */
  incognito: boolean
  /** Seconds to wait between consecutive tab creations. */
  delaySeconds: number
  /** Create the tabs without activating them or focusing their window. */
  background: boolean
}

/** Result of opening one or more URLs. */
export interface OpenTabsResult {
  /** Tabs actually created (or navigated). */
  opened: number
  /** URLs not opened because they are not http(s) (e.g. `place:`, `javascript:` from an import). */
  skipped: number
  /** URLs the browser refused to open (`tabs.create` rejected). */
  failed: number
  /** Incognito was required but the extension may not run in private windows. */
  incognitoBlocked: boolean
}

const EMPTY: OpenTabsResult = { opened: 0, skipped: 0, failed: 0, incognitoBlocked: false }

/**
 * The error text shown when incognito is required but not allowed, with the
 * place to allow it in the current browser.
 */
export function incognitoBlockedMessage(): string {
  return Platform.getBrowserName() === 'firefox'
    ? "Cannot open in a private window: open about:addons, choose URL Vault and set 'Run in Private Windows' to Allow."
    : "Cannot open in an Incognito window: open the browser's extensions page, choose Details on URL Vault and turn on 'Allow in Incognito'."
}

async function incognitoAllowed(): Promise<boolean> {
  try {
    return await chrome.extension.isAllowedIncognitoAccess()
  } catch {
    return false
  }
}

/**
 * Opens an array of URLs as tabs, reusing an already-open browser window
 * whenever possible.
 *
 * A window qualifies when it is a normal browser window whose private-browsing
 * state matches the requested one — a new window is only created when e.g.
 * incognito is required and no incognito window is open. Incognito is refused
 * (`incognitoBlocked`) when the extension has no private-window access.
 *
 * URLs that are not `http(s)` are skipped and counted; a tab the browser
 * refuses to create is counted as failed, and the loop goes on.
 *
 * With `background: true` the tabs are created inactive and no window is
 * focused; otherwise the first tab is activated and its window focused.
 */
export async function openFolderTabs(
  urls: string[],
  options: OpenFolderTabsOptions,
): Promise<OpenTabsResult> {
  const { incognito, delaySeconds, background } = options
  const allowed = urls.filter((u) => isAllowedBookmarkUrl(u))
  const skipped = urls.length - allowed.length
  if (allowed.length === 0) return { ...EMPTY, skipped }

  if (incognito && !(await incognitoAllowed())) {
    return { ...EMPTY, skipped, incognitoBlocked: true }
  }

  const delayMs = Math.max(0, Math.round(delaySeconds * 1000))
  let opened = 0
  let failed = 0
  let windowId: number | undefined = (await findTargetWindow(incognito))?.id
  let focused = false

  for (let i = 0; i < allowed.length; i++) {
    if (i > 0 && delayMs > 0) await sleep(delayMs)
    const url = allowed[i]
    try {
      if (windowId === undefined) {
        // No suitable window open (e.g. incognito required but none exists).
        const win = await chrome.windows.create({ url, incognito, focused: !background })
        windowId = win?.id
        focused = true
      } else {
        const activate = !background && opened === 0
        await chrome.tabs.create({ windowId, url, active: activate })
        if (activate && !focused) {
          await chrome.windows.update(windowId, { focused: true })
          focused = true
        }
      }
      opened++
    } catch {
      failed++
    }
  }
  return { opened, skipped, failed, incognitoBlocked: false }
}

/** Options for opening a single bookmark. */
export interface OpenSingleUrlOptions {
  incognito: boolean
  /** `true`: new tab; `false`: navigate the active tab of the target window. */
  newTab: boolean
  background: boolean
}

/**
 * Opens one URL in the last focused normal browser window whose private state
 * matches — never in the vault's own popup window, which stays open. The
 * "current tab" is that window's active tab, resolved explicitly (a
 * `tabs.update` without a tab id would navigate the popup itself on Chrome).
 * Incognito always opens a new tab, in an open private window or a new one.
 */
export async function openSingleUrl(
  url: string,
  options: OpenSingleUrlOptions,
): Promise<OpenTabsResult> {
  if (!isAllowedBookmarkUrl(url)) return { ...EMPTY, skipped: 1 }
  const { incognito, newTab, background } = options

  if (incognito) {
    if (!(await incognitoAllowed())) return { ...EMPTY, incognitoBlocked: true }
    return openFolderTabs([url], { incognito: true, delaySeconds: 0, background })
  }

  try {
    const target = await findLastFocusedWindow(false)
    if (!target?.id) {
      await chrome.windows.create({ url, focused: !background })
      return { ...EMPTY, opened: 1 }
    }

    let navigated = false
    if (!newTab) {
      const [active] = await chrome.tabs.query({ active: true, windowId: target.id })
      if (active?.id !== undefined) {
        await chrome.tabs.update(active.id, { url })
        navigated = true
      }
    }
    if (!navigated) {
      await chrome.tabs.create({ windowId: target.id, url, active: !background })
    }
    if (!background) await chrome.windows.update(target.id, { focused: true })
    return { ...EMPTY, opened: 1 }
  } catch {
    return { ...EMPTY, failed: 1 }
  }
}

/**
 * The last focused normal window with the requested private state, falling
 * back to {@link findTargetWindow}.
 */
export async function findLastFocusedWindow(
  incognito: boolean,
): Promise<chrome.windows.Window | null> {
  try {
    const last = await chrome.windows.getLastFocused({ windowTypes: ['normal'] })
    if (last && last.type === 'normal' && last.incognito === incognito) return last
  } catch {
    // fall through
  }
  return findTargetWindow(incognito)
}

/**
 * Finds an open normal browser window whose private-browsing state matches,
 * preferring the window hosting this view, then the focused window.
 */
export async function findTargetWindow(incognito: boolean): Promise<chrome.windows.Window | null> {
  try {
    // In the Firefox sidebar the current window is the browser window itself;
    // the Chrome popup is its own `popup`-type window and falls through.
    const current = await chrome.windows.getCurrent()
    if (current.type === 'normal' && current.incognito === incognito) return current

    const all = await chrome.windows.getAll({ windowTypes: ['normal'] })
    const candidates = all.filter((w) => w.incognito === incognito)
    return candidates.find((w) => w.focused) ?? candidates[0] ?? null
  } catch {
    return null
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
