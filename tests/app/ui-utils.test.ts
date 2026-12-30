import { describe, it, expect, vi, beforeEach } from 'vitest'
import { syncErrorMessage } from '../../src/app/utils/syncErrors'
import { rpcErrorCode, rpcErrorDetail, isRpcTimeout } from '../../src/app/utils/rpcErrors'
import { createThrottle } from '../../src/app/utils/activity'
import { resolveNewTab, DEFAULT_OPEN_SETTINGS } from '../../src/app/utils/openSettings'
import { clampNumberInput } from '../../src/options/utils/numberInput'
import { passwordPolicyError } from '../../src/app/utils/passwordPolicy'
import { MIN_PASSWORD_LENGTH } from '../../src/shared/constants'
import { openFolderTabs } from '../../src/app/utils/openTabs'
import { openResultToast } from '../../src/app/hooks/useOpenTabs'
import { getActiveTabInfo } from '../../src/app/utils/tab'
import {
  applySessionStatus,
  applySyncResult,
  unlockErrorFromException,
} from '../../src/app/hooks/useSession'
import { requestSyncPermissions } from '../../src/options/utils/syncPermissions'
import { useStore } from '../../src/app/store'

describe('syncErrorMessage', () => {
  it('never shows raw exception text', () => {
    expect(syncErrorMessage('TypeError: Failed to fetch at x.js:1')).toBe(
      'Sync failed. Try again in a moment.',
    )
    expect(syncErrorMessage(undefined)).toBe('Sync failed. Try again in a moment.')
  })

  it('points KEY_ROTATED to the key recovery dialog, not to Restore from cloud', () => {
    const text = syncErrorMessage('KEY_ROTATED')
    expect(text).toContain('Password Changed')
    expect(text).not.toContain('Restore from cloud')
  })
})

describe('rpcErrors', () => {
  it('extracts a code from an RPC error', () => {
    const err = new Error('RPC error: DUPLICATE_CAPTURE:Work')
    expect(rpcErrorCode(err)).toBe('DUPLICATE_CAPTURE')
    expect(rpcErrorDetail(err, 'DUPLICATE_CAPTURE')).toBe('Work')
  })

  it('returns null for free text and WebCrypto names', () => {
    expect(rpcErrorCode(new Error('RPC error: OperationError'))).toBeNull()
    expect(rpcErrorCode(new Error('something broke'))).toBeNull()
  })

  it('recognises timeouts', () => {
    expect(isRpcTimeout(new Error('RPC timeout: X (1) after 5000ms'))).toBe(true)
    expect(isRpcTimeout(new Error('RPC error: X'))).toBe(false)
  })
})

describe('unlockErrorFromException', () => {
  it('maps PASSWORD_MISMATCH, and only that code, to an invalid password', () => {
    expect(unlockErrorFromException(new Error('RPC error: PASSWORD_MISMATCH'))).toEqual({
      message: 'Invalid password',
      kind: 'password',
    })
    expect(unlockErrorFromException(new Error('RPC error: UNKNOWN_ERROR')).kind).toBe('other')
  })

  it('maps INVALID_FORMAT to corrupt', () => {
    expect(unlockErrorFromException(new Error('RPC error: INVALID_FORMAT')).kind).toBe('corrupt')
  })

  it('never shows raw text and never guesses a wrong password from it', () => {
    const error = unlockErrorFromException(new Error('RPC error: OperationError'))
    expect(error).toEqual({ message: 'Unlock failed. Try again.', kind: 'other' })
  })

  it('maps UNSUPPORTED_SCHEMA, timeouts and a lost port to other', () => {
    expect(unlockErrorFromException(new Error('RPC error: UNSUPPORTED_SCHEMA')).kind).toBe('other')
    expect(unlockErrorFromException(new Error('RPC timeout: X (1) after 5ms')).message).toMatch(
      /too long/,
    )
    expect(unlockErrorFromException(new Error('RPC disconnected: X (1)')).message).toMatch(
      /connection/,
    )
  })
})

