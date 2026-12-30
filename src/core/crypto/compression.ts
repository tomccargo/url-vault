/**
 * Compress data using gzip via the CompressionStream API.
 */
export async function compress(data: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('gzip')
  const writer = cs.writable.getWriter()
  writer.write(data as BufferSource)
  writer.close()

  const reader = cs.readable.getReader()
  const chunks: Uint8Array[] = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
  }
  return concatUint8Arrays(chunks)
}

/**
 * Decompress gzip data via the DecompressionStream API.
 */
export async function decompress(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('gzip')
  const writer = ds.writable.getWriter()

  // Catch writer errors separately to prevent unhandled rejections.
  // The writer.close() promise may reject if the stream encounters
  // invalid data, but we want the reader to surface the error.
  const writePromise = writer
    .write(data as BufferSource)
    .then(() => writer.close())
    .catch(() => {})

  const reader = ds.readable.getReader()
  try {
    const chunks: Uint8Array[] = []
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
    }
    await writePromise
    return concatUint8Arrays(chunks)
  } catch (err) {
    // Ensure write side is cleaned up
    await writePromise
    throw err
  }
}

function concatUint8Arrays(arrays: Uint8Array[]): Uint8Array {
  const totalLength = arrays.reduce((sum, arr) => sum + arr.length, 0)
  const result = new Uint8Array(totalLength)
  let offset = 0
  for (const arr of arrays) {
    result.set(arr, offset)
    offset += arr.length
  }
  return result
}
