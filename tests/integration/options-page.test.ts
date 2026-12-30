/**
 * E2E tests for URL Vault Options page and first-run UI.
 *
 * Covers:
 *   - LockScreen first-run mode toggle (create vs. restore)
 *   - ChangePasswordSection validation and RPC round-trip
 *   - SyncSection provider picker UI
 *
 * Real cloud flows (Test Connection, Restore from Cloud, conflict dialog) are
 * excluded — they require OAuth and live cloud APIs.
 *
 * Run with:
 *   npm run test:integration
 *   npx playwright test tests/integration/options-page.test.ts
 */

import { test, expect, type Page } from '@playwright/test'
import {
  launchVaultBrowser,
  teardownVaultBrowser,
  openAppPage,
  openOptionsPage,
  resetVault,
  createVault,
  lockVault,
  addBookmark,
  TEST_PASSWORD,
  type VaultBrowser,
} from './helpers.js'

// ---------------------------------------------------------------------------
// Shared browser — one instance for the entire file.
// Each suite opens its own appPage (and optionsPage where needed) to avoid
// cross-suite state contamination, matching the pattern in vault-flows.test.ts.
// ---------------------------------------------------------------------------

let browser: VaultBrowser

test.beforeAll(async () => {
  browser = await launchVaultBrowser()
})

test.afterAll(async () => {
  await teardownVaultBrowser(browser)
})

// ===========================================================================
// Suite 1 — LockScreen first-run mode toggle
// ===========================================================================

test.describe.serial('LockScreen first-run mode toggle', () => {
  let appPage: Page

  test.beforeAll(async () => {
    appPage = await openAppPage(browser)
  })

  test.afterAll(async () => {
    await appPage.close()
  })

  // Each test needs a clean first-run state — reset before every test.
  test.beforeEach(async () => {
    await resetVault(appPage)
    await appPage.reload()
    await appPage.waitForSelector('text=Set Up Your Vault', { timeout: 15000 })
  })

  test('shows Create/Restore mode toggle on first run', async () => {
    await expect(appPage.getByRole('button', { name: 'Create new vault' })).toBeVisible()
    await expect(appPage.getByRole('button', { name: 'Restore from cloud' })).toBeVisible()
    await expect(appPage.getByRole('button', { name: 'Restore from file' })).toBeVisible()
  })

  test('default mode shows Set Up Your Vault heading and confirm field', async () => {
    await expect(appPage.getByRole('heading', { name: 'Set Up Your Vault' })).toBeVisible()
    // Two password inputs: password + confirm password
    await expect(appPage.locator('input[type="password"]')).toHaveCount(2)
    await expect(appPage.getByRole('button', { name: 'Create Vault' })).toBeVisible()
    // Restore Vault button belongs to the restore form — not rendered in create mode
    await expect(appPage.getByRole('button', { name: 'Restore Vault' })).not.toBeVisible()
  })

  test('Restore from cloud mode shows correct form', async () => {
    await appPage.getByRole('button', { name: 'Restore from cloud' }).click()

    await expect(appPage.getByRole('heading', { name: 'Restore from Cloud' })).toBeVisible()

    // Google Drive restore description visible
    await expect(
      appPage.getByText('Restoring from your private Google Drive App Data folder.'),
    ).toBeVisible()

    // Single password input (no confirm field in restore mode)
    await expect(appPage.locator('input[type="password"]')).toHaveCount(1)

    await expect(appPage.getByRole('button', { name: 'Restore Vault' })).toBeVisible()
    // Create Vault button belongs to the create form — not rendered in restore mode
    await expect(appPage.getByRole('button', { name: 'Create Vault' })).not.toBeVisible()
  })

  test('switching back to Create new vault restores original form', async () => {
    await appPage.getByRole('button', { name: 'Restore from cloud' }).click()
    await expect(appPage.getByRole('heading', { name: 'Restore from Cloud' })).toBeVisible()

    await appPage.getByRole('button', { name: 'Create new vault' }).click()

    await expect(appPage.getByRole('heading', { name: 'Set Up Your Vault' })).toBeVisible()
    // Confirm field is back
    await expect(appPage.locator('input[type="password"]')).toHaveCount(2)
    await expect(appPage.getByRole('button', { name: 'Create Vault' })).toBeVisible()
  })

  test('Restore from file mode shows file picker and password field', async () => {
    await appPage.getByRole('button', { name: 'Restore from file' }).click()

    await expect(appPage.getByRole('heading', { name: 'Restore from File' })).toBeVisible()
    await expect(appPage.getByText('Choose a vault backup file…')).toBeVisible()
    // Single password input (no confirm field)
    await expect(appPage.locator('input[type="password"]')).toHaveCount(1)
    // Submit stays disabled until both a file and a password are provided
    await expect(appPage.getByRole('button', { name: 'Restore Vault' })).toBeDisabled()
  })

  test('full round trip: export blob, reset, restore from file', async () => {
    // Seed a vault with two bookmarks.
    await createVault(appPage)
    await addBookmark(appPage, { url: 'https://alpha.example.com', title: 'Alpha' })
    await addBookmark(appPage, { url: 'https://beta.example.com', title: 'Beta' })

    // Export the encrypted blob via RPC — the same payload the options page's
    // "Download as file" button saves to disk.
    const blob = await appPage.evaluate(async () => {
      return new Promise<string>((resolve, reject) => {
        const port = chrome.runtime.connect({ name: 'url-vault-app' })
        const correlationId = 'export-' + Math.random().toString(36).slice(2, 9)
        const timer = setTimeout(() => reject(new Error('RPC timeout')), 5000)
        port.onMessage.addListener((msg: any) => {
          if (msg.correlationId !== correlationId) return
          clearTimeout(timer)
          port.disconnect()
          resolve(msg.payload.blob)
        })
        port.postMessage({ type: 'VAULT_EXPORT', correlationId, payload: null })
      })
    })
    expect(blob.length).toBeGreaterThan(0)

    // Wipe back to first-run.
    await resetVault(appPage)
    await appPage.reload()
    await appPage.waitForSelector('text=Set Up Your Vault', { timeout: 15000 })

    // Restore from the exported file.
    await appPage.getByRole('button', { name: 'Restore from file' }).click()
    await appPage.locator('input[type="file"]').setInputFiles({
      name: 'url-vault-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(blob, 'utf-8'),
    })
    await appPage.locator('input[type="password"]').fill(TEST_PASSWORD)
    await appPage.getByRole('button', { name: 'Restore Vault' }).click()

    await appPage.waitForSelector('role=heading[name="Vault"]', { timeout: 15000 })
    await expect(appPage.getByText('Alpha')).toBeVisible({ timeout: 10000 })
    await expect(appPage.getByText('Beta')).toBeVisible()
  })
})

