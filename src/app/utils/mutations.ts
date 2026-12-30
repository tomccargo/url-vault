import type { TypedPort } from '../../core/messaging/ports'
import { MessageType, VaultMutation, VaultMutationResult } from '../../core/messaging/protocol'
import { rpcCall } from '../../core/messaging/rpc'
import type { VaultPayload } from '../../core/data/types'
import { rpcErrorCode } from './rpcErrors'

/** Outcome of one vault mutation, never thrown. */
export type MutationOutcome =
  | { success: true; state: VaultPayload; affectedId?: string }
  | {
      success: false
      /** Error code from the background (`INVALID_URL`, `DUPLICATE_CAPTURE`, …) or `null`. */
      code: string | null
      /** The raw rejection, for callers that need detail (never shown as is). */
      cause?: unknown
    }

/**
 * Sends one `VAULT_MUTATION` RPC and folds every failure — `success: false`,
 * a missing state, an RPC error or a timeout — into a {@link MutationOutcome}.
 */
export async function sendMutation(
  port: TypedPort | null,
  mutation: VaultMutation,
): Promise<MutationOutcome> {
  if (!port) return { success: false, code: 'NOT_CONNECTED' }
  try {
    const result = await rpcCall<VaultMutation, VaultMutationResult>(
      port,
      MessageType.VAULT_MUTATION,
      mutation,
    )
    if (result?.success && result.updatedState) {
      return { success: true, state: result.updatedState, affectedId: result.affectedId }
    }
    return { success: false, code: null }
  } catch (err) {
    return { success: false, code: rpcErrorCode(err), cause: err }
  }
}
