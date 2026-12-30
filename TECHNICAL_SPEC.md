# URL Vault - Technical Specification

> **Version 2 — Architecture Spec (Implemented 2026-07-03)**
> This document describes the v2 architecture: dual-browser (Firefox primary, Chrome secondary), 
> a stateless background session host with `storage.session` key caching (no offscreen document), 
> and a token-comparison sync protocol. The migration from v1 is complete.
> Updated 2026-12-30 for the review fixes (PLAN.md, "Review fixes of 2026-12-30"): envelope format 2,
> order invariant, URL policy, the session host's exclusive queue, alarm-based auto-sync, OAuth without a secret.

---

## 0. Browser Targets & Build

### Targets
| | Firefox (primary) | Chrome (secondary) |
|---|---|---|
| Background | MV3 **event page** (`background.scripts`) | MV3 **service worker** |
| Primary UI surface | `sidebar_action` (sidebar) | Popup window (`chrome.windows.create`) + side panel |
| Minimum version | 128 (Tailwind CSS 4 needs 128; `storage.session` since 115, MV3 event pages since 109) | 116 |
| Google auth | `launchWebAuthFlow` + auth code + PKCE | `chrome.identity.getAuthToken` (manifest `oauth2` block, Chrome build only); Edge, Brave and other Chromium browsers without it use `launchWebAuthFlow` + PKCE like Firefox |
| Cloud storage | Google Drive (AppData folder) | Google Drive (AppData folder) |
| Store | AMO (signing mandatory; source bundle required for review) | Chrome Web Store |

### Single codebase, dual build
- One repo. `src/core`, `src/app`, `src/options`, and `src/background` are shared.
- Browser-specific divergence is confined to a **platform adapter layer** (`src/platform/`):
  auth flow selection, window-geometry persistence, UI-surface wiring. Nothing outside
  `src/platform/` may branch on browser.
- The build emits two outputs: `dist/chrome/` and `dist/firefox/`, each with its own
  generated `manifest.json` (extending the existing `manifestEnvPlugin` into a per-target
  manifest generator). Differences: `background` key shape, `sidebar_action` vs
  `side_panel`, `browser_specific_settings.gecko` (id, `strict_min_version`,
  `data_collection_permissions`), `oauth2` block and optional `"key"` (Chrome only),
  permission list.
- The `chrome.*` namespace is used throughout (Firefox implements it, callbacks included).
  No `webextension-polyfill`.

---

## 1. Data Model & Integrity

### Identifiers & Types
- **UUID v4**: Used for all folder and bookmark IDs.
- **Stable Root**: A single root folder (generated on first run) remains stable for the life of the vault.
- **Relationships**: Parent-child relationships are represented using IDs, not paths.

### Implicit Deletion (Tombstones)
- **Ancestor Dominance**: Folder deletion is implicit. If a folder's `deletedAt` is set, all descendants are considered deleted.
- **Resurrection Rule**: During a merge, `repairOrphans` (`src/core/data/tree-integrity.ts`) walks each live item's whole ancestor chain and takes the latest `deletedAt` among its deleted ancestors. The item is "resurrected" (reparented to root) when its `updatedAt` is strictly newer than that time. An item whose chain reaches a missing folder is an orphan and is also reparented to root.

### Ordering Model
- **Explicit Ordering**: Each folder maintains a `childrenOrder` array of IDs.
- **Default Insertion**: New items are inserted at the top (index 0) by default.
- **Persistence**: Ordering arrays are part of the encrypted payload and are reconciled during merges.
- Order invariant: every live item appears exactly once, in the `childrenOrder` of the folder its parent pointer names. `normalizeChildrenOrder` (`src/core/data/tree-integrity.ts`) enforces it at the end of every merge and in `VaultModel.fromPayload`, so a damaged vault heals when it is loaded; children missing from an order are inserted at the top. The tree renderer walks the orders with a visited set as a second guard.
- Order timestamps: a folder's optional `orderUpdatedAt` records the last change of its children order (reorder, move, insert). Order changes never touch the folder's `updatedAt`. The merge takes each folder's order from the side with the newer `orderUpdatedAt` and inserts the items only the other side lists at the top.
- URL policy: a bookmark URL must be a well-formed absolute `http:` or `https:` URL with a host (`isAllowedBookmarkUrl`, `src/core/data/url-policy.ts`). The model throws `INVALID_URL` on creation and edit; HTML import skips and counts other URLs. Vaults that already hold other URLs still load, and the UI refuses to open those links.

### Merge caveats (by design)
- Conflict resolution is **record-level LWW on `updatedAt`** (ISO-8601 strings, comparable lexicographically). Device clock skew can cause a genuinely-newer edit to lose; this is inherent to LWW and accepted for bookmark-scale data.
- `dbVersion` after merge is `max(local, remote) + 1`. It is a monotonic counter used for local dirty-tracking, **not** for conflict detection (the remote change token is — see §4).

---

## 2. Security & Encryption

