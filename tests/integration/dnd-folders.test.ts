/**
 * Drag & drop regression tests for folder moves.
 *
 * Covers the three DnD behaviors around folders:
 *  1. Dragging an *expanded* folder collapses it for the duration of the drag
 *     (previously its still-visible children became the drop target, so any
 *     downward drag resolved to "into its own descendant" and was rejected),
 *     and it is re-expanded after the drop.
 *  2. Dropping an item onto a folder row (the "combine" gesture) moves it
 *     inside that folder.
 *  3. Spring-loading: hovering a drag over a collapsed folder expands it
 *     mid-drag.
 *
 * Drags are simulated with raw mouse events; @hello-pangea/dnd starts a drag
 * after a small movement threshold, so each drag jiggles before moving.
 */

import { test, expect, type Page } from '@playwright/test'
import {
  launchVaultBrowser,
  teardownVaultBrowser,
  openAppPage,
  resetVault,
  createVault,
  addBookmark,
  addFolder,
  expandFolder,
  type VaultBrowser,
} from './helpers.js'

let browser: VaultBrowser
let page: Page

/** Row locator by full aria-label (e.g. `"Work, folder"`). */
function row(label: string) {
  return page.locator(`[role="treeitem"][aria-label="${label}"]`)
}

/** Presses the mouse on the row's center and passes the drag-start threshold. */
async function startDrag(fromLabel: string): Promise<void> {
  const fromBox = await row(fromLabel).boundingBox()
  expect(fromBox).not.toBeNull()
  await page.mouse.move(fromBox!.x + fromBox!.width / 2, fromBox!.y + fromBox!.height / 2)
  await page.mouse.down()
  await page.mouse.move(fromBox!.x + fromBox!.width / 2 + 6, fromBox!.y + fromBox!.height / 2 + 6, {
    steps: 4,
  })
  await page.waitForTimeout(250)
}

/** Moves the in-progress drag over the center of row `toLabel`. */
async function hoverDragOver(toLabel: string): Promise<void> {
  const toBox = await row(toLabel).boundingBox()
  expect(toBox).not.toBeNull()
  await page.mouse.move(toBox!.x + toBox!.width / 2, toBox!.y + toBox!.height / 2, { steps: 12 })
  await page.waitForTimeout(300)
}

/**
 * Moves an in-progress drag until `toLabel` (a folder row) lights up as the
 * combine target. The virtual list now correctly renders virtual displacement,
 * but scanning upward through the row is still a reliable and robust way
 * to locate the combine highlight activation zone.
 */
async function seekCombineTarget(toLabel: string): Promise<void> {
  const toBox = await row(toLabel).boundingBox()
  expect(toBox).not.toBeNull()
  const x = toBox!.x + toBox!.width / 2
  for (let y = toBox!.y + toBox!.height + 26; y >= toBox!.y - 8; y -= 3) {
    await page.mouse.move(x, y, { steps: 2 })
    await page.waitForTimeout(80)
    const isTarget = await row(toLabel).evaluate((el) => el.className.includes('ring-blue-500'))
    if (isTarget) return
  }
  throw new Error(`combine highlight never appeared on ${toLabel}`)
}

/** Returns `{ parentFolderId, folderId, rootFolderId }` for a bookmark/folder pair. */
async function getPlacement(title: string, folderName: string) {
  return page.evaluate(
    async ({ title, folderName }: { title: string; folderName: string }) => {
      return new Promise<{
        parentFolderId?: string
        parentName?: string
        folderId?: string
        rootFolderId: string
      }>((resolve, reject) => {
        const port = chrome.runtime.connect({ name: 'url-vault-app' })
        const correlationId = 'dnd-' + Math.random().toString(36).slice(2, 9)
        const timer = setTimeout(() => reject(new Error('RPC timeout')), 5000)
        port.onMessage.addListener((msg: any) => {
          if (msg.correlationId !== correlationId) return
          clearTimeout(timer)
          port.disconnect()
          const { rootFolderId, folders, bookmarks } = msg.payload.vaultState
          const parentFolderId = bookmarks.find(
            (b: any) => b.title === title && !b.deletedAt,
          )?.parentFolderId
          resolve({
            parentFolderId,
            parentName: folders.find((f: any) => f.id === parentFolderId)?.name,
            folderId: folders.find((f: any) => f.name === folderName && !f.deletedAt)?.id,
            rootFolderId,
          })
        })
        port.postMessage({ type: 'SESSION_STATUS', correlationId, payload: null })
      })
    },
    { title, folderName },
  )
}

