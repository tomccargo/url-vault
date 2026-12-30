import { test, expect, chromium, type BrowserContext } from '@playwright/test'
import { addBookmark, EXTENSION_PATH } from './helpers'
import path from 'path'
import fs from 'fs'
import os from 'os'

test.describe('URL Vault Smoke Test', () => {
  let context: BrowserContext
  let extensionId: string
  let userDataDir: string

  test.beforeAll(async () => {
    // Fresh temp dir each run — no stale vault state
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'url-vault-test-'))

    // headless: false + --headless=new is the correct way to run
    // Chrome extensions in a headless-capable mode via Playwright.
    // Setting headless: true uses the legacy headless renderer which
    // silently ignores --load-extension.
    context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      args: [
        '--headless=new',
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`,
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-gpu',
        '--disable-dev-shm-usage',
      ],
    })

    // Wait for the service worker to register — event-based, not polling
    const sw =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker', { timeout: 15000 }))

    extensionId = sw.url().split('/')[2]
    if (!extensionId)
      throw new Error('Could not determine extension ID from service worker URL: ' + sw.url())
    console.log('Extension ID:', extensionId)

    // The service worker hosts the session directly. Give it a moment to open
    // IndexedDB and register its listeners.
    await new Promise((r) => setTimeout(r, 1000))
  })

  test.afterAll(async () => {
    await context.close()
    fs.rmSync(userDataDir, { recursive: true, force: true })
  })

  test('should allow creating a new vault and adding a bookmark', async () => {
    const page = await context.newPage()
    // Log all console output from the app page — not just errors
    page.on('console', (msg) => console.log(`[app][${msg.type()}] ${msg.text()}`))
    page.on('pageerror', (err) => console.error('[app][uncaught]', err.message))

    const appUrl = `chrome-extension://${extensionId}/app/app.html`
    await page.goto(appUrl)

    // 1. First-run setup
    await expect(page.getByText('Set Up Your Vault')).toBeVisible({ timeout: 15000 })

    const password = 'test-password-123'
    const inputs = page.locator('input[type="password"]')
    await inputs.nth(0).fill(password)
    await inputs.nth(1).fill(password)
    await page.getByRole('button', { name: 'Create Vault' }).click()

    // 2. Unlocked state — TopBar renders "Vault" heading; tree is empty
    await expect(page.getByRole('heading', { name: 'Vault' })).toBeVisible({ timeout: 15000 })
    await expect(page.getByText('No bookmarks yet.')).toBeVisible()

    // 3. Add a bookmark via RPC injection (the "+ Bookmark" button now performs
    // an instant capture of the active browser tab, which is not controllable
    // in the headless Playwright environment).
    await addBookmark(page, { url: 'https://google.com', title: 'Google Search' })

    // 4. Verify — bookmark appears in tree; footer shows "1 Bookmark"
    await expect(page.getByText('Google Search')).toBeVisible({ timeout: 10000 })
    await expect(page.getByText('1 Bookmark', { exact: false })).toBeVisible({ timeout: 5000 })

    // 5. Lock → re-unlock to verify IndexedDB persistence.
    // The session survives page reloads by design (cached key in
    // storage.session), so use the Lock button to explicitly end the session,
    // then re-unlock from scratch.
    await page.getByTitle('Lock Vault').click()
    await expect(page.getByText('Vault Locked')).toBeVisible({ timeout: 10000 })

    await page.locator('input[type="password"]').fill(password)
    await page.getByRole('button', { name: 'Unlock Vault' }).click()
    await expect(page.getByText('Google Search')).toBeVisible({ timeout: 15000 })

    await page.close()
  })
})