### Key Derivation (KDF)
- **Algorithm**: PBKDF2 with SHA-256.
- **Iterations**: 600,000 (OWASP 2024 recommendation).
- **Salt**: 16-byte random salt, **stable per vault**. Generated at vault creation; rotated **only** on password change. The salt travels in every snapshot envelope, so all devices sharing a vault share the salt. Consequence: the KDF runs **once per unlock**, not per write, and a salt mismatch during sync is a well-defined signal that the password was changed on another device (§4).

### Cipher (AES-GCM)
- **Algorithm**: AES-256-GCM (Authenticated Encryption).
- **IV/Nonce**: 12-byte random IV per encryption operation.

### Session key model (no password retention)
- On unlock, the key is derived from the password + stored salt, verified by trial-decrypting the current blob, and then the **password is discarded**. The session holds:
  - a non-extractable `CryptoKey` in background memory (fast path), and
  - the **raw key bytes (base64) in `chrome.storage.session`** (memory-backed, never written to disk, cleared automatically when the browser exits).
- `storage.session` access level stays at the default `TRUSTED_CONTEXTS` (extension pages only). Never call `setAccessLevel` to widen it.
- **Lock** = remove key from `storage.session` + null out the in-memory model/key + broadcast the state change. Browser restart implies lock (session storage is gone).
- Password change verifies the old password by deriving with the current salt and trial-decrypting the current blob (no stored password to compare). It then generates a new salt and derives the new key first; only after that are key, salt and iteration count swapped together, the vault re-encrypted and persisted, and the cached key replaced. The key held in memory is always the non-extractable re-import of the cached bytes. See §4 for the sync ordering rules.
- The snapshot codec API takes `(key, salt)` — not a password. Deriving from a password happens only at unlock, restore, password change, and remote-rekey reconciliation.

### Auto-logout
- Implemented with `chrome.alarms` (a `setTimeout` in an evictable background context does not survive restarts).
- `lastActivityAt` is kept in `storage.session` beside the key. The UI sends `ACTIVITY_PING` on real interaction, at most once per 30 s; mutations and captures also refresh it. A periodic alarm (1-minute resolution) compares elapsed time against `auto_logout_minutes` and locks when exceeded.
- Defense in depth: `ensureSession()` (§3) checks expiry both on rehydration and on the in-memory fast path, covering alarm granularity and missed alarms. An activity ping that arrives after the timeout locks the session instead of reviving it.
- `auto_logout_minutes` is read from settings at every check (not only when the user edits it). The options page clamps it to 0 to 10,080 minutes; 0 turns auto-logout off.

### Snapshot Envelope
The vault is stored as a self-describing JSON envelope:
- `formatVersion`, `createdAt`, `dbVersion`, `schemaVersion`.
- `kdf`: algorithm, hash, iterations, salt (base64).
- `cipher`: algorithm, keyLength, iv (base64).
- `compression`: algorithm (e.g., "gzip").
- `ciphertext`: base64 encoded encrypted payload.

Every snapshot is written as format 2. In format 2 the canonical header (format, `dbVersion`, `schemaVersion`, the kdf block, cipher algorithm and key length, compression algorithm; see `envelopeAdditionalData`) is passed to AES-GCM as additional data, so a changed header fails decryption like a wrong key. Format 1 envelopes (header not authenticated) still decrypt, so existing vaults, backups and remotes open; any other format is rejected. The declared iteration count must lie between 100,000 and 5,000,000: the lower bound keeps a tampered envelope from making password guesses cheap, the upper bound from making unlock hang.

Format 2 is one-way: builds before 2026-12-30 reject it. All devices that sync a vault must run the new build before one of them uploads a format-2 snapshot, and a backup exported by the new build cannot be restored by an old one.

Envelope parsing validates the structural fields before any decrypt attempt. The schema version inside the decrypted payload wins over the header value (a format-1 header is not authenticated); a payload from a newer schema than the build knows is refused with `UNSUPPORTED_SCHEMA`, at unlock, import, restore and sync alike, and is never stamped down and rewritten.

### Google sign-in tokens
- Chrome uses `chrome.identity.getAuthToken`; the browser keeps the token. Firefox, Edge and other Chromium browsers without it use the authorization code flow with PKCE over `launchWebAuthFlow` (`src/platform/google-web-auth.ts`). No client secret is read, sent or built in, and the OAuth `state` comes from `crypto.getRandomValues`.
- On that path the access token lives in `chrome.storage.session` and the refresh token in `chrome.storage.local`. The refresh token is a bearer credential limited to the `drive.appdata` scope, whose folder holds only ciphertext; it is deleted only when Google answers `invalid_grant`, so a network error does not force a new sign-in.
- `authenticate({ interactive: false })` uses only a cached token or a silent refresh and throws `AUTH_REQUIRED` instead of opening a window. `signOut()` removes the stored tokens and revokes them at Google; "Disconnect" in Options → Sync calls it.
- The Firefox and Edge sign-in has not been retested since the secret was removed. If Google refuses the code exchange for the "Web application" client type without a secret, the remedy is a client type Google accepts as a public client for these redirect URIs, never a bundled secret (`store/OAUTH_SETUP.md` 3c).

