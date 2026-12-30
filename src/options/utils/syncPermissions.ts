import { syncPermissionRequest, SyncPermissionRequest } from '../../platform/data-consent'

/**
 * Requests the runtime permissions needed for Google Drive sync, in one
 * prompt: on Chrome the optional `identity` permission with the Drive origin;
 * on Firefox the origin, plus the `bookmarksInfo` data-collection consent on
 * Firefox 140+ (see `syncPermissionRequest` in src/platform/data-consent.ts).
 *
 * `permissions.request()` is called first, before any other await: Firefox
 * only accepts it inside a user-action handler, and an earlier await loses
 * that user gesture. Requesting already granted permissions resolves `true`
 * without a prompt. The request is all or nothing, so declining the data
 * consent resolves `false`. A rejection or a missing API returns `false`:
 * sync never proceeds without the permission.
 * See https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/permissions/request
 */
export async function requestSyncPermissions(): Promise<boolean> {
  if (typeof chrome === 'undefined' || typeof chrome.permissions?.request !== 'function') {
    return false
  }
  const request = syncPermissionRequest()
  // A Firefox that does not know `data_collection` rejects the argument
  // synchronously (schema check); the retry without it is still inside the
  // user action. The background's consent check still guards every sync.
  const attempts: SyncPermissionRequest[] = [request]
  if (request.data_collection) {
    const withoutData: SyncPermissionRequest = { ...request }
    delete withoutData.data_collection
    attempts.push(withoutData)
  }
  for (const attempt of attempts) {
    let pending: Promise<boolean>
    try {
      pending = chrome.permissions.request(attempt)
    } catch {
      continue
    }
    try {
      return await pending
    } catch {
      return false
    }
  }
  return false
}
