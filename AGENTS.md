# URL Vault: instructions for AI agents

This is the main instruction file for AI tools; `CLAUDE.md` only points here. Do not create other agent-instruction or metadata documentation files.

URL Vault is a Manifest V3 extension (Chrome and Firefox) for encrypted private bookmarks in hierarchical folders, with optional Google Drive sync. The encrypted vault is stored locally in IndexedDB and synced as one encrypted snapshot file.

## Documents

- `TECHNICAL_SPEC.md`: data model, encryption, architecture and messaging, sync and merge, UI rules, audit constraints. Read it before architectural decisions.
- `CONSTRAINT_NOTES.md`: for every rule under "Critical constraints", a section of the same name with the reason, history and detail, plus the key data flow and the full module map. Read the matching section before changing code a rule covers; keep both files in step.
- `PLAN.md`: the v2 migration plan, review-finding traceability and dated change entries. `TESTING.md`: test layout, helper rules, manual Firefox checklist. `README.md`: features, installation, npm scripts.
- `RELEASING.md`: the release procedure (version number, tag, packages, GitHub release, store uploads). Release only when the user asks.
- `store/`: store submission material, not to be changed casually (`CHECKLIST.md` is the ordered submission gate; `OAUTH_SETUP.md` the OAuth clients; `PRIVACY.md` the canonical privacy policy, mirrored in `docs/privacy/index.html`, which must stay in step).
- `docs/`: GitHub Pages source; `docs/index.html` keeps the `EXTENSION_ID` placeholder and AMO link until the store IDs exist; `docs/api/` is the gitignored TypeDoc output.
- `.github/workflows/ci.yml`: CI on every push and pull request.

## Tech stack and commands

TypeScript (strict), React 18, Vite (four entry points), Tailwind CSS 4 (`@tailwindcss/vite`), Zustand, @hello-pangea/dnd, @tanstack/react-virtual, Vitest, Playwright.

```bash
npm run build              # both targets (build:chrome -> dist/chrome/, build:ff -> dist/firefox/)
npm run dev                # watch and rebuild both targets (dev:chrome, dev:ff)
npm test                   # all unit tests, no build needed (test:watch; one file: npx vitest run <path>)
npm run test:build         # build both targets, then check dist/ (tests/build-artifacts.test.ts)
npm run test:integration   # build Chrome + Playwright E2E (once: npx playwright install chromium)
npm run type-check         # TypeScript on src/ without emitting
npm run type-check:all     # also tests/, scripts/ and the config files (tsconfig.tests.json)
npm run lint               # ESLint on the whole project
npm run lint:ff            # web-ext lint on dist/firefox/
npm run format             # Prettier --write (src, tests, scripts, configs)
npm run docs               # TypeDoc -> docs/api/index.html
npm run package            # production build + url-vault-<browser>-<version>.zip for both targets
```

OAuth client IDs come from `.env.local` (gitignored, copy `.env.example`): `VITE_GOOGLE_CLIENT_ID`, `VITE_GOOGLE_CLIENT_ID_FIREFOX`, optional `CHROME_EXTENSION_KEY`. No client secret is ever used or bundled; `npm run test:build` fails on one. The Google sign-in on Firefox and Edge must be retested without a secret (`store/OAUTH_SETUP.md` 3c).

## Code quality baseline

After every change: `type-check` clean; `lint` with zero errors and warnings; `format` a no-op (run it before committing); `npm test`, `test:build` and `test:integration` pass; every export in `src/core/` and `src/app/hooks/` has a TSDoc comment; `npm run docs` gives zero TypeDoc warnings.

## Build layout

Vite builds `dist/chrome/` (ES-module service worker) or `dist/firefox/` (event page as one IIFE, Gecko settings with `strict_min_version` 128, which Tailwind CSS 4 needs, `sidebar_action`), each with `app/app.html`, `options/options.html`, `service-worker.js` and `manifest.json`. The `manifest.json` template is at the project root; `manifestEnvPlugin` in `vite.config.ts` transforms it per target. `public/` holds only `icons/`. Vitest has its own `vitest.config.ts`. Load `dist/chrome/` unpacked in `chrome://extensions`; Playwright loads the same directory.

