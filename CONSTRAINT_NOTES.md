# URL Vault: constraint notes

The rules themselves are in `AGENTS.md` under "Critical constraints". This file holds, under a heading with the same name as each rule, the full text behind it: the reason, the history, the plan references and the implementation detail. It is not loaded at session start; read the matching section before changing code that a rule covers, and keep both files in step when a rule changes. The sections follow the order of `AGENTS.md`. The review fixes of 2026-12-30 (`PLAN.md`, "Review fixes of 2026-12-30") added or changed many of them.

## Constraints

### Never store plaintext on disk

IndexedDB and `chrome.storage.local` hold only ciphertext and non-sensitive settings. Plaintext exists only in memory after unlock and in `chrome.storage.session` (memory-backed, never written to disk, cleared on browser exit): the session key bytes, the locked-capture queue and the active-folder mirror. `storage.session` stays at the default `TRUSTED_CONTEXTS` access level — never call `setAccessLevel` to widen it.

The Google refresh token of the `launchWebAuthFlow` path (Firefox, Edge and other Chromium browsers without `getAuthToken`) is the one credential in `chrome.storage.local`; it grants only the `drive.appdata` scope, whose folder holds only ciphertext. The privacy policy says so. The access token lives in `chrome.storage.session`; an access token that older builds kept in `storage.local` is deleted whenever found.

### Stable per-vault salt / no password retention

(v2 key model — PLAN.md Phase 1, landed 2026-07-03.) The KDF salt is created with the vault, reused across every snapshot, and rotates only on password change. `VaultSession` holds `key: CryptoKey` and `salt: Uint8Array`, never the password. `changePassword` verifies the old password by trial-decrypting the current blob (no string compare). `encodeSnapshot(payload, key, salt, options)` never derives keys or generates salts itself; PBKDF2 runs only in `deriveVaultKey` at unlock, restore and rekey, never on the mutation path.

Since 2026-12-30 `changePassword` derives the new key from a new salt first and swaps key, salt and iteration count together, inside the exclusive queue, through `establishSessionLocked`; it refuses the swap when the session key changed meanwhile.

### Snapshot envelope format 2

`encodeSnapshot` always writes `formatVersion: 2`. In format 2 the canonical header (`envelopeAdditionalData` in `src/core/crypto/snapshot-codec.ts`: format, `dbVersion`, `schemaVersion`, the kdf block with algorithm, hash, iterations and salt, cipher algorithm and key length, compression algorithm) is passed to AES-GCM as additional data, so any change to it fails decryption like a wrong key. The IV is not part of it (AES-GCM binds it already); `createdAt` is informational.

`validateEnvelope` accepts formats 1 and 2 only, requires `dbVersion` and `schemaVersion` in format 2, and bounds the declared iteration count to `KDF_MIN_ITERATIONS` (100,000, or the configured `KDF_ITERATIONS` when a test build lowers it) to `KDF_MAX_ITERATIONS` (5,000,000). The lower bound stops an attacker who can edit a stored or synced envelope from making password guesses cheap; the upper bound stops a tampered envelope from making unlock hang. Format 1 envelopes (no additional data) still decrypt, so existing vaults, backups and remotes open; they are rewritten as format 2 on the next save.

The change is one-way: builds before 2026-12-30 reject format 2 as an unsupported format. Every device that syncs the vault must run the new build before any of them writes a format-2 snapshot to the remote, and an exported backup made by the new build cannot be restored by an old one.

### Schema version from the payload

`resolveSchemaVersion` (`src/core/data/schema-migration.ts`) prefers the `schemaVersion` inside the decrypted payload, which is authenticated, over the envelope header; the header is a fallback for payloads without one, and a format-1 header is not authenticated at all. `runMigrations` throws `UNSUPPORTED_SCHEMA` when the payload comes from a newer schema than this build knows: stamping it down and rewriting it would lose the newer fields. Unlock, `importVault`, `restoreFromFile`, `restoreFromCloud`, `recoverKey` and the sync engine all go through it; in sync the remote is never merged in that case and the local vault stays unchanged.

### Atomic writes

`saveEncryptedVault` (`src/core/storage/vault-store.ts`) reads the pointer, writes the new snapshot under version pointer+1, updates the pointer and deletes versions beyond `VAULT_RETENTION_COUNT`, all in one readwrite transaction. IndexedDB runs readwrite transactions with overlapping scopes one after another, so two concurrent saves can never read the same pointer and write the same version key; if any step fails the transaction aborts and the old pointer and blob stay. The requests are chained from their success callbacks (no `await` between them) so the transaction stays active until it commits. Never overwrite the current blob in place.

### Sender validation

All port and message handlers verify the sender with `isValidSender` (`src/core/messaging/ports.ts`: `sender.id === chrome.runtime.id`). The router rejects a port from any other sender at connect time.

### Tombstones

Deletions set `deletedAt` rather than removing records. Folder deletion is implicit via the ancestor tombstone: descendants count as deleted without tombstones of their own.

### Incognito

The extension runs in `spanning` mode (shared storage). Check `chrome.extension.isAllowedIncognitoAccess()` before incognito operations; when it is false, opening in a private window is refused with an error toast, never redirected to a regular window.

### No vault content in logs

TECHNICAL_SPEC section 6 forbids URLs, titles, folder names, keys and passwords in console output. Error codes in this project carry their detail after a colon (for example `DUPLICATE_CAPTURE:<folder name>`), so errors are logged through `safeErrorLabel` (`src/background/log-safety.ts`), which keeps only the code of a `CODE:detail` message. The `dbg` logger never prints payloads. User-facing text is a separate path: the "Already bookmarked in …" notification may name the folder, because it is shown to the user, not logged.

### OAuth without a client secret

Google sign-in outside Chrome's own `getAuthToken` is the authorization code flow with PKCE (`src/platform/google-web-auth.ts`, used by `firefox.ts` and by `chrome.ts` on Edge or when `getAuthToken` is missing). No client secret is read, sent or built in; the token exchange at `oauth2.googleapis.com/token` sends the `code_verifier` only. `npm run test:build` fails when a build contains a Google client secret (`GOCSPX-`), and the build warns when `VITE_GOOGLE_CLIENT_SECRET_FIREFOX` is still set. The OAuth `state` is 128 bits from `crypto.getRandomValues` and is checked on the redirect.

`authenticate({ interactive })`: with `interactive: false` only a cached access token or a silent refresh is used, no window ever opens, and `AUTH_REQUIRED` is thrown when neither works. The access token and its expiry live in `chrome.storage.session`, the refresh token in `chrome.storage.local`; the refresh token is deleted only when Google answers `invalid_grant` — a network error or a transient server error keeps it and reports `NETWORK_ERROR` or `AUTH_FAILED`. `signOut()` removes the stored tokens and revokes them at Google (Chrome: `removeCachedAuthToken` plus revoke); it never throws. "Disconnect" in Options → Sync calls it through `SYNC_DISCONNECT`.

