/**
 * Phase 3 (Path B) resilience tests: the background service worker is
 * stateless — the session key lives in chrome.storage.session and the vault
 * model is rehydrated on demand. Killing the SW at any moment must not lock
 * the vault or lose data.
 */

import { test, expect, type Page } from '@playwright/test'
import {
  launchVaultBrowser,
  teardownVaultBrowser,
  openAppPage,
  createVault,
  unlockVault,
  lockVault,
  addBookmark,
  getServiceWorker,
  killServiceWorker,
  type VaultBrowser,
} from './helpers'

test.describe.serial('Session resilience (stateless background)', () => {
  let browser: VaultBrowser
  let appPage: Page

  test.beforeAll(async () => {
    browser = await launchVaultBrowser()
    appPage = await openAppPage(browser)
    await createVault(appPage)
  })

  test.afterAll(async () => {
    await appPage.close()
    await teardownVaultBrowser(browser)
  })

  test('survives a service worker kill without re-entering the password', async () => {
    await addBookmark(appPage, { url: 'https://before-kill.example', title: 'Before Kill' })
    await expect(appPage.getByText('Before Kill')).toBeVisible({ timeout: 10000 })

    // Simulate Chrome's idle eviction of the service worker.
    await killServiceWorker(browser, appPage)
    // Let the app's port drop and its auto-reconnect (which wakes the SW) run.
    await appPage.waitForTimeout(1500)

    // The UI must not have fallen back to the lock screen…
    await expect(appPage.getByRole('heading', { name: 'Vault' })).toBeVisible({ timeout: 10000 })
    await expect(appPage.getByText('Before Kill')).toBeVisible()

    // …and the next vault-touching RPC succeeds without a password prompt
    // (the restarted SW rehydrates from the storage.session key).
    await addBookmark(appPage, { url: 'https://after-kill.example', title: 'After Kill' })
    await expect(appPage.getByText('After Kill')).toBeVisible({ timeout: 10000 })
  })

  test('lock clears the cached session key from storage.session', async () => {
    const sw = await getServiceWorker(browser)
    const before = await sw.evaluate(() => chrome.storage.session.get('vault_session'))
    expect(before['vault_session']).toBeTruthy()

    await lockVault(appPage)

    const after = await sw.evaluate(() => chrome.storage.session.get('vault_session'))
    expect(after['vault_session']).toBeUndefined()
  })

  test('capture while locked is queued and replayed into the root folder on unlock', async () => {
    // Vault is locked from the previous test. Simulate a context-menu capture.
    const response = await appPage.evaluate(() =>
      chrome.runtime.sendMessage({
        type: 'ADD_BOOKMARK_FROM_CONTEXT',
        payload: { url: 'https://queued.example', title: 'Queued Capture' },
      }),
    )
    expect(response).toMatchObject({ success: true, queued: true })

    // The queue lives in storage.session, never storage.local (plaintext on disk).
    const sw = await getServiceWorker(browser)
    const sessionQueue = await sw.evaluate(() => chrome.storage.session.get('pending_bookmarks'))
    expect(sessionQueue['pending_bookmarks']).toHaveLength(1)
    const localQueue = await sw.evaluate(() => chrome.storage.local.get('pending_bookmarks'))
    expect(localQueue['pending_bookmarks']).toBeUndefined()

    await unlockVault(appPage)

    // Replayed into the root folder (visible without expanding anything).
    await expect(appPage.getByText('Queued Capture')).toBeVisible({ timeout: 10000 })
    const drained = await sw.evaluate(() => chrome.storage.session.get('pending_bookmarks'))
    expect(drained['pending_bookmarks']).toBeUndefined()
  })
})