## Architecture and modules

Three MV3 contexts talk over `chrome.runtime` ports (`TECHNICAL_SPEC.md` section 3): the service worker (`src/background/`: router, `VaultSession`, window toggle, context menu, alarms; stateless by design), the app window (`src/app/`: popup window, side panel or Firefox sidebar; its Zustand store mirrors the background and never holds key material) and the options page (`src/options/`). `src/core/` holds `crypto/`, `data/`, `storage/`, `sync/` and `messaging/`; `src/platform/` the per-browser adapters, the only code that branches per browser; `src/shared/` constants and helpers. `CONSTRAINT_NOTES.md` has the key data flow and the full module map.

## Testing

Unit tests (`npm test`) are in `tests/core/`, `tests/background/`, `tests/app/`, `tests/options/` and `tests/shared/`; Playwright E2E tests in `tests/integration/`. `TESTING.md` section 5 describes each file and the helper rules (`addBookmark` by RPC injection, `DUPLICATE_CAPTURE` per folder, one `appPage` per serial suite, combine tests that scan for `ring-blue-500`).

## Critical constraints

Each rule starts with its name; the section of that name in `CONSTRAINT_NOTES.md` has the full text.

### Security and storage

- Never store plaintext on disk: IndexedDB and `chrome.storage.local` hold only ciphertext and non-sensitive settings; plaintext lives only in memory and `chrome.storage.session` (session key, locked-capture queue). Never call `setAccessLevel` on `storage.session`.
- Stable per-vault salt / no password retention: the salt rotates only on password change. `VaultSession` holds key and salt, never the password. PBKDF2 runs only in `deriveVaultKey` at unlock, restore and rekey; `encodeSnapshot` never derives keys or makes salts. `changePassword` checks the old password by trial decryption.
- Snapshot envelope format 2: the header is authenticated as AES-GCM additional data; format 1 still decrypts, other formats are refused, iterations must lie in 100,000 to 5,000,000. One-way: older builds cannot read format 2.
- Schema version from the payload: the payload's `schemaVersion` wins over the header; a newer schema is refused with `UNSUPPORTED_SCHEMA` everywhere, sync included, never stamped down.
- Atomic writes: `saveEncryptedVault` reads the pointer, writes the blob under a new version key, updates the pointer and prunes in one transaction. Never overwrite the current blob.
- Sender validation: every port and message handler verifies the sender via `chrome.runtime.id`.
- Tombstones: a deletion sets `deletedAt` and never removes the record; a folder tombstone deletes all descendants.
- Incognito: `spanning` mode; check `chrome.extension.isAllowedIncognitoAccess()` before incognito operations.
- No vault content in logs: no URLs, titles, folder names, keys or passwords in console output; log errors through `safeErrorLabel`.
- OAuth without a client secret: Google sign-in uses PKCE only and a `state` from `crypto.getRandomValues`. If Google rejects the exchange, change the client type, never bundle a secret.

### Data model

- Folder order invariant: every live item appears exactly once, in the order of the folder its parent pointer names; `normalizeChildrenOrder` runs at the end of `mergeVaults` and in `VaultModel.fromPayload`.
- Reorders use `orderUpdatedAt`: an order change sets the folder's `orderUpdatedAt`, never its `updatedAt`; the merge takes the newer order and puts items only the other side knows at the top.
- Bookmark URL policy: only well-formed http(s) URLs (`isAllowedBookmarkUrl`); the model throws `INVALID_URL`. Old vaults with other URLs still load; the UI refuses to open those links.

### Background and session