---

## 3. Architecture & Messaging

### Three MV3 contexts (offscreen document removed)
1. **Background** (Chrome: service worker; Firefox: event page) — the session host. Owns the message router, window/sidebar management, context menu, sync orchestration, and the `VaultSession`. It is **eviction-tolerant by design**: all state it holds in memory is a cache that can be rebuilt (see rehydration below). Killing and restarting the background at any time must never lock the vault or lose data.
2. **App UI** (`src/app/`) — React UI. On Firefox: rendered in the sidebar (`sidebar_action`), optionally also a popup window. On Chrome: popup window (`chrome.windows.create`) and/or side panel. Connects to the background via a long-lived runtime port; the Zustand store mirrors vault state pushed by the background. Never holds key material.
3. **Options page** (`src/options/`) — React UI in a regular tab. Same `MessagingProvider` / `useSession` as the app UI; receives `VAULT_STATE_SYNC` pushes and issues RPCs for password change, export/restore, preferences, and sync.

### Session rehydration (the core Path B mechanism)
Every operation that needs the vault goes through `ensureSession()`. When the in-memory `VaultModel` and `CryptoKey` are present, it checks auto-logout expiry and uses them (fast path). Otherwise it reads the key bytes from `storage.session`; when they are absent the vault is locked, and when `lastActivityAt` is past the timeout the key is cleared and the vault is locked. Otherwise it imports the key, loads and decrypts the current blob from IndexedDB and rebuilds the `VaultModel`. No KDF is involved (cached key), so rehydration is fast (tens of ms at 10k bookmarks). Concurrent calls share one rehydration.

The in-memory model is a pure optimization. Correctness never depends on the background staying alive.

### Concurrency in the session host
- One exclusive queue in `VaultSession` runs every operation that reads and then changes session state: mutations, persist, imports, restores, the password-change swap, key recovery, lock, reset, the locked-capture queue and its replay, the auto-logout check, the activity ping and rehydration. Code inside the queue never waits on the queue again and never waits on a sync.
- A lock generation counter is captured when an operation starts and checked after every await. `lock()` increments it and wipes key, salt and model at once, then clears the cached key in queue order, so an operation in flight (a rehydration, an activity ping, a commit) cannot bring the session back.
- Syncs run one at a time under a separate sync lock, which also covers the password change, restore from cloud, key recovery and sync disconnect. The network part of a sync runs outside the exclusive queue; its result is applied inside it (§4).

### Messaging & lifecycle
- UI contexts connect with `chrome.runtime.connect()`. Connecting wakes the background in both browsers, so reconnect-on-disconnect is a simple retry after 500 ms, with no handshake. The v1 offscreen machinery is deleted. `rpcCall` rejects at once when its port is already closed, closes while the call is pending, or posting fails.
- On Firefox, an open port keeps the event page alive; when the UI closes, the event page may be evicted ~30 s later — harmless, because the session key survives in `storage.session`. While the vault is unlocked and the page visible, the UI sends `KEEPALIVE` every 20 s; the router drops it without a reply, and it does not count as activity.
- Every `onDisconnect` listener still reads `chrome.runtime.lastError` to keep the console clean.
- **Sender validation**: all port and message handlers verify the sender via `chrome.runtime.id`.
- RPC protocol: typed envelopes with correlation IDs, plus pushes. The background pushes `VAULT_STATE_SYNC`, `SYNC_PROGRESS`, `SYNC_RESULT`, the session status and, on every lock (manual, auto-logout, reset, a late activity ping), `SESSION_LOCK` to every connected port. `SESSION_LOCK`, `SESSION_RESET` and `ACTIVITY_PING` requests are answered with `RPC_ACK`. `SYNC_DISCONNECT` signs out of the provider and clears the sync settings.
- Each page mounts `useSessionEvents()` once; it handles the pushes, fetches the initial status, and sends the activity ping and the keepalive. `useSession()` only returns actions.
- Console output never holds URLs, titles or folder names; background code logs errors through `safeErrorLabel` (`src/background/log-safety.ts`), which keeps only the code of a `CODE:detail` message.

### Window / surface management
- **Chrome**: single popup window enforced via `windowId` in `storage.session`; geometry persisted (`onBoundsChanged` is Chrome-only — the platform adapter saves geometry on window close on Firefox, or not at all).
- **Firefox**: the sidebar is the primary surface (toolbar button toggles it). Popup-window mode remains available behind the same platform adapter.
- Context menu: the item persists across worker restarts, so it is created idempotently in `onInstalled`, `onStartup` and on a settings change (create, read `lastError`, update on a duplicate id), never removed and re-created at every worker start. `sidebarAction.open()` and `sidePanel.open()` need the user action, so on a context-menu capture the handler opens the UI before its first await whenever the vault is not unlocked in memory.

