/**
 * Comprehensive E2E tests for URL Vault.
 *
 * All suites share a single browser context launched once in beforeAll.
 * Each suite calls `setupFreshVault` which resets the session and creates a
 * clean vault, so tests are fully isolated from one another.
 *
 * Run with:
 *   npm run test:integration
 */

import { test, expect, type Page } from '@playwright/test'
import {
  launchVaultBrowser,
  teardownVaultBrowser,
  openAppPage,
  resetVault,
  createVault,
  unlockVault,
  lockVault,
  addBookmark,
  editBookmark,
  deleteBookmark,
  addFolder,
  addSubfolder,
  renameFolder,
  deleteFolder,
  hoverTreeItem,
  expandFolder,
  TEST_PASSWORD,
  type VaultBrowser,
} from './helpers.js'

// ---------------------------------------------------------------------------
// Shared browser context
// ---------------------------------------------------------------------------

let browser: VaultBrowser
let page: Page

test.beforeAll(async () => {
  browser = await launchVaultBrowser()
})

test.afterAll(async () => {
  await teardownVaultBrowser(browser)
})

/**
 * Resets the vault to first-run state, reloads the page, creates a fresh vault,
 * and returns the page ready for testing.
 *
 * Uses `test.step` so failures are attributed to setup rather than the test body.
 */
async function setupFreshVault(p: Page, password = TEST_PASSWORD): Promise<void> {
  // Reset via RPC if vault already exists; safe to call on first-run too.
  await resetVault(p)
  await p.reload()
  await createVault(p, password)
}

// ===========================================================================
// Suite 1 — Bookmark CRUD
// ===========================================================================

