import type { TypedPort } from '../../core/messaging/ports'
import { MessageType, SettingsGet, SettingsResult } from '../../core/messaging/protocol'
import { rpcCall } from '../../core/messaging/rpc'
import {
  SETTING_ALWAYS_INCOGNITO,
  SETTING_OPEN_TABS_IN_BACKGROUND,
  SETTING_OPEN_TABS_DELAY,
  SETTING_OPEN_IN_NEW_TAB,
  SETTING_CTRL_CLICK_CURRENT_TAB,
  DEFAULT_OPEN_TABS_DELAY,
} from '../../shared/constants'

/** The preferences that decide how bookmarks are opened. */
export interface OpenSettings {
  incognito: boolean
  delaySeconds: number
  background: boolean
  openInNewTab: boolean
  ctrlClickCurrentTab: boolean
}

/** Defaults, matching the options page. */
export const DEFAULT_OPEN_SETTINGS: OpenSettings = {
  incognito: true,
  delaySeconds: DEFAULT_OPEN_TABS_DELAY,
  background: true,
  openInNewTab: true,
  ctrlClickCurrentTab: false,
}

async function readSetting(port: TypedPort, key: string): Promise<unknown> {
  try {
    const result = await rpcCall<SettingsGet, SettingsResult>(port, MessageType.SETTINGS_GET, {
      key,
    })
    return result?.value
  } catch {
    return undefined
  }
}

/**
 * Reads the open preferences through the `SETTINGS_GET` RPC at call time (the
 * options page writes them to the background's settings store, not
 * `chrome.storage.local`). Each unset or unreadable value takes its default.
 */
export async function readOpenSettings(port: TypedPort | null): Promise<OpenSettings> {
  if (!port) return { ...DEFAULT_OPEN_SETTINGS }
  const [incognito, delay, background, newTab, ctrlCurrent] = await Promise.all([
    readSetting(port, SETTING_ALWAYS_INCOGNITO),
    readSetting(port, SETTING_OPEN_TABS_DELAY),
    readSetting(port, SETTING_OPEN_TABS_IN_BACKGROUND),
    readSetting(port, SETTING_OPEN_IN_NEW_TAB),
    readSetting(port, SETTING_CTRL_CLICK_CURRENT_TAB),
  ])
  const d = DEFAULT_OPEN_SETTINGS
  return {
    incognito: incognito === undefined ? d.incognito : !!incognito,
    delaySeconds:
      typeof delay === 'number' && Number.isFinite(delay) && delay >= 0 ? delay : d.delaySeconds,
    background: background === undefined ? d.background : !!background,
    openInNewTab: newTab === undefined ? d.openInNewTab : !!newTab,
    ctrlClickCurrentTab: ctrlCurrent === undefined ? d.ctrlClickCurrentTab : !!ctrlCurrent,
  }
}

/** How the user asked to open a bookmark. */
export type OpenGesture = 'plain' | 'ctrl' | 'middle' | 'newTab'

/**
 * Decides new tab vs current tab. A plain click or Enter follows "Open in new
 * tab by default". Ctrl/Cmd (Ctrl+Enter in the tree) opens a new tab, or the
 * current tab when "Ctrl+Click opens in current tab" is on. A middle click and
 * the explicit "Open in new tab" menu item always open a new tab.
 */
export function resolveNewTab(
  gesture: OpenGesture,
  settings: Pick<OpenSettings, 'openInNewTab' | 'ctrlClickCurrentTab'>,
): boolean {
  switch (gesture) {
    case 'middle':
    case 'newTab':
      return true
    case 'ctrl':
      return !settings.ctrlClickCurrentTab
    default:
      return settings.openInNewTab
  }
}
