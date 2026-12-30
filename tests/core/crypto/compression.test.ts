import { describe, it, expect } from 'vitest'
import { compress, decompress } from '@core/crypto/compression'

function expectBytes(actual: Uint8Array, expected: Uint8Array) {
  expect(actual.length).toBe(expected.length)
  expect(Array.from(actual)).toEqual(Array.from(expected))
}

describe('compress / decompress', () => {
  it('round-trips text data', async () => {
    const original = new TextEncoder().encode('hello world')
    const compressed = await compress(original)
    const decompressed = await decompress(compressed)

    expectBytes(decompressed, original)
  })

  it('round-trips empty data', async () => {
    const original = new Uint8Array(0)
    const compressed = await compress(original)
    const decompressed = await decompress(compressed)

    expectBytes(decompressed, original)
  })

  it('round-trips large data', async () => {
    const text = 'bookmark-data-'.repeat(10_000)
    const original = new TextEncoder().encode(text)
    const compressed = await compress(original)
    const decompressed = await decompress(compressed)

    expectBytes(decompressed, original)
  })

  it('compresses repetitive data to smaller size', async () => {
    const text = 'aaaa'.repeat(10_000)
    const original = new TextEncoder().encode(text)
    const compressed = await compress(original)

    expect(compressed.length).toBeLessThan(original.length)
  })

  it('round-trips binary data', async () => {
    const original = new Uint8Array(1000)
    crypto.getRandomValues(original)
    const compressed = await compress(original)
    const decompressed = await decompress(compressed)

    expectBytes(decompressed, original)
  })

  it('throws on invalid compressed data', async () => {
    const garbage = new Uint8Array([0, 1, 2, 3, 4])
    await expect(decompress(garbage)).rejects.toThrow()
  })
})
