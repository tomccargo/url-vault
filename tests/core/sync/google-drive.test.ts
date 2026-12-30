import { describe, it, expect, vi, beforeEach } from 'vitest'
import { GoogleDriveProvider, SIMPLE_UPLOAD_MAX_BYTES } from '../../../src/core/sync/google-drive'
import { Platform } from '../../../src/platform/platform'

describe('GoogleDriveProvider', () => {
  let provider: GoogleDriveProvider
  let fetchMock: any

  beforeEach(() => {
    vi.clearAllMocks()
    provider = new GoogleDriveProvider()

    fetchMock = vi.fn()
    global.fetch = fetchMock

    vi.spyOn(Platform.googleAuth, 'isSupported').mockReturnValue(true)
    vi.spyOn(Platform.googleAuth, 'authenticate').mockResolvedValue('test-google-token')
    vi.spyOn(Platform.googleAuth, 'clearCachedToken').mockResolvedValue()
    vi.spyOn(Platform.googleAuth, 'signOut').mockResolvedValue()
  })

  describe('authenticate', () => {
    it('throws an error if Google Auth is not supported/configured', async () => {
      vi.spyOn(Platform.googleAuth, 'isSupported').mockReturnValue(false)
      await expect(provider.authenticate()).rejects.toThrow(/^SYNC_NOT_CONFIGURED$/)
    })

    it('returns access token on successful authentication', async () => {
      const token = await provider.authenticate()
      expect(token).toBe('test-google-token')
      expect(Platform.googleAuth.authenticate).toHaveBeenCalledTimes(1)
    })
  })

  describe('probeRemoteFile', () => {
    it('returns fileId and version token when remote file exists', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          files: [{ id: 'file-123', version: 42 }],
        }),
      })

      const result = await provider.probeRemoteFile()
      expect(result).toEqual({ fileId: 'file-123', token: '42' })
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/files?q='),
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: 'Bearer test-google-token',
          }),
        }),
      )
    })

    it('returns null when no matching file is found', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ files: [] }),
      })

      const result = await provider.probeRemoteFile()
      expect(result).toBeNull()
    })

    it('throws error when search request fails', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
      })

      await expect(provider.probeRemoteFile()).rejects.toThrow('REMOTE_HTTP_ERROR')
    })

    it('searches with a deterministic order and prefers the oldest non-empty file', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          files: [
            { id: 'newer-full', version: 9, size: '900', createdTime: '2026-03-01T00:00:00Z' },
            { id: 'oldest-empty', version: 1, size: '0', createdTime: '2026-01-01T00:00:00Z' },
            { id: 'older-full', version: 4, size: '500', createdTime: '2026-02-01T00:00:00Z' },
          ],
        }),
      })

      const result = await provider.probeRemoteFile()
      expect(result).toEqual({ fileId: 'older-full', token: '4' })
      const url = fetchMock.mock.calls[0][0] as string
      expect(url).toContain('orderBy=createdTime')
      expect(decodeURIComponent(url)).toContain('trashed = false')
    })

    it('falls back to the oldest file when all are empty', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          files: [
            { id: 'b', version: 2, size: '0', createdTime: '2026-01-01T00:00:00Z' },
            { id: 'a', version: 1, size: '0', createdTime: '2026-01-01T00:00:00Z' },
          ],
        }),
      })
      expect(await provider.probeRemoteFile()).toEqual({ fileId: 'a', token: '1' })
    })

    it('uses the stored file id when that file still exists (no search)', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ id: 'stored-id', version: 12, trashed: false }),
      })

      const result = await provider.probeRemoteFile({ preferredFileId: 'stored-id' })
      expect(result).toEqual({ fileId: 'stored-id', token: '12' })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock.mock.calls[0][0]).toContain('/files/stored-id?fields=id,version,trashed')
    })

    it.each([
      ['gone (404)', { ok: false, status: 404, json: async () => ({}) }],
      [
        'trashed',
        { ok: true, status: 200, json: async () => ({ id: 'stored-id', trashed: true }) },
      ],
    ])('searches when the stored file is %s', async (_label, first) => {
      fetchMock.mockResolvedValueOnce(first)
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ files: [{ id: 'found', version: 3, size: '10' }] }),
      })

      const result = await provider.probeRemoteFile({ preferredFileId: 'stored-id' })
      expect(result).toEqual({ fileId: 'found', token: '3' })
      expect(fetchMock.mock.calls[1][0]).toContain('/files?q=')
    })

    it('a search response that is not JSON is REMOTE_HTTP_ERROR', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON')
        },
      })
      await expect(provider.probeRemoteFile()).rejects.toThrow('REMOTE_HTTP_ERROR')
    })

    it('a request that cannot reach Google is NETWORK_ERROR', async () => {
      fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
      await expect(provider.probeRemoteFile()).rejects.toThrow('NETWORK_ERROR')
    })
  })

  describe('ensureRemoteFile', () => {
    it('returns existing file if already present', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          files: [{ id: 'file-existing', version: 5 }],
        }),
      })

      const result = await provider.ensureRemoteFile()
      expect(result).toEqual({ fileId: 'file-existing', token: '5' })
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('creates file in appDataFolder if not existing', async () => {
      // 1. probe returns empty
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ files: [] }),
      })

      // 2. create file response
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ id: 'file-new', version: 1 }),
      })

      const result = await provider.ensureRemoteFile()
      expect(result).toEqual({ fileId: 'file-new', token: '1' })
      expect(fetchMock).toHaveBeenCalledTimes(2)

      const createCall = fetchMock.mock.calls[1]
      expect(createCall[0]).toContain('/files?fields=id,version')
      expect(createCall[1].method).toBe('POST')
      expect(JSON.parse(createCall[1].body)).toEqual({
        name: 'url-vault.enc',
        parents: ['appDataFolder'],
      })
    })
  })

  describe('downloadSnapshot', () => {
    it('fetches version metadata and binary payload', async () => {
      // 1. fetchVersion
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ version: 10 }),
      })

      // 2. alt=media content
      const payloadBytes = new Uint8Array([1, 2, 3, 4]).buffer
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        arrayBuffer: async () => payloadBytes,
      })

      const result = await provider.downloadSnapshot('file-123')
      expect(result.token).toBe('10')
      expect(new Uint8Array(result.data)).toEqual(new Uint8Array([1, 2, 3, 4]))
    })

    it('throws error if downloading media fails', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ version: 10 }),
      })

      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 404,
        statusText: 'Not Found',
      })

      await expect(provider.downloadSnapshot('file-123')).rejects.toThrow('REMOTE_HTTP_ERROR')
    })
  })

  describe('uploadSnapshot', () => {
    it('uploads binary snapshot with PATCH and returns updated version', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ version: 11 }),
      })

      const data = new Uint8Array([10, 20, 30]).buffer
      const result = await provider.uploadSnapshot('file-123', data, '10')

      expect(result.token).toBe('11')
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/upload/drive/v3/files/file-123?uploadType=media&fields=version'),
        expect.objectContaining({
          method: 'PATCH',
          headers: expect.objectContaining({
            'Content-Type': 'application/octet-stream',
          }),
          body: data,
        }),
      )
    })
  })

  describe('token refresh on 401 Unauthorized', () => {
    it('clears cached token and retries once on 401', async () => {
      // First attempt fails with 401
      fetchMock.mockResolvedValueOnce({
        status: 401,
        ok: false,
      })

      // Second attempt (after re-auth) succeeds
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ files: [{ id: 'file-after-retry', version: 1 }] }),
      })

      const result = await provider.probeRemoteFile()
      expect(result).toEqual({ fileId: 'file-after-retry', token: '1' })
      expect(Platform.googleAuth.clearCachedToken).toHaveBeenCalledWith('test-google-token')
      expect(Platform.googleAuth.authenticate).toHaveBeenCalledTimes(2)
    })

    it('retries exactly once: a second 401 is AUTH_FAILED', async () => {
      fetchMock.mockResolvedValue({ status: 401, ok: false })

      await expect(provider.probeRemoteFile()).rejects.toThrow('AUTH_FAILED')
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(Platform.googleAuth.authenticate).toHaveBeenCalledTimes(2)
    })

    it('re-authenticates with the same interactive setting', async () => {
      await provider.authenticate({ interactive: false })
      fetchMock.mockResolvedValueOnce({ status: 401, ok: false })
      fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ files: [] }) })

      await provider.probeRemoteFile()
      expect(Platform.googleAuth.authenticate).toHaveBeenLastCalledWith({ interactive: false })
    })

    it('surfaces AUTH_REQUIRED when non-interactive re-authentication is impossible', async () => {
      await provider.authenticate({ interactive: false })
      vi.mocked(Platform.googleAuth.authenticate).mockRejectedValueOnce(new Error('AUTH_REQUIRED'))
      fetchMock.mockResolvedValueOnce({ status: 401, ok: false })

      await expect(provider.probeRemoteFile()).rejects.toThrow('AUTH_REQUIRED')
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })
  })

  describe('authenticate error codes', () => {
    it('passes interactive through (default true)', async () => {
      await provider.authenticate()
      expect(Platform.googleAuth.authenticate).toHaveBeenCalledWith({ interactive: true })
    })

    it('maps a raw platform error to AUTH_FAILED', async () => {
      vi.mocked(Platform.googleAuth.authenticate).mockRejectedValueOnce(
        new Error('The user did not approve access.'),
      )
      await expect(provider.authenticate()).rejects.toThrow(/^AUTH_FAILED$/)
    })
  })

  describe('signOut', () => {
    it('clears the cached token and signs out at the platform; never throws', async () => {
      await provider.authenticate()
      vi.mocked(Platform.googleAuth.signOut).mockRejectedValueOnce(new Error('boom'))

      await expect(provider.signOut()).resolves.toBeUndefined()
      expect(Platform.googleAuth.clearCachedToken).toHaveBeenCalledWith('test-google-token')
      expect(Platform.googleAuth.signOut).toHaveBeenCalledOnce()
    })
  })

  describe('resumable upload above 5 MB', () => {
    it('uses simple upload up to 5 MB', async () => {
      fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ version: 2 }) })
      await provider.uploadSnapshot('f', new ArrayBuffer(SIMPLE_UPLOAD_MAX_BYTES), '')
      expect(fetchMock.mock.calls[0][0]).toContain('uploadType=media')
    })

    it('opens a session with PATCH and sends the body with one PUT', async () => {
      const big = new ArrayBuffer(SIMPLE_UPLOAD_MAX_BYTES + 1)
      const sessionUri =
        'https://www.googleapis.com/upload/drive/v3/files/f?uploadType=resumable&upload_id=xyz'
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: { get: (h: string) => (h.toLowerCase() === 'location' ? sessionUri : null) },
      })
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ version: 77 }),
      })

      const result = await provider.uploadSnapshot('f', big, '')
      expect(result.token).toBe('77')

      const [initUrl, init] = fetchMock.mock.calls[0]
      expect(initUrl).toContain('/upload/drive/v3/files/f?uploadType=resumable')
      expect(init.method).toBe('PATCH')
      expect(init.headers['X-Upload-Content-Length']).toBe(String(big.byteLength))
      expect(init.headers['X-Upload-Content-Type']).toBe('application/octet-stream')

      const [putUrl, put] = fetchMock.mock.calls[1]
      expect(putUrl).toBe(sessionUri)
      expect(put.method).toBe('PUT')
      expect(put.body).toBe(big)
    })

    it('a session start without Location is REMOTE_HTTP_ERROR', async () => {
      fetchMock.mockResolvedValueOnce({ ok: true, status: 200, headers: { get: () => null } })
      await expect(
        provider.uploadSnapshot('f', new ArrayBuffer(SIMPLE_UPLOAD_MAX_BYTES + 1), ''),
      ).rejects.toThrow('REMOTE_HTTP_ERROR')
    })
  })
})
