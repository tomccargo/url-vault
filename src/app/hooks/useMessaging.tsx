import React, { createContext, useContext, useEffect, useRef, useState } from 'react'
import { connectToBackground, TypedPort } from '../../core/messaging/ports'
import { dbg } from '../../shared/debug'

const log = dbg('useMessaging')

export interface MessagingContextType {
  port: TypedPort | null
  isConnected: boolean
}

const MessagingContext = createContext<MessagingContextType | undefined>(undefined)

/**
 * React context provider that establishes and maintains a persistent
 * {@link TypedPort} connection to the background session host.
 *
 * Connecting wakes the service worker, so the port is opened synchronously.
 * When the browser kills the idle SW the port drops and
 * {@link connectToBackground} reconnects automatically; each replacement port
 * is stored in React state so consumers (e.g. `useSession`) re-run their
 * effects against the live port.
 * Wrap the entire app tree with this provider.
 */
export function MessagingProvider({ children }: { children: React.ReactNode }) {
  const [port, setPort] = useState<TypedPort | null>(null)
  const [isConnected, setIsConnected] = useState(false)
  // portRef guards against re-entrant effect invocations (React StrictMode double-invoke)
  const portRef = useRef<TypedPort | null>(null)

  useEffect(() => {
    if (portRef.current) return

    let cancelled = false

    const adopt = (p: TypedPort) => {
      if (cancelled) {
        // A reconnect resolved after unmount — dispose of the port quietly.
        p.disconnect()
        return
      }
      portRef.current = p
      // Store in state (not just the ref) so React re-renders with the new
      // object reference and dependent effects re-fire against the live port.
      setPort(p)
      setIsConnected(true)
      p.onDisconnect.addListener(() => {
        void chrome.runtime.lastError
        log.warn('disconnected from background session host')
        setIsConnected(false)
      })
      log.info('connected to background session host, port name:', p.name)
    }

    adopt(connectToBackground((newPort) => adopt(newPort)))

    return () => {
      cancelled = true
      // A local disconnect does not fire the local onDisconnect listener,
      // so this does not trigger the auto-reconnect loop.
      portRef.current?.disconnect()
      portRef.current = null
      setPort(null)
    }
  }, [])

  return (
    <MessagingContext.Provider value={{ port, isConnected }}>{children}</MessagingContext.Provider>
  )
}

/**
 * Returns the current messaging context (`port` and `isConnected`).
 * Must be called inside a {@link MessagingProvider}.
 * @throws if used outside of `MessagingProvider`
 */
export function useMessaging() {
  const context = useContext(MessagingContext)
  if (context === undefined) {
    throw new Error('useMessaging must be used within a MessagingProvider')
  }
  return context
}