Not yet verified live: the Firefox and Edge sign-in must be retested now that no secret is sent (`store/OAUTH_SETUP.md` 3c, `store/CHECKLIST.md` section 2). If Google rejects the code exchange for the "Web application" client type without a secret, the remedy is another client type that Google accepts as a public client for these redirect URIs, never a bundled secret: a secret in a shipped extension is public.

### Folder order invariant

Every live item appears exactly once, in the `childrenOrder` of the folder its parent pointer names. `normalizeChildrenOrder` (`src/core/data/tree-integrity.ts`) enforces it: it keeps existing positions, drops ids that moved elsewhere, are tombstoned or unknown, drops the orders of tombstoned folders, and inserts live children that no order lists at the top (newest `updatedAt` first). It is pure and never changes timestamps. It runs at the end of `mergeVaults` (after orphan repair and cycle breaking) and in `VaultModel.fromPayload`, so a vault damaged by the old order-union merge (items listed twice or in two folders) heals on the next load. The tree renderer (`useTreeData`) also walks with a visited set, so a damaged order can neither duplicate a row nor loop.

### Reorders use `orderUpdatedAt`

A folder's optional `orderUpdatedAt` records when its children order last changed (reorder, move in or out, insert). Order changes set it and never touch the folder's `updatedAt`, so a reorder cannot win over a concurrent rename or delete of the folder itself. `mergeVaults` takes each folder's order from the side with the newer `orderUpdatedAt` (`preferRemoteOrder`; a missing value is older than any value; on a tie the older rule applies: later `updatedAt`, local on a tie). `reconcileOrders` (`src/core/data/ordering.ts`) keeps the preferred order and inserts the ids only the other side lists at the top, in their relative order, following "Insert at top". The merged folder keeps the later `orderUpdatedAt` of both sides. The older merge took the union of both orders, which could list an item twice or in two folders; "Folder order invariant" repairs such vaults.

### Bookmark URL policy

Only well-formed absolute `http:` and `https:` URLs with a host may be stored (`isAllowedBookmarkUrl`, `src/core/data/url-policy.ts`, using the WHATWG URL parser). `VaultModel.addBookmark` and `updateBookmark` throw `INVALID_URL` for anything else, because the app opens bookmark URLs in tabs and a `javascript:`, `data:` or `file:` URL there is an attack vector. `BookmarkForm` checks the same function before sending. HTML import (`importHtmlTree`) skips such nodes and reports the count; the locked-capture queue refuses them. Payloads that already hold other URLs still load: the policy applies on creation and edit only. `openSingleUrl` and `openFolderTabs` skip and count non-http(s) URLs, so old entries are shown but never opened.

### Stateless background / `ensureSession()`

(Phase 3, landed 2026-07-03.) The service worker hosts `VaultSession`, but all its in-memory state is a rebuildable cache. Every vault-touching operation (`getStatus`, `applyMutation`, sync, `changePassword`, `importVault`, `importHtmlTree`, `captureBookmark`, replay, `recoverKey`) goes through `ensureSession()` (or `ensureSessionLocked` inside the queue): memory fast path, with the auto-logout expiry check → `storage.session` key → expiry check → import key, decrypt blob from IndexedDB, rebuild `VaultModel` → else locked. A killed worker must be indistinguishable from a live one. Never add a code path that assumes the worker survived since unlock. `isUnlockedInMemory()` answers synchronously and treats "unknown after a restart" as locked; it is for gesture-bound UI decisions only.

### One exclusive queue in `VaultSession`

`exclusive(fn)` in `src/background/session-host.ts` chains every operation that reads and then changes session state: mutations, persist, `importVault`, `importHtmlTree`, unlock, restores, the password-change swap, key recovery, lock, reset, the locked-capture queue and its replay, the auto-logout check, the activity ping and rehydration. Without the queue these operations interleave across their awaits: a rehydration could bring back a session a lock had just cleared, two mutations could persist from the same base, and a replay could drop a capture queued meanwhile.

Concurrent `ensureSession()` calls share one rehydration (single flight, `this.rehydration`). Code running inside the queue never awaits `exclusive()` again (it would deadlock: it uses `ensureSessionLocked`, `commitModelLocked`, `establishSessionLocked`, `finishLockLocked`) and never waits on a sync; the network part of a sync runs outside the queue and only its result is applied inside.

### Lock generation

`lockGeneration` is captured when a public operation starts and checked after every await (`assertGeneration`). `lock()` calls `beginLock()` synchronously — it increments the counter, nulls key, salt, model and activity time, sets `locked` and cancels a pending auto-sync — and then queues `finishLockLocked()` (clear the cached key and the active-folder mirror, broadcast). An operation in flight therefore sees the new generation and stops without restoring anything: a rehydration that finished decrypting after the lock does not install its model, an activity ping does not rewrite the cache, a commit does not broadcast. A blob already written stays written (it is ciphertext).

### Session key cache

On unlock, restore and rekey the freshly derived (extractable) key is exported once and written to `chrome.storage.session` under `SESSION_CACHE_KEY` as `{ keyB64, saltB64, kdfIterations, lastActivityAt }`. The key held in memory is the non-extractable re-import of those bytes (`establishSessionLocked`), so the extractable key never stays in memory; rehydrated keys are imported non-extractable too. `lock()` removes the cache entry, nulls memory and broadcasts. Browser restart ⇒ `storage.session` gone ⇒ vault locked.

### Auto-logout via `chrome.alarms`

A periodic 1-minute alarm (`AUTO_LOGOUT_ALARM`) runs `checkAutoLogout()`, which compares `now - lastActivityAt` (from `storage.session`) against `auto_logout_minutes`, read from settings at every check (a `setTimeout` in an evictable worker would not survive restarts, and caching the setting at startup was the v1 stuck-at-default bug). The check runs in the exclusive queue. `ensureSession()` performs the same check on rehydration and, since 2026-12-30, also on the in-memory fast path. `activityPing()` checks expiry before refreshing the time: a ping that arrives after the timeout locks the session instead of reviving it. `ensureAutoLogoutAlarm()` creates the alarm only when absent — re-creating a periodic alarm restarts its period. The options page clamps the setting to 0..10080 minutes (0 = never).

### Pending-capture queue lives in `storage.session`

Context-menu captures while locked are queued memory-only under `SETTING_PENDING_BOOKMARKS` (never `storage.local` — that was the v1 plaintext-on-disk bug, 2d) through `PendingCaptureStore` (`src/background/pending-captures.ts`; an in-memory store in unit tests). `VaultSession` is the only writer and runs every read-modify-write in the exclusive queue, so a capture queued during a replay is never lost. The queue accepts only http(s) URLs (`INVALID_URL`) and at most `PENDING_CAPTURE_LIMIT` (100) items (`CAPTURE_QUEUE_FULL`, shown as a notification).

