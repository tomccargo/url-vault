# PLAN.md — v2 Migration Plan

Target: the architecture described in **TECHNICAL_SPEC.md v2** — Firefox-primary dual-browser build, stateless background with `storage.session` key caching ("Path B", no offscreen document), token-comparison sync protocol, and all correctness/security fixes from the 2026-07-03 architecture review.

Rules of engagement:
- Phases are ordered by dependency; **do not reorder Phase 1 → 2 → 3** (each builds on the previous). Phase 0 runs in parallel from day one (external lead time). Phases 5–6 follow 4.
- The quality baseline in AGENTS.md (type-check, lint, format, unit tests, Playwright E2E) must hold at the end of every phase. Update tests *with* each phase, not after.
- Update the affected AGENTS.md and CONSTRAINT_NOTES.md sections as each phase lands (a final consistency pass happens in Phase 6).

---

## Review-finding traceability

| # | Finding (2026-07-03 review) | Fixed in |
|---|---|---|
| 2a | Sync uploads with freshly-fetched token → remote changes clobbered, merge is dead code | Phase 2 |
| 2b | Drive v3 ignores `If-Match`; OneDrive given cTag where eTag is required; mixed token kinds | Phase 2 (OneDrive part dropped with OneDrive) |
| 2c | `changePassword` → unconditional `keep_local` can destroy other devices' unsynced data | Phase 2 |
| 2d | Pending-bookmark queue stores plaintext URLs/titles in `storage.local` | Phase 3 |
| 2e | Fresh salt per snapshot → 600k-iteration PBKDF2 on every mutation; raw password held in memory (contradicts spec) | Phase 1 |
| — | Auto-logout setting never loaded on background start (stuck at default 30) | Phase 3 (superseded by alarms design) |
| — | "Test Connection" creates the remote file (side-effecting probe) | Phase 2 |
| — | `importVault` accepts any JSON as an envelope | Phase 1 |
| — | Pending-bookmark replay omits `parentFolderId` | Phase 3 |
| — | OneDrive implicit OAuth flow (deprecated; hourly interactive re-auth) | Dropped: OneDrive removed |
| — | `getAuthToken` is Chrome-only (no Firefox/Edge/Brave) | Phase 4 |
| — | Offscreen session host fragile (eviction → surprise locks; reconnect machinery) | Phase 3 |
| — | Sync is manual-only (divergence footgun) | Phase 5 |
| — | Instant capture creates silent duplicates | Phase 5 |
| — | Search RPC redundant (state already mirrored in UI) | Phase 5 |
| — | LWW clock skew + immediate-parent resurrection undocumented | done (spec v2 §1; resurrection now walks the ancestor chain, 5.5) |

---

## Phase 0 — Decisions & external prep (start immediately; long lead times)

No code. Everything here unblocks later phases.

- [ ] **0.1 OAuth console work** (unblocks Phase 4): — *runbook ready; console clicks remain (owner action, see `store/OAUTH_SETUP.md`)*
  - [x] Register the Firefox extension ID: **`url-vault@tomccargo.github.io`** (changeable until first AMO submission); derived AMO redirect URL: `https://ca0f8cffed2b4f0f85cbd6fa890cba509576e1f2.extensions.allizom.org/` (hex SHA-1 of the ID, per `ext-identity.js`; re-verify with `browser.identity.getRedirectURL()` once the FF build exists). Full dual-browser runbook written into `store/OAUTH_SETUP.md` (2026-07-03).
  - [ ] Google console: create the second OAuth client ("Web application" type) for the Firefox PKCE flow with the allizom redirect URI → `VITE_GOOGLE_CLIENT_ID_FIREFOX`. Verify empirically that the token exchange works without a secret (OAUTH_SETUP.md §3c; outcome recorded there). No secret may be bundled.
  - [ ] Google console: add the Chromium redirect URI `https://<CHROME_EXTENSION_ID>.chromiumapp.org/` to the same Web application client, for Edge and Brave (OAUTH_SETUP.md §3d). No client secret is used; a secret that was ever built into a package must be rotated (OAUTH_SETUP.md §3c).
  - ~~Azure portal: SPA platform for OneDrive.~~ Dropped: OneDrive/Microsoft sync was removed; no code exists.
