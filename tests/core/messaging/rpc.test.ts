import { describe, it, expect, vi, beforeEach } from 'vitest'
import { MessageType, MessageEnvelope } from '@core/messaging/protocol'
import { TypedPort } from '@core/messaging/ports'
import { rpcCall } from '@core/messaging/rpc'

// Mock chrome.runtime.Port
class MockPort {
  name: string
  onMessage: {
    addListener: (cb: (msg: any) => void) => void
    removeListener: (cb: (msg: any) => void) => void
  }
  onDisconnect: {
    addListener: (cb: () => void) => void
    removeListener: (cb: () => void) => void
  }
  postMessage: (msg: any) => void
  disconnect: () => void

  private messageListeners: Set<(msg: any) => void> = new Set()

  constructor(name: string) {
    this.name = name
    this.onMessage = {
      addListener: (cb: (msg: any) => void) => this.messageListeners.add(cb),
      removeListener: (cb: (msg: any) => void) => this.messageListeners.delete(cb),
    }
    this.onDisconnect = {
      addListener: vi.fn(),
      removeListener: vi.fn(),
    }
    this.postMessage = vi.fn((msg: any) => {
      // Simulate asynchronous response if needed by the test
    })
    this.disconnect = vi.fn()
  }

  // Helper for tests to simulate incoming message
  _simulateMessage(msg: any) {
    this.messageListeners.forEach((cb) => cb(msg))
  }
}

describe('rpcCall', () => {
  let mockPort: MockPort
  let typedPort: TypedPort

  beforeEach(() => {
    mockPort = new MockPort('test')
    typedPort = new TypedPort(mockPort as unknown as chrome.runtime.Port)
    // Global vi mock for chrome is not needed as we pass the mock to TypedPort
  })

  it('successfully completes a round-trip', async () => {
    const requestPayload = { password: 'pass' }
    const responsePayload = { success: true }

    // Set up response simulation when postMessage is called
    vi.mocked(mockPort.postMessage).mockImplementation((msg: any) => {
      const envelope = msg as MessageEnvelope
      // Simulate response with matching correlation ID
      setTimeout(() => {
        mockPort._simulateMessage({
          type: MessageType.SESSION_UNLOCK_RESULT,
          correlationId: envelope.correlationId,
          payload: responsePayload,
        })
      }, 0)
    })

    const result = await rpcCall(typedPort, MessageType.SESSION_UNLOCK_REQUEST, requestPayload)

    expect(result).toEqual(responsePayload)
    expect(mockPort.postMessage).toHaveBeenCalledTimes(1)
  })

  it('rejects on timeout', async () => {
    // No response simulated
    const promise = rpcCall(
      typedPort,
      MessageType.SESSION_UNLOCK_REQUEST,
      {},
      10, // Very short timeout
    )

    await expect(promise).rejects.toThrow(/timeout/)
  })

  it('rejects on error in response', async () => {
    vi.mocked(mockPort.postMessage).mockImplementation((msg: any) => {
      const envelope = msg as MessageEnvelope
      setTimeout(() => {
        mockPort._simulateMessage({
          type: MessageType.SESSION_UNLOCK_RESULT,
          correlationId: envelope.correlationId,
          payload: null,
          error: 'Something went wrong',
        })
      }, 0)
    })

    const promise = rpcCall(typedPort, MessageType.SESSION_UNLOCK_REQUEST, {})

    await expect(promise).rejects.toThrow(/Something went wrong/)
  })

  it('rejects pending calls at once when the port disconnects', async () => {
    const disconnectListeners: (() => void)[] = []
    mockPort.onDisconnect.addListener = (cb: () => void) => disconnectListeners.push(cb)
    const port = new TypedPort(mockPort as unknown as chrome.runtime.Port)

    const started = Date.now()
    const first = rpcCall(port, MessageType.SESSION_STATUS, null, 60_000)
    const second = rpcCall(port, MessageType.VAULT_EXPORT, null, 60_000)
    disconnectListeners.forEach((cb) => cb())

    await expect(first).rejects.toThrow(/RPC disconnected/)
    await expect(second).rejects.toThrow(/RPC disconnected/)
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it('rejects at once on an already disconnected port without posting', async () => {
    typedPort.disconnect()
    await expect(rpcCall(typedPort, MessageType.SESSION_STATUS, null, 60_000)).rejects.toThrow(
      /RPC disconnected/,
    )
    expect(mockPort.postMessage).not.toHaveBeenCalled()
  })

  it('rejects at once when postMessage fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(mockPort.postMessage).mockImplementation(() => {
      throw new Error('Attempting to use a disconnected port object')
    })
    await expect(rpcCall(typedPort, MessageType.SESSION_STATUS, null, 60_000)).rejects.toThrow(
      /RPC disconnected/,
    )
    expect(typedPort.isDisconnected).toBe(true)
  })

  it('a late response after a disconnect does not resolve the call', async () => {
    const disconnectListeners: (() => void)[] = []
    mockPort.onDisconnect.addListener = (cb: () => void) => disconnectListeners.push(cb)
    const port = new TypedPort(mockPort as unknown as chrome.runtime.Port)
    let correlationId = ''
    vi.mocked(mockPort.postMessage).mockImplementation((msg: any) => {
      correlationId = msg.correlationId
    })

    const call = rpcCall(port, MessageType.SESSION_STATUS, null, 60_000)
    disconnectListeners.forEach((cb) => cb())
    mockPort._simulateMessage({
      type: MessageType.SESSION_STATUS_RESPONSE,
      correlationId,
      payload: 1,
    })
    await expect(call).rejects.toThrow(/RPC disconnected/)
  })

  it('ignores messages with mismatched correlation ID', async () => {
    const responsePayload = { success: true }

    vi.mocked(mockPort.postMessage).mockImplementation((msg: any) => {
      // Send a message with WRONG correlation ID first
      mockPort._simulateMessage({
        type: MessageType.SESSION_UNLOCK_RESULT,
        correlationId: 'wrong-id',
        payload: { success: false },
      })

      // Then send the correct one
      const envelope = msg as MessageEnvelope
      setTimeout(() => {
        mockPort._simulateMessage({
          type: MessageType.SESSION_UNLOCK_RESULT,
          correlationId: envelope.correlationId,
          payload: responsePayload,
        })
      }, 0)
    })

    const result = await rpcCall(typedPort, MessageType.SESSION_UNLOCK_REQUEST, {})

    expect(result).toEqual(responsePayload)
  })
})
