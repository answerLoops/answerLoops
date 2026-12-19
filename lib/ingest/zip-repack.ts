import { inflateRawSync } from 'zlib'

/**
 * Unpacks a zip archive (a DOCX is one) with a hard limit on how much data it
 * may produce, then writes the unpacked entries back out as a new archive with
 * no compression. A reader handed the new archive only ever sees data that was
 * unpacked and counted here.
 *
 * Every size is measured from the data itself. The sizes an archive declares
 * about its own entries must agree with what the data unpacks to, or the
 * archive is refused as unreadable.
 */

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_ENTRY_SIGNATURE = 0x02014b50
const LOCAL_ENTRY_SIGNATURE = 0x04034b50
const EOCD_LENGTH = 22
const CENTRAL_ENTRY_FIXED_LENGTH = 46
const LOCAL_ENTRY_FIXED_LENGTH = 30
const MAX_COMMENT_LENGTH = 0xffff

const METHOD_STORED = 0
const METHOD_DEFLATED = 8
const FLAG_ENCRYPTED = 0x0001
const FLAG_UTF8_NAME = 0x0800
const ZIP64_MARKER_32 = 0xffffffff
const ZIP64_MARKER_16 = 0xffff
const VERSION = 20
// 1 January 1980, the earliest date a zip entry can carry.
const DOS_DATE = (0 << 9) | (1 << 5) | 1

export interface RepackLimits {
  /** Most entries the archive may hold. */
  maxEntries: number
  /** Most bytes all entries together may unpack to. */
  maxUncompressedBytes: number
  /** Highest allowed ratio of unpacked bytes to packed bytes, over the whole archive. */
  maxCompressionRatio: number
}

export type RepackResult =
  | { ok: true; archive: Buffer; entries: number; uncompressedBytes: number }
  | { ok: false; reason: 'unreadable' | 'too-many-entries' | 'too-large' | 'too-compressed' }

interface UnpackedEntry {
  name: Buffer
  utf8Name: boolean
  data: Buffer
}

class RepackError extends Error {
  constructor(readonly reason: Exclude<RepackResult, { ok: true }>['reason']) {
    super(reason)
  }
}

export function repackZipWithinLimits(buffer: Buffer, limits: RepackLimits): RepackResult {
  try {
    const entries = unpackEntries(buffer, limits)
    const uncompressedBytes = entries.reduce((sum, e) => sum + e.data.length, 0)
    return { ok: true, archive: writeStoredArchive(entries), entries: entries.length, uncompressedBytes }
  } catch (err) {
    if (err instanceof RepackError) return { ok: false, reason: err.reason }
    throw err
  }
}

function findEndRecord(buffer: Buffer): number {
  if (buffer.length < EOCD_LENGTH) throw new RepackError('unreadable')
  const earliest = Math.max(0, buffer.length - EOCD_LENGTH - MAX_COMMENT_LENGTH)
  for (let i = buffer.length - EOCD_LENGTH; i >= earliest; i--) {
    if (buffer.readUInt32LE(i) === EOCD_SIGNATURE) return i
  }
  throw new RepackError('unreadable')
}

