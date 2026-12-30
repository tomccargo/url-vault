import React, { useState, useEffect } from 'react'
import { useSettings } from '../../app/hooks/useSettings'
import {
  SETTING_ALWAYS_INCOGNITO,
  SETTING_OPEN_IN_NEW_TAB,
  SETTING_CTRL_CLICK_CURRENT_TAB,
  SETTING_SHOW_CONTEXT_MENU,
  SETTING_AUTO_LOGOUT_MINUTES,
  DEFAULT_AUTO_LOGOUT_MINUTES,
  SETTING_WINDOW_GEOMETRY,
  SETTING_USE_SIDE_PANEL,
  SETTING_OPEN_TABS_DELAY,
  DEFAULT_OPEN_TABS_DELAY,
  SETTING_OPEN_TABS_IN_BACKGROUND,
} from '../../shared/constants'
import { NumberSetting } from '../components/NumberSetting'

/** Upper bound for the auto-logout field: one week. */
const MAX_AUTO_LOGOUT_MINUTES = 7 * 24 * 60
// Module constant: useSettings refetches when its default changes identity.
const DEFAULT_GEOMETRY = { width: 420, height: 600 }

export function PreferencesSection() {
  const { value: alwaysIncognito, updateSetting: setAlwaysIncognito } = useSettings(
    SETTING_ALWAYS_INCOGNITO,
    true,
  )
  const [isIncognitoAllowed, setIsIncognitoAllowed] = useState<boolean | null>(null)

  useEffect(() => {
    try {
      chrome.extension?.isAllowedIncognitoAccess?.()?.then?.((allowed) => {
        setIsIncognitoAllowed(allowed)
      })
    } catch {
      setIsIncognitoAllowed(null)
    }
  }, [])
  const { value: openInNewTab, updateSetting: setOpenInNewTab } = useSettings(
    SETTING_OPEN_IN_NEW_TAB,
    true,
  )
  const { value: ctrlClickCurrentTab, updateSetting: setCtrlClickCurrentTab } = useSettings(
    SETTING_CTRL_CLICK_CURRENT_TAB,
    false,
  )
  const { value: showContextMenu, updateSetting: setShowContextMenu } = useSettings(
    SETTING_SHOW_CONTEXT_MENU,
    true,
  )
  const { value: autoLogoutMinutes, updateSetting: setAutoLogoutMinutes } = useSettings(
    SETTING_AUTO_LOGOUT_MINUTES,
    DEFAULT_AUTO_LOGOUT_MINUTES,
  )
  const { value: windowGeometry, updateSetting: setWindowGeometry } = useSettings<{
    width: number
    height: number
  }>(SETTING_WINDOW_GEOMETRY, DEFAULT_GEOMETRY)
  const { value: useSidePanel, updateSetting: setUseSidePanel } = useSettings(
    SETTING_USE_SIDE_PANEL,
    false,
  )
  const { value: openTabsDelay, updateSetting: setOpenTabsDelay } = useSettings(
    SETTING_OPEN_TABS_DELAY,
    DEFAULT_OPEN_TABS_DELAY,
  )
  const { value: openTabsInBackground, updateSetting: setOpenTabsInBackground } = useSettings(
    SETTING_OPEN_TABS_IN_BACKGROUND,
    true,
  )

  const isSidePanelSupported = typeof chrome.sidePanel !== 'undefined'

  const geometry = {
    width: windowGeometry?.width || 420,
    height: windowGeometry?.height || 600,
  }

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-medium text-gray-900">General</h3>
        <p className="mt-1 text-sm text-gray-500">
          Configure how bookmarks are opened and displayed.
        </p>
      </div>

      <div className="space-y-4">
        <div className="flex items-start">
          <div className="flex items-center h-5">
            <input
              id="always_incognito"
              name="always_incognito"
              type="checkbox"
              checked={!!alwaysIncognito}
              onChange={(e) => setAlwaysIncognito(e.target.checked)}
              className="focus:ring-indigo-500 h-4 w-4 text-indigo-600 border-gray-300 rounded-sm"
            />
          </div>
          <div className="ml-3 text-sm">
            <label htmlFor="always_incognito" className="font-medium text-gray-700">
              Always open in Incognito / Private Window
            </label>
            <p className="text-gray-500">
              Bookmarks and folders will be opened in a private window by default.
            </p>
            {alwaysIncognito && isIncognitoAllowed === false && (
              <div className="mt-2 p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800 space-y-1.5">
                <p className="font-semibold text-amber-900 flex items-center gap-1">
                  ⚠️ Browser Permission Required
                </p>
                {typeof navigator !== 'undefined' && navigator.userAgent.includes('Firefox') ? (
                  <>
                    <p>Firefox restricts extensions in Private Browsing by default.</p>
                    <ul className="list-disc list-inside pl-1 space-y-1 text-amber-700">
                      <li>
                        <strong>Installed Extension:</strong> Open <code>about:addons</code> in a
                        new tab, click <strong>URL Vault</strong>, and set{' '}
                        <strong>Run in Private Windows</strong> to <strong>Allow</strong>.
                      </li>
                      <li>
                        <strong>Temporary Add-on (about:debugging):</strong> Firefox disables
                        private browsing for temporary add-ons. Uncheck "Always open in Incognito"
                        to open bookmarks in your normal window during testing.
                      </li>
                    </ul>
                  </>
                ) : (
                  <>
                    <p>
                      Your browser requires permission before extensions can open Incognito tabs.
                    </p>
                    <ul className="list-disc list-inside pl-1 space-y-1 text-amber-700">
                      <li>
                        Open <code>chrome://extensions</code> (or <code>edge://extensions</code>).
                      </li>
                      <li>
                        Click <strong>Details</strong> on <strong>URL Vault</strong>.
                      </li>
                      <li>
                        Turn on <strong>Allow in Incognito</strong> (or{' '}
                        <strong>Allow in InPrivate</strong>).
                      </li>
                    </ul>
                  </>
                )}
              </div>
            )}
            {alwaysIncognito && isIncognitoAllowed === true && (
              <p className="mt-1 text-xs text-emerald-600 font-medium">
                ✓ Private browsing permission is active in your browser.
              </p>
            )}
          </div>
        </div>

        <div className="flex items-start">
          <div className="flex items-center h-5">
            <input
              id="open_in_new_tab"
              name="open_in_new_tab"
              type="checkbox"
              checked={!!openInNewTab}
              onChange={(e) => setOpenInNewTab(e.target.checked)}
              className="focus:ring-indigo-500 h-4 w-4 text-indigo-600 border-gray-300 rounded-sm"
            />
          </div>
          <div className="ml-3 text-sm">
            <label htmlFor="open_in_new_tab" className="font-medium text-gray-700">
              Open in new tab by default
            </label>
            <p className="text-gray-500">
              Clicking a bookmark opens it in a new tab instead of the current one.
            </p>
          </div>
        </div>

        <div className="flex items-start">
          <div className="flex items-center h-5">
            <input
              id="ctrl_click_current_tab"
              name="ctrl_click_current_tab"
              type="checkbox"
              checked={!!ctrlClickCurrentTab}
              onChange={(e) => setCtrlClickCurrentTab(e.target.checked)}
              className="focus:ring-indigo-500 h-4 w-4 text-indigo-600 border-gray-300 rounded-sm"
            />
          </div>
          <div className="ml-3 text-sm">
            <label htmlFor="ctrl_click_current_tab" className="font-medium text-gray-700">
              Ctrl+Click opens in current tab
            </label>
            <p className="text-gray-500">Invert the default behavior when holding the Ctrl key.</p>
          </div>
        </div>

        <div className="mt-4 flex items-center">
          <label htmlFor="open_tabs_delay" className="block text-sm font-medium text-gray-700 mr-4">
            Open folder tabs delay (seconds)
          </label>
          <NumberSetting
            id="open_tabs_delay"
            min={0}
            max={30}
            step={0.1}
            value={openTabsDelay as number}
            onCommit={setOpenTabsDelay}
            className="shadow-xs focus:ring-indigo-500 focus:border-indigo-500 block w-20 sm:text-sm border-gray-300 rounded-md"
          />
          <span className="ml-3 text-xs text-gray-500">(0 to open all at once)</span>
        </div>

        <div className="flex items-start">
          <div className="flex items-center h-5">
            <input
              id="open_tabs_in_background"
              name="open_tabs_in_background"
              type="checkbox"
              checked={!!openTabsInBackground}
              onChange={(e) => setOpenTabsInBackground(e.target.checked)}
              className="focus:ring-indigo-500 h-4 w-4 text-indigo-600 border-gray-300 rounded-sm"
            />
          </div>
          <div className="ml-3 text-sm">
            <label htmlFor="open_tabs_in_background" className="font-medium text-gray-700">
              Open folder tabs in background
            </label>
            <p className="text-gray-500">
              Folder tabs are added without switching to them or focusing their window.
            </p>
          </div>
        </div>

        <div className="flex items-start">
          <div className="flex items-center h-5">
            <input
              id="show_context_menu"
              name="show_context_menu"
              type="checkbox"
              checked={!!showContextMenu}
              onChange={(e) => {
                setShowContextMenu(e.target.checked)
                // Also update chrome.storage.local for service worker
                chrome.storage.local.set({ [SETTING_SHOW_CONTEXT_MENU]: e.target.checked })
              }}
              className="focus:ring-indigo-500 h-4 w-4 text-indigo-600 border-gray-300 rounded-sm"
            />
          </div>
          <div className="ml-3 text-sm">
            <label htmlFor="show_context_menu" className="font-medium text-gray-700">
              Show context menu item
            </label>
            <p className="text-gray-500">
              Enable "Add to Private Bookmarks" in the right-click menu.
            </p>
          </div>
        </div>

        {isSidePanelSupported && (
          <div className="flex items-start">
            <div className="flex items-center h-5">
              <input
                id="use_side_panel"
                name="use_side_panel"
                type="checkbox"
                checked={!!useSidePanel}
                onChange={(e) => {
                  setUseSidePanel(e.target.checked)
                  // Also update chrome.storage.local for service worker
                  chrome.storage.local.set({ [SETTING_USE_SIDE_PANEL]: e.target.checked })
                }}
                className="focus:ring-indigo-500 h-4 w-4 text-indigo-600 border-gray-300 rounded-sm"
              />
            </div>
            <div className="ml-3 text-sm">
              <label htmlFor="use_side_panel" className="font-medium text-gray-700">
                Use side panel instead of popup window
              </label>
              <p className="text-gray-500">
                The vault opens in the browser&apos;s side panel instead of a separate window.
              </p>
            </div>
          </div>
        )}
      </div>

      <div className="pt-6 border-t border-gray-200">
        <h3 className="text-lg font-medium text-gray-900">Security</h3>
        <div className="mt-4 flex items-center">
          <label htmlFor="auto_logout" className="block text-sm font-medium text-gray-700 mr-4">
            Auto-logout timeout (minutes)
          </label>
          <NumberSetting
            id="auto_logout"
            min={0}
            max={MAX_AUTO_LOGOUT_MINUTES}
            integer
            value={autoLogoutMinutes as number}
            onCommit={setAutoLogoutMinutes}
            className="shadow-xs focus:ring-indigo-500 focus:border-indigo-500 block w-20 sm:text-sm border-gray-300 rounded-md"
          />
          <span className="ml-3 text-xs text-gray-500">(0 to disable)</span>
        </div>
      </div>

      <div className="pt-6 border-t border-gray-200">
        <h3 className="text-lg font-medium text-gray-900">Display</h3>
        <div className="mt-4 grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="popup_width" className="block text-sm font-medium text-gray-700">
              Popup Width
            </label>
            <NumberSetting
              id="popup_width"
              min={300}
              max={800}
              integer
              value={geometry.width}
              onCommit={(width) => setWindowGeometry({ ...geometry, width })}
              className="mt-1 shadow-xs focus:ring-indigo-500 focus:border-indigo-500 block w-full sm:text-sm border-gray-300 rounded-md"
            />
          </div>
          <div>
            <label htmlFor="popup_height" className="block text-sm font-medium text-gray-700">
              Popup Height
            </label>
            <NumberSetting
              id="popup_height"
              min={400}
              max={800}
              integer
              value={geometry.height}
              onCommit={(height) => setWindowGeometry({ ...geometry, height })}
              className="mt-1 shadow-xs focus:ring-indigo-500 focus:border-indigo-500 block w-full sm:text-sm border-gray-300 rounded-md"
            />
          </div>
        </div>
        <p className="mt-2 text-xs text-gray-500">Controls the default size of the popup window.</p>
      </div>
    </div>
  )
}
