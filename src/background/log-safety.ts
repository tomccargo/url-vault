/**
 * Returns a label for an error that is safe to print to the console.
 *
 * TECHNICAL_SPEC section 6 forbids URLs and titles in console output. Error
 * codes in this project carry their detail after a colon (for example
 * `DUPLICATE_CAPTURE:<folder name>`), so for a `CODE:detail` message only the
 * code is returned. Other messages (ids, WebCrypto and network errors) carry
 * no vault content and are returned as they are.
 */
export function safeErrorLabel(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  const match = /^([A-Z][A-Z0-9_]*):/.exec(message)
  return match ? match[1] : message
}
