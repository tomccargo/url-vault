import { SyncProvider } from './provider-interface'
import { Platform } from '../../platform/platform'

const GOOGLE_DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3'
const GOOGLE_DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3'
const VAULT_FILE_NAME = 'url-vault.enc'

/**
 * Largest body sent with a simple (`uploadType=media`) upload. Google
 * documents simple upload for files of 5 MB or less; larger bodies use a
 * resumable upload session
 * (https://developers.google.com/workspace/drive/api/guides/manage-uploads).
 */
export const SIMPLE_UPLOAD_MAX_BYTES = 5 * 1024 * 1024

const AUTH_CODES = new Set(['AUTH_REQUIRED', 'AUTH_FAILED', 'NETWORK_ERROR'])

interface DriveFileEntry {
  id: string
  version?: string | number
  size?: string | number
  createdTime?: string
  trashed?: boolean
}

function tokenOf(file: { version?: string | number }): string {
  return file.version !== undefined ? String(file.version) : ''
}

/** Parse a Drive API JSON response; a body that is not JSON is `REMOTE_HTTP_ERROR`. */
async function readJson<T>(response: Response): Promise<T> {
  try {
    return (await response.json()) as T
  } catch {
    throw new Error('REMOTE_HTTP_ERROR')
  }
}

/**
 * Google Drive sync adapter (appDataFolder).
 *
 * Change token: the Drive `version` field (monotonic, changes on every write).
 * Drive v3 ignores `If-Match` preconditions on media uploads, so conflict
 * detection relies purely on token comparison in the sync engine; the residual
 * fetch→upload race window is accepted and documented (TECHNICAL_SPEC.md §4).
 * This provider therefore never throws `CONFLICT`.
 *
 * All failures are thrown as sync error codes (`AUTH_REQUIRED`, `AUTH_FAILED`,
 * `NETWORK_ERROR`, `REMOTE_HTTP_ERROR`), never raw HTTP or Google text.
 */
export class GoogleDriveProvider implements SyncProvider {
  private accessToken: string | null = null
  private interactive = true

  async authenticate(options?: { interactive?: boolean }): Promise<string> {
    if (!Platform.googleAuth.isSupported()) {
      // No OAuth client ID was built in for this browser.
      throw new Error('SYNC_NOT_CONFIGURED')
    }
    this.interactive = options?.interactive ?? true
    let token: string
    try {
      token = await Platform.googleAuth.authenticate({ interactive: this.interactive })
    } catch (err) {
      throw new Error(
        err instanceof Error && AUTH_CODES.has(err.message) ? err.message : 'AUTH_FAILED',
        { cause: err },
      )
    }
    this.accessToken = token
    return token
  }

  async signOut(): Promise<void> {
    const token = this.accessToken
    this.accessToken = null
    try {
      if (token) await Platform.googleAuth.clearCachedToken(token)
      await Platform.googleAuth.signOut()
    } catch {
      // signOut never throws
    }
  }

  /**
   * Authorized fetch. A 401 drops the cached access token, re-authenticates
   * (with the same `interactive` setting as the last `authenticate`) and
   * retries exactly once; a second 401 is `AUTH_FAILED`. A request that
   * cannot reach Google is `NETWORK_ERROR`.
   */
  private async fetch(url: string, options: RequestInit = {}): Promise<Response> {
    if (!this.accessToken) {
      await this.authenticate({ interactive: this.interactive })
    }

    let response = await this.rawFetch(url, options)
    if (response.status === 401) {
      await Platform.googleAuth.clearCachedToken(this.accessToken!)
      this.accessToken = null
      await this.authenticate({ interactive: this.interactive })
      response = await this.rawFetch(url, options)
      if (response.status === 401) {
        throw new Error('AUTH_FAILED')
      }
    }
    return response
  }

  private async rawFetch(url: string, options: RequestInit): Promise<Response> {
    try {
      return await fetch(url, {
        ...options,
        headers: {
          ...options.headers,
          Authorization: `Bearer ${this.accessToken}`,
        },
      })
    } catch {
      throw new Error('NETWORK_ERROR')
    }
  }

  /**
   * Find the vault file. The stored `preferredFileId` wins while that file
   * still exists; otherwise the appDataFolder is searched by name, ordered by
   * creation time, and the oldest non-empty file is chosen (falling back to
   * the oldest file), so every device picks the same file even when a race
   * created duplicates.
   */
  async probeRemoteFile(options?: {
    preferredFileId?: string
  }): Promise<{ fileId: string; token: string } | null> {
    if (options?.preferredFileId) {
      const preferred = await this.getFileIfPresent(options.preferredFileId)
      if (preferred) {
        return { fileId: preferred.id, token: tokenOf(preferred) }
      }
    }

    const query = encodeURIComponent(
      `name = '${VAULT_FILE_NAME}' and 'appDataFolder' in parents and trashed = false`,
    )
    const response = await this.fetch(
      `${GOOGLE_DRIVE_API_BASE}/files?q=${query}&spaces=appDataFolder` +
        `&orderBy=createdTime&pageSize=100&fields=files(id,version,size,createdTime)`,
    )
    if (!response.ok) {
      throw new Error('REMOTE_HTTP_ERROR')
    }

    const data = await readJson<{ files?: DriveFileEntry[] }>(response)
    const files = (data.files ?? []).filter((f) => typeof f?.id === 'string')
    if (files.length === 0) return null

    const sorted = [...files].sort((a, b) => {
      const ca = a.createdTime ?? ''
      const cb = b.createdTime ?? ''
      if (ca !== cb) return ca < cb ? -1 : 1
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    })
    const chosen = sorted.find((f) => Number(f.size ?? 0) > 0) ?? sorted[0]
    return { fileId: chosen.id, token: tokenOf(chosen) }
  }