- [ ] **0.2 Verify provider change-token behavior** against the live API (unblocks Phase 2 design details): Drive v3 `version` field monotonicity on media PATCH. (The Graph eTag/cTag checks are dropped with OneDrive.)
- [x] **0.3 Verify Firefox platform facts** (unblocks Phase 4): `storage.session` is supported from Firefox 115 (MDN browser-compat-data, `webextensions/api/storage.json`) and MV3 with event pages (`background.scripts`) from Firefox 109 (MDN Firefox 109 release notes). `strict_min_version` is 128 since 2026-12-30, because Tailwind CSS 4 needs Firefox 128 (`@property`, `color-mix()`); both facts above hold for it. The FF background is built as a single IIFE bundle, so `background.type: "module"` is not needed. `incognito: "spanning"` is in the Firefox manifest. Verified 2026-12-30.
- [ ] **0.4 Decisions to confirm with the owner** (defaults chosen; change here if desired):
  - Duplicate capture behavior → default: **skip + info toast naming the existing folder** (no duplicate created).
  - Chrome Google auth → default: **keep `getAuthToken` on Chrome** (works today), PKCE only on Firefox. Revisit unification later.
  - Chrome side panel → default: **keep** alongside the popup window.
  - Firefox popup-window mode → default: sidebar primary, popup window still available.

---

## Phase 1 — Key model & crypto foundation

Fixes 2e and the spec/security-claim mismatch. Everything later builds on the `(key, salt)` codec API. Pure `src/core` work — fully unit-testable, no extension-context changes yet.

- [x] **1.1 Stable per-vault salt.** Salt is created with the vault, stored in every envelope (format unchanged), reused across snapshots, rotated **only** on password change. `encodeSnapshot` signature becomes `(payload, key, salt, options)`; a separate `deriveVaultKey(password, salt)` is called only at unlock/restore/rekey. `decodeSnapshot` gains a key-based variant; the password-based variant remains for unlock/restore paths.
- [x] **1.2 Session holds a CryptoKey, not the password.** `VaultSession` replaces `password: string` with `key: CryptoKey` + `salt: Uint8Array`. Password is discarded after key derivation. `changePassword` verifies the old password by trial-decrypting the current blob (no string compare); on success generates a new salt, derives the new key, re-encrypts, persists. (Sync ordering for password change is Phase 2.4 — until then keep the existing call order.)
- [x] **1.3 Envelope validation.** Structural validation of envelopes before decrypt (`formatVersion`, `kdf`, `cipher`, `ciphertext` fields); `importVault` rejects non-envelope JSON with a clear error.
- [x] **1.4 Key export/import helpers** for Phase 3: `exportKeyBytes(key) → base64`, `importKeyBytes(base64) → CryptoKey` (AES-GCM, non-extractable on import). Lives in `src/core/crypto/`.
- [x] **1.5 Tests.** Unit tests: same-salt reuse across encodes, salt rotation on password change, trial-decrypt verification, envelope validation rejects garbage, key export/import round-trip. Update all existing codec/session tests to the new API.

**Acceptance:** `npm test` green; a mutation no longer triggers PBKDF2 (assert via timing or a KDF call counter in tests); no `this.password` field remains in `session-host.ts`.

> **Phase 1 landed 2026-07-03.** 169 unit + 40 E2E tests green; no-KDF-on-mutation asserted via a `crypto.subtle.deriveKey` spy in `tests/core/session-host.test.ts` (new `VaultSession` unit suite on fake-indexeddb) and `tests/core/crypto/snapshot-codec.test.ts`. `SyncEngine` now takes `key`/`salt`/`kdfIterations` instead of `password` (interim: remote decode uses the cached key, so a legacy random-salt remote envelope surfaces as `PASSWORD_MISMATCH` until Phase 2.3 adds the salt-compare → `KEY_ROTATED` distinction; `restoreFromCloud`/unlock keep the password-based decode path and are unaffected).

