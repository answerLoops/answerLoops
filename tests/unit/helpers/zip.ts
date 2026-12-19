import { deflateRawSync } from 'zlib'
import { crc32 } from '@/lib/ingest/zip-repack'

export interface TestZipEntry {
  name: string
  data: Buffer | string
  method?: 'deflate' | 'store'
  /** Bytes to write as the entry's data instead of the real packed bytes. */
  rawData?: Buffer
  /** Overrides for the sizes written to the central directory. */
  declaredSize?: number
  declaredPackedSize?: number
  /** Raw method number, for methods this helper cannot produce. */
  methodNumber?: number
  flags?: number
  /** Points the central entry at a different local header offset. */
  localOffset?: number
  /** Overrides the local header signature. */
  localSignature?: number
}

export interface TestZipOptions {
  /** Overrides the entry count in the end record. */
  declaredEntries?: number
  /** A trailing archive comment. */
  comment?: string
}

/** Builds a real zip archive: local headers, entry data, central directory, end record. */
export function buildTestZip(entries: TestZipEntry[], options: TestZipOptions = {}): Buffer {
  const parts: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const data = typeof e.data === 'string' ? Buffer.from(e.data) : e.data
    const method = e.methodNumber ?? (e.method === 'store' ? 0 : 8)
    const packed = e.rawData ?? (method === 0 ? data : deflateRawSync(data))
    const name = Buffer.from(e.name)
    const crc = crc32(data)
    const flags = e.flags ?? 0x0800

    const local = Buffer.alloc(30)
    local.writeUInt32LE(e.localSignature ?? 0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(packed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    parts.push(local, name, packed)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(e.declaredPackedSize ?? packed.length, 20)
    central.writeUInt32LE(e.declaredSize ?? data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(e.localOffset ?? offset, 42)
    directory.push(central, name)

    offset += 30 + name.length + packed.length
  }
  const directoryBytes = Buffer.concat(directory)
  const comment = Buffer.from(options.comment ?? '')
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(options.declaredEntries ?? entries.length, 8)
  end.writeUInt16LE(options.declaredEntries ?? entries.length, 10)
  end.writeUInt32LE(directoryBytes.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(comment.length, 20)
  return Buffer.concat([...parts, directoryBytes, end, comment])
}

/** The three parts mammoth needs to read a document's text. */
export function minimalDocxEntries(paragraphs: string[]): TestZipEntry[] {
  const body = paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('')
  return [
    {
      name: '[Content_Types].xml',
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>',
    },
    {
      name: '_rels/.rels',
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>',
    },
    {
      name: 'word/document.xml',
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        `<w:body>${body}</w:body></w:document>`,
    },
  ]
}