- Stateless background / `ensureSession()`: the worker's memory is a rebuildable cache; a killed worker must be indistinguishable from a live one. Every vault-touching operation goes through `ensureSession()`.
- One exclusive queue in `VaultSession`: every state change (mutation, import, restore, rekey, lock, reset, capture queue, activity, rehydration) runs in `exclusive()`; concurrent `ensureSession()` calls share one rehydration. Code inside the queue never waits on the queue or on a sync.
- Lock generation: `lock()` bumps `lockGeneration` and wipes memory at once; an operation whose captured generation changed stops, so nothing in flight undoes a lock.
- Session key cache: the freshly derived key is exported once to `chrome.storage.session` (`SESSION_CACHE_KEY`) and kept in memory only as a non-extractable re-import. `lock()` removes the entry.
- Auto-logout via `chrome.alarms`: a periodic 1-minute alarm, never `setTimeout`; the setting is read at every check. `ensureSession()` (fast path too) and `activityPing` repeat the check; a ping never revives an expired session. `ensureAutoLogoutAlarm()` creates the alarm only when absent.
- Pending-capture queue lives in `storage.session`: locked captures (http(s) only, at most 100) are replayed into the root folder with an explicit `parentId`; only replayed or duplicate items leave the queue. Never in `storage.local`; reset clears it.
- Router registration is synchronous: call `installSessionRouter(session)` at the top level of the service worker.
- Single window: one app window at a time, via a stored windowId validated on every toggle.
- VaultMutation `parentId`: `applyMutation` spreads `mutation.parentId` into the `data` argument.
- Context menu duplicate ID: `onInstalled`, `onStartup` and a settings change create the item idempotently (create, read `chrome.runtime.lastError`, update on a duplicate id); never `removeAll` at worker start.
- Context-menu capture opens the UI synchronously: when the vault is not unlocked in memory, the surface opens before the handler's first await (`sidebarAction.open()` and `sidePanel.open()` need the user action).
- `manifest.json` `oauth2` block: with `VITE_GOOGLE_CLIENT_ID` unset, `manifestEnvPlugin` strips the whole block; Chrome refuses an empty `client_id`.

### Messaging

- Port disconnect `lastError`: every `onDisconnect` listener reads `chrome.runtime.lastError`.
- Port reconnect is a simple retry: `connectToBackground` reconnects after 500 ms, with no handshake; `rpcCall` rejects at once when its port disconnects.
- Port reconnect / stale RPC: the `useSessionEvents` effect sets `cancelled` in its cleanup; an in-flight `SESSION_STATUS` RPC checks it before updating state.
- Port must be stored in state, not only in a ref: `MessagingProvider` keeps the port in `portRef` and in React state; replacements go through `adopt()`.
- Lock and keepalive messages: every lock pushes `SESSION_LOCK` to all ports. An unlocked UI sends `KEEPALIVE` every 20 s while visible (not activity) and `ACTIVITY_PING` on real interaction, at most every 30 s.

### Sync

- One sync at a time: syncs run under one sync lock. The engine works on a copy; `applyMerged` applies the result in the queue, merged with a changed live model, persisted before `sync_metadata`. A lock or key change discards it (`SYNC_ABORTED`).
- Auto-sync via a one-shot alarm: mutations (re)create `AUTO_SYNC_ALARM` (30 s). Syncs without a user action are non-interactive and fail with `AUTH_REQUIRED` instead of opening a window.
- Errors cross ports as codes: the background sends only codes from `src/shared/error-codes.ts` (`wireErrorOf`, else `UNKNOWN_ERROR`), never raw HTTP, Google or WebCrypto text; user copy lives in `src/app/utils/syncErrors.ts`.
- Sync identity permission is per-browser: request sync permissions only through `requestSyncPermissions()`, which calls `permissions.request()` first in the user action. Chrome asks for `identity` plus the origin, Firefox for the origin only.
- Firefox data-collection consent: on Firefox 140+ the permission request includes `data_collection: ['bookmarksInfo']`, and every sync, restore and key recovery checks `hasSyncDataConsent()` first (`DATA_CONSENT_REQUIRED`).
- Sync NO_PROVIDER: `triggerSync` returns `{ success: false, error: 'NO_PROVIDER' }`; no toast, and `SyncButton` reopens the provider picker.
- Test Connection is read-only: `testConnection` works while locked, calls `probeRemoteFile()`, never `ensureRemoteFile()`, never throws, and reports an empty file as absent.
- Sync change tokens are opaque, equality-only: compare them only with the stored `lastRemoteToken`. Drive uses `version`, sends no `If-Match`, and prefers the stored `remoteFileId`.
- Sync progress labels: a new sync step needs an entry in `sync-engine.ts` and in `PROGRESS_LABELS` (`SyncSection.tsx`).
- Same password across all devices: `KEY_ROTATED` (remote salt differs) and `PASSWORD_MISMATCH` (same salt, decryption failed) stay distinct; `KEY_ROTATED` opens `KeyRecoveryModal`.
- Restore from cloud: works while locked and sets up the session as `unlock()` does; a local vault of the same lineage (root folder id, password) is merged, else replaced. Errors: `NO_REMOTE_VAULT`, `PASSWORD_MISMATCH`.
- Restore from file: `restoreFromFile` and `importVault` decrypt before writing, so a failure changes nothing; a restore with another salt clears `sync_metadata`. Keep the options copy-paste textarea.
- Password change sync ordering: with sync set up, `changePassword()` first merges with the old key and aborts unchanged if that fails; after the rekey it pushes `keep_local`, and a failed push sets `sync_rekey_pending` and returns `{ syncWarning }`.
- First-sync conflict dialog is one-time: with `syncMetadata === null` and an existing remote file, sync waits for the merge / keep_local / keep_remote choice.
- `conflictResolution` modes: `merge` (default; token comparison, 412 retried at most 3 times), `keep_local` (upload only, forced while `sync_rekey_pending` is set), `keep_remote` (download only).