On unlock, restore from cloud and restore from file, `replayPendingCaptures()` adds the items to a copy of the model **into the root folder explicitly** (`parentFolderId: rootFolderId` — never rely on the implicit default), commits once, and removes only the items that were added or were duplicates; items that failed otherwise stay for the next unlock. Reset clears the queue. The queue does not survive a browser restart; accepted. `onInstalled` deletes any legacy `pending_bookmarks` key from `storage.local`.

### Router registration is synchronous

`installSessionRouter(session)` must be called at the top level of the service worker so `chrome.runtime.onConnect` is registered before Chrome dispatches the connection that woke the worker. Never register these listeners inside an async callback. The same holds for `chrome.alarms.onAlarm`, `chrome.contextMenus.onClicked` and the action click listener.

### Single window

Only one app window instance at a time, enforced via the stored windowId validated on every toggle.

### VaultMutation `parentId`

`VaultModel.addBookmark` / `addFolder` expect `parentFolderId` / `parentId` inside their `data` argument. `applyMutation` in `src/background/session-host.ts` must spread `mutation.parentId` into `data` when constructing the model call — it is not passed as a separate parameter.

### Context menu duplicate ID

Context menu items persist across worker restarts (Chrome) and event-page restarts (Firefox). `updateContextMenu()` therefore runs only in `onInstalled`, `onStartup` and when the show-context-menu setting changes, not at every worker start, and never calls `removeAll`. It is idempotent: it calls `chrome.contextMenus.create()` with a callback; when `chrome.runtime.lastError` reports a duplicate id it calls `update()` with the wanted visibility instead (again reading `lastError` in its callback). Concurrent calls (`onInstalled` and `onStartup` on first install, a settings change) all end in the same state, and no "Unchecked runtime.lastError" warning is logged. The earlier `removeAll` and re-create at every worker start is gone.

### Context-menu capture opens the UI synchronously

`sidebarAction.open()` (Firefox) and `sidePanel.open()` (Chrome) only work inside the user-action handler, before its first await. The `contextMenus.onClicked` listener therefore decides from memory, synchronously, with `session.isUnlockedInMemory()`: when the vault is not unlocked in memory (which includes "unknown after a worker restart"), it opens the app surface before awaiting anything, then hands the capture to `handleContextCapture`. When the vault turns out to be locked only after the check, the capture is queued and the popup-window fallback, which needs no gesture, opens the UI. `tests/background/context-menu-gesture.test.ts` checks that the surface opens before the listener yields.

### `manifest.json` `oauth2` block

The `oauth2` key is optional in Chrome manifests. When `VITE_GOOGLE_CLIENT_ID` is not set, `manifestEnvPlugin` strips the entire `oauth2` block from `dist/chrome/manifest.json` rather than writing `"client_id": ""`. Chrome rejects manifests with an empty `client_id` and refuses to load the extension — this caused all Playwright integration tests to fail with "Timeout waiting for serviceworker" when no `.env.local` is present.

### Port disconnect `lastError`

Chrome sets `runtime.lastError` on a port's `onDisconnect` event when the connection failed. Every `onDisconnect` listener must read `chrome.runtime.lastError` — if none do, Chrome logs an "Unchecked runtime.lastError" warning. `connectToBackground` (in `ports.ts`), `MessagingProvider`'s listener (in `useMessaging.tsx`), `rpcCall` and the router's per-port listener all read it.

### Port reconnect is a simple retry

`chrome.runtime.connect()` wakes the service worker, so no readiness handshake exists (the v1 `ENSURE_OFFSCREEN` machinery is deleted). When the worker is killed, the port drops and `connectToBackground` reconnects after a fixed 500 ms delay — the reconnect itself wakes the worker. A locally initiated `port.disconnect()` does not fire the local `onDisconnect`, so tearing a port down never triggers the reconnect loop. `rpcCall` (`src/core/messaging/rpc.ts`) rejects with `RPC disconnected: …` at once when its port is already disconnected, disconnects while the call is pending, or posting fails, instead of waiting for the timeout.

### Port reconnect / stale RPC

`useSessionEvents`'s effect (`src/app/hooks/useSession.ts`) sets a `cancelled` flag in its cleanup. Any in-flight `SESSION_STATUS` RPC that resolves or rejects after the port has been replaced must check `if (cancelled) return` before updating state. This prevents a timeout on a dead port from overwriting state already set by the successful reconnected fetch. When the initial status fetch fails while the store is still `loading`, the store is reset to show the lock screen rather than a spinner.

### Port must be stored in state, not only in a ref

`MessagingProvider` stores the active `TypedPort` in both `portRef` (StrictMode re-entrancy guard) **and** React state. React 18 automatic batching means a rapid disconnect→reconnect cycle (worker kill + auto-reconnect) can leave `isConnected` net-unchanged (`true→true`), so only the new port object reference in state guarantees a re-render and re-fires `useSessionEvents`'s `useEffect([port])` against the live port. Every replacement port must go through `MessagingProvider`'s `adopt()`.

### Lock and keepalive messages

The router sets `session.onLocked` so every lock (manual, auto-logout, reset, a ping past the timeout) pushes `SESSION_LOCK` to every connected port, besides the status broadcast; the UI wipes its store on it. `SESSION_LOCK`, `SESSION_RESET` and `ACTIVITY_PING` requests are answered with `RPC_ACK`.

`useSessionEvents` sends, while the vault is unlocked: `KEEPALIVE` every 20 s (`KEEPALIVE_INTERVAL_MS`) while the document is visible, a no-op the router drops without a reply that only keeps the idle worker from being stopped and does not count as activity; and `ACTIVITY_PING` on real interaction (pointer down, key down, and `notifyActivity()` calls from search and opening bookmarks), at most once per 30 s (`ACTIVITY_PING_INTERVAL_MS`, `createThrottle` in `src/app/utils/activity.ts`). Mutations and captures refresh the activity time in the background as well.

### One sync at a time

`withSyncLock` serializes `triggerSync`, `autoSync`, `changePassword`, `restoreFromCloud`, `recoverKey` and `disconnectSync`; a second request waits for the first. `runSync` takes a snapshot under the exclusive queue (`takeSyncSnapshot`: generation, live model and its `dbVersion`, a copy of the model, key, salt, iterations) and hands the copy to `SyncEngine`, whose network work runs outside the queue. The engine calls `applyMerged(model)` before it saves `sync_metadata`, so the local vault is persisted before the metadata claims it is synced. `applySyncResult` runs in the queue: a lock since the snapshot throws `LOCKED`, a changed key or salt (password change, key recovery) throws `SYNC_ABORTED`; when the live model changed meanwhile, the result is merged with it (`mergeVaults`), committed, and another auto-sync is scheduled, so no local edit is lost and the local `dbVersion` stays ahead of the synced one. Code inside the exclusive queue never waits for a sync.

### Auto-sync via a one-shot alarm