---

## 4. Sync & Merge Logic

### One Password Per Vault
The vault is encrypted with PBKDF2 + AES-GCM. Every device that syncs must use the same password **and therefore the same salt** (§2). Two distinguishable failure signals:
- **Salt mismatch** (remote envelope salt ≠ local salt): the password was changed on another device. Surfaced as `KEY_ROTATED`; the key recovery dialog prompts for the new password, derives against the **remote** salt, decrypts, migrates the remote payload, merges, and re-keys the local vault to the remote salt/password.
- **Decrypt failure with matching salt**: genuinely wrong password → `PASSWORD_MISMATCH` ("Remote vault uses a different password. All devices must use the same vault password."). Never surface a raw WebCrypto exception.

### Change-detection tokens (opaque, equality-only)
Each provider exposes an opaque **change token** for the remote file. Tokens are compared **only for equality** against the stored `lastRemoteToken`; no other semantics may be assumed.
- **Google Drive**: the `version` field (monotonic, changes on every write). Drive relies purely on token comparison; the residual fetch→upload race window is accepted and documented.

### Provider Interface
`SyncProvider` implements:
- `authenticate({ interactive })` — with `interactive: false` no window opens and `AUTH_REQUIRED` is thrown when no cached or silently refreshed token exists
- `signOut()` — removes and revokes the provider's tokens; never throws
- `probeRemoteFile({ preferredFileId })` — **read-only**; returns `{ fileId, token } | null` (never creates anything — "Test Connection" must have no side effects). The stored `remoteFileId` is used while that file exists; otherwise Drive searches the AppData folder by name and picks the oldest non-empty file, so every device picks the same one even when duplicates exist.
- `ensureRemoteFile()` — creates the file if absent; returns `{ fileId, token }`
- `downloadSnapshot(fileId)` → `{ data, token }`
- `uploadSnapshot(fileId, data, ifMatchToken)` → `{ token }`
- `getRemoteInfo(fileId)` → `{ size?, lastModifiedAt? }`, `{}` when absent

Providers and the engine throw only error codes: `AUTH_REQUIRED`, `AUTH_FAILED`, `NETWORK_ERROR`, `REMOTE_HTTP_ERROR`, `REMOTE_CORRUPT` (the remote file is not JSON or not a valid envelope), `UNSUPPORTED_SCHEMA`, `KEY_ROTATED`, `PASSWORD_MISMATCH`, `SYNC_CONFLICT_RETRY_EXHAUSTED`, `NO_REMOTE_VAULT`; never raw HTTP, Google or WebCrypto text. The UI maps them to text in `src/app/utils/syncErrors.ts`. The Drive provider retries a 401 once after re-authenticating with the same `interactive` setting, and uses a resumable upload for files above 5 MB.

### Sync Protocol (merge mode)
Stored state: `sync_metadata = { provider, remoteFileId, lastRemoteToken, lastSyncAt, lastSyncedDbVersion }`.

1. `probeRemoteFile()`.
2. **No remote file** → `ensureRemoteFile()`, upload, save metadata. Done.
3. **`token === lastRemoteToken`** (remote unchanged since our last sync):
   - If `localPayload.dbVersion === lastSyncedDbVersion` → nothing to do (no-op fast path).
   - Else plain upload, save metadata. Done.
4. **`token !== lastRemoteToken`** (remote changed) → download, verify salt (§4 One Password), decrypt, `mergeVaults(local, remote)`, upload merged, save metadata, return merged model for local persistence.

> **v1 defect this replaces:** the old protocol fetched the *current* remote token and uploaded with `If-Match: <that token>` — a precondition that always passes — so remote changes made since the previous sync were silently overwritten and the merge path was effectively dead code. The stored `lastRemoteToken` comparison is the actual conflict detector; provider preconditions are a secondary guard only.

A remote that is not JSON or not an envelope stops the sync with `REMOTE_CORRUPT`, and one written by a newer schema with `UNSUPPORTED_SCHEMA`; neither is merged and the local vault stays unchanged. An upload answered with `CONFLICT` (HTTP 412) re-enters download, merge and upload, at most 3 times, then `SYNC_CONFLICT_RETRY_EXHAUSTED`. The loop stays in the engine for providers with real preconditions; the Google Drive provider never raises `CONFLICT`.

Applying the result: the engine works on a copy of the model taken under the exclusive queue. It calls `applyMerged(model)` before it saves `sync_metadata`, so the vault is persisted before the metadata claims it is synced. `applyMerged` runs inside the queue; when the live model changed during the sync, the result is merged with it and another auto-sync is scheduled, so no local edit is lost. A lock during the sync discards the result, and a key change (password change, key recovery) discards it with `SYNC_ABORTED`.

### Conflict Resolution Modes (first sync only)
| Mode | Behaviour |
|------|-----------|
| `merge` (default) | Token-comparison protocol above. |
| `keep_local` | Upload with `ifMatchToken = ''` (unconditional overwrite). Never downloads. |
| `keep_remote` | Download, decrypt, return `updatedModel` without uploading; persisted locally. |

