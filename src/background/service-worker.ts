import {
  APP_WINDOW_ID_KEY,
  AUTO_LOGOUT_ALARM,
  AUTO_SYNC_ALARM,
  SETTING_WINDOW_GEOMETRY,
  SETTING_SHOW_CONTEXT_MENU,
  SETTING_PENDING_BOOKMARKS,
  SETTING_USE_SIDE_PANEL,
} from '../shared/constants'
import { VaultSession } from './session-host'
import { installSessionRouter, handleContextCapture } from './router'
import { Platform } from '../platform/platform'
import { safeErrorLabel } from './log-safety'

const CONTEXT_MENU_ID = 'add-to-private-bookmarks'
const DEFAULT_WIDTH = 420
const DEFAULT_HEIGHT = 600

/**
 * The session host. Lives in the service worker; all in-memory state is a
 * rebuildable cache (see VaultSession.ensureSession), so the SW being killed
 * and restarted at any moment is harmless.
 */
const session = new VaultSession()

// Register the message router synchronously so onConnect is in place before
// Chrome dispatches connections that woke this worker.
installSessionRouter(session)

/**
 * Shows a notification to the user.
 */
function showNotification(title: string, message: string) {
  chrome.notifications.create({
    type: 'basic',
    iconUrl: '/icons/icon-128.png',
    title,
    message,
  })
}

/**
 * Persists window geometry to local storage.
 */
async function saveWindowGeometry(windowId: number | undefined) {
  if (windowId === undefined) return
  try {
    const win = await chrome.windows.get(windowId)
    if (
      win.left !== undefined &&
      win.top !== undefined &&
      win.width !== undefined &&
      win.height !== undefined
    ) {
      await chrome.storage.local.set({
        [SETTING_WINDOW_GEOMETRY]: {
          left: win.left,
          top: win.top,
          width: win.width,
          height: win.height,
        },
      })
    }
  } catch (err) {
    console.error('Failed to save window geometry:', err)
  }
}

/**
 * Retrieves stored window geometry or returns defaults.
 */
async function getStoredWindowGeometry() {
  const result = await chrome.storage.local.get(SETTING_WINDOW_GEOMETRY)
  return (
    result[SETTING_WINDOW_GEOMETRY] || {
      width: DEFAULT_WIDTH,
      height: DEFAULT_HEIGHT,
    }
  )
}

/** The parts of `chrome.sidePanel` (Chrome 116+) the worker uses. */
interface SidePanelApi {
  open(options: { windowId: number }): Promise<void>
  setPanelBehavior?(behavior: { openPanelOnActionClick: boolean }): Promise<void>
}

/**
 * `chrome.sidePanel` on the Chrome build when the browser has it, else
 * `undefined`. Firefox has no side panel API (it uses `sidebarAction`), so
 * on the Firefox build `__TARGET_BROWSER__` makes this a constant
 * `undefined` and the bundler drops every side panel call.
 * https://developer.chrome.com/docs/extensions/reference/api/sidePanel
 */
function sidePanelApi(): SidePanelApi | undefined {
  if (__TARGET_BROWSER__ !== 'chrome') return undefined
  return typeof chrome.sidePanel === 'undefined'
    ? undefined
    : (chrome.sidePanel as unknown as SidePanelApi)
}

/**
 * Updates side panel behavior based on user preference.
 */
async function updateSidePanelBehavior() {
  const sidePanel = sidePanelApi()
  if (typeof sidePanel?.setPanelBehavior !== 'function') return

  const settings = await chrome.storage.local.get(SETTING_USE_SIDE_PANEL)
  const useSidePanel = settings[SETTING_USE_SIDE_PANEL] === true

  await sidePanel.setPanelBehavior({ openPanelOnActionClick: useSidePanel })
}

/**
 * In-memory copy of the "use side panel" setting, so a user-action handler
 * can decide which surface to open without awaiting storage. `null` until
 * loaded; kept current by the `storage.onChanged` listener below.
 */
let useSidePanelSetting: boolean | null = null

async function loadSidePanelSetting(): Promise<void> {
  const settings = await chrome.storage.local.get(SETTING_USE_SIDE_PANEL)
  useSidePanelSetting = settings[SETTING_USE_SIDE_PANEL] === true
}

let isTogglingWindow = false

/**
 * Opens the popup app window if not open, or focuses it if already open.
 */