test.describe.serial('Folder drag & drop', () => {
  test.beforeAll(async () => {
    browser = await launchVaultBrowser()
    page = await openAppPage(browser)
    await resetVault(page)
    await page.reload()
    await createVault(page)

    // Structure: Parent/{Child One, Child Two}, Target, Outside (at root).
    await addBookmark(page, { url: 'https://outside.example', title: 'Outside' })
    await addFolder(page, 'Target')
    await addFolder(page, 'Parent')
    await addBookmark(
      page,
      { url: 'https://child-two.example', title: 'Child Two' },
      'Parent, folder',
    )
    await addBookmark(
      page,
      { url: 'https://child-one.example', title: 'Child One' },
      'Parent, folder',
    )
  })

  test.afterAll(async () => {
    await page.close()
    await teardownVaultBrowser(browser)
  })

  test('dragging an expanded folder past its own children moves it instead of erroring', async () => {
    await expandFolder(page, 'Parent')
    await expect(page.getByText('Child One')).toBeVisible({ timeout: 5000 })

    // Drop the expanded folder onto a bookmark *below* its (visible) children.
    // Before the fix this resolved the target to one of Parent's own children
    // and failed with "Cannot move a folder into its own descendant".
    await startDrag('Parent, folder')
    // The folder collapses the moment the drag is captured — this doubles as
    // proof that the simulated mouse drag actually engaged the DnD library.
    await expect(row('Parent, folder')).toHaveAttribute('aria-expanded', 'false', {
      timeout: 2000,
    })
    await hoverDragOver('Outside, bookmark')
    await page.waitForTimeout(350)
    await page.mouse.up()
    await page.waitForTimeout(600)

    await expect(page.getByText('Cannot move a folder into its own descendant')).not.toBeVisible()

    // The folder survived the move with its children intact, and the drag-time
    // collapse was undone afterwards.
    await expect(row('Parent, folder')).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByText('Child One')).toBeVisible()
    await expect(page.getByText('Child Two')).toBeVisible()
  })

  test('dropping a bookmark onto a highlighted folder moves it inside', async () => {
    await startDrag('Outside, bookmark')
    await seekCombineTarget('Target, folder')
    await page.waitForTimeout(200)
    await page.mouse.up()
    await page.waitForTimeout(600)

    const placement = await getPlacement('Outside', 'Target')
    expect(placement.folderId).toBeTruthy()
    expect(placement.parentName).toBe('Target')
  })

  test('hovering a drag over a collapsed folder springs it open', async () => {
    // Collapse Parent (it was left expanded by the first test).
    const parent = row('Parent, folder')
    if ((await parent.getAttribute('aria-expanded')) === 'true') {
      await parent.click()
      await expect(parent).toHaveAttribute('aria-expanded', 'false')
    }

    await addBookmark(page, { url: 'https://hover-drop.example', title: 'Hover Drop' })

    // Hold the drag over the collapsed folder past the spring-load delay
    // (700 ms) — it must expand while the drag is still in progress.
    await startDrag('Hover Drop, bookmark')
    await seekCombineTarget('Parent, folder')

    await expect(parent).toHaveAttribute('aria-expanded', 'true', { timeout: 3000 })

    await page.mouse.up()
    await page.waitForTimeout(600)

    // No error surfaced; the drag ended cleanly with the folder open.
    await expect(page.getByText('Cannot move a folder into its own descendant')).not.toBeVisible()
    await expect(parent).toHaveAttribute('aria-expanded', 'true')
  })
})