// ===========================================================================
// Suite 2 — ChangePasswordSection
// ===========================================================================

test.describe.serial('ChangePasswordSection', () => {
  let appPage: Page
  let optionsPage: Page

  test.beforeAll(async () => {
    // Fresh app page + unlocked vault for this suite.
    appPage = await openAppPage(browser)
    await resetVault(appPage)
    await appPage.reload()
    await createVault(appPage, 'password123')

    // Open the options page and navigate to the Change Password tab.
    optionsPage = await openOptionsPage(browser)
    await optionsPage.getByRole('button', { name: 'Change Password' }).click()
    await expect(optionsPage.getByRole('heading', { name: 'Change Password' })).toBeVisible({
      timeout: 10000,
    })
  })

  test.afterAll(async () => {
    await optionsPage.close()
    await appPage.close()
  })

  test('shows locked warning when vault is locked', async () => {
    await lockVault(appPage)

    // Open a fresh options page to observe the locked state.
    const lockedPage = await openOptionsPage(browser)
    try {
      await lockedPage.getByRole('button', { name: 'Change Password' }).click()
      await expect(
        lockedPage.getByText('You must unlock the vault before you can change your password.'),
      ).toBeVisible({ timeout: 10000 })
      // The form must not be rendered when locked.
      await expect(lockedPage.locator('#old_password')).not.toBeAttached()
    } finally {
      await lockedPage.close()
    }

    // Restore unlocked state for subsequent tests.
    await appPage.locator('input[type="password"]').fill('password123')
    await appPage.getByRole('button', { name: 'Unlock Vault' }).click()
    await appPage.waitForSelector('role=heading[name="Vault"]', { timeout: 15000 })

    // Wait for the main options page to reflect the unlocked state (form visible again).
    await expect(optionsPage.getByRole('heading', { name: 'Change Password' })).toBeVisible({
      timeout: 10000,
    })
  })

  test('rejects mismatched new passwords (client-side)', async () => {
    await optionsPage.locator('#old_password').fill('password123')
    await optionsPage.locator('#new_password').fill('newpass123')
    await optionsPage.locator('#confirm_password').fill('DIFFERENT')
    await optionsPage.getByRole('button', { name: /Update Password|Changing/ }).click()

    await expect(optionsPage.getByText('New passwords do not match')).toBeVisible()
  })

  test('rejects too-short new password (client-side)', async () => {
    await optionsPage.locator('#old_password').fill('password123')
    await optionsPage.locator('#new_password').fill('short')
    await optionsPage.locator('#confirm_password').fill('short')
    await optionsPage.getByRole('button', { name: /Update Password|Changing/ }).click()

    await expect(optionsPage.getByText('Password must be at least 8 characters long')).toBeVisible()
  })

  test('rejects wrong old password (RPC error)', async () => {
    await optionsPage.locator('#old_password').fill('wrongpassword')
    await optionsPage.locator('#new_password').fill('newpassword123')
    await optionsPage.locator('#confirm_password').fill('newpassword123')
    await optionsPage.getByRole('button', { name: /Update Password|Changing/ }).click()

    await expect(optionsPage.getByText(/incorrect old password/i)).toBeVisible({ timeout: 10000 })
    // Nothing changed: the form keeps its input and shows no success banner.
    await expect(optionsPage.getByText(/Password changed/)).not.toBeVisible()
  })

  test('succeeds with correct credentials and shows green banner', async () => {
    await optionsPage.locator('#old_password').fill('password123')
    await optionsPage.locator('#new_password').fill('newpass456!')
    await optionsPage.locator('#confirm_password').fill('newpass456!')
    await optionsPage.getByRole('button', { name: /Update Password|Changing/ }).click()

    await expect(
      optionsPage.getByText('Password changed. Remote vault updated successfully.'),
    ).toBeVisible({ timeout: 15000 })

    // Verify the new password actually works: lock then re-unlock with it.
    await lockVault(appPage)
    await appPage.locator('input[type="password"]').fill('newpass456!')
    await appPage.getByRole('button', { name: 'Unlock Vault' }).click()
    await expect(appPage.getByRole('heading', { name: 'Vault' })).toBeVisible({ timeout: 15000 })
  })
})