function unpackEntries(buffer: Buffer, limits: RepackLimits): UnpackedEntry[] {
  const eocd = findEndRecord(buffer)
  const declaredEntries = buffer.readUInt16LE(eocd + 10)
  const directorySize = buffer.readUInt32LE(eocd + 12)
  const directoryOffset = buffer.readUInt32LE(eocd + 16)
  if (declaredEntries === ZIP64_MARKER_16 || directorySize === ZIP64_MARKER_32 || directoryOffset === ZIP64_MARKER_32) {
    throw new RepackError('unreadable')
  }
  if (declaredEntries > limits.maxEntries) throw new RepackError('too-many-entries')
  const directoryEnd = directoryOffset + directorySize
  if (directoryEnd > eocd) throw new RepackError('unreadable')

  const entries: UnpackedEntry[] = []
  const names = new Set<string>()
  let packedBytes = 0
  let unpackedBytes = 0
  let offset = directoryOffset

  while (offset < directoryEnd) {
    if (entries.length >= declaredEntries) throw new RepackError('unreadable')
    if (offset + CENTRAL_ENTRY_FIXED_LENGTH > directoryEnd) throw new RepackError('unreadable')
    if (buffer.readUInt32LE(offset) !== CENTRAL_ENTRY_SIGNATURE) throw new RepackError('unreadable')

    const flags = buffer.readUInt16LE(offset + 8)
    const method = buffer.readUInt16LE(offset + 10)
    const packedSize = buffer.readUInt32LE(offset + 20)
    const declaredSize = buffer.readUInt32LE(offset + 24)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const nameStart = offset + CENTRAL_ENTRY_FIXED_LENGTH
    const next = nameStart + nameLength + extraLength + commentLength
    if (next > directoryEnd) throw new RepackError('unreadable')

    if (flags & FLAG_ENCRYPTED) throw new RepackError('unreadable')
    if (method !== METHOD_STORED && method !== METHOD_DEFLATED) throw new RepackError('unreadable')
    if (packedSize === ZIP64_MARKER_32 || declaredSize === ZIP64_MARKER_32 || localOffset === ZIP64_MARKER_32) {
      throw new RepackError('unreadable')
    }

    const name = buffer.subarray(nameStart, nameStart + nameLength)
    const key = name.toString('latin1')
    if (names.has(key)) throw new RepackError('unreadable')
    names.add(key)

    // The entry's data follows its local header, which repeats the name and
    // has its own extra field.
    if (localOffset + LOCAL_ENTRY_FIXED_LENGTH > directoryOffset) throw new RepackError('unreadable')
    if (buffer.readUInt32LE(localOffset) !== LOCAL_ENTRY_SIGNATURE) throw new RepackError('unreadable')
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + LOCAL_ENTRY_FIXED_LENGTH + localNameLength + localExtraLength
    const dataEnd = dataStart + packedSize
    if (dataEnd > directoryOffset) throw new RepackError('unreadable')

    const remaining = limits.maxUncompressedBytes - unpackedBytes
    const data = unpackData(buffer.subarray(dataStart, dataEnd), method, remaining)
    if (data.length > remaining) throw new RepackError('too-large')
    if (data.length !== declaredSize) throw new RepackError('unreadable')

    packedBytes += packedSize
    unpackedBytes += data.length
    entries.push({ name, utf8Name: (flags & FLAG_UTF8_NAME) !== 0, data })
    offset = next
  }

  if (offset !== directoryEnd || entries.length !== declaredEntries) throw new RepackError('unreadable')
  if (packedBytes > 0 && unpackedBytes / packedBytes > limits.maxCompressionRatio) {
    throw new RepackError('too-compressed')
  }
  return entries
}

function unpackData(packed: Buffer, method: number, remaining: number): Buffer {
  if (method === METHOD_STORED) {
    if (packed.length > remaining) throw new RepackError('too-large')
    return packed
  }
  try {
    // zlib stops and throws once the output would pass maxOutputLength, so no
    // more than `remaining` bytes are ever produced.
    return inflateRawSync(packed, { maxOutputLength: Math.max(1, remaining) })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw new RepackError('too-large')
    throw new RepackError('unreadable')
  }
}

function writeStoredArchive(entries: UnpackedEntry[]): Buffer {
  const parts: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const crc = crc32(entry.data)
    const flags = entry.utf8Name ? FLAG_UTF8_NAME : 0

    const local = Buffer.alloc(LOCAL_ENTRY_FIXED_LENGTH)
    local.writeUInt32LE(LOCAL_ENTRY_SIGNATURE, 0)
    local.writeUInt16LE(VERSION, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(METHOD_STORED, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(DOS_DATE, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(entry.data.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(entry.name.length, 26)
    local.writeUInt16LE(0, 28)
    parts.push(local, entry.name, entry.data)

    const central = Buffer.alloc(CENTRAL_ENTRY_FIXED_LENGTH)
    central.writeUInt32LE(CENTRAL_ENTRY_SIGNATURE, 0)
    central.writeUInt16LE(VERSION, 4)
    central.writeUInt16LE(VERSION, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(METHOD_STORED, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(DOS_DATE, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(entry.data.length, 20)
    central.writeUInt32LE(entry.data.length, 24)
    central.writeUInt16LE(entry.name.length, 28)
    central.writeUInt32LE(offset, 42)
    directory.push(central, entry.name)

    offset += LOCAL_ENTRY_FIXED_LENGTH + entry.name.length + entry.data.length
  }

  const directoryBytes = Buffer.concat(directory)
  const end = Buffer.alloc(EOCD_LENGTH)
  end.writeUInt32LE(EOCD_SIGNATURE, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directoryBytes.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, directoryBytes, end])
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(data: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
