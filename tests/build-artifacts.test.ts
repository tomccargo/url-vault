/**
 * Checks the build output in dist/. Not part of `npm test`: run it with
 * `npm run test:build`, which builds both targets first (scripts/test-build.js),
 * so the assertions never run against a missing or stale dist/.
 *
 * The test never reads .env.local and never prints file contents: the build
 * holds real OAuth client IDs, and failure messages name files only.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync, readdirSync } from 'fs'
import { resolve, join, relative } from 'path'

const DIST = resolve(__dirname, '../dist')
const TARGETS = ['chrome', 'firefox'] as const

function listFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFiles(full))
    else if (entry.isFile()) out.push(full)
  }
  return out
}

function readManifest(target: (typeof TARGETS)[number]): Record<string, any> {
  const path = join(DIST, target, 'manifest.json')
  expect(existsSync(path), `dist/${target}/manifest.json must exist (run npm run test:build)`).toBe(
    true,
  )
  return JSON.parse(readFileSync(path, 'utf-8'))
}

describe('Firefox build', () => {
  it('has a valid permission structure', () => {
    const manifest = readManifest('firefox')

    // permissions holds API permissions only; origins go to host_permissions
    expect(manifest.permissions).toContain('identity')
    expect(manifest.permissions).toContain('storage')
    expect(manifest.permissions).not.toContain('sidePanel')
    expect(manifest.permissions.some((p: string) => p.startsWith('http'))).toBe(false)
    expect(manifest.optional_permissions).toBeUndefined()

    expect(manifest.host_permissions).toContain('https://www.googleapis.com/*')
    expect(manifest.host_permissions.some((p: string) => p.includes('microsoft'))).toBe(false)

    expect(manifest.oauth2).toBeUndefined()
    expect(manifest.key).toBeUndefined()
    expect(manifest.side_panel).toBeUndefined()
    expect(manifest.background).toEqual({ scripts: ['service-worker.js'] })
  })

  it('declares gecko settings and data collection permissions', () => {
    const gecko = readManifest('firefox').browser_specific_settings?.gecko
    expect(gecko?.id).toBe('url-vault@tomccargo.github.io')
    expect(gecko?.data_collection_permissions).toEqual({
      required: ['none'],
      optional: ['bookmarksInfo'],
    })
  })

  it('opens options through options_ui (options_page needs Firefox 126)', () => {
    const manifest = readManifest('firefox')
    expect(manifest.options_page).toBeUndefined()
    expect(manifest.options_ui).toEqual({ page: 'options/options.html', open_in_tab: true })
  })

  it('contains no chrome.sidePanel call (Firefox uses sidebarAction)', () => {
    const worker = readFileSync(resolve(DIST, 'firefox', 'service-worker.js'), 'utf8')
    expect(/\.sidePanel\b/.test(worker), 'dist/firefox/service-worker.js uses sidePanel').toBe(
      false,
    )
  })
})

describe('Chrome build', () => {
  it('has side panel and optional identity', () => {
    const manifest = readManifest('chrome')
    expect(manifest.permissions).toContain('sidePanel')
    expect(manifest.optional_permissions).toContain('identity')
    expect(manifest.browser_specific_settings).toBeUndefined()
  })

  it('has either no oauth2 block or a real-looking client ID', () => {
    const manifest = readManifest('chrome')
    if (manifest.oauth2 === undefined) return
    const clientId: unknown = manifest.oauth2.client_id
    expect(
      typeof clientId === 'string' && clientId.endsWith('.apps.googleusercontent.com'),
      'oauth2.client_id must be a Google client ID',
    ).toBe(true)
    expect(String(clientId).includes('YOUR_'), 'oauth2.client_id must not be the placeholder').toBe(
      false,
    )
  })

  it('has either no key or a base64 public key', () => {
    const key: unknown = readManifest('chrome').key
    if (key === undefined) return
    expect(
      typeof key === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(key),
      'manifest key must be one base64 line',
    ).toBe(true)
  })
})

describe.each(TARGETS)('%s build output', (target) => {
  const dir = join(DIST, target)

  it('contains no Google OAuth client secret', () => {
    expect(existsSync(dir), `dist/${target} must exist (run npm run test:build)`).toBe(true)
    const offending = listFiles(dir)
      .filter((file) => readFileSync(file).includes('GOCSPX-'))
      .map((file) => relative(DIST, file))
    expect(offending, 'files containing a client secret (GOCSPX-)').toEqual([])
  })

  it('leaves no unreplaced env references', () => {
    const offending = listFiles(dir)
      .filter((file) => file.endsWith('.js'))
      .filter((file) => readFileSync(file, 'utf-8').includes('import.meta.env.VITE_'))
      .map((file) => relative(DIST, file))
    expect(offending, 'files with unreplaced import.meta.env.VITE_ references').toEqual([])
  })

  it('ships no source maps', () => {
    const maps = listFiles(dir)
      .filter((file) => file.endsWith('.map'))
      .map((file) => relative(DIST, file))
    expect(maps).toEqual([])
  })
})