After a mutation, an import, a capture, a replay that added items or a merged restore, `AutoSyncScheduler.schedule()` (`src/background/auto-sync.ts`) creates the one-shot alarm `AUTO_SYNC_ALARM` with `AUTO_SYNC_DELAY_MINUTES` (0.5, 30 s). Creating an alarm with an existing name replaces it, which is the debounce; the alarm wakes the worker, and the top-level `onAlarm` listener runs `session.autoSync()`. A `setTimeout` would be lost when the worker is stopped. A lock and the password change cancel the alarm. After unlock and restore the router runs `autoSync()` once as well.

`autoSync()` runs only when `sync_metadata` names a provider and the vault is unlocked, and calls `triggerSync` with `interactive: false`: authentication must not open a window and fails with `AUTH_REQUIRED` instead, which the footer shows as "Sync: sign in again". Only `SYNC_TRIGGER` (the Sync button and Options), the password change, restore from cloud, test connection and key recovery authenticate interactively.

### Errors cross ports as codes

`src/shared/error-codes.ts` lists every error code that may cross the background/UI boundary (`ERROR_CODES`), as `CODE` or `CODE:detail` (the detail of `DUPLICATE_CAPTURE` is the folder name the UI shows). The router sends errors through `wireErrorOf`, which passes a message only when it starts with a known code and otherwise sends `UNKNOWN_ERROR`; the session host turns failures into codes with `errorCodeOf` and logs the unknown ones with `safeErrorLabel`. Raw exception text (WebCrypto, IndexedDB, model invariants, HTTP bodies) never reaches a port. A new error code needs an entry in `ERROR_CODES` and text in the UI mapping.

Snapshot decoding for restore, import, unlock and key recovery goes through `src/core/sync/decode-snapshot.ts`: `parseSnapshot` throws `REMOTE_CORRUPT` (cloud) or `INVALID_FORMAT` (local or file) for anything that is not a valid envelope, and `decryptSnapshot` throws `PASSWORD_MISMATCH` when decryption fails, `UNSUPPORTED_SCHEMA` for a newer schema, and the corrupt code for a payload that is not a vault.

The Google Drive provider (`src/core/sync/google-drive.ts`) and the engine throw only codes (`SyncErrorCode` in `provider-interface.ts`): `AUTH_REQUIRED`, `AUTH_FAILED`, `NETWORK_ERROR`, `REMOTE_HTTP_ERROR`, `REMOTE_CORRUPT`, `UNSUPPORTED_SCHEMA`, `KEY_ROTATED`, `PASSWORD_MISMATCH`, `SYNC_CONFLICT_RETRY_EXHAUSTED`, `NO_REMOTE_VAULT`; never raw HTTP, Google or WebCrypto text. The provider's authorized fetch retries a 401 exactly once after dropping the cached token and re-authenticating with the same `interactive` setting; a second 401 is `AUTH_FAILED`; a request that cannot reach Google is `NETWORK_ERROR`; a response body that is not JSON is `REMOTE_HTTP_ERROR`. The engine maps a remote file that is not JSON or not a valid envelope to `REMOTE_CORRUPT`. User-facing copy lives in `src/app/utils/syncErrors.ts` (`syncErrorMessage`, `syncErrorShortLabel`), shared by `useSession` and `SyncSection`; unknown codes get a generic message.

### Sync identity permission is per-browser

On Chrome, `identity` is an `optional_permission` — `chrome.identity` is `undefined` until granted, so every permission request that gates sync must include `permissions: ['identity']` alongside the host `origins`. Firefox rejects `identity` in `permissions.request()` with a schema type error (it is not runtime-requestable there), so `manifestEnvPlugin` moves `identity` into the required `permissions` of the Firefox manifest, and the runtime request sends only `origins`.

All call sites (`SyncSection.tsx` and `LockScreen.tsx`) go through `requestSyncPermissions()` in `src/options/utils/syncPermissions.ts`, which takes its one request argument from `syncPermissionRequest()` (`src/platform/data-consent.ts`, decided at build time by `__TARGET_BROWSER__`). It calls `chrome.permissions.request()` before any other await, so the call still runs inside the user gesture (Firefox accepts a permission request only from a user-action handler), and it returns `false` when the request is refused, throws, or the API is missing. Callers must not await anything before calling it. Never call `chrome.permissions.request` directly for sync.

### Firefox data-collection consent

The Firefox manifest declares `data_collection_permissions` with `required: ['none']` and `optional: ['bookmarksInfo']`: sync uploads the encrypted vault (bookmarks and folder names) to the user's own Drive. Firefox 140 and later (desktop; 142 on Android) ask for that data type through `permissions.request({ data_collection: [...] })` and let the user withdraw it in about:addons at any time; Firefox 128 to 139 and Chrome know no such key, and there the explicit sync opt-in in Options is the consent.

`syncPermissionRequest()` adds `data_collection: ['bookmarksInfo']` on Firefox 140+, detected from the user agent because the answer must be known synchronously (no `getAll()` or `getBrowserInfo()` may come before `permissions.request()`). A Firefox that rejects the key synchronously gets the request again without it, still inside the user action. Declining the consent declines the whole request.

In the background, `hasSyncDataConsent()` is checked before every sync (`runSync`, which returns `DATA_CONSENT_REQUIRED` and reports it as a sync result) and before every remote download for restore from cloud and key recovery (`downloadRemoteVault`). It is `true` on Chrome and on Firefox without the feature (`permissions.getAll()` has no `data_collection` key), and on Firefox 140+ only while `bookmarksInfo` is granted; a failing `getAll()` counts as not granted. The UI text for `DATA_CONSENT_REQUIRED` tells the user to press Sync and allow it, or turn it on in about:addons.

### Sync NO_PROVIDER

`session-host.triggerSync` returns `{ success: false, error: 'NO_PROVIDER' }` (not a throw) when no provider is configured. `useSession.triggerSync` suppresses the toast for this error; `SyncButton` reopens the provider picker instead.

### Test Connection is read-only

`session-host.testConnection(provider)` does **not** require the vault to be unlocked. It authenticates, calls `probeRemoteFile()` (**never** `ensureRemoteFile()` — probing must have no side effects), and calls `getRemoteInfo()` when the file exists. Always returns a `SyncTestConnectionResult` object (never throws). `fileExists` is `true` only when the probe found a file with non-zero size — an existing but empty file (a v1 side-effecting probe leftover) is reported as absent so the first-sync conflict dialog is not shown for a vault-less remote.

### Sync change tokens are opaque, equality-only

