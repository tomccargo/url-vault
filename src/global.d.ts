// Injected by vite.config.ts via `define` when VITE_DEBUG=true
declare const __VAULT_DEBUG__: boolean
declare const __TARGET_BROWSER__: 'chrome' | 'firefox'

// Custom VITE_* env vars — set in .env.local (see .env.example).
// Vite substitutes these at build time for all entry points.
interface ImportMetaEnv {
  readonly VITE_GOOGLE_CLIENT_ID: string
  readonly VITE_GOOGLE_CLIENT_ID_FIREFOX: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