Subsequent syncs use `merge` (the user consented to the merge policy at setup time), except while the setting `sync_rekey_pending` is set: then every sync, manual or automatic, runs as `keep_local` until one succeeds (see Password Change).

### Sync triggers
- On unlock and after a restore: if `sync_metadata` exists, a non-interactive sync runs after the locked-capture queue is replayed.
- After mutations, imports, captures and merged restores: the one-shot alarm `AUTO_SYNC_ALARM` is (re)created with a 30 s delay. Re-creating an alarm with the same name replaces it, which is the debounce; the alarm wakes a stopped worker. No `setTimeout` is used. A lock and a password change cancel it.
- Manual: the Sync button and Options → Sync. Only syncs started by a user action authenticate interactively; the automatic ones fail with `AUTH_REQUIRED` instead of opening a sign-in window, and the footer asks the user to press Sync.
- Failures from automatic syncs are surfaced non-modally (status footer) and never block local operation.

### Restore from Cloud
`restoreFromCloud(provider, password)` is the recovery path on a fresh install and works while locked. It authenticates and probes; no file or an empty file gives `NO_REMOTE_VAULT`. It downloads the remote, derives the key once from the remote salt and decrypts (`PASSWORD_MISMATCH` on failure, `REMOTE_CORRUPT` for a file that is not an envelope) and migrates. When a local vault exists, decrypts with the same password and has the same root folder id (same lineage), it is merged with the remote so unsynced local changes survive, and the merged vault uploads on the next sync; otherwise the remote replaces it. The result is persisted under the remote salt, the session is set up like `unlock()`, and `sync_metadata` records the remote's token.

### Restore from file and import
`restoreFromFile(blob, password)` works while locked and restores an exported encrypted backup. It decrypts with the backup's password before writing, so a wrong password (`PASSWORD_MISMATCH`) or a corrupt or unsupported file (`INVALID_FORMAT`) changes nothing. When the backup's salt differs from the previous local vault's, `sync_metadata` is cleared, so the next sync goes through the first-sync conflict dialog instead of uploading over the remote. The first-run lock screen and Options → "Restore from encrypted backup" use it.

`importVault(blob)` takes a blob encrypted with the current session key. It requires an unlocked vault and validates, decrypts and migrates before writing; it returns `INVALID_FORMAT`, `PASSWORD_MISMATCH` or `UNSUPPORTED_SCHEMA` and leaves the vault untouched on any of them.

### Password Change (ordering matters)
`changePassword(old, new)` holds the sync lock for its whole run. It verifies the old password by trial decryption and cancels a pending auto-sync. When sync is configured it first runs a merge sync with the old key, pulling remote changes before the rekey so they cannot be destroyed; if that sync fails, the change is aborted before anything is modified (`PRESYNC_FAILED`). It then derives the new key from a new salt, swaps key, salt and iterations together, re-encrypts and persists, and replaces the cached key. Finally it sets `sync_rekey_pending` and uploads with `keep_local`, because the remote must be rekeyed too. A failed upload never throws: it returns `{ syncWarning }`, and `sync_rekey_pending` stays set so the next sync, manual or automatic, retries the `keep_local` upload instead of reporting `KEY_ROTATED` against its own old remote. Other devices see `KEY_ROTATED` on their next sync and are asked for the new password.

### Atomic Persistence
- Local: `saveEncryptedVault` reads the pointer, writes the new snapshot under a new version key, updates the pointer and prunes old versions beyond the retention count in one IndexedDB transaction. Two concurrent saves can never write the same version, and a failed step leaves the old pointer and blob intact.
- **Remote**: token comparison (plus `If-Match` where supported) prevents overwriting unmerged remote changes.

---

## 5. UI/UX Logic

### Instant Bookmark Creation
- **Trigger**: Clicking the "+" action on a folder row or the TopBar "+ Bookmark" button immediately creates a bookmark from the currently active browser tab — no form is shown.
- **Destination**: The folder-row "+" button targets that specific folder. The TopBar "+ Bookmark" button targets `activeFolderId ?? rootFolderId` (see Active Folder below).
- **Duplicate check**: scoped to the destination folder — if a non-deleted bookmark with the same normalized URL already exists in the folder the bookmark is being added to, no duplicate is created and an info toast names that folder. The same URL may live in different folders. (Originally vault-wide; scoped per-folder 2026-07-06.)
- **Bookmarkable URLs**: Only well-formed `http://` and `https://` URLs are accepted (`isAllowedBookmarkUrl`, §1). `chrome://`, `about:`, extension pages, `data:`, `javascript:`, and other schemes are rejected with an error toast.
- Tab resolution (`getActiveTabInfo` in `src/app/utils/tab.ts`): when the UI shares a window with content (Firefox sidebar, Chrome side panel), the current window's active tab. From the popup window, the active tab of the last focused normal window, and only when that window's private state matches the popup's; never another window, and never a private window that merely has an http(s) tab.
- **Edit flow unchanged**: Editing an existing bookmark opens the `BookmarkForm` modal.