export async function openAppWindow() {
  const appUrl = chrome.runtime.getURL('app/app.html')

  // Check if an app window already exists
  try {
    const allWindows = await chrome.windows.getAll({ populate: true })
    for (const win of allWindows) {
      if (
        win.id !== undefined &&
        win.tabs?.some((t) => t.url && (t.url === appUrl || t.url.startsWith(appUrl)))
      ) {
        await chrome.windows.update(win.id, { focused: true })
        if (chrome.storage?.session) {
          await chrome.storage.session.set({ [APP_WINDOW_ID_KEY]: win.id })
        }
        return win
      }
    }
  } catch (err) {
    console.warn('Failed to query windows in openAppWindow:', err)
  }

  // Fallback: check stored ID in session storage
  try {
    if (chrome.storage?.session) {
      const result = await chrome.storage.session.get(APP_WINDOW_ID_KEY)
      const storedId = result[APP_WINDOW_ID_KEY]
      if (typeof storedId === 'number') {
        try {
          await chrome.windows.update(storedId, { focused: true })
          return
        } catch {
          await chrome.storage.session.remove(APP_WINDOW_ID_KEY)
        }
      }
    }
  } catch {
    // Ignore
  }

  const geometry = await getStoredWindowGeometry()

  // Chromium blocks extension pages (chrome-extension:// / extension://) inside
  // incognito/InPrivate windows when the extension runs in `spanning` mode
  // (ERR_BLOCKED_BY_CLIENT). Always open the app popup as a regular window; in
  // spanning mode it still has access to incognito tabs/windows when allowed.
  const win = await (chrome.windows.create as any)({
    url: appUrl,
    type: 'popup',
    incognito: false,
    ...geometry,
  })

  if (win && win.id !== undefined) {
    try {
      if (chrome.storage?.session) {
        await chrome.storage.session.set({ [APP_WINDOW_ID_KEY]: win.id })
      }
    } catch {
      // Ignore
    }
  }

  return win
}

/**
 * Opens the app UI surface (Firefox sidebar, Chrome side panel, or popup window).
 * If already open, focuses it.
 */
export async function openAppSurface(windowId?: number) {
  const sidebar =
    (chrome as any).sidebarAction ||
    (typeof (globalThis as any).browser !== 'undefined'
      ? (globalThis as any).browser.sidebarAction
      : undefined)

  // sidebarAction.open() and sidePanel.open() only work while the browser
  // still treats the call as part of the user action: they must be called
  // before the first await (MDN sidebarAction.open; Chrome sidePanel docs).
  if (sidebar) {
    try {
      if (typeof sidebar.open === 'function') {
        await sidebar.open()
      }
    } catch (err) {
      console.error('Failed to open sidebar:', err)
    }
    return
  }

  const sidePanel = sidePanelApi()
  if (useSidePanelSetting === true && sidePanel && windowId !== undefined) {
    try {
      await sidePanel.open({ windowId })
      return
    } catch (err) {
      console.error('Failed to open side panel:', err)
      await openAppWindow()
      return
    }
  }

  // Setting not known (yet) or off: read it. An await here costs the user
  // gesture, which only the popup-window fallback below does not need.
  const settings = await chrome.storage.local.get(SETTING_USE_SIDE_PANEL)
  const useSidePanel = settings[SETTING_USE_SIDE_PANEL] === true

  if (useSidePanel && sidePanel) {
    try {
      const targetWinId = windowId ?? (await chrome.windows.getLastFocused())?.id
      if (targetWinId !== undefined) {
        await sidePanel.open({ windowId: targetWinId })
        return
      }
    } catch (err) {
      console.error('Failed to open side panel:', err)
      // Fall back to popup
    }
  }

  await openAppWindow()
}

/**
 * Toggles the app window (opens if closed, closes if open).
 */