// ===========================================================================
// Suite 3 — SyncSection provider UI
// ===========================================================================

test.describe.serial('SyncSection provider UI', () => {
  let appPage: Page
  let optionsPage: Page

  test.beforeAll(async () => {
    // Fresh app page + unlocked vault with no sync provider configured.
    appPage = await openAppPage(browser)
    await resetVault(appPage)
    await appPage.reload()
    await createVault(appPage, 'password123')

    // Open the options page and navigate to the Sync tab.
    optionsPage = await openOptionsPage(browser)
    await optionsPage.getByRole('button', { name: 'Sync' }).click()
    await expect(optionsPage.getByRole('heading', { name: 'Cloud Sync' })).toBeVisible({
      timeout: 10000,
    })
  })

  test.afterAll(async () => {
    await optionsPage.close()
    await appPage.close()
  })

  test('shows vault-locked notice and disabled sync button when locked', async () => {
    await lockVault(appPage)

    // Open a fresh options page to observe the locked state.
    const lockedPage = await openOptionsPage(browser)
    try {
      await lockedPage.getByRole('button', { name: 'Sync' }).click()
      await expect(
        lockedPage.getByText('Unlock the vault to sync. Test Connection works while locked.'),
      ).toBeVisible({ timeout: 10000 })
      // No provider is connected yet, so the sync button reads "Connect & Sync"
      // ("Sync Now" once connected); either way it is disabled while locked,
      // and Test Connection stays enabled.
      await expect(lockedPage.getByRole('button', { name: 'Connect & Sync' })).toBeDisabled()
      await expect(lockedPage.getByRole('button', { name: 'Test Connection' })).toBeEnabled()
    } finally {
      await lockedPage.close()
    }

    // Restore unlocked state for subsequent tests.
    await appPage.locator('input[type="password"]').fill('password123')
    await appPage.getByRole('button', { name: 'Unlock Vault' }).click()
    await appPage.waitForSelector('role=heading[name="Vault"]', { timeout: 15000 })

    // Wait for the main options page to reflect the unlocked state (notice gone).
    await expect(
      optionsPage.getByText('Unlock the vault to sync. Test Connection works while locked.'),
    ).not.toBeVisible({ timeout: 10000 })
  })

  test('sync button enabled when vault unlocked', async () => {
    // Vault is unlocked — Connect & Sync button is enabled.
    await expect(optionsPage.getByRole('button', { name: 'Connect & Sync' })).toBeEnabled()
  })
})