describe('createThrottle', () => {
  it('lets one call through per interval', () => {
    let now = 0
    const allow = createThrottle(30_000, () => now)
    expect(allow()).toBe(true)
    now = 10_000
    expect(allow()).toBe(false)
    now = 30_000
    expect(allow()).toBe(true)
  })
})

describe('resolveNewTab', () => {
  it('follows open_in_new_tab for a plain click', () => {
    expect(resolveNewTab('plain', { ...DEFAULT_OPEN_SETTINGS, openInNewTab: false })).toBe(false)
    expect(resolveNewTab('plain', { ...DEFAULT_OPEN_SETTINGS, openInNewTab: true })).toBe(true)
  })

  it('middle click and explicit new tab always open a new tab', () => {
    const s = { ...DEFAULT_OPEN_SETTINGS, openInNewTab: false }
    expect(resolveNewTab('middle', s)).toBe(true)
    expect(resolveNewTab('newTab', s)).toBe(true)
  })

  it('ctrl+click honours ctrl_click_current_tab', () => {
    expect(resolveNewTab('ctrl', { ...DEFAULT_OPEN_SETTINGS, ctrlClickCurrentTab: true })).toBe(
      false,
    )
    expect(resolveNewTab('ctrl', { ...DEFAULT_OPEN_SETTINGS, ctrlClickCurrentTab: false })).toBe(
      true,
    )
  })
})

describe('clampNumberInput', () => {
  it('clamps into range and keeps the old value for non-numbers', () => {
    expect(clampNumberInput('45', { min: 0, max: 30 }, 2)).toBe(30)
    expect(clampNumberInput('-3', { min: 0, max: 30 }, 2)).toBe(0)
    expect(clampNumberInput('', { min: 0, max: 30 }, 2)).toBe(2)
    expect(clampNumberInput('5.6', { min: 0, integer: true }, 1)).toBe(6)
    expect(clampNumberInput('100', { min: 300, max: 800, integer: true }, 420)).toBe(300)
  })
})

describe('passwordPolicyError', () => {
  it('uses one minimum length for create and change', () => {
    expect(passwordPolicyError('x'.repeat(MIN_PASSWORD_LENGTH - 1))).toMatch(/at least/)
    expect(passwordPolicyError('x'.repeat(MIN_PASSWORD_LENGTH))).toBeNull()
  })
})

describe('openFolderTabs', () => {
  beforeEach(() => {
    global.chrome = {
      windows: {
        getCurrent: vi.fn(async () => ({ id: 1, type: 'normal', incognito: false })),
        getAll: vi.fn(async () => []),
        create: vi.fn(async () => ({ id: 2 })),
        update: vi.fn(),
      },
      tabs: { create: vi.fn(async () => ({})) },
      extension: { isAllowedIncognitoAccess: vi.fn(async () => true) },
    } as any
  })

  it('skips non-http(s) URLs and keeps going after a failed tab', async () => {
    vi.mocked(chrome.tabs.create)
      .mockRejectedValueOnce(new Error('nope'))
      .mockResolvedValue({} as any)
    const result = await openFolderTabs(
      ['https://a.example.com', 'javascript:alert(1)', 'https://b.example.com', 'file:///etc'],
      { incognito: false, delaySeconds: 0, background: true },
    )
    expect(result).toEqual({ opened: 1, skipped: 2, failed: 1, incognitoBlocked: false })
    expect(chrome.tabs.create).toHaveBeenCalledTimes(2)
  })

  it('reports incognito blocked without opening anything', async () => {
    vi.mocked(
      chrome.extension.isAllowedIncognitoAccess as unknown as () => Promise<boolean>,
    ).mockResolvedValue(false)
    const result = await openFolderTabs(['https://a.example.com'], {
      incognito: true,
      delaySeconds: 0,
      background: true,
    })
    expect(result.incognitoBlocked).toBe(true)
    expect(chrome.tabs.create).not.toHaveBeenCalled()
    expect(chrome.windows.create).not.toHaveBeenCalled()
  })
})

