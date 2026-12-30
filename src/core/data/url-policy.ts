/**
 * URL policy for bookmarks.
 *
 * Only well-formed `http:` and `https:` URLs with a host may be stored as new
 * or edited bookmarks. Everything else (`javascript:`, `data:`, `file:`,
 * `chrome:`, extension pages, malformed strings) is rejected, because the app
 * opens bookmark URLs in tabs and a script or local URL there is an attack
 * vector. Payloads that already hold other URLs still load; the policy is
 * enforced on creation and edit only.
 */

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:'])

/**
 * Returns `true` only for a well-formed absolute `http:` or `https:` URL with
 * a non-empty host. Uses the WHATWG URL parser, so the check matches how the
 * browser itself will interpret the URL when it is opened.
 */
export function isAllowedBookmarkUrl(url: string): boolean {
  if (typeof url !== 'string' || url.trim() === '') return false
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  return ALLOWED_PROTOCOLS.has(parsed.protocol) && parsed.hostname !== ''
}
