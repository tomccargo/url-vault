# URL Vault - Testing Guide

This document outlines the testing strategy, tools, and execution processes for URL Vault v2. The testing suite consists of unit tests (Vitest), integration tests (Playwright), and a manual validation checklist for the Firefox target.

---

## 1. Automated Unit Tests (Vitest)

Unit tests are written in TypeScript and executed via Vitest. They cover core vault logic, crypto operations, data models, state management, and the session host.

### Execution Commands
```bash
npm test                  # Run all unit tests once
npm run test:watch        # Start Vitest in interactive watch mode
npx vitest run <path>     # Run a specific test file (e.g. tests/core/sync/sync-engine.test.ts)
npm run test:build        # Build both targets, then check the build output
npm run type-check:all    # Type-check src/, tests/, scripts/ and the config files (tsconfig.tests.json)
npm run lint:ff           # web-ext lint on dist/firefox/ (build first)
```

`npm run type-check` covers `src/` only; `type-check:all` also covers the test files, so a test that no longer matches a changed signature fails there, not only at run time.

`npm test` never depends on `dist/`. The build-output checks in `tests/build-artifacts.test.ts` run only through `npm run test:build`, which builds both targets without debug flags first, so they never see a missing or stale build. They check both manifests (Firefox permissions, gecko settings and `data_collection_permissions`; Chrome side panel, optional `identity`, a well-formed `oauth2` client ID and `"key"` when present), that no file contains a Google client secret (`GOCSPX-`) or an unreplaced `import.meta.env.VITE_` reference, and that no source maps ship. The test never reads `.env.local`, and its failure messages name files only, never values.

### Key Test Areas
- **`tests/core/crypto/`**: Tests for KDF, PBKDF2 iterations, AES-GCM cipher, envelope validation, and key serialization.
- **`tests/core/data/`**: Tests for bookmark/folder CRUD, tree integrity, ordering preservation, tombstones, and LWW-based merges.
- **`tests/core/storage/`**: Tests for atomic IndexedDB writes and settings persistence.
- **`tests/core/messaging/`**: Tests for message ports, serialization, and RPC routing.
- **`tests/core/session-host.test.ts`**:
  - **Rehydration**: Asserts that `ensureSession()` rehydrates the in-memory vault from the session cache and IndexedDB without re-running the KDF iteration.
  - **Auto-logout**: Asserts that alarms are properly registered and expired keys are locked.
- **`tests/core/sync/sync-engine.test.ts`**:
  - **Token Sync Protocol**: Scripted mocks verify that remote changes are not clobbered, fast paths behave correctly, local-only pushes work, and 412 conflict loops retry correctly.
  - **Key Rotation**: Verifies that `KEY_ROTATED` is raised on salt mismatches and `PASSWORD_MISMATCH` is raised on trial decryption failures.
- `tests/core/sync/google-drive.test.ts` and `multi-client-sync.test.ts`: the Drive provider's error codes, 401 retry, file choice and resumable upload; two clients syncing through one fake remote.
- `tests/core/crypto/snapshot-codec-bounds.test.ts`, `tests/core/data/url-policy.test.ts`, `tests/core/data/schema-migration.test.ts`: the envelope iteration bounds with production values, `isAllowedBookmarkUrl`, and the payload schema version winning over the header.
- `tests/core/platform/google-auth.test.ts`: the `launchWebAuthFlow` + PKCE client (no client secret anywhere, `state` check, tokens stored apart, silent refresh, refresh token deleted on `invalid_grant`, non-interactive `AUTH_REQUIRED`, sign-out with revoke) and Chrome's `googleAuth` with its web-flow fallback.
- `tests/background/`: the service worker and session host under concurrency, with mocked `chrome.*` APIs.
  - `session-concurrency.test.ts`: the exclusive queue, auto-logout on the in-memory fast path, edits during a sync, one sync at a time, lock and key change during a sync, password change, `importVault` verifying before it writes, `restoreFromFile` and sync metadata, `restoreFromCloud` merging a vault of the same lineage, `recoverKey`.
  - `context-menu-gesture.test.ts`: the idempotent context menu, the surface opened before the listener's first await, the auto-sync alarm.
  - `window-toggle.test.ts`: window toggle, surface open, the toolbar and context-menu listeners.
  - `router.test.ts`: the session router (`KEEPALIVE` ignored, `SESSION_LOCK` pushed to every port and `RPC_ACK`, `SYNC_DISCONNECT`, only error codes over the port, sync results broadcast to every port).
- `tests/options/sync-permissions.test.ts`: `requestSyncPermissions` on Chrome and the Firefox data-collection consent.
- `tests/app/`: store logic and pure UI helpers: `tree-logic.test.ts` (tree rows, search, drop and keyboard-move targets, bulk plans and summaries, `liveVaultData`), `ui-utils.test.ts` (error mapping, throttle, `resolveNewTab`, number clamping, password policy, `openFolderTabs`), `open-bookmark.test.ts`, `selection.test.ts`, `store.test.ts` and others.

