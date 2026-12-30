import { MessageEnvelope, MessageType } from './protocol'
import { TypedPort } from './ports'

/**
 * Default timeout for standard RPC calls (5 seconds).
 */
export const DEFAULT_RPC_TIMEOUT_MS = 5000

/**
 * Extended timeout for heavy operations like session unlock (30 seconds).
 */
export const UNLOCK_RPC_TIMEOUT_MS = 30000

/**
 * Timeout for heavy local operations: HTML import, reset, restore from file
 * (30 seconds, as for unlock; restore from file runs one key derivation).
 */
export const HEAVY_RPC_TIMEOUT_MS = 30000

/**
 * Extended timeout for sync and OAuth authorization flows (2 minutes).
 */
export const SYNC_RPC_TIMEOUT_MS = 120000

/**
 * Generate a random correlation ID.
 */
function generateCorrelationId(): string {
  return Math.random().toString(36).substring(2, 11)
}

/**
 * Execute a request/response call over a chrome.runtime.Port.
 *
 * @param port - The TypedPort to use for communication.
 * @param type - The MessageType for the request.
 * @param payload - The payload data for the request.
 * @param timeoutMs - Optional timeout in milliseconds.
 * @returns A promise that resolves with the response payload. It rejects
 * with `RPC disconnected: …` at once when the port is already disconnected,
 * disconnects while the call is pending, or posting fails — a dead port never
 * makes the caller wait for the timeout. (The background may still have run
 * the request before the port dropped.)
 */
export async function rpcCall<Req, Res>(
  port: TypedPort,
  type: MessageType,
  payload: Req,
  timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS,
): Promise<Res> {
  const correlationId = generateCorrelationId()
  const envelope: MessageEnvelope<Req> = {
    type,
    correlationId,
    payload,
  }

  return new Promise<Res>((resolve, reject) => {
    let settled = false
    let removeMessageListener = () => {}
    let removeDisconnectListener = () => {}
    let timeoutId: ReturnType<typeof setTimeout> | undefined

    const finish = (action: () => void) => {
      if (settled) return
      settled = true
      if (timeoutId !== undefined) clearTimeout(timeoutId)
      removeMessageListener()
      removeDisconnectListener()
      action()
    }

    const disconnectedError = () =>
      new Error(`RPC disconnected: ${type} (${correlationId}) — the port is closed`)

    if (port.isDisconnected) {
      reject(disconnectedError())
      return
    }

    removeMessageListener = port.onMessage((response: MessageEnvelope<unknown>) => {
      // Only handle responses matching our correlation ID
      if (response.correlationId !== correlationId) return
      finish(() => {
        if (response.error) {
          reject(new Error(`RPC error: ${response.error}`))
        } else {
          resolve(response.payload as Res)
        }
      })
    })

    removeDisconnectListener = port.onDisconnected(() => {
      finish(() => reject(disconnectedError()))
    })

    timeoutId = setTimeout(() => {
      finish(() =>
        reject(new Error(`RPC timeout: ${type} (${correlationId}) after ${timeoutMs}ms`)),
      )
    }, timeoutMs)

    // Send the message; a failed post rejects at once
    let posted: boolean
    try {
      posted = port.postMessage(envelope)
    } catch (error) {
      finish(() => reject(error))
      return
    }
    if (!posted) {
      finish(() => reject(disconnectedError()))
    }
  })
}
