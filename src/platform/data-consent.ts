/**
 * Firefox's built-in data collection consent for Google Drive sync.
 *
 * The Firefox manifest declares `data_collection_permissions` with
 * `required: ["none"]` and `optional: ["bookmarksInfo"]`: sync uploads the
 * encrypted vault (bookmarks and folder names) to the user's own Drive.
 * Firefox 140+ (desktop; 142+ on Android) asks for that data type through
 * `permissions.request({ data_collection: [...] })` and lists a grant in
 * `permissions.getAll().data_collection`; the user can withdraw it in
 * about:addons at any time. Firefox 128 to 139 and Chrome know no such key.
 * See https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/
 * and https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/permissions/request
 */

declare const __TARGET_BROWSER__: 'chrome' | 'firefox'

/** The optional data type sync needs. */
export const SYNC_DATA_COLLECTION = 'bookmarksInfo'

/** First Firefox desktop version with built-in data collection consent. */
export const FIREFOX_DATA_CONSENT_MIN_VERSION = 140

/** `chrome.permissions.Permissions` plus Firefox's data-collection list. */
export type SyncPermissionRequest = chrome.permissions.Permissions & {
  data_collection?: string[]
}

/** The Firefox major version from a user agent, or `null` for other browsers. */
export function firefoxMajorVersion(userAgent: string): number | null {
  const match = /\bFirefox\/(\d+)/.exec(userAgent)
  return match ? Number(match[1]) : null
}

function currentUserAgent(): string {
  return typeof navigator !== 'undefined' ? navigator.userAgent : ''
}

/**
 * True on a Firefox build that has the built-in consent. Decided from the
 * user agent because it must be known synchronously: `permissions.request()`
 * has to be the first await of the user action, so no `getAll()` or
 * `runtime.getBrowserInfo()` may come before it.
 */
export function supportsDataCollectionConsent(
  browser: 'chrome' | 'firefox' = __TARGET_BROWSER__,
  userAgent: string = currentUserAgent(),
): boolean {
  if (browser !== 'firefox') return false
  const version = firefoxMajorVersion(userAgent)
  return version !== null && version >= FIREFOX_DATA_CONSENT_MIN_VERSION
}

/**
 * The single `permissions.request()` argument for sync:
 * - Chrome: the optional `identity` permission and the Drive origin
 *   (`chrome.identity` is undefined until granted).
 * - Firefox: the origin only (`identity` is a required permission there and
 *   Firefox rejects it in `request()`), plus `data_collection` on 140+.
 */
export function syncPermissionRequest(
  browser: 'chrome' | 'firefox' = __TARGET_BROWSER__,
  userAgent: string = currentUserAgent(),
): SyncPermissionRequest {
  const origins = ['https://www.googleapis.com/*']
  if (browser !== 'firefox') return { permissions: ['identity'], origins }
  return supportsDataCollectionConsent(browser, userAgent)
    ? { origins, data_collection: [SYNC_DATA_COLLECTION] }
    : { origins }
}

/**
 * Whether sync may move vault data now. Always `true` on Chrome and on
 * Firefox without the built-in consent (feature-detected the documented way:
 * `getAll()` has no `data_collection` key there). On Firefox 140+ `true` only
 * while `bookmarksInfo` is granted. A failing `getAll()` counts as not granted.
 */
export async function hasSyncDataConsent(
  browser: 'chrome' | 'firefox' = __TARGET_BROWSER__,
): Promise<boolean> {
  if (browser !== 'firefox') return true
  if (typeof chrome === 'undefined' || typeof chrome.permissions?.getAll !== 'function') {
    return true
  }
  try {
    const all = (await chrome.permissions.getAll()) as SyncPermissionRequest
    if (!Array.isArray(all.data_collection)) return true
    return all.data_collection.includes(SYNC_DATA_COLLECTION)
  } catch {
    return false
  }
}