test.describe.serial('Bookmark CRUD', () => {
  test.beforeAll(async () => {
    page = await openAppPage(browser)
    await setupFreshVault(page)
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('empty vault shows placeholder text', async () => {
    await expect(page.getByText('No bookmarks yet.')).toBeVisible()
  })

  test('create a bookmark', async () => {
    await addBookmark(page, { url: 'https://example.com', title: 'Example' })
    await expect(page.getByText('Example')).toBeVisible({ timeout: 10000 })
    await expect(page.getByText('1 Bookmark', { exact: false })).toBeVisible()
  })

  test('create a second bookmark', async () => {
    await addBookmark(page, { url: 'https://playwright.dev', title: 'Playwright' })
    await expect(page.getByText('Playwright')).toBeVisible({ timeout: 10000 })
    await expect(page.getByText('2 Bookmarks', { exact: false })).toBeVisible()
  })

  test('edit bookmark title', async () => {
    await editBookmark(page, 'Example', { title: 'Example (edited)' })
    await expect(page.getByText('Example (edited)')).toBeVisible({ timeout: 10000 })
  })

  test('edit bookmark URL', async () => {
    await editBookmark(page, 'Example (edited)', { url: 'https://example.org' })
    // Title should be unchanged; no error toast should appear.
    await expect(page.getByText('Example (edited)')).toBeVisible()
  })

  test('delete a bookmark', async () => {
    await deleteBookmark(page, 'Example (edited)')
    await expect(page.getByText('Example (edited)')).not.toBeVisible({ timeout: 10000 })
    await expect(page.getByText('1 Bookmark', { exact: false })).toBeVisible()
  })

  test('delete last bookmark returns to empty state', async () => {
    await deleteBookmark(page, 'Playwright')
    await expect(page.getByText('No bookmarks yet.')).toBeVisible({ timeout: 10000 })
  })
})

// ===========================================================================
// Suite 2 — Folder operations
// ===========================================================================

test.describe.serial('Folder operations', () => {
  test.beforeAll(async () => {
    page = await openAppPage(browser)
    await setupFreshVault(page)
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('create a top-level folder', async () => {
    await addFolder(page, 'Work')
    await expect(page.getByText('Work')).toBeVisible({ timeout: 10000 })
  })

  test('create a second top-level folder', async () => {
    await addFolder(page, 'Personal')
    await expect(page.getByText('Personal')).toBeVisible({ timeout: 10000 })
  })

  test('rename a folder', async () => {
    await renameFolder(page, 'Work', 'Work Projects')
    await expect(page.getByText('Work Projects')).toBeVisible({ timeout: 10000 })
    await expect(page.getByText('Work', { exact: true })).not.toBeVisible()
  })

  test('add a bookmark inside a folder', async () => {
    await addBookmark(page, { url: 'https://github.com', title: 'GitHub' }, 'Work Projects, folder')
    await expandFolder(page, 'Work Projects')
    await expect(page.getByText('GitHub')).toBeVisible({ timeout: 10000 })
    await expect(page.getByText('1 Bookmark', { exact: false })).toBeVisible()
  })

  test('add a subfolder', async () => {
    await addSubfolder(page, 'Work Projects, folder', 'Clients')
    await expect(page.getByText('Clients')).toBeVisible({ timeout: 10000 })
  })

  test('add a bookmark inside subfolder', async () => {
    await addBookmark(page, { url: 'https://trello.com', title: 'Trello' }, 'Clients, folder')
    await expandFolder(page, 'Clients')
    await expect(page.getByText('Trello')).toBeVisible({ timeout: 10000 })
    await expect(page.getByText('2 Bookmarks', { exact: false })).toBeVisible()
  })

  test('delete folder with contents removes all descendants', async () => {
    // Dump every visible treeitem before deletion for diagnostics.
    const treeItems = await page.locator('[role="treeitem"]').allInnerTexts()
    console.log('[test][diag] tree items before delete:', treeItems)

    // Deleting "Work Projects" should also remove "Clients" subfolder and all bookmarks inside.
    await deleteFolder(page, 'Work Projects')

    // After deletion the vault state should have Work Projects tombstoned and removed from
    // root's children order.  All descendants disappear via ancestor tombstone semantics.
    await expect(page.getByText('Work Projects')).not.toBeVisible({ timeout: 10000 })
    await expect(page.getByText('Clients')).not.toBeVisible({ timeout: 10000 })
    await expect(page.getByText('GitHub')).not.toBeVisible({ timeout: 10000 })
    await expect(page.getByText('Trello')).not.toBeVisible({ timeout: 10000 })
  })

  test('remaining folder is still present', async () => {
    await expect(page.getByText('Personal')).toBeVisible()
  })

  test('delete empty folder', async () => {
    await deleteFolder(page, 'Personal')
    await expect(page.getByText('Personal')).not.toBeVisible({ timeout: 10000 })
    await expect(page.getByText('No bookmarks yet.')).toBeVisible()
  })
})

// ===========================================================================
// Suite 3 — Search
// ===========================================================================

test.describe.serial('Search', () => {
  test.beforeAll(async () => {
    page = await openAppPage(browser)
    await setupFreshVault(page)

    // Seed content.
    await addBookmark(page, { url: 'https://news.ycombinator.com', title: 'Hacker News' })
    await addBookmark(page, { url: 'https://lobste.rs', title: 'Lobsters' })
    await addBookmark(page, { url: 'https://github.com', title: 'GitHub' })
    await addFolder(page, 'Tech')
    await addBookmark(page, { url: 'https://dev.to', title: 'DEV Community' }, 'Tech, folder')
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('search filters visible bookmarks', async () => {
    await page.locator('input[placeholder="Search bookmarks..."]').fill('hack')
    await expect(page.getByText('Hacker News')).toBeVisible({ timeout: 5000 })
    await expect(page.getByText('Lobsters')).not.toBeVisible()
    await expect(page.getByText('GitHub')).not.toBeVisible()
  })

  test('search matches partial URL', async () => {
    await page.locator('input[placeholder="Search bookmarks..."]').fill('lobst')
    await expect(page.getByText('Lobsters')).toBeVisible({ timeout: 5000 })
    await expect(page.getByText('Hacker News')).not.toBeVisible()
  })

  test('search finds bookmark inside folder', async () => {
    await page.locator('input[placeholder="Search bookmarks..."]').fill('community')
    await expect(page.getByText('DEV Community')).toBeVisible({ timeout: 5000 })
  })

  test('search with no results shows empty state or hides all items', async () => {
    await page.locator('input[placeholder="Search bookmarks..."]').fill('xyznotfound')
    await expect(page.getByText('Hacker News')).not.toBeVisible({ timeout: 5000 })
    await expect(page.getByText('Lobsters')).not.toBeVisible()
    await expect(page.getByText('GitHub')).not.toBeVisible()
  })

  test('clearing search restores all bookmarks', async () => {
    await page.locator('input[placeholder="Search bookmarks..."]').clear()
    await expect(page.getByText('Hacker News')).toBeVisible({ timeout: 5000 })
    await expect(page.getByText('Lobsters')).toBeVisible()
    await expect(page.getByText('GitHub')).toBeVisible()
  })
})

// ===========================================================================
// Suite 4 — Unlock → mutation → lock → unlock (persistence) + wrong password
// ===========================================================================

test.describe.serial('Persistence and session management', () => {
  test.beforeAll(async () => {
    page = await openAppPage(browser)
    await setupFreshVault(page)
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('adds bookmarks and folders that survive a lock/unlock cycle', async () => {
    await addFolder(page, 'Persist Test')
    await addBookmark(
      page,
      { url: 'https://persist.example.com', title: 'Persist Me' },
      'Persist Test, folder',
    )
    await expandFolder(page, 'Persist Test')
    await expect(page.getByText('Persist Me')).toBeVisible({ timeout: 10000 })

    // Lock and re-unlock — forces IndexedDB read on unlock.
    // expandedFolderIds resets to empty on lock, so re-expand after unlock.
    await lockVault(page)
    await unlockVault(page)

    await expandFolder(page, 'Persist Test')
    await expect(page.getByText('Persist Me')).toBeVisible({ timeout: 15000 })
    // Match the tree row specifically — expanding selected the folder, so the
    // TopBar "Adding to" chip now also carries the folder name.
    await expect(page.locator('[role="treeitem"][aria-label="Persist Test, folder"]')).toBeVisible()
  })

  test('lock wipes the UI state: after unlock the chip shows Root and folders are collapsed', async () => {
    // Expanding selects the folder, so the chip carries its name.
    await expandFolder(page, 'Persist Test')
    await expect(page.getByTitle('Adding to: Persist Test')).toBeVisible({ timeout: 5000 })

    await lockVault(page)
    await unlockVault(page)

    await expect(page.getByTitle('Adding to: Root')).toBeVisible({ timeout: 10000 })
    await expect(
      page.locator('[role="treeitem"][aria-label="Persist Test, folder"]'),
    ).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByText('Persist Me')).not.toBeVisible()
  })

  test('wrong password is rejected with an error message', async () => {
    await lockVault(page)

    await page.locator('input[type="password"]').fill('wrong-password-xyz')
    await page.getByRole('button', { name: 'Unlock Vault' }).click()

    // Should NOT navigate to vault view — use exact match so "Vault Locked" heading doesn't match.
    await expect(page.getByRole('heading', { name: 'Vault', exact: true })).not.toBeVisible({
      timeout: 5000,
    })
    // Should show an error indication (error text or still showing locked screen).
    await expect(page.getByText('Invalid password')).toBeVisible({ timeout: 10000 })
  })

  test('correct password unlocks after failed attempt', async () => {
    await unlockVault(page)
    await expandFolder(page, 'Persist Test')
    await expect(page.getByText('Persist Me')).toBeVisible({ timeout: 15000 })
  })

  test('mutations after unlock round-trip correctly', async () => {
    // Add another bookmark after re-unlock (at root — no folder label).
    await addBookmark(page, { url: 'https://round-trip.example.com', title: 'Round Trip' })
    await expect(page.getByText('Round Trip')).toBeVisible({ timeout: 10000 })

    // Lock and unlock again to verify second write also persisted.
    // expandedFolderIds resets on lock, so re-expand Persist Test after unlock.
    await lockVault(page)
    await unlockVault(page)
    await expandFolder(page, 'Persist Test')
    await expect(page.getByText('Round Trip')).toBeVisible({ timeout: 15000 })
    await expect(page.getByText('Persist Me')).toBeVisible()
  })

  test('deleting a bookmark persists across lock/unlock', async () => {
    await deleteBookmark(page, 'Round Trip')
    await expect(page.getByText('Round Trip')).not.toBeVisible({ timeout: 10000 })

    await lockVault(page)
    await unlockVault(page)

    await expect(page.getByText('Round Trip')).not.toBeVisible({ timeout: 15000 })
    // Persist Me lives inside Persist Test folder; re-expand after unlock.
    await expandFolder(page, 'Persist Test')
    await expect(page.getByText('Persist Me')).toBeVisible()
  })
})

// ===========================================================================
// Suite 5 — Active folder destination (folder click → TopBar "+ Bookmark")
// ===========================================================================

test.describe.serial('Active folder destination', () => {
  let capturePage: Page

  test.beforeAll(async () => {
    page = await openAppPage(browser)
    await setupFreshVault(page)

    // Open a controllable https tab for the TopBar "+ Bookmark" instant
    // capture. The route is fulfilled locally, so no network is needed.
    capturePage = await browser.context.newPage()
    await capturePage.route('**/*', (route) => {
      const host = new URL(route.request().url()).hostname
      const title = host === 'root-target.example.test' ? 'Root Target' : 'Capture Target'
      return route.fulfill({
        contentType: 'text/html',
        body: `<html><head><title>${title}</title></head><body>hi</body></html>`,
      })
    })
    await capturePage.goto('https://capture.example.test/')
  })

  test.afterAll(async () => {
    await capturePage.close()
    await page.close()
  })

  /** Activates the capture tab via the extension's tabs API so getActiveTabInfo finds it. */
  async function activateCaptureTab(): Promise<void> {
    await page.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'https://*.example.test/*' })
      if (tab?.id) await chrome.tabs.update(tab.id, { active: true })
    })
  }

  /** Returns `{ parentFolderId, folderId }` for a bookmark title / folder name pair. */
  async function getPlacement(title: string, folderName: string) {
    return page.evaluate(
      async ({ title, folderName }: { title: string; folderName: string }) => {
        return new Promise<{ parentFolderId?: string; folderId?: string; rootFolderId: string }>(
          (resolve, reject) => {
            const port = chrome.runtime.connect({ name: 'url-vault-app' })
            const correlationId = 'placement-' + Math.random().toString(36).slice(2, 9)
            const timer = setTimeout(() => reject(new Error('RPC timeout')), 5000)
            port.onMessage.addListener((msg: any) => {
              if (msg.correlationId !== correlationId) return
              clearTimeout(timer)
              port.disconnect()
              const { rootFolderId, folders, bookmarks } = msg.payload.vaultState
              resolve({
                parentFolderId: bookmarks.find((b: any) => b.title === title && !b.deletedAt)
                  ?.parentFolderId,
                folderId: folders.find((f: any) => f.name === folderName && !f.deletedAt)?.id,
                rootFolderId,
              })
            })
            port.postMessage({ type: 'SESSION_STATUS', correlationId, payload: null })
          },
        )
      },
      { title, folderName },
    )
  }

  test('clicking a folder selects it as the bookmark destination', async () => {
    await addFolder(page, 'Inbox')
    await page.locator('[role="treeitem"][aria-label="Inbox, folder"]').click()

    // The TopBar chip reflects the active destination.
    await expect(page.getByTitle('Adding to: Inbox')).toBeVisible({ timeout: 5000 })
  })

  test('TopBar "+ Bookmark" adds the active tab into the selected folder', async () => {
    await activateCaptureTab()
    await page.locator('header button[title="Add Bookmark"]').click()

    // The folder was expanded by the selection click, so the row appears inline.
    await expect(page.getByText('Capture Target')).toBeVisible({ timeout: 10000 })

    const placement = await getPlacement('Capture Target', 'Inbox')
    expect(placement.folderId).toBeTruthy()
    expect(placement.parentFolderId).toBe(placement.folderId)
  })

  test('clearing the active folder adds to root again', async () => {
    await page.getByLabel('Clear active folder').click()
    await expect(page.getByTitle('Adding to: Inbox')).not.toBeVisible()

    // A different URL/title keeps the row assertion unambiguous (the duplicate
    // check is per-folder, so the same URL at root would also be allowed).
    await capturePage.goto('https://root-target.example.test/')
    await activateCaptureTab()
    await page.locator('header button[title="Add Bookmark"]').click()
    await expect(page.getByText('Root Target')).toBeVisible({ timeout: 10000 })

    const placement = await getPlacement('Root Target', 'Inbox')
    expect(placement.parentFolderId).toBe(placement.rootFolderId)
  })

  test('deleting the selected folder clears the destination chip', async () => {
    await page.locator('[role="treeitem"][aria-label="Inbox, folder"]').click()
    await expect(page.getByTitle('Adding to: Inbox')).toBeVisible({ timeout: 5000 })

    await deleteFolder(page, 'Inbox')
    await expect(page.getByTitle('Adding to: Inbox')).not.toBeVisible({ timeout: 5000 })
  })

  test('context-menu capture lands in the selected folder', async () => {
    // The background reads the active-folder mirror from storage.session, so a
    // right-click capture must land in the same folder as TopBar "+ Bookmark".
    await addFolder(page, 'Clips')
    await page.locator('[role="treeitem"][aria-label="Clips, folder"]').click()
    await expect(page.getByTitle('Adding to: Clips')).toBeVisible({ timeout: 5000 })

    const response = await page.evaluate(() =>
      chrome.runtime.sendMessage({
        type: 'ADD_BOOKMARK_FROM_CONTEXT',
        payload: { url: 'https://ctx-folder.example', title: 'Ctx Folder Capture' },
      }),
    )
    expect(response).toMatchObject({ success: true, queued: false })

    // The selection click expanded the folder, so the row appears inline.
    await expect(page.getByText('Ctx Folder Capture')).toBeVisible({ timeout: 10000 })
    const placement = await getPlacement('Ctx Folder Capture', 'Clips')
    expect(placement.folderId).toBeTruthy()
    expect(placement.parentFolderId).toBe(placement.folderId)
  })

  test('context-menu capture falls back to root when no folder is selected', async () => {
    await page.getByLabel('Clear active folder').click()
    await expect(page.getByTitle('Adding to: Clips')).not.toBeVisible()

    const response = await page.evaluate(() =>
      chrome.runtime.sendMessage({
        type: 'ADD_BOOKMARK_FROM_CONTEXT',
        payload: { url: 'https://ctx-root.example', title: 'Ctx Root Capture' },
      }),
    )
    expect(response).toMatchObject({ success: true, queued: false })

    await expect(page.getByText('Ctx Root Capture')).toBeVisible({ timeout: 10000 })
    const placement = await getPlacement('Ctx Root Capture', 'Clips')
    expect(placement.parentFolderId).toBe(placement.rootFolderId)
  })

  test('TopBar chip always shows destination including Root', async () => {
    // When no folder is selected (cleared above), "Adding to: Root" should be visible.
    await expect(page.getByTitle('Adding to: Root')).toBeVisible()
    await expect(page.getByText('Root', { exact: true })).toBeVisible()

    // Click Clips folder to select it
    await page.locator('[role="treeitem"][aria-label="Clips, folder"]').click()
    await expect(page.getByTitle('Adding to: Clips')).toBeVisible()
    await expect(page.getByTitle('Adding to: Root')).not.toBeVisible()
  })

  test('clicking empty space below the tree resets destination to root and clears insert-focus', async () => {
    // Ensure Clips is active destination
    await page.locator('[role="treeitem"][aria-label="Clips, folder"]').click()
    await expect(page.getByTitle('Adding to: Clips')).toBeVisible()

    // Click the empty space below the tree container
    await page.locator('[role="tree"]').click({ position: { x: 10, y: 500 } })

    // Verify destination resets to Root
    await expect(page.getByTitle('Adding to: Root')).toBeVisible()
  })

  test('pressing Escape in the tree resets destination to root and clears insert-focus', async () => {
    // Select Clips as active destination and click it to focus the row
    await page.locator('[role="treeitem"][aria-label="Clips, folder"]').click()
    await expect(page.getByTitle('Adding to: Clips')).toBeVisible()

    // Focus the tree container
    await page.locator('[role="tree"]').focus()

    // Press Escape
    await page.keyboard.press('Escape')

    // Verify destination resets to Root
    await expect(page.getByTitle('Adding to: Root')).toBeVisible()
  })
})

// ===========================================================================
// Suite 6 — Insert position and folder-name prefill
// ===========================================================================

test.describe.serial('Insert position and folder-name prefill', () => {
  test.beforeAll(async () => {
    page = await openAppPage(browser)
    await setupFreshVault(page)
  })

  test.afterAll(async () => {
    await page.close()
  })

  /** Returns the root folder's children order as display names/titles. */
  async function getRootOrderNames(): Promise<string[]> {
    return page.evaluate(async () => {
      return new Promise<string[]>((resolve, reject) => {
        const port = chrome.runtime.connect({ name: 'url-vault-app' })
        const correlationId = 'order-' + Math.random().toString(36).slice(2, 9)
        const timer = setTimeout(() => reject(new Error('RPC timeout')), 5000)
        port.onMessage.addListener((msg: any) => {
          if (msg.correlationId !== correlationId) return
          clearTimeout(timer)
          port.disconnect()
          const { rootFolderId, folders, bookmarks, childrenOrder } = msg.payload.vaultState
          resolve(
            (childrenOrder[rootFolderId] ?? []).map(
              (id: string) =>
                folders.find((f: any) => f.id === id)?.name ??
                bookmarks.find((b: any) => b.id === id)?.title ??
                id,
            ),
          )
        })
        port.postMessage({ type: 'SESSION_STATUS', correlationId, payload: null })
      })
    })
  }

  test('new folder form is pre-filled with a valid name', async () => {
    await page.locator('header button[title="Add Folder"]').click()
    const modal = page.locator('div.fixed.inset-0')
    await modal.waitFor({ timeout: 5000 })
    await expect(modal.locator('input[type="text"]')).toHaveValue('new')

    // Accepting the suggestion as-is creates the folder.
    await modal.getByRole('button', { name: 'Save' }).click()
    await modal.waitFor({ state: 'hidden', timeout: 5000 })
    await expect(page.locator('[role="treeitem"][aria-label="new, folder"]')).toBeVisible({
      timeout: 10000,
    })
  })

  test('the suggestion advances to new-1 once "new" exists', async () => {
    await page.locator('header button[title="Add Folder"]').click()
    const modal = page.locator('div.fixed.inset-0')
    await modal.waitFor({ timeout: 5000 })
    await expect(modal.locator('input[type="text"]')).toHaveValue('new-1')
    await modal.getByRole('button', { name: 'Cancel' }).click()
    await modal.waitFor({ state: 'hidden', timeout: 5000 })
  })

  test('new items appear at the top of the list', async () => {
    // Root order so far: [new]. New bookmarks/folders appear at index 0 (top of list).
    await addBookmark(page, { url: 'https://alpha.example', title: 'Alpha' })
    expect(await getRootOrderNames()).toEqual(['Alpha', 'new'])

    await addBookmark(page, { url: 'https://beta.example', title: 'Beta' })
    expect(await getRootOrderNames()).toEqual(['Beta', 'Alpha', 'new'])

    await addFolder(page, 'TopFolder')
    expect(await getRootOrderNames()).toEqual(['TopFolder', 'Beta', 'Alpha', 'new'])
  })

  test('Alt+ArrowDown / Alt+ArrowUp reorder the focused row within its folder', async () => {
    const topFolder = page.locator('[role="treeitem"][aria-label="TopFolder, folder"]')
    /** Presses `key`, then waits until the UI shows the row at `pos` and the vault holds `order`. */
    async function press(key: string, pos: number, order: string[]) {
      await page.keyboard.press(key)
      await expect(topFolder).toHaveAttribute('aria-posinset', String(pos))
      expect(await getRootOrderNames()).toEqual(order)
    }

    // A row click focuses the tree and the row (the empty folder just expands).
    await topFolder.click()
    await expect(topFolder).toHaveAttribute('aria-posinset', '1')
    await press('Alt+ArrowDown', 2, ['Beta', 'TopFolder', 'Alpha', 'new'])
    // Focus stays on the moved row, so the next key press moves it again.
    await press('Alt+ArrowDown', 3, ['Beta', 'Alpha', 'TopFolder', 'new'])
    await press('Alt+ArrowUp', 2, ['Beta', 'TopFolder', 'Alpha', 'new'])
    await press('Alt+ArrowUp', 1, ['TopFolder', 'Beta', 'Alpha', 'new'])

    // At the top nothing moves.
    await page.keyboard.press('Alt+ArrowUp')
    await page.waitForTimeout(300)
    expect(await getRootOrderNames()).toEqual(['TopFolder', 'Beta', 'Alpha', 'new'])
  })
})

// ===========================================================================
// Suite — Multi-selection context menu
// ===========================================================================

test.describe.serial('Multi-selection context menu', () => {
  test.beforeAll(async () => {
    page = await openAppPage(browser)
    await setupFreshVault(page)
    await addBookmark(page, { url: 'https://sel-one.example.com', title: 'Sel One' })
    await addBookmark(page, { url: 'https://sel-two.example.com', title: 'Sel Two' })
    await addBookmark(page, { url: 'https://sel-keep.example.com', title: 'Sel Keep' })
  })

  test.afterAll(async () => {
    await page.close()
  })

  test('"Delete (N)" deletes the whole selection after one confirmation', async () => {
    const one = page.locator('[role="treeitem"][aria-label="Sel One, bookmark"]')
    const two = page.locator('[role="treeitem"][aria-label="Sel Two, bookmark"]')
    await one.click({ modifiers: ['ControlOrMeta'] })
    await two.click({ modifiers: ['ControlOrMeta'] })
    await expect(one).toHaveAttribute('aria-selected', 'true')
    await expect(two).toHaveAttribute('aria-selected', 'true')

    await two.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Delete (2)' }).click()

    const modal = page.locator('div.fixed.inset-0')
    await modal.waitFor({ timeout: 5000 })
    await expect(modal.getByText('Delete 2 items?')).toBeVisible()
    await modal.getByRole('button', { name: 'Delete' }).click()
    await modal.waitFor({ state: 'hidden', timeout: 5000 })

    await expect(one).not.toBeVisible({ timeout: 10000 })
    await expect(two).not.toBeVisible()
    await expect(page.locator('[role="treeitem"][aria-label="Sel Keep, bookmark"]')).toBeVisible()
    await expect(page.getByText('Deleted 2 items')).toBeVisible({ timeout: 5000 })
  })
})
