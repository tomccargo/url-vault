import { readFileSync } from 'fs'
import { resolve } from 'path'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'

/**
 * Reads manifest.json from the project root, substitutes build-time env var
 * placeholders, applies the per-browser changes, and emits the result to
 * dist/<target>/manifest.json.
 *
 * manifest.json lives at the project root (not in public/) so Vite does not
 * copy the raw template file verbatim. The plugin owns the dist copy entirely.
 */
function manifestEnvPlugin(env: Record<string, string>, targetBrowser: string): Plugin {
  return {
    name: 'manifest-env',
    generateBundle() {
      const raw = readFileSync(resolve(__dirname, 'manifest.json'), 'utf-8')
      const manifest = JSON.parse(raw) as Record<string, any>

      if (targetBrowser === 'firefox') {
        // Transform for Firefox
        delete manifest.minimum_chrome_version

        if (Array.isArray(manifest.permissions)) {
          manifest.permissions = manifest.permissions.filter((p: string) => p !== 'sidePanel')
        }

        // Firefox rejects `identity` in permissions.request() (it is not a
        // runtime-requestable permission there), so it must be a required
        // manifest permission instead of an optional one.
        if (Array.isArray(manifest.optional_permissions)) {
          manifest.optional_permissions = manifest.optional_permissions.filter(
            (p: string) => p !== 'identity',
          )
          if (manifest.optional_permissions.length === 0) {
            delete manifest.optional_permissions
          }
        }
        if (Array.isArray(manifest.permissions) && !manifest.permissions.includes('identity')) {
          manifest.permissions.push('identity')
        }

        // Firefox handles host permissions in host_permissions
        if (Array.isArray(manifest.optional_host_permissions)) {
          if (!Array.isArray(manifest.host_permissions)) {
            manifest.host_permissions = []
          }
          for (const origin of manifest.optional_host_permissions) {
            if (!manifest.host_permissions.includes(origin)) {
              manifest.host_permissions.push(origin)
            }
          }
          delete manifest.optional_host_permissions
        }

        delete manifest.side_panel
        delete manifest.oauth2
        delete manifest.key

        // Firefox supports `options_page` only from 126; `options_ui` with
        // `open_in_tab` opens the same page in a tab on every supported
        // version, and runtime.openOptionsPage() opens it too.
        // https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/options_ui
        if (typeof manifest.options_page === 'string') {
          manifest.options_ui = { page: manifest.options_page, open_in_tab: true }
          delete manifest.options_page
        }

        manifest.sidebar_action = {
          default_panel: 'app/app.html',
          default_icon: {
            '16': 'icons/icon-16.png',
            '48': 'icons/icon-48.png',
          },
          default_title: 'URL Vault',
        }

        manifest.background = {
          scripts: ['service-worker.js'],
        }

        // data_collection_permissions: Firefox's built-in data consent (Firefox
        // 140+, required for new AMO listings). Nothing is transmitted by
        // default ("none" required). Optional sync uploads the encrypted vault
        // (bookmarks and folder names) to the user's own Google Drive, declared
        // as optional `bookmarksInfo`. Firefox 128-139 ignores the key with a
        // manifest warning; there, sync's explicit opt-in in Options is the
        // consent. See store/AMO_SUBMISSION.md.
        manifest.browser_specific_settings = {
          gecko: {
            id: 'url-vault@tomccargo.github.io',
            // 128: Tailwind CSS 4 needs Firefox 128 (`@property`, `color-mix()`).
            strict_min_version: '128.0',
            data_collection_permissions: {
              required: ['none'],
              optional: ['bookmarksInfo'],
            },
          },
        }
      } else {
        // Pin the Chrome extension ID (needed for the OAuth redirect URI
        // https://<id>.chromiumapp.org/ and the Chrome Extension OAuth client).
        // The public key comes from CHROME_EXTENSION_KEY in .env.local; the
        // store assigns its own key on upload, so the key is left out when unset.
        const extensionKey = (env.CHROME_EXTENSION_KEY ?? '').trim()
        if (extensionKey) {
          manifest.key = extensionKey
        } else {
          delete manifest.key
        }

        // Transform for Chrome
        const googleClientId = env.VITE_GOOGLE_CLIENT_ID ?? ''
        const hasClientId = googleClientId && !googleClientId.includes('YOUR_')

        if (!hasClientId) {
          console.warn(
            '\n⚠  VITE_GOOGLE_CLIENT_ID is not set — Google Drive sync will not work.\n' +
              '   Copy .env.example → .env.local and fill in your OAuth client IDs.\n',
          )
        }

        if (hasClientId) {
          manifest.oauth2 = {
            client_id: googleClientId,
            scopes: ['https://www.googleapis.com/auth/drive.appdata'],
          }
        } else {
          delete manifest.oauth2
        }
      }

      this.emitFile({
        type: 'asset',
        fileName: 'manifest.json',
        source: JSON.stringify(manifest, null, 2),
      })
    },
  }
}