### Capture while locked
- The context-menu "Add to URL Vault" while locked queues the capture in `chrome.storage.session` (memory-only — plaintext never touches disk; the v1 `storage.local` queue is removed). The queue accepts only http(s) URLs and at most 100 items (`CAPTURE_QUEUE_FULL`, shown as a notification); every queue operation runs in the session's exclusive queue. On the next unlock or restore the items are replayed into the root folder in one commit; items that were added or were duplicates leave the queue, items that failed otherwise stay for the next unlock. Reset clears the queue. It does not survive a browser restart; that loss is accepted.
- When the vault is not unlocked in memory, the context-menu handler opens the app UI before its first await, so the sidebar or side panel can open within the user action.

### Multi-select
- There is no separate mode: selection works in the normal tree. The selected IDs are `organizeSelectedIds` (Zustand).
- Ctrl+click (Cmd+click on macOS) on a row toggles it; Shift+click, and Shift+ArrowUp/ArrowDown in the tree, select the range from an anchor (`selectionAnchorRef` in `TreeView`) to the row. A plain click keeps its normal action (open a bookmark, expand a folder).
- Right-click opens a context menu (`ContextMenu`). On an unselected row it first selects that row alone. With several rows selected it offers open in tabs, "Move to…", delete and deselect all; with one row, the single-item actions.
- While anything is selected, the TopBar becomes a selection bar: "Done", the count, Select/Deselect all, open the selected bookmarks as tabs, Move and Delete, with a progress label during bulk operations.
- Enter or Space in the tree opens the selected bookmarks. Escape, "Done" or a click on empty space below the tree clears the selection.
- **Move to…** (`FolderPickerModal`): DFS-ordered folder picker; selected folders and their subtrees excluded to prevent cycle-moves. Folders move first, then bookmarks, each as a silent move.
- **Delete**: `ConfirmDialog` with item count; folders first (implicit descendant tombstones), then bookmarks; `{ quiet: true }` per item, one summary toast. "Delete (N)" deletes the whole selection.
- Bulk move and delete run through `useBulkActions`, shared by the selection bar and the context menu. The summary toast gives the real counts, for example "Moved 3 of 5 items; 2 could not be moved".
- Move and delete hooks return a result (`MutationOutcome`) and show no toast of their own; drag & drop and the bulk actions report it. A failed drag & drop move is rolled back to the previous state.
- Drop position maths lives in pure functions in `src/app/utils/dropTarget.ts` (`resolveDropBetween`, `resolveDropOnto`).
- **Ephemeral**: `organizeSelectedIds` resets on every vault lock.

### Active Folder
- `activeFolderId: string | null` (Zustand); `null` = root. Designates the destination for TopBar captures.
- Folder-row "+ Bookmark" creates in that folder **and** sets it active; "+ Subfolder" opens the name dialog and sets the parent active.
- TopBar chip `📁 FolderName ×` between action buttons and search; × clears.
- Auto-cleared when the active folder is deleted. Ephemeral — resets on lock, never persisted.

### First-Run State Matrix
| Local vault | Remote vault | Flow |
|-------------|-------------|------|
| No | No | "Create new vault" |
| No | Yes | "Restore from cloud" on `LockScreen` |
| Yes | No | "Sync Now" → upload |
| Yes | Yes (first sync) | Conflict dialog in `SyncSection` before proceeding |
| Yes | Yes (subsequent) | Token-comparison merge, silent (user consented at setup) |