### UI state

- Lock wipes the UI store: every transition to locked calls the store's `reset()` in the app window and the options page. Mount `useSessionEvents()` once per page; `useSession()` only gives actions.
- Unlock, sync and action errors are separate: `unlockError` for the lock screen, `syncError` for the footer and key recovery, toasts for transient action errors.
- Expansion state is ephemeral: `expandedFolderIds` resets on every lock; code and tests expand a folder before inspecting it.
- Multi-select is ephemeral: `organizeSelectedIds` resets on every lock; no separate mode. Ctrl/Cmd+click toggles, Shift+click selects a range, a plain click keeps its action. Bulk actions go through `useBulkActions` with real counts; "Delete (N)" deletes the whole selection; `FolderPickerModal` hides selected subtrees.
- Move hooks are silent: move and delete hooks return a result and show no toast (delete with `quiet`); drag & drop rolls back a failed move.
- Active folder is ephemeral: `activeFolderId` (`null` = root) is the TopBar destination, resets on lock, clears when its folder or an ancestor is deleted, and is mirrored only into `chrome.storage.session` (`SESSION_ACTIVE_FOLDER_ID`).
- Tree focus ring reflects real DOM focus: the tree container holds focus (`aria-activedescendant`; rows are not Tab stops); row clicks call `parentRef.current.focus()`; `onKeyDown` bails on bubbled keys and open dialogs. Alt+ArrowUp/Down moves the focused row among its live siblings (`resolveKeyboardMove`).
- Dialogs use `Modal.tsx`: every app-window dialog uses the shared `Modal` (role, label, focus trap, Escape, focus return).
- Bookmarks open in the last focused normal window: never in the vault's own window; open preferences are read through `SETTINGS_GET`.
- Open Folder Tabs: direct-child, live bookmarks only, through `useOpenTabs` / `openFolderTabs`, with settings read via `SETTINGS_GET` at click time; non-http(s) links are skipped and counted.

### Capture, creation and drag & drop

- Instant bookmark capture: "+ Bookmark" and the folder-row "+" create the bookmark from `getActiveTabInfo()` at once; from the popup window only the last focused normal window with the same private state counts. Only http(s) tabs; else an error toast.
- Context-menu capture destination: `resolveCaptureDestination` uses the `SESSION_ACTIVE_FOLDER_ID` mirror when it names a live folder, else root; the locked-queue replay always goes into root. `DUPLICATE_CAPTURE` shows an "Already bookmarked in …" notification.
- Insert at top: new bookmarks and folders go to index 0 of the destination on every creation path.
- New-folder name suggestion: `FolderForm` pre-fills the first free `new`, `new-1`… (`suggestNewFolderName`); duplicate folder names are allowed by design.
- Tree drag & drop: an expanded folder collapses while dragged and re-expands at the end, also when cancelled; dropping onto a folder moves the item in first; a 700 ms hover expands a folder. Drop maths lives in `src/app/utils/dropTarget.ts`; rows are positioned with `top`.
