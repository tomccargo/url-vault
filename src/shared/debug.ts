/**
 * Scoped debug logger.
 *
 * Enabled when:
 *   - Running in a Vite dev build (import.meta.env.DEV === true), OR
 *   - The build was produced with VITE_DEBUG=true (e.g. for E2E test runs)
 *
 * Usage:
 *   const log = dbg('useSession')
 *   log.info('unlocking vault...')
 */

const ENABLED: boolean =
  (typeof import.meta !== 'undefined' &&
    ((import.meta as any).env?.DEV === true || (import.meta as any).env?.VITE_DEBUG === 'true')) ||
  // Service-worker context: honour a global flag set at build time
  (typeof __VAULT_DEBUG__ !== 'undefined' && __VAULT_DEBUG__ === true)

export function dbg(scope: string) {
  const prefix = `[Vault:${scope}]`
  return {
    info: (...args: unknown[]) => {
      if (ENABLED) console.log(prefix, ...args)
    },
    warn: (...args: unknown[]) => {
      if (ENABLED) console.warn(prefix, ...args)
    },
    error: (...args: unknown[]) => {
      if (ENABLED) console.error(prefix, ...args)
    },
  }
}
