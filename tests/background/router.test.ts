import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('@shared/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/constants')>()),
  KDF_ITERATIONS: 1000,
}))

vi.mock('@core/sync/google-drive', () => ({
  GoogleDriveProvider: vi.fn(),
}))

const { connectListeners } = vi.hoisted(() => {
  const connectListeners: ((port: any) => void)[] = []
  ;(globalThis as any).chrome = {
    runtime: {
      id: 'test-extension',
      lastError: undefined,
      onConnect: { addListener: (fn: any) => connectListeners.push(fn) },
      onMessage: { addListener: () => {} },
    },
  }
  return { connectListeners }
})

import { installSessionRouter } from '../../src/background/router'
import { VaultSession } from '../../src/background/session-host'
import { createMemorySessionCache } from '../../src/background/session-cache'
import { createMemoryPendingCaptureStore } from '../../src/background/pending-captures'
import { createManualAutoSyncScheduler } from '../../src/background/auto-sync'
import { GoogleDriveProvider } from '@core/sync/google-drive'
import { MessageType } from '@core/messaging/protocol'

function fakePort() {
  const messageListeners: ((msg: any) => void)[] = []
  return {
    name: 'url-vault-app',
    sender: { id: 'test-extension', origin: 'chrome-extension://test-extension' },
    onMessage: { addListener: (fn: any) => messageListeners.push(fn) },
    onDisconnect: { addListener: () => {} },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    send(msg: any) {
      messageListeners.forEach((fn) => fn(msg))
    },
  }
}

function settle() {
  return new Promise((r) => setTimeout(r, 20))
}

let session: VaultSession
let port: ReturnType<typeof fakePort>

beforeEach(() => {
  connectListeners.length = 0
  session = new VaultSession(createMemorySessionCache(), {
    autoSync: createManualAutoSyncScheduler(),
    pendingCaptures: createMemoryPendingCaptureStore(),
  })
  installSessionRouter(session)
  port = fakePort()
  connectListeners.forEach((fn) => fn(port))
})

afterEach(async () => {
  await session.reset()
})

describe('session router', () => {
  it('ignores KEEPALIVE without answering or touching the session', async () => {
    const ensure = vi.spyOn(session, 'ensureSession')
    const ping = vi.spyOn(session, 'activityPing')

    port.send({ type: MessageType.KEEPALIVE, payload: null })
    await settle()

    expect(port.postMessage).not.toHaveBeenCalled()
    expect(ensure).not.toHaveBeenCalled()
    expect(ping).not.toHaveBeenCalled()
  })

  it('pushes SESSION_LOCK to every port on lock, and acks the RPC with RPC_ACK', async () => {
    await session.unlock('pw-123456')
    await settle()
    port.postMessage.mockClear()

    port.send({ type: MessageType.SESSION_LOCK, correlationId: 'c1', payload: null })
    await settle()

    const sent = port.postMessage.mock.calls.map((c) => c[0])
    expect(sent).toContainEqual({ type: MessageType.SESSION_LOCK, payload: null })
    expect(sent).toContainEqual({
      type: MessageType.RPC_ACK,
      correlationId: 'c1',
      payload: { success: true },
    })
    const status = sent.find((m) => m.type === MessageType.SESSION_STATUS_RESPONSE)
    expect(status.payload.isLocked).toBe(true)
  })

  it('pushes SESSION_LOCK on an auto-logout lock too', async () => {
    await session.unlock('pw-123456')
    await session.setSetting('auto_logout_minutes', 1)
    port.postMessage.mockClear()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000)

    await session.checkAutoLogout()
    await settle()
    nowSpy.mockRestore()

    const sent = port.postMessage.mock.calls.map((c) => c[0])
    expect(sent).toContainEqual({ type: MessageType.SESSION_LOCK, payload: null })
  })

  it('handles SYNC_DISCONNECT', async () => {
    const signOut = vi.fn().mockResolvedValue(undefined)
    // A `function`, not an arrow: the code under test calls it with `new`.
    vi.mocked(GoogleDriveProvider).mockImplementation(function () {
      return { signOut } as any
    })
    await session.setSetting('sync_metadata', { provider: 'drive' })

    port.send({ type: MessageType.SYNC_DISCONNECT, correlationId: 'c2', payload: null })
    await settle()

    expect(signOut).toHaveBeenCalled()
    expect(await session.getSetting('sync_metadata')).toBeNull()
    expect(port.postMessage).toHaveBeenCalledWith({
      type: MessageType.SYNC_DISCONNECT_RESULT,
      correlationId: 'c2',
      payload: { success: true },
    })
  })

  it('answers VAULT_IMPORT_HTML with the skipped count', async () => {
    await session.unlock('pw-123456')
    port.send({
      type: MessageType.VAULT_IMPORT_HTML,
      correlationId: 'c3',
      payload: {
        tree: [
          { type: 'bookmark', title: 'ok', url: 'https://ok.example' },
          { type: 'bookmark', title: 'bad', url: 'data:text/html,x' },
        ],
      },
    })

    // The VAULT_STATE_SYNC broadcast comes first (inside the commit), then the reply.
    await vi.waitFor(() =>
      expect(port.postMessage).toHaveBeenCalledWith({
        type: MessageType.VAULT_IMPORT_HTML_RESULT,
        correlationId: 'c3',
        payload: { success: true, skipped: 1 },
      }),
    )
    const types = port.postMessage.mock.calls.map((c) => c[0].type)
    expect(types.indexOf(MessageType.VAULT_STATE_SYNC)).toBeLessThan(
      types.indexOf(MessageType.VAULT_IMPORT_HTML_RESULT),
    )
  })

  it('sends only error codes over the port, never raw exception text', async () => {
    port.send({
      type: MessageType.SESSION_UNLOCK_REQUEST,
      correlationId: 'c4',
      payload: { password: 'pw-123456' },
    })
    await vi.waitFor(() =>
      expect(port.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ correlationId: 'c4' }),
      ),
    )
    port.postMessage.mockClear()
    await session.lock()

    port.send({
      type: MessageType.SESSION_UNLOCK_REQUEST,
      correlationId: 'c5',
      payload: { password: 'wrong-password' },
    })
    await vi.waitFor(() =>
      expect(port.postMessage).toHaveBeenCalledWith({
        type: MessageType.SESSION_UNLOCK_RESULT,
        correlationId: 'c5',
        payload: null,
        error: 'PASSWORD_MISMATCH',
      }),
    )

    vi.spyOn(console, 'error').mockImplementation(() => {})
    port.send({ type: 'NOT_A_TYPE', correlationId: 'c6', payload: null })
    await vi.waitFor(() =>
      expect(port.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ correlationId: 'c6', error: 'UNKNOWN_ERROR' }),
      ),
    )
  })

  it('broadcasts every sync result to every port (also syncs not started by that port)', async () => {
    const other = fakePort()
    connectListeners.forEach((fn) => fn(other))
    session.onSyncCompleted?.({ success: false, error: 'KEY_ROTATED' })
    for (const p of [port, other]) {
      expect(p.postMessage).toHaveBeenCalledWith({
        type: MessageType.SYNC_RESULT,
        payload: { success: false, error: 'KEY_ROTATED' },
      })
    }
  })
})