export async function toggleAppWindow() {
  if (isTogglingWindow) return
  isTogglingWindow = true

  try {
    const settings = await chrome.storage.local.get(SETTING_USE_SIDE_PANEL)
    const useSidePanel = settings[SETTING_USE_SIDE_PANEL] === true

    const sidePanel = sidePanelApi()
    if (useSidePanel && sidePanel) {
      try {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
        if (tab?.windowId !== undefined) {
          await sidePanel.open({ windowId: tab.windowId })
          return
        }
      } catch (err) {
        console.error('Failed to open side panel:', err)
        // Fall back to popup if sidePanel.open fails
      }
    }

    const appUrl = chrome.runtime.getURL('app/app.html')

    // Find all window and tab IDs that display the app
    const targetWindowIds = new Set<number>()
    const targetTabIds = new Set<number>()

    try {
      if (chrome.storage?.session) {
        const result = await chrome.storage.session.get(APP_WINDOW_ID_KEY)
        const storedId = result[APP_WINDOW_ID_KEY]
        if (typeof storedId === 'number') {
          targetWindowIds.add(storedId)
        }
      }
    } catch {
      // Ignore
    }

    try {
      const allWindows = await chrome.windows.getAll({ populate: true })
      for (const win of allWindows) {
        if (win.id === undefined) continue
        const hasAppTab = win.tabs?.some(
          (t) => t.url && (t.url === appUrl || t.url.startsWith(appUrl)),
        )
        if (hasAppTab) {
          if (
            win.type === 'popup' ||
            targetWindowIds.has(win.id) ||
            (win.tabs && win.tabs.length === 1)
          ) {
            targetWindowIds.add(win.id)
          } else {
            for (const t of win.tabs || []) {
              if (t.id !== undefined && t.url && (t.url === appUrl || t.url.startsWith(appUrl))) {
                targetTabIds.add(t.id)
              }
            }
          }
        }
      }
    } catch {
      // Fallback: query tabs directly
      try {
        const tabs = await chrome.tabs.query({})
        for (const tab of tabs) {
          if (
            tab.windowId !== undefined &&
            tab.url &&
            (tab.url === appUrl || tab.url.startsWith(appUrl))
          ) {
            targetWindowIds.add(tab.windowId)
          }
        }
      } catch (err) {
        console.warn('Failed to query tabs for app window:', err)
      }
    }

    // If any app window/tab is open, close them (toggle off)
    if (targetWindowIds.size > 0 || targetTabIds.size > 0) {
      let anyClosed = false
      for (const winId of targetWindowIds) {
        try {
          await chrome.windows.remove(winId)
          anyClosed = true
        } catch {
          // Window may already be closing
        }
      }
      for (const tabId of targetTabIds) {
        try {
          await chrome.tabs.remove(tabId)
          anyClosed = true
        } catch {
          // Tab may already be closing
        }
      }
      try {
        if (chrome.storage?.session) {
          await chrome.storage.session.remove(APP_WINDOW_ID_KEY)
        }
      } catch {
        // Ignore
      }
      if (anyClosed) {
        return
      }
    }

    // Otherwise, create and open the window (toggle on).
    // Always use incognito: false — Chromium blocks spanning-mode extension pages
    // inside incognito/InPrivate windows with ERR_BLOCKED_BY_CLIENT.
    const geometry = await getStoredWindowGeometry()

    const win = await (chrome.windows.create as any)({
      url: appUrl,
      type: 'popup',
      incognito: false,
      ...geometry,
    })

    if (win && win.id !== undefined) {
      try {
        if (chrome.storage?.session) {
          await chrome.storage.session.set({ [APP_WINDOW_ID_KEY]: win.id })
        }
      } catch {
        // Ignore
      }
    }
  } finally {
    isTogglingWindow = false
  }
}

// Listen for toolbar icon clicks
chrome.action.onClicked.addListener(async () => {
  const sidebar =
    (chrome as any).sidebarAction ||
    (typeof (globalThis as any).browser !== 'undefined'
      ? (globalThis as any).browser.sidebarAction
      : undefined)

  if (sidebar) {
    try {
      if (typeof sidebar.toggle === 'function') {
        await sidebar.toggle()
      } else if (typeof sidebar.isOpen === 'function' && typeof sidebar.close === 'function') {
        const isOpen = await sidebar.isOpen({})
        if (isOpen) {
          await sidebar.close()
        } else {
          await sidebar.open()
        }
      } else if (typeof sidebar.open === 'function') {
        await sidebar.open()
      }
    } catch (err) {
      console.error('Failed to toggle sidebar:', err)
    }
    return
  }

  await toggleAppWindow()
})

// Listen for window removal to clear stored ID and persist geometry
chrome.windows.onRemoved.addListener(async (windowId) => {
  const result = await chrome.storage.session.get(APP_WINDOW_ID_KEY)
  if (result[APP_WINDOW_ID_KEY] === windowId) {
    // A removed window has no bounds any more; the geometry is saved by the
    // onBoundsChanged listener below.
    await chrome.storage.session.remove(APP_WINDOW_ID_KEY)
  }
})

// Persist geometry when the window is moved or resized
if (Platform.isBoundsChangedSupported()) {
  chrome.windows.onBoundsChanged.addListener(async (win) => {
    const result = await chrome.storage.session.get(APP_WINDOW_ID_KEY)
    if (win.id === result[APP_WINDOW_ID_KEY]) {
      await saveWindowGeometry(win.id)
    }
  })
}

/**
 * Registers or unregisters the context menu based on user settings.
 */
async function updateContextMenu() {
  const settings = await chrome.storage.local.get(SETTING_SHOW_CONTEXT_MENU)
  const showMenu = settings[SETTING_SHOW_CONTEXT_MENU] !== false // Default to true

  // Idempotent: menus persist across worker restarts (Chrome) and event-page
  // restarts (Firefox), so the item is never removed and re-created. Create
  // it; when it already exists (duplicate id, read via lastError) update its
  // visibility instead. Concurrent calls (onInstalled + onStartup + a
  // settings change) all end in the same state.
  chrome.contextMenus.create(
    {
      id: CONTEXT_MENU_ID,
      title: 'Add to Private Bookmarks',
      contexts: ['page', 'link'],
      visible: showMenu,
    },
    () => {
      if (chrome.runtime.lastError) {
        chrome.contextMenus.update(CONTEXT_MENU_ID, { visible: showMenu }, () => {
          void chrome.runtime.lastError
        })
      }
    },
  )
}

