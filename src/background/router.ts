import { VaultSession } from './session-host'
import { MessageType, MessageEnvelope } from '../core/messaging/protocol'
import { isValidSender } from '../core/messaging/ports'
import { VaultPayload } from '../core/data/types'
import { SESSION_ACTIVE_FOLDER_ID } from '../shared/constants'
import { dbg } from '../shared/debug'
import { safeErrorLabel } from './log-safety'
import { wireErrorOf } from '../shared/error-codes'

const log = dbg('router')

/**
 * Resolves the destination folder for a context-menu capture: the active
 * folder mirrored into `chrome.storage.session` by the app window, when it
 * still names a live (non-deleted, no tombstoned ancestor) folder; the root
 * folder otherwise. This keeps right-click captures consistent with the
 * TopBar "+ Bookmark" button.
 */
export async function resolveCaptureDestination(vaultState: VaultPayload): Promise<string> {
  try {
    const result = await chrome.storage.session.get(SESSION_ACTIVE_FOLDER_ID)
    const activeId = result[SESSION_ACTIVE_FOLDER_ID] as string | undefined
    if (activeId && activeId !== vaultState.rootFolderId) {
      const foldersById = new Map(vaultState.folders.map((f) => [f.id, f]))
      // Walk up to the root: any tombstone on the chain means the folder is
      // (implicitly) deleted; a broken chain means it does not exist.
      for (
        let folder = foldersById.get(activeId);
        folder && !folder.deletedAt;
        folder = folder.parentId ? foldersById.get(folder.parentId) : undefined
      ) {
        if (folder.parentId === null || folder.id === vaultState.rootFolderId) {
          return activeId
        }
      }
    }
  } catch {
    // storage unavailable — fall through to root
  }
  return vaultState.rootFolderId
}

/**
 * Handles a context-menu capture: creates the bookmark in the active folder
 * (falling back to root — see {@link resolveCaptureDestination}) when the
 * vault is unlocked, queues it in `storage.session` when locked. The check
 * and the write are one atomic step in the session's exclusive queue.
 * Returns `{ queued: true }` when the capture was queued for later replay.
 */
export async function handleContextCapture(
  session: VaultSession,
  url: string,
  title: string,
): Promise<{ queued: boolean }> {
  return session.captureBookmark(url, title, resolveCaptureDestination)
}

/**
 * Starts the work that follows a successful unlock or restore: the replay of
 * captures queued while locked, then a non-interactive background sync. Both
 * go through the session's queues, so they cannot overwrite each other.
 */
function afterUnlock(session: VaultSession): void {
  session.replayPendingCaptures().catch((err) => {
    log.error('pending-capture replay failed:', safeErrorLabel(err))
  })
  session.autoSync().catch((err) => {
    log.error('auto-sync after unlock failed:', safeErrorLabel(err))
  })
}

/**
 * Wires the session host into the extension messaging surface: the long-lived
 * UI ports (app window / options page), the state-change broadcasts, and the
 * `ADD_BOOKMARK_FROM_CONTEXT` runtime message.
 *
 * Must be called synchronously at the top level of the service worker so the
 * `onConnect` listener is registered before Chrome dispatches queued
 * connections after an SW restart.
 */
export function installSessionRouter(session: VaultSession): void {
  /**
   * List of currently connected ports.
   */
  const connectedPorts = new Set<chrome.runtime.Port>()

  /**
   * Broadcast a message to all connected ports.
   */
  function broadcast(envelope: unknown) {
    for (const port of connectedPorts) {
      try {
        port.postMessage(envelope)
      } catch {
        connectedPorts.delete(port)
      }
    }
  }

  // Handle port connections from the app window or options page
  chrome.runtime.onConnect.addListener((port) => {
    if (!isValidSender(port.sender)) {
      log.warn('rejecting port connection from invalid sender:', port.sender?.origin)
      port.disconnect()
      return
    }

    log.info('port connected:', port.name, 'from:', port.sender?.origin)
    connectedPorts.add(port)

    port.onMessage.addListener(async (envelope: MessageEnvelope<unknown>) => {
      // Keepalive traffic only exists to reset the worker's idle timer.
      if (envelope?.type === MessageType.KEEPALIVE) return

      log.info(
        'handling message:',
        envelope.type,
        envelope.correlationId ? `(corr:${envelope.correlationId})` : '',
      )
      try {
        const result = await handleMessage(session, envelope as MessageEnvelope<any>)
        log.info('message handled OK:', envelope.type)
        if (envelope.correlationId) {
          port.postMessage({
            type: getResultType(envelope.type),
            correlationId: envelope.correlationId,
            payload: result,
          })
        }
      } catch (error: unknown) {
        console.error('RPC Error handling', envelope.type, ':', safeErrorLabel(error))
        if (envelope.correlationId) {
          try {
            port.postMessage({
              type: getResultType(envelope.type),
              correlationId: envelope.correlationId,
              payload: null,
              // Only a known code (`CODE` or `CODE:detail`) crosses the port.
              error: wireErrorOf(error),
            })
          } catch {
            // port already gone
          }
        }
      }
    })

    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError
      log.info('port disconnected:', port.name)
      connectedPorts.delete(port)
    })
  })

  // Broadcasters for session state changes
  session.onStateChange = async (_state) => {
    try {
      const status = await session.getStatus()
      broadcast({
        type: MessageType.SESSION_STATUS_RESPONSE,
        payload: status,
      })
    } catch (err) {
      log.error('status broadcast failed:', safeErrorLabel(err))
    }
  }

  // Every lock (manual, auto-logout, reset) is pushed as SESSION_LOCK too, so
  // the UI drops its plaintext mirror at once.
  session.onLocked = () => {
    broadcast({
      type: MessageType.SESSION_LOCK,
      payload: null,
    })
  }

  session.onVaultChange = (payload) => {
    broadcast({
      type: MessageType.VAULT_STATE_SYNC,
      payload,
    })
  }

  session.onSyncProgress = (status, progress) => {
    broadcast({
      type: MessageType.SYNC_PROGRESS,
      payload: { status, progress },
    })
  }

  // Every finished sync (manual from either page, after unlock, the auto-sync
  // alarm, key recovery) goes to every port: the app window shows the
  // KEY_ROTATED recovery dialog even when the options page started the sync.
  session.onSyncCompleted = (result) => {
    broadcast({
      type: MessageType.SYNC_RESULT,
      payload: result,
    })
  }

  // Context-menu captures also arrive as a runtime message (the context menu
  // handler in the service worker and tests both use this path).
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!isValidSender(sender)) return
    if (message?.type === MessageType.ADD_BOOKMARK_FROM_CONTEXT) {
      handleContextCapture(session, message.payload.url, message.payload.title)
        .then((result) => sendResponse({ success: true, ...result }))
        .catch((err) => sendResponse({ success: false, error: wireErrorOf(err) }))
      return true // Keep channel open for async response
    }
  })
}