---

## Phase 2 — Sync protocol redesign

Fixes 2a, 2b, 2c, and the side-effecting probe. This is the data-loss bug — it lands **before** any multi-device/Firefox usage expands, and before auto-sync (Phase 5) makes syncs more frequent. Depends on Phase 1 (key-based codec).

- [x] **2.1 Provider interface split.** Replace `getOrCreateRemoteFile()` with read-only `probeRemoteFile() → { fileId, token } | null` and `ensureRemoteFile() → { fileId, token }`. Update both providers; `testConnection` and `restoreFromCloud` use `probeRemoteFile` only (no more file creation from "Test Connection", and `NO_REMOTE_VAULT` detection becomes `probe === null || empty`).
- [x] **2.2 Token semantics per provider.** Tokens are opaque, equality-compared only. Drive: use the `version` field everywhere (search, upload response, metadata) — drop the `If-Match` header on Drive uploads (v3 ignores it; comparison is the detector). ~~OneDrive: use eTag consistently and send it as `If-Match` on uploads.~~ Dropped: OneDrive was removed.
- [x] **2.3 Token-comparison sync engine.** Implement the §4 protocol: compare probe token against stored `lastRemoteToken`; unchanged + `dbVersion === lastSyncedDbVersion` → no-op; unchanged → plain upload; changed → download → salt check → decrypt → merge → upload; 412 → re-download and retry (max 3). Distinguish `KEY_ROTATED` (salt mismatch) from `PASSWORD_MISMATCH` (decrypt failure, same salt).
- [x] **2.4 Password-change ordering.** `changePassword`: (1) verify old password, (2) if sync configured → **merge sync with the old key first**, (3) rotate salt + rekey + persist, (4) `keep_local` upload, (5) return `{ syncWarning? }` on any sync failure, never throw past local success.
- [x] **2.5 `KEY_ROTATED` UX (minimal).** Sync surfaces "Vault password was changed on another device. Lock and unlock with the new password to continue syncing." Full guided re-key flow is Phase 5.4 — for now, unlocking with the new password must succeed via the restore/decrypt-remote path.
- [x] **2.6 Tests.** Unit-test the engine against a scripted mock provider: remote-ahead → merge (the 2a regression test: device B's changes survive device A's sync), no-op fast path, local-only upload, 412 retry loop, salt-mismatch → `KEY_ROTATED`, password-change ordering (remote changes present before rekey survive). Update `PROGRESS_LABELS` in `SyncSection.tsx` for any new status strings.

**Acceptance:** the mock-provider suite proves remote changes are never lost outside the documented Drive fetch→upload race; "Test Connection" on a fresh account creates nothing remotely.

> **Phase 2 landed 2026-07-03.** 185 unit + 40 E2E tests green. Notes and deliberate deviations:
> - **2.4 deviation (safer than written):** if the pre-rekey merge sync *fails*, `changePassword` **aborts before any local change** instead of warning-and-continuing. Rationale: proceeding would either `keep_local`-clobber a remote we could not merge (the 2c bug again) or strand the vault diverged (local rekeyed, remote on the old key — other devices' `KEY_ROTATED` prompt would then ask for a password that doesn't decrypt the remote). "Never throw past local success" still holds: nothing has been modified when the abort happens. A step-4 (`keep_local` push) failure returns `{ syncWarning }` as specified.
> - An existing but **empty** remote file (leftover from the v1 side-effecting "Test Connection") is treated as *no remote vault* everywhere: `testConnection` reports `fileExists: false` (size 0), the merge path plain-uploads over it, and `restoreFromCloud` returns `NO_REMOTE_VAULT`.
> - Drive uploads take the new token from the upload response itself (`fields=version`) — re-fetching metadata after upload could adopt a concurrent writer's token as ours and make the next sync skip a merge. Both providers fetch the download token from a metadata request immediately before the content request (media/CDN responses don't carry the item token). Exact live `version`/eTag behavior still pending Phase 0.2 verification.
> - `KEY_ROTATED`/`PASSWORD_MISMATCH`/retry-exhausted UX copy is centralized in `src/app/utils/syncErrors.ts` (`syncErrorMessage`), used by both `useSession` and `SyncSection`; recovery is lock → "Restore from cloud" with the new password (guided flow is 5.4). No new progress status strings, so `PROGRESS_LABELS` is unchanged.
> - Phase 1's interim limitation (legacy random-salt remote surfacing as `PASSWORD_MISMATCH`) is resolved: salt mismatch now surfaces as `KEY_ROTATED`.