### Sync Provider UX
- **OAuth client IDs are build-time env vars** (`.env.local`, gitignored): `VITE_GOOGLE_CLIENT_ID` (Chrome Extension client, Chrome manifest `oauth2` block), `VITE_GOOGLE_CLIENT_ID_FIREFOX` (Web application client for the PKCE flow on Firefox, Edge and Brave). No client secret is used or bundled; the build-output check fails on one. When the Google client ID is unset, the manifest generator strips the `oauth2` block (Chrome rejects an empty `client_id`). See `store/OAUTH_SETUP.md`.
- **`identity` optional permission**: `chrome.identity` is `undefined` until granted. Every `chrome.permissions.request()` that gates sync must include `permissions: ['identity']` alongside host `origins`.
- **No provider configured**: `triggerSync` returns `{ success: false, error: 'NO_PROVIDER' }`; `SyncButton` reopens the provider picker; no error toast.
- **Test Connection**: authenticates and **probes** the remote file (read-only — never creates it). Returns `success`, `fileId`, `fileExists`, `size`, `lastModifiedAt`.
- **First-sync conflict dialog**: when `syncMetadata === null` and the probe finds an existing remote file, sync is blocked behind a three-choice dialog (Merge / Keep local / Keep remote). Once resolved and synced, `syncMetadata` exists and the dialog never reappears.
- **Error mapping**: `PASSWORD_MISMATCH` and `KEY_ROTATED` map to clear user-facing messages (§4). The `KEY_ROTATED` text points to the key recovery dialog ("Password Changed"), which opens in the app window.
- Permission request: `requestSyncPermissions()` (`src/options/utils/syncPermissions.ts`) calls `permissions.request()` as its first await, inside the user action, and returns false when the request is refused. Chrome asks for `identity` plus the Google API origin, Firefox for the origin only, plus the `bookmarksInfo` data-collection consent on Firefox 140 and later.
- Firefox data-collection consent: the Firefox manifest declares `data_collection_permissions` (`required: ['none']`, `optional: ['bookmarksInfo']`). On Firefox 140+ every sync, restore from cloud and key recovery first checks that the consent is still granted (`hasSyncDataConsent`, `src/platform/data-consent.ts`) and otherwise stops with `DATA_CONSENT_REQUIRED`; the user can withdraw it in about:addons.
- Error codes: the background sends the UI only the codes listed in `src/shared/error-codes.ts` (anything else becomes `UNKNOWN_ERROR`), and the UI maps them to text.
- Disconnect: Options → Sync can disconnect the provider (`SYNC_DISCONNECT`), which signs out, revokes the tokens and clears `sync_metadata`.
- **Restore from cloud on first run**: `LockScreen` segmented toggle "Create new vault / Restore from cloud".
- **Sync progress labels**: `PROGRESS_LABELS` lookup in `SyncSection.tsx` must cover every status string emitted by `sync-engine.ts`.

### Open Folder Tabs
- Hover-visible `ExternalLink` button per folder row (violet, first in hover actions), also "Open all tabs in folder" in the row's context menu.
- Direct-child, non-deleted bookmarks only; not recursive.
- Opens the tabs in an already-open normal window whose private-browsing state matches (the window hosting the view first, then the focused one, then any); a new window is created only when none matches (`openFolderTabs` in `src/app/utils/openTabs.ts`).
- Honors "Always open in Incognito". When the extension has no private-window access (`chrome.extension.isAllowedIncognitoAccess()`), nothing is opened and an error toast says where to allow it; there is no fallback to a regular window.
- Every multi-tab open (folder tabs, the selection, random tabs) uses the one shared path `useOpenTabs` → `openFolderTabs`. Links that are not http(s) (old entries, imports) are skipped and counted; a tab the browser refuses is counted as failed and the rest still open.
- One toast "Opening N tab(s)…", with the skipped and failed counts when there are any; "Nothing opened" as an error when no tab could be opened; info toast when the folder is empty.
- Reads `SETTING_OPEN_TABS_DELAY` (seconds, default 1.0; 0 = no wait), `SETTING_ALWAYS_INCOGNITO` and `SETTING_OPEN_TABS_IN_BACKGROUND` (default on) through the `SETTINGS_GET` RPC at click time, not from `chrome.storage.local`. Options UI for the delay: numeric input, 0–30, step 0.1.

### Bookmark Opening
- A bookmark opens in the last focused normal browser window whose private state matches, never in the vault's own popup window; "current tab" means that window's active tab. Incognito always opens a new tab, after the allowed-access check.
- The preferences "Open in new tab by default" (`open_in_new_tab`) and "Ctrl+Click opens in current tab" (`ctrl_click_current_tab`) are read through `SETTINGS_GET` at click time. A plain click or Enter follows the first; Ctrl/Cmd+click opens a new tab, or the current tab when the second is on; a middle click and the menu's "Open in new tab" always open a new tab.
- The app UI remains open after a bookmark is clicked. Non-http(s) links are not opened.

### Dialogs and keyboard
- Every dialog in the app window uses the shared `Modal` (`src/app/components/Modal.tsx`), which follows the WAI-ARIA modal dialog pattern: `role="dialog"` or `alertdialog`, `aria-modal`, a label from its title, focus moved inside, Tab trapped, Escape closes, and focus returns to the opener on close. While a dialog is open the tree ignores keys.
- The tree follows the WAI-ARIA tree pattern: the container has `role="tree"`, holds focus and names the current row with `aria-activedescendant`; rows are `treeitem`s and not separate Tab stops. Arrow keys, Home and End move, ArrowRight and ArrowLeft expand and collapse, Shift with arrows extends the selection, Enter and Space activate. Alt+ArrowUp and Alt+ArrowDown move the focused row one place among the live items of its folder (not during a search); moving into another folder by keyboard goes through "Move to…".