/**
 * Main message router.
 */
async function handleMessage(
  session: VaultSession,
  envelope: MessageEnvelope<any>,
): Promise<unknown> {
  const { type, payload } = envelope

  switch (type) {
    case MessageType.SESSION_UNLOCK_REQUEST: {
      const vaultState = await session.unlock(payload.password)
      afterUnlock(session)
      return {
        success: true,
        vaultState,
      }
    }

    case MessageType.SESSION_LOCK:
      await session.lock()
      return { success: true }

    case MessageType.SESSION_CHANGE_PASSWORD: {
      const { syncWarning } = await session.changePassword(payload.oldPassword, payload.newPassword)
      return { success: true, syncWarning }
    }

    case MessageType.SESSION_RESET:
      await session.reset()
      return { success: true }

    case MessageType.SESSION_STATUS:
      return await session.getStatus()

    case MessageType.ACTIVITY_PING:
      await session.activityPing()
      return { success: true }

    case MessageType.KEEPALIVE:
      return null

    case MessageType.VAULT_MUTATION: {
      const result = await session.applyMutation(payload)
      return {
        success: true,
        ...result,
      }
    }

    case MessageType.VAULT_EXPORT:
      return { blob: await session.exportVault() }

    case MessageType.VAULT_IMPORT:
      return await session.importVault(payload.blob)

    case MessageType.VAULT_IMPORT_HTML: {
      const { skipped } = await session.importHtmlTree(payload.tree)
      return { success: true, skipped }
    }

    case MessageType.SYNC_TRIGGER:
      // A manual sync: authentication may open a window
      return await session.triggerSync(payload?.provider, payload?.conflictResolution, {
        interactive: true,
      })

    case MessageType.SYNC_DISCONNECT:
      return await session.disconnectSync()

    case MessageType.SYNC_RESTORE_FROM_CLOUD: {
      const result = await session.restoreFromCloud(payload.provider, payload.password)
      if (result.success) afterUnlock(session)
      return result
    }

    case MessageType.VAULT_RESTORE_FILE: {
      const result = await session.restoreFromFile(payload.blob, payload.password)
      if (result.success) afterUnlock(session)
      return result
    }

    case MessageType.SYNC_RECOVER_KEY:
      return await session.recoverKey(payload.password)

    case MessageType.SYNC_TEST_CONNECTION:
      return await session.testConnection(payload.provider)

    case MessageType.SETTINGS_GET:
      return {
        key: payload.key,
        value: await session.getSetting(payload.key),
      }

    case MessageType.SETTINGS_SET:
      return {
        key: payload.key,
        value: await session.setSetting(payload.key, payload.value),
      }

    default:
      throw new Error(`Unhandled message type: ${type}`)
  }
}

/**
 * Helper to determine the response message type.
 */
function getResultType(type: MessageType): MessageType {
  switch (type) {
    case MessageType.SESSION_UNLOCK_REQUEST:
      return MessageType.SESSION_UNLOCK_RESULT
    case MessageType.SESSION_CHANGE_PASSWORD:
      return MessageType.SESSION_CHANGE_PASSWORD_RESULT
    case MessageType.VAULT_IMPORT:
      return MessageType.VAULT_IMPORT_RESULT
    case MessageType.VAULT_IMPORT_HTML:
      return MessageType.VAULT_IMPORT_HTML_RESULT
    case MessageType.VAULT_MUTATION:
      return MessageType.VAULT_MUTATION_RESULT
    case MessageType.SYNC_TRIGGER:
      return MessageType.SYNC_RESULT
    case MessageType.SYNC_DISCONNECT:
      return MessageType.SYNC_DISCONNECT_RESULT
    case MessageType.SYNC_TEST_CONNECTION:
      return MessageType.SYNC_TEST_RESULT
    case MessageType.SYNC_RESTORE_FROM_CLOUD:
      return MessageType.SYNC_RESTORE_RESULT
    case MessageType.VAULT_RESTORE_FILE:
      return MessageType.VAULT_RESTORE_FILE_RESULT
    case MessageType.SYNC_RECOVER_KEY:
      return MessageType.SYNC_RECOVER_KEY_RESULT
    case MessageType.SETTINGS_GET:
    case MessageType.SETTINGS_SET:
      return MessageType.SETTINGS_RESULT
    case MessageType.SESSION_LOCK:
    case MessageType.SESSION_RESET:
    case MessageType.ACTIVITY_PING:
      return MessageType.RPC_ACK
    default:
      return MessageType.SESSION_STATUS_RESPONSE
  }
}