(Phase 2.2.) Tokens are compared only against the stored `lastRemoteToken`, with no other semantics. Google Drive uses the `version` field everywhere (search, upload response, metadata) and sends no `If-Match` on uploads (Drive v3 ignores it — token comparison is the detector; the residual fetch→upload race is accepted). Download tokens come from a metadata fetch immediately before the content request (media responses don't carry the item token).

`probeRemoteFile({ preferredFileId })` uses the `remoteFileId` from `sync_metadata` while that file still exists and is not trashed; otherwise it searches the appDataFolder by name, ordered by creation time, and picks the oldest non-empty file (else the oldest), so every device picks the same file even when a race created duplicates. Uploads above 5 MB (`SIMPLE_UPLOAD_MAX_BYTES`) use a resumable upload session.

### Sync progress labels

`SyncSection` maps raw progress status strings to human-readable labels via a lookup table (`PROGRESS_LABELS`). Adding new sync steps requires updating both `sync-engine.ts` and the map in `SyncSection.tsx`.

### Same password across all devices

Enforced by the encryption scheme. The sync engine distinguishes two named failures: `KEY_ROTATED` (remote envelope salt ≠ local salt — the password was changed on another device, or the remote vault was created independently) and `PASSWORD_MISMATCH` (same salt but decryption failed). `restoreFromCloud` converts any decryption failure to `PASSWORD_MISMATCH`. Never surface a raw WebCrypto exception to the user.

`KEY_ROTATED` recovery is guided (PLAN.md 5.4): when the store's `syncError.code` is `KEY_ROTATED`, `KeyRecoveryModal` (shown by `UnlockedShell`) asks for the new password and sends `SYNC_RECOVER_KEY`; the `KEY_ROTATED` message text points to that dialog. `VaultSession.recoverKey` requires an unlocked session and holds the sync lock; it downloads the remote vault, trial-decrypts it with the new password (`PASSWORD_MISMATCH` on failure), migrates the remote payload, merges it with the local model, re-keys the local session to the new password and the remote's salt inside the exclusive queue (`SYNC_ABORTED` when the key changed meanwhile), clears `sync_rekey_pending` and runs a merge sync.

### Restore from cloud

`session-host.restoreFromCloud` does **not** require the vault to be unlocked and holds the sync lock. Through `downloadRemoteVault` it checks the Firefox data consent, authenticates, probes (preferring the `remoteFileId` of `sync_metadata`, as the engine does) and downloads; it then derives the key once from the remote salt and decrypts (`PASSWORD_MISMATCH` on failure; `UNSUPPORTED_SCHEMA` passes through), and migrates. Inside the exclusive queue it then tries the local vault: when one exists, decrypts with the same password, and has the same `rootFolderId` (same lineage), it is merged with the remote (`mergeVaults`) so local changes not yet synced survive; otherwise the remote replaces it. The result is persisted and the session is set up like `unlock()`. `sync_metadata` is written with the remote's token and `dbVersion` (a merged vault is ahead and uploads on the next sync, which is scheduled), and `sync_rekey_pending` is cleared. Returns `NO_REMOTE_VAULT` when the probe finds nothing or the file is empty, `REMOTE_CORRUPT` for a file that is not an envelope. The router then replays the locked-capture queue and runs a non-interactive auto-sync.

### Restore from file

(`session-host.restoreFromFile`, `VAULT_RESTORE_FILE` RPC.) The file-based sibling of restoreFromCloud, used by the first-run LockScreen's third mode and by Options → "Restore from encrypted backup", and fed by the options page's "Download as file" export (the raw encrypted envelope — ciphertext only, so writing it to disk does not break the no-plaintext rule). It decrypts with the backup's password **before** persisting, so a wrong password (`PASSWORD_MISMATCH`) or a corrupt or unsupported file (`INVALID_FORMAT`) leaves existing data untouched. When the restored salt differs from the previous local vault's, `sync_metadata` and `sync_rekey_pending` are cleared, so the next sync goes through the first-sync conflict dialog instead of uploading over a remote of another lineage. `childrenOrder` is part of the payload, so exact ordering survives export and restore. The options section keeps the copy-paste textarea beside the file input — do not remove it.

`importVault` (`VAULT_IMPORT`, a blob encrypted with the current session key) requires an unlocked vault and, since 2026-12-30, also verifies first: it parses and validates the envelope (`INVALID_FORMAT`), decrypts with the session key (`PASSWORD_MISMATCH`; use "Restore from file" with that vault's password instead) and migrates (`UNSUPPORTED_SCHEMA`) before anything is written. Before, it wrote first and verified after.

### Password change sync ordering

(Fixes review finding 2c.) `changePassword()` holds the sync lock. It verifies the old password by trial decryption, cancels a pending auto-sync, and when `sync_metadata` names a provider it runs a **merge sync with the old key first**, pulling remote changes before the rekey so the following overwrite cannot destroy them. If that pre-sync fails, the change is **aborted before anything is modified** with `PRESYNC_FAILED:<sync code>` (overwriting a remote we could not merge would destroy other devices' unsynced data; warn-and-continue would strand the vault diverged). It then derives the new key from a new salt, swaps key, salt and iterations together in the exclusive queue and persists (`VAULT_CHANGED`, nothing changed, when the session key changed meanwhile), cancels the auto-sync again, sets `sync_rekey_pending` and pushes with `keep_local`. A failed push returns `{ syncWarning }` — never a throw past local success — and leaves `sync_rekey_pending` set, so every later sync (manual or automatic) runs as `keep_local` until one succeeds; without the flag, the next merge sync would see the old salt on the remote and report `KEY_ROTATED` on the device that changed the password.

### First-sync conflict dialog is one-time

`SyncSection.handleSync` probes the remote with `testConnection` when `syncMetadata === null`. If `fileExists`, the UI blocks sync and shows a three-choice panel (merge / keep_local / keep_remote). Once the user resolves the conflict and sync completes, `syncMetadata` is written and all subsequent syncs merge silently.

### `conflictResolution` modes

`'merge'` (default — the token-comparison protocol: probe token vs stored `lastRemoteToken`; unchanged + local `dbVersion` unchanged → no-op; unchanged → plain upload; changed → download → salt check → merge → upload). A `CONFLICT` (HTTP 412) from an upload re-enters download → merge → upload, at most 3 attempts, then `SYNC_CONFLICT_RETRY_EXHAUSTED`; the loop stays in the engine for providers with real preconditions, but the Google Drive provider never raises `CONFLICT`. `'keep_local'` (upload with `ifMatchToken = ''`, unconditional overwrite, never downloads) is also forced for every sync while `sync_rekey_pending` is set. `'keep_remote'` (download, decrypt, apply the remote model without uploading). The mode passes through the `SYNC_TRIGGER` payload → `session-host.triggerSync` → `SyncEngineOptions.conflictResolution`.

### Lock wipes the UI store

Every transition to locked — a `SESSION_LOCK` push, a status saying `isLocked`, the user's own lock (which wipes locally before the RPC), a failed initial status fetch — calls the store's `reset()` (`src/app/store.ts`). It clears the vault, `unlockError`, `syncError`, sync progress, `expandedFolderIds`, `activeFolderId` and its `storage.session` mirror, `organizeSelectedIds`, the last opened bookmark, the search query and results. Both the app window (`App.tsx`) and the options page (`Options.tsx`) mount `useSessionEvents()` exactly once; it owns the push handling, the status fetch, the activity ping and the keepalive. `useSession()` has no effects of its own and only returns the actions (unlock, lock, sync, restores, test connection), so any number of components may call it without installing listeners twice.

### Unlock, sync and action errors are separate

The store keeps `unlockError` (`{ message, kind }`, shown on the lock screen; `corrupt` adds the reset hint) and `syncError` (`{ code, message }`, shown in the status footer with `syncErrorShortLabel` and driving `KeyRecoveryModal`; cleared by a successful sync and on lock). Transient action errors (a failed mutation, open, import) are toasts and are never stored, so a failed bookmark edit cannot appear on the lock screen and a sync failure cannot hide an unlock error.

### Expansion state is ephemeral

`expandedFolderIds` (Zustand) resets to an empty `Set` on every vault lock. Never assume a folder is expanded after unlock — code and tests that need to inspect folder contents must call `toggleFolderExpanded` (or the Playwright `expandFolder` helper) first.

### Multi-select is ephemeral

`organizeSelectedIds` (Zustand) holds the selected row IDs and resets to an empty `Set` on every vault lock. The earlier separate organize mode (`isOrganizeMode`, `OrganizeActionBar`) is gone; selection works in the normal tree. Ctrl+click (Cmd+click) on a row toggles it (`toggleOrganizeItem`); Shift+click and Shift+ArrowUp/ArrowDown select the range from `selectionAnchorRef` in `TreeView` to the row. A plain click keeps its normal action: open a bookmark, or expand a folder and make it the active folder, which also moves the anchor. Right-click opens `ContextMenu`: on a row outside the selection it first selects that row alone; with several rows selected it offers open in tabs, "Move to…", delete and deselect all. While a selection exists, `TopBar` renders a selection bar. Escape, "Done" or a click on empty space below the tree clears the selection.

Bulk move and delete go through `useBulkActions` (`src/app/hooks/useBulkActions.ts`), shared by the selection bar and the context menu: `planBulkOperation` orders folders first and leaves items below a selected folder to it, each item is sent as one silent RPC, progress is reported per item, and one summary toast (`bulkSummary`) gives the real success and failure counts ("Moved 3 of 5 items; 2 could not be moved"). "Delete (N)" deletes the whole selection, not only its first item. `FolderPickerModal` excludes selected folders and their full subtrees from the destination list to prevent cycle-moves.

### Move hooks are silent

`moveBookmark` / `moveFolder` (in `useBookmarks` / `useFolders`) and the delete hooks called with `{ quiet: true }` update the vault state and return a `MutationOutcome` (`src/app/utils/mutations.ts`: success with the new state, or failure with an error code), never a throw and never a toast; the caller decides what to report. `useDragDrop` applies a move optimistically, and on failure restores the previous vault (unless a newer state arrived meanwhile) and shows one error toast. `useBulkActions` counts the outcomes.

### Active folder is ephemeral

`activeFolderId` (Zustand) resets to `null` on every vault lock. It designates the destination folder for TopBar "+ Bookmark" and "+ Folder"; `null` means root. Clicking a folder row (which also toggles expansion), pressing Enter/Space on a focused folder, or clicking a folder-row's "+" button sets it; the TopBar chip always shows the destination (including "Root" when `null`), and clearing it resets to root. Clicking empty space below the tree, or Escape in the tree, resets the destination. Deleting a folder clears it when the active folder is the deleted folder **or any descendant of it** (`useFolders.deleteFolder` walks the parent chain). Never persisted to disk — but it **is mirrored into `chrome.storage.session`** (`SESSION_ACTIVE_FOLDER_ID`, memory-only) by `setActiveFolderId`/`reset()` so the background's context-menu capture targets the same destination as the TopBar. The mirror must never outlive the chip: `src/app/main.tsx` clears it on page load and `pagehide`, and `VaultSession.lock()` removes it as defense in depth. Note for tests: expanding a folder also selects it, so the TopBar chip carries the folder name — assertions on folder names must scope to `[role="treeitem"]`.

### Tree focus ring reflects real DOM focus

The tree follows the WAI-ARIA tree pattern: the scroll container has `role="tree"`, holds DOM focus and points at the current row with `aria-activedescendant` (`treeRowDomId` in `src/app/components/rowShared.ts`); rows are `treeitem`s with level, set size and position, and are not separate Tab stops (only the focused row's action buttons get `tabIndex` 0). `focusedIndex` in `TreeView` is a roving keyboard position, not a selection — the blue ring (`ring-blue-400`) renders only while the container actually holds DOM focus (`isTreeFocused`, tracked via bubbling focus/blur with a `relatedTarget` containment check). Row clicks update `focusedIndex` via `onClickCapture` on the virtual-row wrapper divs **and explicitly call `parentRef.current.focus()`** — the DnD sensors prevent the browser's native focus-on-mousedown. Enter/Space activates the focused row, or opens the selected bookmarks while a multi-select exists. The container's `onKeyDown` bails when `e.target !== e.currentTarget` (keys from inputs, row buttons, menus) or while `isModalOpen()` is true.

Alt+ArrowUp and Alt+ArrowDown move the focused row one place among the live children of its folder (`resolveKeyboardMove` in `src/app/utils/dropTarget.ts` skips tombstoned ids so every move is visible; it returns `null` at either end) through the silent move hooks, keep focus on the moved row, and show an error toast when the move fails. They do nothing while a search is active. Moving into another folder by keyboard goes through "Move to…": rows are not Tab stops, so the keyboard drag of `@hello-pangea/dnd` cannot start.

### Dialogs use `Modal.tsx`

`src/app/components/Modal.tsx` is the shared modal shell, following the WAI-ARIA APG modal dialog pattern: `role="dialog"` (or `alertdialog` for destructive confirmations) with `aria-modal` and `aria-labelledby` on its title, focus moves inside on open, Tab and Shift+Tab wrap, focus that escapes is pulled back, Escape closes (unless `preventClose` during a pending RPC), and on close focus returns to the opener or the tree. It renders in a portal on `document.body` and keeps a stack, so only the top dialog handles keys; `isModalOpen()` tells the tree to ignore keys. `BookmarkForm`, `FolderForm`, `ConfirmDialog`, `FolderPickerModal` and `KeyRecoveryModal` use it. The options page has no modal dialogs (the first-sync choice is an inline panel).

### Bookmarks open in the last focused normal window

`openSingleUrl` (`src/app/utils/openTabs.ts`) opens a bookmark in the last focused normal browser window whose private state matches (`findLastFocusedWindow`), never in the vault's own popup window, which stays open; "current tab" means that window's active tab, resolved explicitly (a `tabs.update` without a tab id would navigate the popup itself on Chrome). Incognito always opens a new tab, in an open private window or a new one, after the access check. `useBookmarks.openBookmark` reads `open_in_new_tab`, `ctrl_click_current_tab`, `always_incognito` and `open_tabs_in_background` through `SETTINGS_GET` at click time (`readOpenSettings` in `src/app/utils/openSettings.ts`), never from `chrome.storage.local`, which the options page does not write. `resolveNewTab` decides: a plain click or Enter follows "Open in new tab"; Ctrl/Cmd+click opens a new tab, or the current tab when "Ctrl+Click opens in current tab" is on; a middle click (`auxclick`) and the menu's "Open in new tab" always open a new tab.

### Open Folder Tabs

The `ExternalLink` button on each folder row (hover-only, violet) and "Open all tabs in folder" in the row's context menu open all direct-child, non-deleted bookmarks of the folder — not recursive. Every multi-tab open (folder tabs, the selection, random tabs) goes through one path: `useOpenTabs().openUrls` (`src/app/hooks/useOpenTabs.ts`) reads `SETTING_OPEN_TABS_DELAY`, `SETTING_ALWAYS_INCOGNITO` and `SETTING_OPEN_TABS_IN_BACKGROUND` via `SETTINGS_GET` at click time (reading `chrome.storage.local` silently returned defaults — a former latent bug) and calls `openFolderTabs(urls, { incognito, delaySeconds, background })`. That opens the tabs in an already-open normal window whose private state matches (the window hosting the view first, then the focused one, then any) and creates a window only when none matches. It skips and counts URLs that are not http(s), counts tabs the browser refuses and goes on, and refuses incognito without private-window access (`incognitoBlocked`, no fallback). `openResultToast` builds the one toast: "Opening N tab(s)…" with skipped and failed counts, the incognito error, or "Nothing opened". "No bookmarks in this folder" (info) when the folder is empty.

### Instant bookmark capture

The TopBar "+ Bookmark" button and the folder-row "+" button call `getActiveTabInfo()` and create the bookmark immediately — no form is shown. The TopBar uses `activeFolderId ?? rootFolderId`; the folder-row button uses its own folder and also makes it active. `getActiveTabInfo()` (`src/app/utils/tab.ts`) takes the current window's active tab when the UI shares a window with content (Firefox sidebar, Chrome side panel); from the popup window it takes the active tab of the last focused normal window only, and only when its private state matches the popup's — never another window or a private window that merely has an http(s) tab. Only http(s) URLs are bookmarkable (`isAllowedBookmarkUrl`); otherwise an error toast is shown.

### Context-menu capture destination

`handleContextCapture` (router) calls `session.captureBookmark(url, title, resolveCaptureDestination)`, which in one exclusive step either creates the bookmark or queues it. `resolveCaptureDestination` returns the `SESSION_ACTIVE_FOLDER_ID` mirror when it names a live folder (no tombstone on it or any ancestor), root otherwise, so right-click captures match the TopBar "+ Bookmark" button. The locked-queue replay always goes into root. A `DUPLICATE_CAPTURE` from a context capture shows an "Already bookmarked in …" notification; `INVALID_URL` and `CAPTURE_QUEUE_FULL` have their own notifications.

### Insert at top

New items (bookmarks and folders) appear at the top of the destination folder's children list (index 0) by default across all creation paths (TopBar "+ Bookmark"/"+ Folder", folder row buttons, context-menu capture, and locked-queue replay). HTML import passes explicit indexes so the source order is kept, at the top of the root folder.

### New-folder name suggestion

`FolderForm` opens pre-filled with the first free `new` / `new-1` / `new-2`… among the destination's live child folders (`suggestNewFolderName` in `src/app/utils/folderName.ts`) and selects the text on focus so typing replaces it. Duplicate folder names are **allowed by design** (folders are UUID-keyed; sync merges by ID) — the suggestion is a convenience, not a uniqueness constraint. De-duplicating imported folder names is an import-time concern.

### Tree drag & drop

(`TreeView` handlers + `useDragDrop`.) Dragging an **expanded folder** collapses it in `onBeforeCapture` (its children leave the flattened row list, so drop-target maths can no longer resolve to its own descendants — previously any downward drag of an expanded folder hit the cycle check and errored) and re-expands it in `onDragEnd`, including cancelled drags. Dropping **onto** a row (the combine gesture, `isCombineEnabled`) moves the item into a folder as first child; the hovered folder row shows a strong highlight (`isCombineTarget` → `ring-blue-500`). Spring-loading: hovering a drag over a collapsed folder for 700 ms (`DRAG_EXPAND_DELAY_MS`) expands it mid-drag via an `onDragUpdate` timer. The drop position maths lives in pure functions in `src/app/utils/dropTarget.ts` (`resolveDropBetween`, `resolveDropOnto`), unit-tested without a DOM. The virtualized list positions rows with the `top` CSS property, leaving `transform` to `@hello-pangea/dnd`, so drop and combine zones align with the visual rows. A failed move is rolled back (see "Move hooks are silent").

## Key data flow

- **Unlock:** the UI sends the password → the background derives the key once (PBKDF2 over the envelope's stable salt) and discards the password → decrypts the vault from IndexedDB (AES-GCM, format-2 header as additional data) → migrates (payload schema wins) → `VaultModel.fromPayload` normalizes the folder orders → caches `{ keyB64, saltB64, kdfIterations, lastActivityAt }` in `chrome.storage.session` and keeps a non-extractable key in memory → replies with the state → replays the locked-capture queue into root and starts a non-interactive auto-sync.
- **Rehydration (`ensureSession()`):** in-memory model and key present → auto-logout check → fast path; else one shared rehydration in the exclusive queue: read the key from `storage.session` (absent → locked) → expiry check (expired → clear, locked) → import the key, decrypt the blob, rebuild the model — no KDF. A lock during any step wins (lock generation).
- **Mutations:** the UI sends a mutation → in the exclusive queue the background applies it to the model (URL policy, `orderUpdatedAt` on order changes) → re-encrypts with the cached key (no KDF) → one IndexedDB transaction writes the new blob and swaps the pointer → broadcasts `VAULT_STATE_SYNC` and returns the state → schedules `AUTO_SYNC_ALARM` (30 s).
- **Sync:** under the sync lock the background snapshots the model, probes the remote change token (stored `remoteFileId` first) and compares it with `lastRemoteToken` → unchanged and local `dbVersion` unchanged: no-op → unchanged: plain upload → changed: download, validate, salt check (`KEY_ROTATED`), decrypt (`PASSWORD_MISMATCH`), migrate (`UNSUPPORTED_SCHEMA`), merge (LWW, tombstones, `orderUpdatedAt`, order normalization), re-encrypt, upload → `applyMerged` in the exclusive queue (merged again with the live model if it changed; `SYNC_ABORTED` on a key change) → persist → save `sync_metadata`. While `sync_rekey_pending` is set every sync is a `keep_local` upload.
- **Lock:** `beginLock()` bumps the generation and wipes memory at once → in the queue: clear the cached key and the active-folder mirror → `SESSION_LOCK` and status pushed to every port → each page's store `reset()`.

## Core module map (full)

- `src/core/crypto/` — KDF (`kdf.ts`: `deriveVaultKey`, PBKDF2-SHA256, 600k iterations, extractable key), AES-GCM cipher with optional additional data (`cipher.ts`), gzip compression (`compression.ts`), snapshot envelope codec (`snapshot-codec.ts`: format constants, `KDF_MIN_ITERATIONS` / `KDF_MAX_ITERATIONS`, `encodeSnapshot(payload, key, salt, options)` writing format 2, `envelopeAdditionalData`, `decodeSnapshotWithKey`, password-based `decodeSnapshot`, `validateEnvelope`, `getEnvelopeSalt`), key serialization for session caching (`key-io.ts`: `exportKeyBytes` / `importKeyBytes`), OAuth PKCE helpers (`pkce.ts`: `generateCodeVerifier`, `generateCodeChallenge` with S256)
- `src/core/data/` — types (`types.ts`, including the optional `Folder.orderUpdatedAt`), `VaultModel` (`vault-model.ts`: normalized maps, CRUD, move, reorder, search, serialization; `fromPayload` normalizes orders), ordering helpers (`ordering.ts`: `reconcileOrders`), tree integrity (`tree-integrity.ts`: `detectCycle`, `normalizeChildrenOrder`, `repairOrphans`), merge (`merge.ts`: `mergeVaults`), schema migrations (`schema-migration.ts`: `resolveSchemaVersion`, `runMigrations`), URL policy (`url-policy.ts`: `isAllowedBookmarkUrl`), HTML import/export codec (`html-codec.ts`)
- `src/core/storage/` — IndexedDB schema (`idb-schema.ts`), atomic vault store (`vault-store.ts`: `saveEncryptedVault` in one transaction, `loadEncryptedVault`, `getPointerVersion`, `clearVaultData`), settings store (`settings-store.ts`)
- `src/core/sync/` — snapshot decoding for restore, import and recovery (`decode-snapshot.ts`: `parseSnapshot`, `decryptSnapshot`, `hasVaultShape`), provider interface (`provider-interface.ts`: `authenticate({ interactive })`, `signOut`, read-only `probeRemoteFile({ preferredFileId })`, `ensureRemoteFile`, `downloadSnapshot`, `uploadSnapshot`, `getRemoteInfo`, `SyncErrorCode`), Google Drive adapter (`google-drive.ts`: one 401 retry, deterministic file choice, resumable upload above 5 MB, error codes), token-comparison sync engine (`sync-engine.ts`: `applyMerged`, `interactive`, conflict modes)
- `src/core/messaging/` — typed message protocol (`protocol.ts`), port management and `isValidSender` (`ports.ts`), request/response RPC wrapper that rejects on disconnect (`rpc.ts`)
- `src/platform/` — per-browser adapters, the only code that branches per browser: the `PlatformAdapter` interface and selection (`platform.ts`), Chrome (`chrome.ts`: `getAuthToken`, and on Edge or when `getAuthToken` is missing the `launchWebAuthFlow` client; `signOut` with revoke), Firefox (`firefox.ts`), Firefox's data-collection consent (`data-consent.ts`: `syncPermissionRequest`, `supportsDataCollectionConsent`, `hasSyncDataConsent`), and the shared Google authorization code + PKCE client (`google-web-auth.ts`: `createGoogleWebAuth`, token exchange, refresh and revoke at `oauth2.googleapis.com`, no client secret)
- `src/shared/` — `constants.ts` (crypto parameters, DB names, setting keys, session and alarm constants, `PENDING_CAPTURE_LIMIT`), `error-codes.ts` (`ERROR_CODES`, `errorCodeOf`, `wireErrorOf`), `uuid.ts`, `time.ts`, `debug.ts` (the `dbg` logger)
- `src/background/` — service worker (`service-worker.ts`: window, sidebar and side-panel management, toolbar click, idempotent context menu with the synchronous surface open, alarms), session host (`session-host.ts`: `VaultSession` with the exclusive queue, lock generation, sync lock, `ensureSession()` rehydration), session key cache (`session-cache.ts`: `SessionCacheStore` over `chrome.storage.session`, in-memory variant for tests), locked-capture queue store (`pending-captures.ts`), auto-sync scheduler (`auto-sync.ts`: one-shot `AUTO_SYNC_ALARM`, manual variant for tests), log helper (`log-safety.ts`: `safeErrorLabel`), message router (`router.ts`: port handling, sender check, RPC dispatch, `SESSION_LOCK` push, capture destination, after-unlock replay and auto-sync)
- `src/app/components/` — `UnlockedShell`, `TopBar`, `TreeView` (ARIA tree, virtualization, DnD), `TreeRow`, `BookmarkRow`, `FolderRow`, `rowShared.ts` (row DOM ids and ARIA props), `Modal` (shared dialog shell) and the dialogs `BookmarkForm`, `FolderForm`, `ConfirmDialog`, `FolderPickerModal`, `KeyRecoveryModal`, plus `ContextMenu`, `LockScreen`, `StatusFooter`, `SyncButton`, `ToastContainer`
- `src/app/hooks/` — `useMessaging` (`MessagingProvider`), `useSession` (`useSessionEvents`, `useSession`), `useBookmarks`, `useFolders`, `useBulkActions`, `useOpenTabs`, `useDragDrop`, `useSearch`, `useSettings`, `useTreeData`
- `src/app/utils/` — `activity.ts` (ping throttle, keepalive interval, `notifyActivity`), `dropTarget.ts` (`resolveDropBetween`, `resolveDropOnto`, `resolveKeyboardMove`), `folderName.ts`, `liveVault.ts` (`liveVaultData`: the vault without deleted items, for plaintext views and exports), `mutations.ts` (`MutationOutcome`, `sendMutation`), `openSettings.ts` (`readOpenSettings`, `resolveNewTab`), `openTabs.ts` (`openFolderTabs`, `openSingleUrl`, `findLastFocusedWindow`, `findTargetWindow`), `passwordPolicy.ts` (`MIN_PASSWORD_LENGTH`, shared by create and change), `randomUtils.ts`, `rpcErrors.ts`, `rpcTimeouts.ts`, `selectionUtils.ts` (`planBulkOperation`, `resolveBookmarksToOpen`), `syncErrors.ts`, `tab.ts` (`getActiveTabInfo`)
- `src/options/` — `Options.tsx`; sections for preferences, password change, import/export (encrypted backup download, restore from encrypted backup via `VAULT_RESTORE_FILE`, the copy-paste textarea, plaintext JSON and HTML views and downloads of live items, HTML import), reset and sync; `components/NumberSetting.tsx` and `utils/numberInput.ts` (clamped numeric preferences saved on blur); `utils/syncPermissions.ts` (`requestSyncPermissions`)