### Session state in the UI
- Every transition to locked (a `SESSION_LOCK` push, a locked status, the user's own lock) calls the store's `reset()`, in the app window and in the options page alike. It clears the vault, the errors, the sync state, expansion, the active folder and its `storage.session` mirror, the selection and the search.
- Errors are kept apart: `unlockError` is shown on the lock screen, `syncError` in the status footer (and drives the key recovery dialog), and transient action errors are toasts that are never stored.

### Options page
- "Restore from encrypted backup" sends `VAULT_RESTORE_FILE` with the backup's password (§4); the copy-paste textarea stays beside the file input.
- The plaintext JSON and HTML views and downloads leave out deleted items (`liveVaultData`): tombstoned records, everything under a tombstoned folder, and their ids in the orders.
- The minimum password length (`MIN_PASSWORD_LENGTH`, 8) is shared by creating a vault and changing its password.
- Numeric preferences are clamped and saved on blur or Enter: auto-logout 0 to 10,080 minutes, window width 300 to 800 and height 400 to 800 pixels, open-tabs delay 0 to 30 seconds.

### Search
- Runs **locally in the app UI** against the mirrored Zustand state (debounced substring match across title, URL, tags, notes). No RPC round-trip — the plaintext is already in the UI context, and a local search avoids waking/rehydrating the background. The `VAULT_QUERY` RPC is removed.

### Performance Targets
- **Unlock** (with KDF): < 1 s for 10,000 bookmarks — PBKDF2 at 600k iterations dominates.
- **Rehydration** (cached key, background restart): < 100 ms for 10,000 bookmarks.
- **Mutation persist**: < 100 ms (no KDF — stable salt means the key is derived once per unlock).
- **Rendering**: virtualized list via `@tanstack/react-virtual`.

---

## 6. Audit & Constraints
- **Plaintext on disk: never.** IndexedDB and `chrome.storage.local` hold only ciphertext and non-sensitive settings. Plaintext vault data exists only in memory (background + UI mirror) and in `chrome.storage.session` (memory-backed: session key bytes, pending-capture queue, activity timestamp, active-folder mirror). The one credential in `chrome.storage.local` is the Google refresh token of the `launchWebAuthFlow` path (§2), limited to the `drive.appdata` scope; the privacy policy states it.
- **No password retention**: the password exists only transiently during unlock / restore / password change; it is never stored, cached, or compared as a string afterwards.
- **`storage.session` stays at `TRUSTED_CONTEXTS`** access level.
- **No sensitive data in logs**: no keys, passwords, URLs, titles or folder names in console output; the `dbg` logger must not print payload contents, and background errors are logged through `safeErrorLabel`, which drops the detail after a code.
- No client secret: no OAuth client secret is read, sent or bundled; `npm run test:build` fails on one (`GOCSPX-`).
- Authenticated envelope: snapshots are written as format 2 with the header as AES-GCM additional data, and the declared iteration count is bounded (§2).
- URL policy: only http(s) URLs are stored and opened (§1).
- **Sender validation**: all RPC handlers verify the sender against `chrome.runtime.id`.
- **Atomic writes**: new blob under a new version key, then pointer swap, in one IndexedDB transaction. Never overwrite in place.
- **Tombstones**: deletions set `deletedAt`; folder deletion is implicit for descendants.
- **Incognito**: `spanning` mode; check `chrome.extension.isAllowedIncognitoAccess()` before incognito operations.

---

## 7. Publishing & Distribution

### Extension ID pinning
- **Chrome**: the store item's public key (dashboard, Package tab, "View public key") goes into `CHROME_EXTENSION_KEY` in `.env.local`; `manifestEnvPlugin` writes it into the Chrome manifest as `"key"`, so an unpacked build has the item's ID. The root `manifest.json` has no `"key"`, and `npm run package` leaves it out of the store zip. A stable ID is required before registering the Chrome Extension OAuth client and the Chromium redirect URI.
- **Firefox**: `browser_specific_settings.gecko.id` pins the AMO ID; the Firefox `launchWebAuthFlow` redirect URL derives from it. Both the Chromium (`https://<id>.chromiumapp.org/`, used by Edge and Brave) and Firefox (`https://<hash>.extensions.allizom.org/`) redirect URIs must be registered on the Google Web application client.

### OAuth clients
- Google: the Chrome build uses the `oauth2` manifest block + `getAuthToken` with a Chrome Extension client; Firefox, Edge, Brave and other Chromium browsers without `getAuthToken` use a separate Web application client with auth code + PKCE via `launchWebAuthFlow`. No client secret.
- Client IDs are injected at build time — never committed. See `store/OAUTH_SETUP.md`.

### Stores
- **Chrome Web Store**: `store/` contains submission material (`CHECKLIST.md`, `LISTING.md`, `OAUTH_SETUP.md`, `PRIVACY.md`). ZIP via `npm run package`.
- **AMO (Firefox)**: signing is mandatory even for self-distribution. Because the shipped code is bundled/minified, AMO review requires uploading a **source archive plus reproducible build instructions** (documented in `store/AMO_SUBMISSION.md`, created in PLAN.md Phase 6). `npm run lint:ff` (`web-ext lint`) runs in CI and before every submission; its one expected warning is `data_collection_permissions` with `strict_min_version` 128 (see `store/AMO_SUBMISSION.md`).

### Privacy policy
Hosted on GitHub Pages from `docs/privacy/index.html`; canonical source `store/PRIVACY.md`; the live URL is used in both store submissions.
