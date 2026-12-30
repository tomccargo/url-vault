# URL Vault

Low-friction private encrypted bookmarks manager with hierarchical folders that can sync across browsers.

URL Vault is a Manifest V3 browser extension for Google Chrome and Mozilla Firefox that keeps your URLs encrypted and organized.

Your bookmarks are encrypted with a unretrievable password you control - bookmarks are never stored or transmitted unencrypted. Can optionally sync encrypted bookmarks between Firefox and chromium-based browsers. When sync is on, the Google sign-in tokens are kept in the browser's extension storage, as the [privacy policy](store/PRIVACY.md) describes.

## Features

- **Very low friction** — capture, organize, and open bookmarks in seconds with minimal setup or clicks
- **AES-256-GCM encryption** — encryption key derived locally using PBKDF2-SHA256 (600,000 iterations) and never leaves your device
- **Hierarchical folders** — organize bookmarks into nested folders with drag-and-drop reordering
- **Instant capture** — right-click any page to add it to your vault, or use the toolbar button
- **Open folder as tabs** — open all bookmarks in a folder as tabs with a single click, in an open browser window (a new window only when none with the right private-browsing state is open), with configurable inter-tab delay
- **Multi-select** — select rows with Ctrl-click and Shift-click, then open, move or delete them together
- **Optional cloud sync** — sync your encrypted vault snapshot to your own Google Drive AppData folder; only you can decrypt it
- **Auto-lock** — vault locks automatically after a configurable idle timeout
- **Side panel or popup** — open as a browser side panel or a popup window
- **Import / export data hub** — export or restore encrypted snapshots, export/import Netscape HTML bookmarks, and inspect plaintext data
- **No analytics, no telemetry** — the extension makes zero tracking or telemetry calls

## Tech Stack

- **Language:** TypeScript (strict)
- **Framework:** React 18
- **Styling:** Tailwind CSS 4
- **State Management:** Zustand
- **Build Tool:** Vite
- **Storage:** IndexedDB (local, encrypted)
- **Encryption:** Web Crypto API (PBKDF2-SHA256, AES-256-GCM)
- **Virtualization:** @tanstack/react-virtual
- **Drag & Drop:** @hello-pangea/dnd

## Installation (Development)

1. Clone the repository:
   ```bash
   git clone https://github.com/tomccargo/url-vault.git
   cd url-vault
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Build the extension:
   ```bash
   npm run build
   ```
4. Load the extension:
   - **Chrome**: Open Chrome and navigate to `chrome://extensions/`. Enable **Developer mode** (top right toggle). Click **Load unpacked** and select the `dist/chrome/` folder.
   - **Firefox** (128 or later): Open Firefox and navigate to `about:debugging#/runtime/this-firefox`. Click **Load Temporary Add-on...** and select `dist/firefox/manifest.json`.

## Development

- `npm run dev` — build and watch both targets for changes
- `npm run dev:chrome` — build and watch Chrome target
- `npm run dev:ff` — build and watch Firefox target
- `npm test` — run unit tests (Vitest); needs no build
- `npm run test:build` — build both targets, then check the build output (manifests, no source maps, no client secret)
- `npm run test:integration` — build Chrome target then run end-to-end Playwright tests in a real Chromium instance (requires `npx playwright install chromium` on first use)
- `npm run type-check` — TypeScript type-check of `src/` without emitting output
- `npm run type-check:all` — type-check `src/`, `tests/`, `scripts/` and the config files
- `npm run lint` — run ESLint on the whole project
- `npm run lint:ff` — run Mozilla's `web-ext lint` on `dist/firefox/`
- `npm run format` — format code with Prettier
- `npm run docs` — generate TypeDoc HTML API reference to `docs/api/index.html`
- `npm run package` — production build + zip both targets for store submission

## Architecture

URL Vault uses a Manifest V3 architecture with three isolated execution contexts:

- **Service Worker / Background Script** (`src/background/`) — the session host. Owns the message router, the `VaultSession`, toolbar click handler, window toggle, context menu, and the auto-logout alarm. It is stateless by design: session keys are cached in `chrome.storage.session` and rehydrated dynamically, allowing the background script to be killed and restarted at any time.
- **App Window** (`src/app/`) — React UI rendered in a popup window or sidebar; Zustand store mirrors vault state received from the service worker; never holds key material.
- **Options Page** (`src/options/`) — configuration, password management, sync, export/restore, and data view; connects to the service worker via the same messaging layer.

## Security

URL Vault derives a strong encryption key from your password using PBKDF2-SHA256 with 600,000 iterations (current OWASP recommendation).

This key exists only in memory and is cached in `chrome.storage.session` (memory-backed, never written to disk, and cleared on browser exit) to allow stateless background rehydration.

It is never persisted to disk or transmitted over the network.

The encrypted vault is written atomically to IndexedDB — a new blob is written under a new version key before the pointer is updated, so a partial write never corrupts your data.

When cloud sync is enabled, the vault is compressed (gzip) and re-encrypted before upload.

Each encrypted snapshot authenticates its header (format, versions, key-derivation settings) together with the data, so a changed header fails like a wrong password. This snapshot format (format 2, since 2026-12-30) cannot be read by older versions: update every browser that syncs the vault.

Only `http` and `https` links are saved or opened. Google sign-in uses PKCE without a client secret; on Firefox, Edge and other browsers without Chrome's own sign-in, the refresh token is kept in the extension's local storage and is removed and revoked when you disconnect sync.

**The developer has no access to your data. If you forget your password, your data cannot be recovered**.

## License

MIT, see [LICENSE](LICENSE).