---

## 2. Integration / E2E Tests (Playwright)

Integration tests load the unpacked Chrome extension in headless Chromium and simulate real-user interactions.

### Execution Commands
```bash
npx playwright install chromium    # Required once to install Chromium binary
npm run test:integration          # Build Chrome target and run Playwright tests
```

### Playwright Architecture & Helpers (`tests/integration/helpers.ts`)
- **Extension Isolation**: Each test run spins up a clean browser context with developer extensions enabled.
- **RPC Injection**: For performance and reliability, bookmarks are created and modified via direct background RPC calls in the test context (avoiding active-tab capture UI issues).
- **Service Worker Kill Pattern**:
  To verify stateless background resilience, tests enable the Chrome DevTools Protocol (CDP) `ServiceWorker` domain and call `ServiceWorker.stopAllWorkers`.
  The next RPC request must automatically wake the worker, rehydrate the session from `chrome.storage.session`, and succeed without requiring password re-entry.

### Chromium-Only Playwright Rationale
Playwright E2E tests are intentionally run only on Chromium:
1. **Unpacked MV3 Extension Loading**: Chromium has stable, first-class support for loading unpacked MV3 directories via `--disable-extensions-except`.
2. **CDP (Chrome DevTools Protocol)**: Playwright uses CDP to target and terminate the service worker. Firefox does not expose the same service worker control API.
3. **Identity API Mocking**: `chrome.identity.getAuthToken` works out-of-the-box on Chrome/Chromium, whereas Firefox requires a redirect loop.
4. **Consistency**: Cross-browser core logic is validated by unit tests, meaning browser-specific UI issues are best caught via the manual checklist.

---

## 3. Firefox Manual Verification Checklist

Because Playwright is Chromium-only, changes affecting the Firefox target must be verified manually before release.

### Setup
1. Build the Firefox target:
   ```bash
   npm run build:ff
   ```
2. Open Firefox and navigate to `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on...** and select `dist/firefox/manifest.json`.

### Manual Test Steps
- [ ] **First-run & Unlock**:
  - Verify options page opens. Set a master password.
  - Ensure the sidebar opens by clicking the toolbar icon.
  - Unlock using the password.
- [ ] **Layout & Sidebar UX**:
  - Resize the sidebar to minimum and maximum widths.
  - Ensure folder trees, icons, and buttons fit cleanly.
  - Test drag-and-drop folder/bookmark reordering.
  - Verify virtual list scrolling performs smoothly with 100+ items.
- [ ] **Instant Capture & Context Menus**:
  - Navigate to a public website (e.g. `https://example.com`).
  - Right-click and choose **Add to Private Bookmarks**.
  - While locked with the sidebar closed: the sidebar opens at once (the open must happen within the click).
  - While unlocked: bookmark should appear instantly in the active/root folder with an info toast.
  - While locked: context menu should queue the bookmark. Unlock the vault; check that the capture is replayed into the root folder.
- [ ] **Firefox Identity & Sync (PKCE)**:
  - Open Options → Sync.
  - Click **Connect & Sync** for Google Drive.
  - On Firefox 140 or later, the permission prompt also asks for the bookmarks data-collection consent; allow it.
  - Complete the PKCE web auth flow in the opened tab.
  - Confirm success and verify that manual sync / auto-sync works.
  - Withdraw the data-collection consent in `about:addons` and press Sync: it must stop with the "not allowed" message.
- [ ] **Private Browsing (Incognito)**:
  - Enable "Allow in Private Windows" in `about:addons`.
  - Open a Private Window. Verify that the sidebar is accessible and shares the same decrypted state.
  - Verify that opening folder tabs with incognito settings behaves correctly.

### Google sign-in without a client secret (Firefox and Edge)
Open before release: the sign-in on Firefox and on Edge (the unpacked Chrome build, which uses the same `launchWebAuthFlow` client) has not been retested since the client secret was removed from the token exchange. With a real `VITE_GOOGLE_CLIENT_ID_FIREFOX`, run Connect & Sync in both browsers, then lock, wait past the access token's hour or clear `storage.session` by restarting the browser, and sync again to check the silent refresh. If Google refuses the code exchange for the "Web application" client type without a secret, the remedy is another client type that Google accepts as a public client for these redirect URIs, never a bundled secret (`store/OAUTH_SETUP.md` 3c).

---

## 4. Firefox Tooling (`web-ext`)

We use Mozilla's `web-ext` utility to run and lint the Firefox target.

### Development Running
To run Firefox with the extension auto-loaded and auto-reloaded on changes:
```bash
npx web-ext run -s dist/firefox
```