---

## Phase 3 — Path B: stateless background, kill the offscreen document

The architecture change. Depends on Phase 1 (key caching needs exportable key bytes). Do this **before** the Firefox build exists so the port never has to support offscreen at all.

- [x] **3.1 Move `VaultSession` into the background.** Relocate session hosting + the message router from `src/offscreen/main.ts` into the service worker. UI ports connect straight to the background (`chrome.runtime.connect` wakes it). Delete: `src/offscreen/` (all four entry-point files → three), the `offscreen` permission, `ensureOffscreenDocument`, the `ENSURE_OFFSCREEN` message + SW handler, offscreen creation backoff, and the port-in-React-state workaround in `MessagingProvider` (keep a simple reconnect-with-`lastError`-read loop — SW restarts still drop ports).
- [x] **3.2 Session key in `storage.session`.** On unlock: derive → verify → `exportKeyBytes` → write `{ keyB64, salt, lastActivityAt }` to `chrome.storage.session`. On lock: remove it, null in-memory state, broadcast. Access level stays default (`TRUSTED_CONTEXTS`).
- [x] **3.3 `ensureSession()` rehydration.** Every vault-touching RPC: memory cache → else `storage.session` key → expiry check → import key, decrypt blob from IndexedDB, rebuild `VaultModel` → else locked. In-memory model/key is a pure cache; a killed background must be indistinguishable from a live one (modulo latency) to the UI.
- [x] **3.4 Auto-logout via `chrome.alarms`.** Replace the `setTimeout`. Periodic 1-minute alarm compares `now - lastActivityAt` (from `storage.session`) against `auto_logout_minutes` (read from settings at each check — fixes the never-loaded-at-startup bug); expired → clear key + broadcast lock. `ensureSession()` performs the same expiry check as defense in depth. Add `alarms` permission.
- [x] **3.5 Pending-capture queue → `storage.session`.** Move the locked-capture queue from `storage.local` (plaintext on disk — 2d) to `storage.session`; replay on unlock **into the root folder explicitly** (fixes the missing-`parentFolderId` replay); document that the queue does not survive browser restart. One-time cleanup: delete any legacy `pending_bookmarks` key from `storage.local` on update.
- [x] **3.6 Tests.** Unit: rehydration state machine (fresh/cached/expired/absent), alarm expiry logic. Playwright: unlock → kill the SW (`chrome://serviceworker-internals` or target crash via CDP) → next RPC succeeds without re-entering the password; lock actually clears `storage.session`; locked context-menu capture appears after unlock in root. Update helpers that referenced the offscreen document.

**Acceptance:** extension works with the background being killed at any moment (no surprise lock, no lost mutation); `grep -r offscreen src/` returns nothing; browser restart → vault locked.

