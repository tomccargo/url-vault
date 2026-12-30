/**
 * Shared Playwright helpers for URL Vault integration tests.
 *
 * All tests that need a browser with the extension loaded should use
 * `launchVaultBrowser` / `teardownVaultBrowser`.  Individual test helpers
 * (`createVault`, `unlockVault`, `addBookmark`, …) operate on a Playwright
 * `Page` that is already navigated to the app URL.
 */

import { chromium, type BrowserContext, type Page } from '@playwright/test'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/** Absolute path to the built extension (Chrome target). */
export const EXTENSION_PATH = path.resolve(__dirname, '../../dist/chrome')

/** Default password used across tests. */
export const TEST_PASSWORD = 'test-password-123'

// ---------------------------------------------------------------------------
// Browser lifecycle
// ---------------------------------------------------------------------------

export interface VaultBrowser {
  context: BrowserContext
  extensionId: string
  userDataDir: string
}

/**
 * Launches a fresh Chrome instance with the URL Vault extension loaded.
 * The service worker hosts the session directly (no offscreen document);
 * connecting a port or sending a message wakes it, so no bootstrap is needed.
 */
export async function launchVaultBrowser(): Promise<VaultBrowser> {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'url-vault-test-'))

  // headless: false + --headless=new is required for extension loading.
  // Legacy headless silently ignores --load-extension.
  const context = await chromium.launchPersistentContext(userDataDir, {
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

  // Detect service worker (event-based, not polling).
  const sw =
    context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15000 }))

  const extensionId = sw.url().split('/')[2]
  if (!extensionId) {
    throw new Error('Could not determine extension ID from service worker URL: ' + sw.url())
  }

  // Give the service worker time to open IndexedDB and register listeners.
  await new Promise((r) => setTimeout(r, 1000))

  return { context, extensionId, userDataDir }
}

/**
 * Returns the extension's current service worker, waiting for a (re)start
 * when none is running (e.g. right after a kill).
 */
export async function getServiceWorker(browser: VaultBrowser) {
  const existing = browser.context
    .serviceWorkers()
    .find((w) => w.url().includes(browser.extensionId))
  if (existing) return existing
  return browser.context.waitForEvent('serviceworker', { timeout: 15000 })
}

/**
 * Stops the extension's service worker via CDP, simulating Chrome's idle
 * eviction. The next `chrome.runtime.connect` / `sendMessage` wakes it again.
 */
export async function killServiceWorker(browser: VaultBrowser, page: Page): Promise<void> {
  const client = await browser.context.newCDPSession(page)
  try {
    await client.send('ServiceWorker.enable')
    await client.send('ServiceWorker.stopAllWorkers')
  } finally {
    await client.detach()
  }
}

/**
 * Closes the browser context and removes the temp user-data directory.
 */
