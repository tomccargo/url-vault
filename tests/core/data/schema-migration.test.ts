import { describe, it, expect } from 'vitest'
import { runMigrations, resolveSchemaVersion } from '@core/data/schema-migration'
import { SCHEMA_VERSION } from '@shared/constants'

const payload = (schemaVersion?: number) => ({
  rootFolderId: 'root',
  dbVersion: 3,
  lastWriterDeviceId: 'd',
  folders: [],
  bookmarks: [],
  childrenOrder: {},
  ...(schemaVersion === undefined ? {} : { schemaVersion }),
})

describe('runMigrations', () => {
  it('passes a current-schema payload through', () => {
    expect(runMigrations(payload(SCHEMA_VERSION), SCHEMA_VERSION).schemaVersion).toBe(
      SCHEMA_VERSION,
    )
  })

  it('throws UNSUPPORTED_SCHEMA for a payload newer than this build', () => {
    expect(() => runMigrations(payload(SCHEMA_VERSION + 1), SCHEMA_VERSION)).toThrow(
      'UNSUPPORTED_SCHEMA',
    )
  })

  it('prefers the schema version inside the payload over the (unauthenticated) header', () => {
    // Header claims current, payload says newer: refuse.
    expect(() => runMigrations(payload(SCHEMA_VERSION + 1), SCHEMA_VERSION)).toThrow(
      'UNSUPPORTED_SCHEMA',
    )
    // Header claims newer, payload says current: fine.
    expect(runMigrations(payload(SCHEMA_VERSION), SCHEMA_VERSION + 5).schemaVersion).toBe(
      SCHEMA_VERSION,
    )
  })

  it('falls back to the header value when the payload has none', () => {
    expect(() => runMigrations(payload(), SCHEMA_VERSION + 1)).toThrow('UNSUPPORTED_SCHEMA')
    expect(runMigrations(payload(), SCHEMA_VERSION).schemaVersion).toBe(SCHEMA_VERSION)
  })

  it('does not mutate its input', () => {
    const input = payload(SCHEMA_VERSION)
    runMigrations(input, SCHEMA_VERSION)
    expect(input.schemaVersion).toBe(SCHEMA_VERSION)
  })
})

describe('resolveSchemaVersion', () => {
  it('ignores a non-integer or negative payload value', () => {
    expect(resolveSchemaVersion({ schemaVersion: '9' }, 1)).toBe(1)
    expect(resolveSchemaVersion({ schemaVersion: 1.5 }, 1)).toBe(1)
    expect(resolveSchemaVersion({ schemaVersion: -1 }, 1)).toBe(1)
    expect(resolveSchemaVersion(null, 1)).toBe(1)
  })
})