// VITE_DEBUG=true injects __VAULT_DEBUG__ into all bundles (including the
// service-worker which doesn't have access to import.meta.env in the same way).
const vaultDebug = process.env.VITE_DEBUG === 'true'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const targetBrowser = process.env.TARGET_BROWSER || 'chrome'
  const buildBackground = process.env.BUILD_BACKGROUND === 'true'

  // A client secret must never reach a bundle: the PKCE exchange needs none, and
  // anything shipped in an extension is public (store/OAUTH_SETUP.md).
  if (env.VITE_GOOGLE_CLIENT_SECRET_FIREFOX) {
    console.warn(
      '\n⚠  VITE_GOOGLE_CLIENT_SECRET_FIREFOX is set but is not used.\n' +
        '   Remove it from .env.local, and rotate the secret in the Google console\n' +
        '   if it was ever built into a package.\n',
    )
  }

  const envDefines = {
    __VAULT_DEBUG__: vaultDebug,
    __TARGET_BROWSER__: JSON.stringify(targetBrowser),
    'import.meta.env.VITE_GOOGLE_CLIENT_ID': JSON.stringify(env.VITE_GOOGLE_CLIENT_ID || ''),
    'import.meta.env.VITE_GOOGLE_CLIENT_ID_FIREFOX': JSON.stringify(
      env.VITE_GOOGLE_CLIENT_ID_FIREFOX || '',
    ),
  }

  if (buildBackground) {
    // Firefox event page background build
    return {
      root: 'src',
      envDir: resolve(__dirname),
      publicDir: false, // Do not copy publicDir again
      resolve: {
        alias: {
          '@core': resolve(__dirname, 'src/core'),
          '@app': resolve(__dirname, 'src/app'),
          '@shared': resolve(__dirname, 'src/shared'),
        },
      },
      define: envDefines,
      build: {
        outDir: resolve(__dirname, `dist/${targetBrowser}`),
        emptyOutDir: false,
        sourcemap: process.env.NODE_ENV === 'development' || vaultDebug,
        rollupOptions: {
          input: {
            'service-worker': resolve(__dirname, 'src/background/service-worker.ts'),
          },
          output: {
            format: 'iife',
            entryFileNames: 'service-worker.js',
          },
        },
      },
    }
  }

  // Standard React UI build (Chrome UI + BG, or Firefox UI)
  const input: Record<string, string> = {
    app: resolve(__dirname, 'src/app/app.html'),
    options: resolve(__dirname, 'src/options/options.html'),
  }

  if (targetBrowser === 'chrome') {
    input['service-worker'] = resolve(__dirname, 'src/background/service-worker.ts')
  }

  return {
    root: 'src',
    envDir: resolve(__dirname),
    publicDir: resolve(__dirname, 'public'),
    plugins: [react(), tailwindcss(), manifestEnvPlugin(env, targetBrowser)],
    resolve: {
      alias: {
        '@core': resolve(__dirname, 'src/core'),
        '@app': resolve(__dirname, 'src/app'),
        '@shared': resolve(__dirname, 'src/shared'),
      },
    },
    define: envDefines,
    build: {
      outDir: resolve(__dirname, `dist/${targetBrowser}`),
      emptyOutDir: true,
      sourcemap: process.env.NODE_ENV === 'development' || vaultDebug,
      rollupOptions: {
        input,
        output: {
          entryFileNames: (chunkInfo) => {
            if (chunkInfo.name === 'service-worker') {
              return 'service-worker.js'
            }
            return 'assets/[name]-[hash].js'
          },
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash].[ext]',
        },
      },
    },
  }
})