// ===========================================================================
// Suite 4 — ImportExportSection (Unified Data Hub)
// ===========================================================================

test.describe.serial('ImportExportSection', () => {
  let appPage: Page
  let optionsPage: Page

  test.beforeAll(async () => {
    appPage = await openAppPage(browser)
    await resetVault(appPage)
    await appPage.reload()
    await createVault(appPage, 'password123')

    optionsPage = await openOptionsPage(browser)
    await optionsPage.getByRole('button', { name: 'Import & Export' }).click()
    await expect(optionsPage.getByRole('heading', { name: 'Import & Export' })).toBeVisible({
      timeout: 10000,
    })
  })

  test.afterAll(async () => {
    await optionsPage.close()
    await appPage.close()
  })

  test('shows all three data sections: Import, Encrypted Backup, and Plaintext Export', async () => {
    await expect(optionsPage.getByRole('heading', { name: 'Import Bookmarks' })).toBeVisible()
    await expect(
      optionsPage.getByRole('heading', { name: 'Encrypted Backup & Restore' }),
    ).toBeVisible()
    await expect(
      optionsPage.getByRole('heading', { name: 'Plaintext Export (HTML / JSON)' }),
    ).toBeVisible()
  })

  test('imports HTML bookmarks pasted in the textarea', async () => {
    const htmlSample = `<ul>
      <li>
        <a href="https://imported-test.example.com">Imported Site Test</a>
      </li>
    </ul>`
    await optionsPage.locator('textarea[placeholder*="NETSCAPE"]').fill(htmlSample)
    await optionsPage.getByRole('button', { name: 'Import Bookmarks' }).click()

    await expect(
      optionsPage.getByText('Bookmarks successfully imported and merged into your vault!'),
    ).toBeVisible({ timeout: 10000 })

    // Verify item appeared in the main app page tree
    await expect(appPage.getByText('Imported Site Test')).toBeVisible({ timeout: 10000 })
  })

  test('can generate and display encrypted text blob', async () => {
    await optionsPage.getByRole('button', { name: 'View / Copy Text Blob' }).click()
    await expect(optionsPage.locator('textarea[readonly]')).toBeVisible()
    await expect(optionsPage.getByText('Copy to Clipboard')).toBeVisible()
  })

  test('restore needs the backup password, and a wrong one changes nothing', async () => {
    const blob = await optionsPage.locator('textarea[readonly]').first().inputValue()
    expect(blob.length).toBeGreaterThan(0)

    await optionsPage.locator('textarea[placeholder*="paste encrypted backup"]').fill(blob)
    const restoreButton = optionsPage.getByRole('button', { name: 'Restore Vault' })
    await expect(restoreButton).toBeDisabled()

    await optionsPage.locator('#restore_password').fill('not-the-password')
    optionsPage.once('dialog', (dialog) => void dialog.accept())
    await restoreButton.click()

    await expect(
      optionsPage.getByText('Wrong password for this backup. Nothing was changed.'),
    ).toBeVisible({ timeout: 20000 })
    // The vault is untouched and still unlocked.
    await expect(appPage.getByText('Imported Site Test')).toBeVisible()
  })
})