> **Phase 3 landed 2026-07-03.** 194 unit + 43 E2E tests green. Layout and notes:
> - New `src/background/` modules: `session-host.ts` (the relocated `VaultSession`, now with `ensureSession()` rehydration and cache-backed `activityPing`/`checkAutoLogout`), `session-cache.ts` (`SessionCacheStore` interface: `chrome.storage.session` in production, injectable in-memory store for unit tests — sharing one across two `VaultSession` instances simulates an SW restart), `router.ts` (port handling, RPC dispatch, pending-capture queue). `installSessionRouter` runs synchronously at SW top level so `onConnect` is registered before Chrome dispatches the connection that woke the worker.
> - The cache record is `{ keyB64, saltB64, kdfIterations, lastActivityAt }`; `kdfIterations` rides along so rehydration never re-parses it from the envelope. Keys are exported to the cache only where freshly derived (unlock/restore/rekey — extractable); rehydrated keys are imported non-extractable.
> - The port is still stored in React state in `MessagingProvider` (a disconnected port object cannot be reused, so reconnection inherently produces a new reference that must reach `useSession`'s effect); what was deleted is the `waitForOffscreen`/`ENSURE_OFFSCREEN` handshake and backoff. Reconnect is a fixed 500 ms retry — connecting wakes the SW.
> - The auto-logout alarm is always-on (`periodInMinutes: 1`, created only when absent — re-creating a periodic alarm restarts its period); a tick with no cached key is a no-op. Alarms are recreated at SW top level, covering browser restarts.
> - `ADD_BOOKMARK_FROM_CONTEXT` remains a runtime message (now sender-validated) used by both the SW context-menu handler and the E2E tests; captures while unlocked also target the root folder explicitly. A successful `restoreFromCloud` replays the queue like unlock does.
> - SW kill in Playwright uses CDP `ServiceWorker.enable` + `ServiceWorker.stopAllWorkers` (`killServiceWorker` helper) — no `chrome://serviceworker-internals` scraping needed.

---

## Phase 4 — Firefox port (dual-target build)

Depends on Phase 3 (no offscreen to port) and Phase 0.1/0.3 (IDs, OAuth clients, platform facts). After this phase Firefox is the primary dev target.

- [x] **4.1 Dual-target build.** Vite builds `dist/chrome/` and `dist/firefox/` (env/mode switch, e.g. `npm run build:ff` / `build:chrome`; plain `build` builds both). Extend `manifestEnvPlugin` into a per-target manifest generator: Chrome = `background.service_worker` + `side_panel` + `oauth2` block + `"key"`; Firefox = `background.scripts` (event page) + `sidebar_action` + `browser_specific_settings.gecko` (id + `strict_min_version` from 0.3) — no `offscreen`/`sidePanel` permissions on FF, no `oauth2` block. `npm run package` zips both.
- [x] **4.2 Platform adapter layer (`src/platform/`).** The only place allowed to branch per browser (build-time flag, not UA sniffing): Google auth (4.3), window geometry (`windows.onBoundsChanged` is Chrome-only — FF saves geometry on `windows.onRemoved` via `windows.get`, or skips), and surface wiring (sidebar toggle vs popup window on toolbar click).
- [x] **4.3 Auth adapters.** Google-Firefox: auth code + PKCE via `launchWebAuthFlow` (client from 0.1), token + refresh-token handling (refresh tokens stored in `storage.local` are bearer credentials scoped to `drive.appdata` — note this in the privacy policy). Google-Chrome: keep `getAuthToken`; Edge, Brave and other Chromium browsers without it fall back to the same PKCE flow. ~~OneDrive (both browsers): auth code + PKCE against the SPA registration.~~ Dropped: OneDrive was removed.
- [x] **4.4 Firefox UX pass.** Sidebar as primary surface; verify DnD, virtualization, focus management, and modals render correctly in sidebar width; toolbar button toggles sidebar; context menu works; incognito (= private browsing) checks behave.
- [x] **4.5 Firefox tooling & test story.** `web-ext run` for dev; `web-ext lint` (`npm run lint:ff`) in CI — the CI workflow `.github/workflows/ci.yml` was added on 2026-12-30, before that no CI existed; Playwright E2E stays Chromium-only (documented in TESTING.md) with a written manual Firefox checklist covering the flows Playwright covers on Chromium.

**Acceptance:** both `dist/` targets load and pass their smoke flows (create, capture, lock/unlock, sync round-trip against a real provider, restore-from-cloud); `web-ext lint` clean; Chromium E2E suite still green.

---

## Phase 5 — UX & behavior improvements

Safe only now: auto-sync on a clobbering protocol (pre-Phase-2) would have amplified data loss.

- [x] **5.1 Auto-sync.** Sync on unlock (when `sync_metadata` exists) + debounced sync ~30 s after the last mutation + existing manual trigger. Non-modal failure surfacing (status footer); never blocks local ops. Suppress the on-unlock sync when unlock itself came from restore-from-cloud.
- [x] **5.2 Duplicate-capture guard.** Per decision 0.4: normalized-URL match against non-deleted bookmarks → skip creation, info toast naming the existing folder.
- [x] **5.3 Local search.** Move search to the app UI against the Zustand mirror; delete the `VAULT_QUERY` RPC and `session.search()`.
- [x] **5.4 Guided `KEY_ROTATED` recovery.** Upgrade the Phase 2.5 message to a flow: prompt for the new password in place, decrypt remote, merge, re-key local — no manual lock/unlock dance.
- [x] **5.5 (Optional) resurrection depth.** Walk the ancestor chain in `repairOrphans` instead of only the immediate parent — or explicitly keep the documented simplification. Decide when touching merge code; don't do it standalone.

**Acceptance:** two-device manual scenario (edit on A, edit on B, both auto-sync) converges with no lost items and no manual sync clicks.

> **Phase 5 landed 2026-07-03.** 200 unit + 43 E2E tests green. Local search and O(1) duplicate-capture Set implemented. Resurrection depth walks full ancestor chain. Guided KEY_ROTATED recovery modal fully operational.

---

## Phase 6 — Docs, store, release

- [x] **6.1 CLAUDE.md consistency pass.** Rewrite the architecture/constraints sections for v2 (three contexts, rehydration, alarms, token sync, dual build); delete all offscreen-era constraints (ENSURE_OFFSCREEN, port-in-state, offscreen reconnect); remove the migration banner.
- [x] **6.2 TESTING.md** rewrite: new unit-test areas (rehydration, token sync), SW-kill E2E pattern, Chromium-only Playwright rationale, manual Firefox checklist, `web-ext` usage.
- [x] **6.3 Store docs.** Update `store/LISTING.md` permission justifications (drop `offscreen`, add `alarms`); update `store/OAUTH_SETUP.md` with dual-browser clients and both redirect URIs; create `store/AMO_SUBMISSION.md` (signing, source-archive requirement, reproducible build instructions incl. `.env.local` handling for reviewers); update `store/PRIVACY.md` + `docs/privacy/` (refresh-token storage note from 4.3, `storage.session` usage).
- [x] **6.4 Version & migration safety.** Bump to 2.0.0. Verify a v1 → v2 update in both browsers: existing IndexedDB vault unlocks (envelope format is unchanged — the salt merely stops rotating), legacy `pending_bookmarks` in `storage.local` is migrated-or-deleted (3.5), stale `sync_metadata` from the v1 protocol is handled (missing/meaningless `lastRemoteToken` → treat first v2 sync as remote-changed → merge path, the safe default).
- [ ] **6.5 Submit.** AMO first (primary), then CWS update.

> **Phase 6 landed 2026-07-03.** All release preparation documents, privacy policies, testing guides, store listings, and the Firefox AMO submission guide have been created or updated. Package version bumped to 2.0.0. All 200 unit tests and 43 integration tests pass. Ready for release/submission.

---

## Review fixes of 2026-12-30

Landed 2026-12-30: the fixes of the 2026-12-30 code review. `TECHNICAL_SPEC.md` sections 1 to 6 describe the result, and `AGENTS.md` and `CONSTRAINT_NOTES.md` carry the rules (60 after this change).

The changes in short: snapshot envelope format 2 with the header authenticated and the iteration count bounded; the payload's schema version wins and a newer schema is refused; one IndexedDB transaction per save; a folder order invariant repaired on load and after every merge, with per-folder `orderUpdatedAt`; an http(s)-only URL policy; one exclusive queue and a lock generation in `VaultSession`, one sync at a time with results applied in the queue; auto-sync as a one-shot `chrome.alarms` alarm and non-interactive background syncs; Google sign-in without a client secret, with sign-out and revoke; error codes only across ports; the Firefox data-collection consent; an idempotent context menu that opens the UI within the user action; a UI store wiped on every lock, separate error channels, shared `Modal` dialogs, an ARIA tree with Alt+Arrow moves, one open-tabs path and bookmarks opened in the last focused normal window.

They supersede these plan items:

- 1.3: envelope validation now also rejects unknown formats and out-of-range iteration counts, and `importVault` requires an unlocked vault and decrypts before it writes.
- 1.4: the key held in memory is always non-extractable, also right after unlock.
- 2.2 and 2.3: Drive prefers the stored `remoteFileId` and picks a file deterministically; the 412 retry loop stays in the engine for future providers, but the Drive provider never raises it.
- 2.4: a failed pre-sync aborts with `PRESYNC_FAILED`; a failed `keep_local` push sets `sync_rekey_pending`, which makes every later sync a `keep_local` push until one succeeds.
- 2.5 and 5.4: the `KEY_ROTATED` text points to the key recovery dialog, and recovery migrates the remote before merging.
- 3.4: the UI sends `ACTIVITY_PING` (throttled to 30 s), the in-memory fast path also checks expiry, and a late ping no longer revives an expired session.
- 3.5: the locked-capture queue is capped at 100, accepts only http(s) URLs, replays partially (only replayed or duplicate items leave it) and is cleared on reset.
- 4.3: no client secret is used; the refresh token is deleted only on `invalid_grant`; `signOut()` revokes the tokens.
- 5.1: the debounced sync is an alarm, not a timer, and a sync now also runs after restore from cloud or file, because a restore may merge a local vault that must be uploaded.
- 6.4: the envelope format did change. Format 2 is one-way: builds before 2026-12-30 cannot read it, so every synced device needs the new build, and a backup exported by it cannot be restored by an older one.

Still open: the Firefox and Edge Google sign-in must be retested without a client secret. If Google refuses the code exchange for the "Web application" client type, the remedy is another client type, never a bundled secret (`store/OAUTH_SETUP.md` 3c, `TESTING.md` section 3).

## Firefox 128 and Tailwind CSS 4 (2026-12-30)

The Firefox minimum version (`strict_min_version`) is raised from 115 to 128, and Tailwind CSS is upgraded from 3.4 to 4, which needs Safari 16.4, Chrome 111 and Firefox 128. Firefox ESR 115 is no longer supported. The build uses the `@tailwindcss/vite` plugin instead of PostCSS and autoprefixer, `tailwind.config.ts` is gone (its only setting, the source files under `src/`, moved into the CSS import); the two `index.css` files import Tailwind the version 4 way and carry the compatibility styles of the official upgrade guide (border colour, ring width and colour, placeholder colour, button cursor, hover on every device), so the layout is as before. The new version 4 colour palette is kept on purpose, so colours are slightly different. Utilities renamed in version 4 were renamed by the official upgrade tool; flex rows whose last child can be hidden use `gap` instead of `space-x`, because version 4 puts the space on the other side. Firefox 128 to 139 still ignores `data_collection_permissions`, so the `web-ext lint` warning about it stays.

---

## Suggested execution order (summary)

```
Phase 0  ──────────────────────────────►  (console/API verification, runs alongside)
Phase 1  Key model (core-only)
Phase 2  Sync protocol            (needs 1)
Phase 3  Stateless background     (needs 1; ideally after 2 so testing covers both)
Phase 4  Firefox port             (needs 3 + 0.1/0.3)
Phase 5  UX improvements          (needs 2; 5.1 best after 4)
Phase 6  Docs & release           (last)
```

Phases 1–2 are pure `src/core` work with unit-test coverage — low risk, high value, and they fix the active data-loss bug even if the Firefox port slipped. Phase 3 is the big structural change; Phase 4 is mostly mechanical once 3 is done.