export async function teardownVaultBrowser({ context, userDataDir }: VaultBrowser): Promise<void> {
  await context.close()
  fs.rmSync(userDataDir, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// Page helpers
// ---------------------------------------------------------------------------

/**
 * Opens a new app page, wires console logging, and returns it.
 */
export async function openAppPage(browser: VaultBrowser): Promise<Page> {
  const page = await browser.context.newPage()
  page.on('console', (msg) => console.log(`[app][${msg.type()}] ${msg.text()}`))
  page.on('pageerror', (err) => console.error('[app][uncaught]', err.message))
  await page.goto(`chrome-extension://${browser.extensionId}/app/app.html`)
  return page
}

/**
 * Opens the extension options page, wires console logging, and returns it.
 */
export async function openOptionsPage(browser: VaultBrowser): Promise<Page> {
  const page = await browser.context.newPage()
  page.on('console', (msg) => console.log(`[options][${msg.type()}] ${msg.text()}`))
  page.on('pageerror', (err) => console.error('[options][uncaught]', err.message))
  await page.goto(`chrome-extension://${browser.extensionId}/options/options.html`)
  return page
}

/**
 * Resets the vault via a direct RPC call from the page context.
 * Use this to return to first-run state without relaunching the browser.
 */
export async function resetVault(page: Page): Promise<void> {
  await page.evaluate(() => {
    return new Promise<void>((resolve) => {
      const port = chrome.runtime.connect({ name: 'url-vault-app' })
      const correlationId = 'reset-' + Date.now()
      const timer = setTimeout(() => {
        port.disconnect()
        resolve()
      }, 3000)
      port.onMessage.addListener((msg: { correlationId?: string }) => {
        if (msg.correlationId === correlationId) {
          clearTimeout(timer)
          port.disconnect()
          resolve()
        }
      })
      port.postMessage({ type: 'SESSION_RESET', correlationId, payload: null })
    })
  })
  // Brief pause for the background to finish wiping IndexedDB.
  await new Promise((r) => setTimeout(r, 500))
}

// ---------------------------------------------------------------------------
// Vault state helpers
// ---------------------------------------------------------------------------

/**
 * Completes the first-run vault creation form.
 */
export async function createVault(page: Page, password = TEST_PASSWORD): Promise<void> {
  await page.waitForSelector('text=Set Up Your Vault', { timeout: 15000 })
  const inputs = page.locator('input[type="password"]')
  await inputs.nth(0).fill(password)
  await inputs.nth(1).fill(password)
  await page.getByRole('button', { name: 'Create Vault' }).click()
  await page.waitForSelector('role=heading[name="Vault"]', { timeout: 15000 })
}

/**
 * Unlocks an existing vault from the locked screen.
 */
export async function unlockVault(page: Page, password = TEST_PASSWORD): Promise<void> {
  await page.locator('input[type="password"]').fill(password)
  await page.getByRole('button', { name: 'Unlock Vault' }).click()
  await page.waitForSelector('role=heading[name="Vault"]', { timeout: 15000 })
}

/**
 * Locks the vault via the TopBar lock button.
 */
export async function lockVault(page: Page): Promise<void> {
  await page.getByTitle('Lock Vault').click()
  await page.waitForSelector('text=Vault Locked', { timeout: 10000 })
}

// ---------------------------------------------------------------------------
// Tree item helpers
// ---------------------------------------------------------------------------

/**
 * Hovers a tree item to reveal its action buttons.
 * `ariaLabel` must match exactly what the component renders, e.g.
 * `"Google, bookmark"` or `"Work, folder"`.
 */
export async function hoverTreeItem(page: Page, ariaLabel: string): Promise<void> {
  await page.locator(`[role="treeitem"][aria-label="${ariaLabel}"]`).hover()
}

/**
 * Expands a folder row if it is not already expanded.
 * Idempotent: safe to call on an already-expanded folder.
 */
export async function expandFolder(page: Page, name: string): Promise<void> {
  const locator = page.locator(`[role="treeitem"][aria-label="${name}, folder"]`)
  const ariaExpanded = await locator.getAttribute('aria-expanded')
  if (ariaExpanded !== 'true') {
    await locator.click()
    await page
      .locator(`[role="treeitem"][aria-label="${name}, folder"][aria-expanded="true"]`)
      .waitFor({ timeout: 3000 })
  }
}

// ---------------------------------------------------------------------------
// Bookmark CRUD helpers
// ---------------------------------------------------------------------------

export interface BookmarkData {
  url: string
  title: string
}

/**
 * Injects a bookmark directly via RPC, bypassing the UI button.
 *
 * The "+ Bookmark" button now performs an instant capture of the active browser
 * tab, which cannot be reliably controlled in the Playwright environment.
 * This helper achieves the same end-result (bookmark in the vault) without
 * requiring a real http:// tab to be active.
 *
 * Pass `folderLabel` (e.g. `"Work, folder"`) to place the bookmark inside a
 * specific folder; omit it to add at the root level.
 */
export async function addBookmark(
  page: Page,
  { url, title }: BookmarkData,
  folderLabel?: string,
): Promise<void> {
  // Strip the ", folder" aria-label suffix to get the plain folder name.
  const folderName = folderLabel ? folderLabel.replace(/, folder$/, '') : undefined

  await page.evaluate(
    async ({ url, title, folderName }: { url: string; title: string; folderName?: string }) => {
      function rpc(port: chrome.runtime.Port, type: string, payload: unknown): Promise<any> {
        return new Promise((resolve, reject) => {
          const correlationId = 'helper-' + Math.random().toString(36).slice(2, 9)
          const timer = setTimeout(() => reject(new Error('RPC timeout: ' + type)), 5000)
          port.onMessage.addListener(function handler(msg: any) {
            if (msg.correlationId === correlationId) {
              clearTimeout(timer)
              port.onMessage.removeListener(handler)
              if (msg.error) reject(new Error(msg.error))
              else resolve(msg.payload)
            }
          })
          port.postMessage({ type, correlationId, payload })
        })
      }

      const port = chrome.runtime.connect({ name: 'url-vault-app' })
      try {
        // Resolve parent folder ID from current vault state.
        const status = await rpc(port, 'SESSION_STATUS', null)
        const { rootFolderId, folders } = status.vaultState as {
          rootFolderId: string
          folders: Array<{ id: string; name: string; deletedAt: string | null }>
        }

        let parentId: string = rootFolderId
        if (folderName) {
          const folder = folders.find((f) => f.name === folderName && !f.deletedAt)
          if (folder) parentId = folder.id
        }

        await rpc(port, 'VAULT_MUTATION', {
          type: 'CREATE',
          target: 'bookmark',
          parentId,
          data: { url, title, tags: [], notes: '' },
        })
      } finally {
        port.disconnect()
      }
    },
    { url, title, folderName },
  )

  // Wait for the VAULT_STATE_SYNC push message to reach and update the UI.
  await page.waitForTimeout(500)
}

/**
 * Edits an existing bookmark's title via its row action button.
 */
export async function editBookmark(
  page: Page,
  currentTitle: string,
  updates: Partial<BookmarkData>,
): Promise<void> {
  await hoverTreeItem(page, `${currentTitle}, bookmark`)
  await page
    .locator(
      `[role="treeitem"][aria-label="${currentTitle}, bookmark"] [aria-label="Edit bookmark"]`,
    )
    .click()

  const modal = page.locator('div.fixed.inset-0')
  await modal.waitFor({ timeout: 5000 })
  if (updates.url !== undefined) {
    await modal.locator('input[type="url"]').fill(updates.url)
  }
  if (updates.title !== undefined) {
    await modal.locator('input[type="text"]').first().clear()
    await modal.locator('input[type="text"]').first().fill(updates.title)
  }
  await modal.getByRole('button', { name: 'Save' }).click()
  await modal.waitFor({ state: 'hidden', timeout: 5000 })
}

/**
 * Deletes a bookmark via its row action button, confirming the dialog.
 */
export async function deleteBookmark(page: Page, title: string): Promise<void> {
  await hoverTreeItem(page, `${title}, bookmark`)
  await page
    .locator(`[role="treeitem"][aria-label="${title}, bookmark"] [aria-label="Delete bookmark"]`)
    .click()

  const modal = page.locator('div.fixed.inset-0')
  await modal.waitFor({ timeout: 5000 })
  await modal.getByRole('button', { name: 'Delete' }).click()
  await modal.waitFor({ state: 'hidden', timeout: 5000 })
}

// ---------------------------------------------------------------------------
// Folder CRUD helpers
// ---------------------------------------------------------------------------

/**
 * Adds a top-level folder using the TopBar "Add Folder" button.
 */
export async function addFolder(page: Page, name: string): Promise<void> {
  await page.locator('header button[title="Add Folder"]').click()

  const modal = page.locator('div.fixed.inset-0')
  await modal.waitFor({ timeout: 5000 })
  await modal.locator('input[type="text"]').fill(name)
  await modal.getByRole('button', { name: 'Save' }).click()
  await modal.waitFor({ state: 'hidden', timeout: 5000 })
}

/**
 * Adds a subfolder inside an existing folder row.
 */
export async function addSubfolder(page: Page, parentLabel: string, name: string): Promise<void> {
  await hoverTreeItem(page, parentLabel)
  await page
    .locator(`[role="treeitem"][aria-label="${parentLabel}"] [aria-label="Add Subfolder"]`)
    .click()

  const modal = page.locator('div.fixed.inset-0')
  await modal.waitFor({ timeout: 5000 })
  await modal.locator('input[type="text"]').fill(name)
  await modal.getByRole('button', { name: 'Save' }).click()
  await modal.waitFor({ state: 'hidden', timeout: 5000 })
}

/**
 * Renames a folder via its row action button.
 */
export async function renameFolder(
  page: Page,
  currentName: string,
  newName: string,
): Promise<void> {
  await hoverTreeItem(page, `${currentName}, folder`)
  await page
    .locator(`[role="treeitem"][aria-label="${currentName}, folder"] [aria-label="Rename folder"]`)
    .click()

  const modal = page.locator('div.fixed.inset-0')
  await modal.waitFor({ timeout: 5000 })
  await modal.locator('input[type="text"]').clear()
  await modal.locator('input[type="text"]').fill(newName)
  await modal.getByRole('button', { name: 'Save' }).click()
  await modal.waitFor({ state: 'hidden', timeout: 5000 })
}

/**
 * Deletes a folder via its row action button, confirming the dialog.
 */
export async function deleteFolder(page: Page, name: string): Promise<void> {
  await hoverTreeItem(page, `${name}, folder`)
  await page
    .locator(`[role="treeitem"][aria-label="${name}, folder"] [aria-label="Delete folder"]`)
    .click()

  const modal = page.locator('div.fixed.inset-0')
  await modal.waitFor({ timeout: 5000 })
  await modal.getByRole('button', { name: 'Delete' }).click()
  await modal.waitFor({ state: 'hidden', timeout: 5000 })
}