  /** Metadata of a file by id, or `null` when it no longer exists or is trashed. */
  private async getFileIfPresent(fileId: string): Promise<DriveFileEntry | null> {
    const response = await this.fetch(
      `${GOOGLE_DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=id,version,trashed`,
    )
    if (response.status === 404) return null
    if (!response.ok) {
      throw new Error('REMOTE_HTTP_ERROR')
    }
    const file = await readJson<DriveFileEntry>(response)
    if (file.trashed || typeof file.id !== 'string') return null
    return file
  }

  async ensureRemoteFile(options?: {
    preferredFileId?: string
  }): Promise<{ fileId: string; token: string }> {
    const existing = await this.probeRemoteFile(options)
    if (existing) {
      return existing
    }

    const createResponse = await this.fetch(`${GOOGLE_DRIVE_API_BASE}/files?fields=id,version`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: VAULT_FILE_NAME,
        parents: ['appDataFolder'],
      }),
    })

    if (!createResponse.ok) {
      throw new Error('REMOTE_HTTP_ERROR')
    }

    const newFile = await readJson<DriveFileEntry>(createResponse)
    if (typeof newFile.id !== 'string') {
      throw new Error('REMOTE_HTTP_ERROR')
    }
    return { fileId: newFile.id, token: tokenOf(newFile) }
  }

  async downloadSnapshot(fileId: string): Promise<{ data: ArrayBuffer; token: string }> {
    // Media responses carry no version field, so fetch it first. If a write
    // lands between the two requests we store a slightly stale token; the next
    // sync then sees a token mismatch and merges again — safe, never lossy.
    const token = await this.fetchVersion(fileId)

    const response = await this.fetch(
      `${GOOGLE_DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`,
    )

    if (!response.ok) {
      throw new Error('REMOTE_HTTP_ERROR')
    }

    let data: ArrayBuffer
    try {
      data = await response.arrayBuffer()
    } catch {
      throw new Error('NETWORK_ERROR')
    }
    return { data, token }
  }

  async uploadSnapshot(
    fileId: string,
    data: ArrayBuffer,
    _ifMatchToken: string,
  ): Promise<{ token: string }> {
    // Drive v3 ignores If-Match on media uploads — no precondition is sent.
    // Conflict detection happens via token comparison in the sync engine.
    const response =
      data.byteLength > SIMPLE_UPLOAD_MAX_BYTES
        ? await this.resumableUpload(fileId, data)
        : await this.fetch(
            `${GOOGLE_DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(fileId)}?uploadType=media&fields=version`,
            {
              method: 'PATCH',
              headers: {
                'Content-Type': 'application/octet-stream',
              },
              body: data,
            },
          )

    if (!response.ok) {
      throw new Error('REMOTE_HTTP_ERROR')
    }

    // The upload response includes the updated file resource; using its own
    // version (instead of re-fetching metadata) avoids adopting a concurrent
    // writer's token as ours.
    const result = (await response.json().catch(() => null)) as DriveFileEntry | null
    if (result?.version !== undefined) {
      return { token: String(result.version) }
    }
    return { token: await this.fetchVersion(fileId) }
  }

  /**
   * Resumable upload of new content for an existing file: a PATCH opens the
   * session and returns its URI in `Location`; one PUT then sends the whole
   * body. Returns the final response (200/201 with the file resource).
   */
  private async resumableUpload(fileId: string, data: ArrayBuffer): Promise<Response> {
    const init = await this.fetch(
      `${GOOGLE_DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(fileId)}?uploadType=resumable&fields=version`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': 'application/octet-stream',
          'X-Upload-Content-Length': String(data.byteLength),
        },
        body: '{}',
      },
    )
    const sessionUri = init.ok ? init.headers.get('Location') : null
    if (!sessionUri) {
      throw new Error('REMOTE_HTTP_ERROR')
    }

    return this.fetch(sessionUri, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
      },
      body: data,
    })
  }

  private async fetchVersion(fileId: string): Promise<string> {
    const response = await this.fetch(
      `${GOOGLE_DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=version`,
    )

    if (!response.ok) {
      throw new Error('REMOTE_HTTP_ERROR')
    }

    const data = await readJson<DriveFileEntry>(response)
    return tokenOf(data)
  }

  async getRemoteInfo(fileId: string): Promise<{ size?: number; lastModifiedAt?: string }> {
    const response = await this.fetch(
      `${GOOGLE_DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=size,modifiedTime`,
    )

    if (!response.ok) {
      return {}
    }

    const data = await response.json().catch(() => ({}))
    return {
      size: data.size !== undefined ? Number(data.size) : undefined,
      lastModifiedAt: data.modifiedTime,
    }
  }
}