### Linter Checks
To run the official Mozilla add-on linter to check for security violations or invalid manifests:
```bash
npm run build:ff
npm run lint:ff     # web-ext lint --source-dir dist/firefox
```
CI runs it on every push and pull request (`.github/workflows/ci.yml`), and an error fails the run. One warning is expected: `data_collection_permissions` is newer than `strict_min_version` 128 (`KEY_FIREFOX_UNSUPPORTED_BY_MIN_VERSION`); `store/AMO_SUBMISSION.md` explains why the minimum version stays at 128.

## 4a. Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request, on Ubuntu with Node 26. The first job runs `npm ci`, `npm run type-check`, `npm run lint`, `npm test`, `npm run test:build` (which builds both targets) and `npm run lint:ff`. The second job installs Chromium with `npx playwright install --with-deps chromium` and runs `npm run test:integration` under `xvfb-run`; the tests start Chromium with `--headless=new`, so the virtual display is only a safety net. On failure it uploads the Playwright report. CI has no `.env.local`, so it builds without OAuth client IDs (the `oauth2` block is stripped) and does not exercise Google sign-in.

---

## 5. Test layout and helper rules

- `tests/core/` — unit tests for crypto, data model, storage, sync, messaging, the session host and, in `tests/core/platform/`, the Google auth adapters (`npm test`)
- `tests/background/` — unit tests for the service worker, router and session-host concurrency, with mocked `chrome.*` APIs (`npm test`)
- `tests/app/` — unit tests for Zustand store logic and pure UI helpers (`npm test`)
- `tests/options/` — unit tests for options-page helpers such as `requestSyncPermissions` (`npm test`)
- `tests/shared/` — unit tests for `src/shared/` (`error-codes.test.ts`: the codes that may cross a port) (`npm test`)
- `tests/build-artifacts.test.ts` — build-output checks, run only by `npm run test:build`
- `tsconfig.tests.json` type-checks `tests/`, `scripts/` and the config files together with `src/` (`npm run type-check:all`)
- `tests/integration/` — Playwright E2E tests that load the real extension in Chromium
  - `helpers.ts` — shared browser/page helpers (`launchVaultBrowser`, `openAppPage`, `openOptionsPage`, CRUD helpers, etc.)
    - **`addBookmark` uses RPC injection**, not the UI button. The "+ Bookmark" button performs an instant active-tab capture that the helper cannot rely on. The helper calls `SESSION_STATUS` to resolve the parent folder ID, then `VAULT_MUTATION` to create the bookmark, then waits 500 ms for `VAULT_STATE_SYNC` to propagate. The real capture path *is* testable when needed: the "Active folder destination" suite opens a tab whose route is fulfilled locally (`https://*.example.test`) and activates it via `chrome.tabs.update` from the app page before clicking "+ Bookmark". Captures of a URL already present in the destination folder are rejected (`DUPLICATE_CAPTURE`; scoped per-folder — the same URL in a different folder is fine).
    - Each `test.describe.serial` suite opens its own `appPage` (and `optionsPage` where needed) in `beforeAll` and closes them in `afterAll`. This prevents cross-suite state contamination when operations like password changes leave the vault in an unexpected state for the next suite.
  - `vault-flows.test.ts` — full flows: bookmark/folder CRUD, search, persistence, lock/unlock, context-menu capture destination, insert-at-top, folder-name prefill
  - `options-page.test.ts` — options page and first-run UI: LockScreen create/restore-from-cloud/restore-from-file mode toggle (including a full export → reset → restore-from-file round trip via `setInputFiles`), ChangePasswordSection client-side validation and RPC round-trip, SyncSection provider picker
  - `session-resilience.test.ts` — Path B resilience: SW kill (CDP `ServiceWorker.stopAllWorkers` via `killServiceWorker` helper) → next RPC succeeds without re-entering the password; lock clears `storage.session`; locked capture queued in `storage.session` and replayed into root on unlock
  - `dnd-folders.test.ts` — mouse-simulated drag & drop: expanded-folder drag (collapse/re-expand), combine-drop into a folder, spring-load hover-expand. Drags are raw `page.mouse` sequences. The virtual rows are positioned with `top`, so drop and combine zones align with the visual rows (see "Tree drag & drop" in `CONSTRAINT_NOTES.md`); the combine tests still scan upward from just below the target row and stop when the folder row's highlight (`ring-blue-500`) appears, rather than aiming at fixed coordinates, because that is robust against small layout shifts during the drag
  - `smoke.test.ts` — minimal smoke checks
- Install Playwright browser once: `npx playwright install chromium`

Load `dist/chrome/` as an unpacked extension in `chrome://extensions` (enable Developer mode). Playwright loads the same directory (`EXTENSION_PATH` in `tests/integration/helpers.ts`).
