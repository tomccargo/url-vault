import { useCallback, useState, useEffect } from 'react'
import { useMessaging } from './useMessaging'
import {
  MessageType,
  SettingsGet,
  SettingsSet,
  SettingsResult,
} from '../../core/messaging/protocol'
import { rpcCall } from '../../core/messaging/rpc'

/**
 * Read and write a single persisted setting via RPC to the background session host.
 *
 * Fetches the current value on mount, again whenever `refreshKey` changes (for
 * example the store's `syncGeneration`, so `sync_metadata` is current after a
 * sync), and on `refresh()`. `updateSetting` writes a change.
 * The `loading` flag is `true` until the initial fetch completes.
 *
 * @param key - The settings key (e.g. `'auto_logout_minutes'`).
 * @param defaultValue - Returned as `value` until the remote value is loaded.
 * @param refreshKey - Any value; a change triggers a refetch.
 */
export function useSettings<T>(key: string, defaultValue: T, refreshKey?: unknown) {
  const { port } = useMessaging()
  const [value, setValue] = useState<T>(defaultValue)
  const [loading, setLoading] = useState(true)

  const fetchSetting = useCallback(async () => {
    if (!port) return
    try {
      const result = await rpcCall<SettingsGet, SettingsResult>(port, MessageType.SETTINGS_GET, {
        key,
      })
      // An unset key reads as undefined; null is a real value (e.g. cleared sync metadata).
      setValue((result.value === undefined ? defaultValue : result.value) as T)
    } catch {
      console.error(`Failed to fetch setting ${key}`)
    } finally {
      setLoading(false)
    }
    // defaultValue is intentionally not a dependency: callers pass literals.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [port, key])

  useEffect(() => {
    void fetchSetting()
  }, [fetchSetting, refreshKey])

  const updateSetting = useCallback(
    async (newValue: T) => {
      if (!port) return
      try {
        const result = await rpcCall<SettingsSet, SettingsResult>(port, MessageType.SETTINGS_SET, {
          key,
          value: newValue,
        })
        setValue(result.value as T)
      } catch {
        console.error(`Failed to update setting ${key}`)
      }
    },
    [port, key],
  )

  return { value, updateSetting, loading, refresh: fetchSetting }
}
