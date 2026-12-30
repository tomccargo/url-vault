import { VaultPayload } from './types'
import { SCHEMA_VERSION } from '../../shared/constants'

/**
 * Interface for a single migration step.
 */
interface Migration {
  fromVersion: number
  toVersion: number
  migrate: (payload: unknown) => unknown
}

/**
 * Registry of all available migrations.
 */
const MIGRATIONS: Migration[] = [
  // Add future migrations here:
  // {
  //   fromVersion: 1,
  //   toVersion: 2,
  //   migrate: (payload: any) => { ... }
  // }
]

/**
 * Resolve the schema version of a decrypted payload.
 *
 * The `schemaVersion` inside the decrypted (authenticated) payload is
 * preferred; the envelope header value is only a fallback for payloads that
 * do not carry one. A version-1 envelope header is not authenticated, so it
 * must never override what the payload itself says.
 */
export function resolveSchemaVersion(payload: unknown, headerVersion: number): number {
  if (typeof payload === 'object' && payload !== null) {
    const inner = (payload as Record<string, unknown>).schemaVersion
    if (typeof inner === 'number' && Number.isInteger(inner) && inner >= 0) {
      return inner
    }
  }
  return headerVersion
}

/**
 * Runs all necessary migrations to bring a vault payload up to the current schema version.
 *
 * @param payload The vault payload to migrate.
 * @param currentVersion The schema version from the envelope header; used only
 *   when the payload carries no `schemaVersion` of its own.
 * @returns The migrated payload.
 * @throws `UNSUPPORTED_SCHEMA` if the payload comes from a newer schema than
 *   this build knows (it must not be stamped down and rewritten, which would
 *   lose the newer fields).
 * @throws Error if a migration path is missing.
 */
export function runMigrations(payload: unknown, currentVersion: number): VaultPayload {
  let migratedPayload = typeof payload === 'object' && payload !== null ? { ...payload } : {}
  let version = resolveSchemaVersion(payload, currentVersion)

  if (version > SCHEMA_VERSION) {
    throw new Error('UNSUPPORTED_SCHEMA')
  }

  while (version < SCHEMA_VERSION) {
    const migration = MIGRATIONS.find((m) => m.fromVersion === version)

    if (!migration) {
      throw new Error(`No migration path found from version ${version} to ${SCHEMA_VERSION}`)
    }

    migratedPayload = migration.migrate(migratedPayload) as Record<string, unknown>
    version = migration.toVersion
  }

  // Ensure the schemaVersion field is updated
  ;(migratedPayload as Record<string, unknown>).schemaVersion = SCHEMA_VERSION

  return migratedPayload as VaultPayload
}