describe('openResultToast', () => {
  it('reports skipped and failed counts', () => {
    expect(openResultToast({ opened: 2, skipped: 1, failed: 1, incognitoBlocked: false })).toEqual({
      message: 'Opening 2 tabs… 1 skipped (not an http or https link), 1 could not be opened.',
      type: 'info',
    })
  })

  it('is an error when nothing opened', () => {
    expect(
      openResultToast({ opened: 0, skipped: 3, failed: 0, incognitoBlocked: false })?.type,
    ).toBe('error')
  })
})

describe('getActiveTabInfo', () => {
  beforeEach(() => {
    global.chrome = {
      windows: {
        getCurrent: vi.fn(async () => ({ id: 5, type: 'popup', incognito: false })),
        getLastFocused: vi.fn(async () => ({ id: 7, type: 'normal', incognito: false })),
      },
      tabs: {
        query: vi.fn(async () => [{ url: 'https://x.example.com', title: 'X' }]),
      },
    } as any
  })

  it('from its own popup window, reads the last focused normal window only', async () => {
    expect(await getActiveTabInfo()).toEqual({ url: 'https://x.example.com', title: 'X' })
    expect(chrome.windows.getLastFocused).toHaveBeenCalledWith({ windowTypes: ['normal'] })
    expect(chrome.tabs.query).toHaveBeenCalledWith({ active: true, windowId: 7 })
  })

  it('does not capture from a window with a different private state', async () => {
    vi.mocked(chrome.windows.getLastFocused).mockResolvedValue({
      id: 8,
      type: 'normal',
      incognito: true,
    } as any)
    expect(await getActiveTabInfo()).toBeNull()
    expect(chrome.tabs.query).not.toHaveBeenCalled()
  })

  it('in a sidebar (normal window), reads its own window', async () => {
    vi.mocked(chrome.windows.getCurrent).mockResolvedValue({ id: 1, type: 'normal' } as any)
    await getActiveTabInfo()
    expect(chrome.tabs.query).toHaveBeenCalledWith({ active: true, currentWindow: true })
    expect(chrome.windows.getLastFocused).not.toHaveBeenCalled()
  })
})

describe('applySessionStatus / applySyncResult', () => {
  beforeEach(() => {
    useStore.getState().reset()
  })

  it('a locked status wipes the unlocked UI state', () => {
    const s = useStore.getState()
    s.setStatus('unlocked')
    s.toggleFolderExpanded('f')
    s.setActiveFolderId('f')
    applySessionStatus({ isLocked: true, vaultExists: true, lastSyncAt: null } as any)
    const after = useStore.getState()
    expect(after.status).toBe('locked')
    expect(after.expandedFolderIds.size).toBe(0)
    expect(after.activeFolderId).toBeNull()
  })

  it('a failed sync sets syncError; a success clears it; both bump syncGeneration', () => {
    const g0 = useStore.getState().syncGeneration
    applySyncResult({ success: false, error: 'NETWORK_ERROR' } as any)
    expect(useStore.getState().syncError?.code).toBe('NETWORK_ERROR')
    applySyncResult({ success: true, lastSyncAt: '2026-01-01T00:00:00.000Z' } as any)
    expect(useStore.getState().syncError).toBeNull()
    expect(useStore.getState().syncGeneration).toBe(g0 + 2)
  })

  it('NO_PROVIDER is not a sync error', () => {
    applySyncResult({ success: false, error: 'NO_PROVIDER' } as any)
    expect(useStore.getState().syncError).toBeNull()
  })
})

describe('requestSyncPermissions', () => {
  it('calls request() directly (no contains() first) and returns its answer', async () => {
    const contains = vi.fn(async () => true)
    const request = vi.fn(async () => false)
    global.chrome = { permissions: { contains, request } } as any
    expect(await requestSyncPermissions()).toBe(false)
    expect(request).toHaveBeenCalledTimes(1)
    expect(contains).not.toHaveBeenCalled()
  })

  it('returns false when the request rejects', async () => {
    global.chrome = {
      permissions: { request: vi.fn(async () => Promise.reject(new Error('x'))) },
    } as any
    expect(await requestSyncPermissions()).toBe(false)
  })
})