/** Shows the notification for a failed context-menu capture. */
function notifyCaptureError(err: unknown) {
  const message = err instanceof Error ? err.message : ''
  const dupPrefix = 'DUPLICATE_CAPTURE:'
  if (message.includes(dupPrefix)) {
    const folderName = message.slice(message.indexOf(dupPrefix) + dupPrefix.length)
    showNotification('URL Vault', `Already bookmarked in "${folderName}".`)
  } else if (message.startsWith('CAPTURE_QUEUE_FULL')) {
    showNotification('Vault Locked', 'Too many bookmarks are queued. Unlock the vault first.')
  } else if (message.startsWith('INVALID_URL')) {
    showNotification('URL Vault', 'Only http and https pages can be bookmarked.')
  } else {
    console.error('Context capture failed:', safeErrorLabel(err))
    showNotification('URL Vault', 'Could not add the bookmark.')
  }
}

// Handle context menu clicks — the session host lives right here, so the
// capture is handled in-process (queued in storage.session while locked).
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID) return
  const url = info.linkUrl || info.pageUrl
  if (!url) return
  const title = tab?.title || url

  // Decide from memory, synchronously, and open the surface before the first
  // await: sidebarAction.open() / sidePanel.open() need the user action.
  // "Not unlocked in memory" includes "unknown after a worker restart".
  const surfaceOpened = !session.isUnlockedInMemory()
  if (surfaceOpened) {
    openAppSurface(tab?.windowId).catch((err) => {
      console.error('Failed to open the app surface:', safeErrorLabel(err))
    })
  }

  try {
    const { queued } = await handleContextCapture(session, url, title)
    if (queued) {
      showNotification('Vault Locked', 'Bookmark queued. Please unlock the vault to add it.')
      // Locked between the check and the capture: the gesture is gone, but
      // the popup-window fallback does not need it.
      if (!surfaceOpened) await openAppSurface(tab?.windowId)
    }
  } catch (err) {
    notifyCaptureError(err)
  }
})

/**
 * Ensures the periodic auto-logout alarm exists without resetting a running
 * one (re-creating a periodic alarm restarts its period).
 */
async function ensureAutoLogoutAlarm() {
  const existing = await chrome.alarms.get(AUTO_LOGOUT_ALARM)
  if (!existing) {
    await chrome.alarms.create(AUTO_LOGOUT_ALARM, { periodInMinutes: 1 })
  }
}

// Auto-logout tick: compare last activity (storage.session) against the
// auto_logout_minutes setting and lock when expired.
// The debounced auto-sync is a one-shot alarm (re-created on every mutation),
// so it survives the worker being stopped; the alarm wakes it. The sync never
// opens an auth window.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === AUTO_LOGOUT_ALARM) {
    session.checkAutoLogout().catch((err) => console.error(safeErrorLabel(err)))
  } else if (alarm.name === AUTO_SYNC_ALARM) {
    session.autoSync().catch((err) => {
      console.error('Debounced auto-sync failed:', safeErrorLabel(err))
    })
  }
})

// Initialize on install or startup
chrome.runtime.onInstalled.addListener(async () => {
  await updateContextMenu()
  await updateSidePanelBehavior()
  await ensureAutoLogoutAlarm()
  // One-time cleanup: v1 queued locked captures as plaintext in storage.local.
  // The queue now lives in storage.session; delete any legacy leftovers.
  await chrome.storage.local.remove(SETTING_PENDING_BOOKMARKS)
})

chrome.runtime.onStartup.addListener(async () => {
  await updateContextMenu()
  await updateSidePanelBehavior()
  await ensureAutoLogoutAlarm()
})

// Listen for storage changes to update behavior
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area === 'local') {
    if (changes[SETTING_SHOW_CONTEXT_MENU]) {
      await updateContextMenu()
    }
    if (changes[SETTING_USE_SIDE_PANEL]) {
      useSidePanelSetting = changes[SETTING_USE_SIDE_PANEL].newValue === true
      await updateSidePanelBehavior()
    }
  }
})

// Initialize on service worker start (top-level). The context menu is not
// touched here: it persists across worker restarts and is created in
// onInstalled / onStartup and on a settings change.
loadSidePanelSetting().catch((_err) => {})
updateSidePanelBehavior().catch((_err) => {})
ensureAutoLogoutAlarm().catch((_err) => {})
