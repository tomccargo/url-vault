import { MessageEnvelope } from './protocol'

/**
 * Port name for the background session host connection.
 */
export const BACKGROUND_PORT_NAME = 'url-vault-app'

/**
 * Delay before re-establishing a dropped port. Connecting wakes the service
 * worker, so a short fixed delay is all that is needed — there is no separate
 * document whose creation must be awaited.
 */
const RECONNECT_DELAY_MS = 500

/**
 * A wrapper for a chrome.runtime.Port that provides a typed interface
 * and handles message listeners.
 */
export class TypedPort {
  private port: chrome.runtime.Port
  private listeners: Set<(message: MessageEnvelope) => void> = new Set()
  private disconnectListeners: Set<() => void> = new Set()
  private disconnected = false

  constructor(port: chrome.runtime.Port) {
    this.port = port
    this.port.onMessage.addListener(this.handleMessage.bind(this))
    this.port.onDisconnect.addListener(() => {
      // Every onDisconnect listener reads lastError (Chrome logs an
      // "Unchecked runtime.lastError" otherwise).
      if (typeof chrome !== 'undefined') void chrome.runtime?.lastError
      this.markDisconnected()
    })
  }

  /**
   * Post a typed message to the port.
   *
   * @returns `false` when the port is disconnected or posting failed (the
   * error is logged, not thrown), `true` otherwise.
   */
  public postMessage(message: MessageEnvelope): boolean {
    if (this.disconnected) return false
    try {
      this.port.postMessage(message)
      return true
    } catch (error) {
      console.error('Failed to post message to port:', error)
      this.markDisconnected()
      return false
    }
  }

  /** `true` once the port has disconnected (remotely or locally). */
  public get isDisconnected(): boolean {
    return this.disconnected
  }

  /**
   * Add a listener called once when the port disconnects — remotely, by a
   * local {@link disconnect}, or when posting fails. Called at once (on a
   * microtask) when the port is already disconnected.
   * @returns a function that removes the listener.
   */
  public onDisconnected(callback: () => void): () => void {
    if (this.disconnected) {
      queueMicrotask(callback)
      return () => {}
    }
    this.disconnectListeners.add(callback)
    return () => this.disconnectListeners.delete(callback)
  }

  private markDisconnected(): void {
    if (this.disconnected) return
    this.disconnected = true
    const listeners = [...this.disconnectListeners]
    this.disconnectListeners.clear()
    listeners.forEach((listener) => listener())
  }

  /**
   * Add a listener for incoming messages.
   */
  public onMessage(callback: (message: MessageEnvelope) => void): () => void {
    this.listeners.add(callback)
    return () => this.listeners.delete(callback)
  }

  /**
   * Disconnect the port.
   */
  public disconnect(): void {
    this.port.disconnect()
    // A local disconnect does not fire the local onDisconnect event
    this.markDisconnected()
  }

  private handleMessage(message: unknown): void {
    // Basic validation that it follows the envelope structure
    if (message && typeof message === 'object' && 'type' in message) {
      this.listeners.forEach((listener) => listener(message as MessageEnvelope))
    }
  }

  /** The underlying port's disconnect event, for attaching disconnect listeners. */
  public get onDisconnect(): chrome.runtime.Port['onDisconnect'] {
    return this.port.onDisconnect
  }

  /** The port name as registered with `chrome.runtime.connect`. */
  public get name(): string {
    return this.port.name
  }
}

/**
 * Connect to the background session host with auto-reconnect.
 *
 * `chrome.runtime.connect()` wakes the service worker, so no readiness
 * handshake is needed before connecting. When the port drops (the browser
 * killed the idle SW), the disconnect handler reconnects after a short delay —
 * the reconnect attempt itself wakes the SW again. `onReconnected` receives
 * each replacement port so callers can swap their reference.
 *
 * A locally initiated `port.disconnect()` does not fire the local
 * `onDisconnect` event, so tearing a port down does not trigger a reconnect.
 */
export function connectToBackground(onReconnected?: (newPort: TypedPort) => void): TypedPort {
  const port = chrome.runtime.connect({ name: BACKGROUND_PORT_NAME })
  const typedPort = new TypedPort(port)

  typedPort.onDisconnect.addListener(() => {
    // Read lastError immediately — Chrome marks it "unchecked" if no listener
    // reads it when the connection fails.
    const disconnectReason = chrome.runtime.lastError?.message ?? 'service worker stopped'
    console.debug(`Background port disconnected (${disconnectReason}). Reconnecting...`)

    setTimeout(() => {
      try {
        const newPort = connectToBackground(onReconnected)
        if (onReconnected) onReconnected(newPort)
      } catch (e) {
        console.error('Failed to reconnect to background:', e)
      }
    }, RECONNECT_DELAY_MS)
  })

  return typedPort
}

/**
 * Validates that a message sender is legitimate (from our own extension).
 */
export function isValidSender(sender?: chrome.runtime.MessageSender): boolean {
  return sender?.id === chrome.runtime.id
}
