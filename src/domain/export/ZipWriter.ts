// Minimal java.util.zip.ZipOutputStream look-alike for DocxExporter.
// Not a Kotlin file: a helper owned by group I-misc.
//
// Layout written exactly as OpenJDK's ZipOutputStream does for `ZipEntry(name)` entries whose size
// is unknown up front (DEFLATED, the default method):
//   LOC  (version 20, flags 0x0808 = data descriptor + UTF-8 names, crc/sizes 0, no extra field)
//   compressed bytes
//   EXT  (0x08074b50, crc, csize, size)
// then one CEN per entry (made-by 20, needed 20, same flags) and the END record.
// The raw-deflate codec is injected (browser: CompressionStream('deflate-raw') output collected
// by the caller; Node tests: zlib.deflateRawSync). Without one, entries are written STORED the way
// ZipOutputStream writes a STORED entry (version 10, flags 0x0800, sizes/crc in the LOC, no EXT),
// which every OOXML reader accepts. Deflate output bytes themselves depend on the codec, so the
// archive is structurally — not byte-for-byte — identical to the JVM's.

/** Raw DEFLATE (RFC 1951, no zlib header), like java.util.zip.Deflater(DEFAULT_COMPRESSION, nowrap=true). */
export type RawDeflate = (data: Uint8Array) => Uint8Array

export interface ZipEntryData {
  name: string
  data: Uint8Array
}

export interface ZipWriteOptions {
  /** ZipEntry time (System.currentTimeMillis() at putNextEntry). */
  nowMs: number
  deflateRaw?: RawDeflate | null
  /** Local wall-clock fields for the DOS timestamp (ZoneId.systemDefault()). */
  localFields?: (epochMs: number) => { year: number; month: number; day: number; hour: number; minute: number; second: number }
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

/** java.util.zip.CRC32 */
export function crc32(data: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function jsLocalFields(epochMs: number) {
  const d = new Date(epochMs)
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds() }
}

/** ZipUtils.javaToDosTime (low 32 bits of javaToExtendedDosTime). */
function dosTime(epochMs: number, fields: NonNullable<ZipWriteOptions['localFields']>): number {
  const f = fields(epochMs)
  if (f.year < 1980) return ((1 << 21) | (1 << 16)) >>> 0
  return (((f.year - 1980) << 25) | (f.month << 21) | (f.day << 16) | (f.hour << 11) | (f.minute << 5) | (f.second >> 1)) >>> 0
}

class ByteSink {
  private chunks: Uint8Array[] = []
  length = 0
  u8(bytes: Uint8Array): void {
    this.chunks.push(bytes)
    this.length += bytes.length
  }
  u16(v: number): void {
    this.u8(new Uint8Array([v & 0xff, (v >>> 8) & 0xff]))
  }
  u32(v: number): void {
    this.u8(new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]))
  }
  bytes(): Uint8Array {
    const out = new Uint8Array(this.length)
    let o = 0
    for (const c of this.chunks) { out.set(c, o); o += c.length }
    return out
  }
}

const LOCSIG = 0x04034b50
const EXTSIG = 0x08074b50
const CENSIG = 0x02014b50
const ENDSIG = 0x06054b50
const USE_UTF8 = 0x800
const DATA_DESCRIPTOR = 0x8

/** Writes all entries in order and closes the archive. */
export function writeZip(entries: readonly ZipEntryData[], options: ZipWriteOptions): Uint8Array {
  const out = new ByteSink()
  const fields = options.localFields ?? jsLocalFields
  const encoder = new TextEncoder()
  const central: { name: Uint8Array; flag: number; method: number; version: number; time: number; crc: number; csize: number; size: number; offset: number }[] = []

  for (const e of entries) {
    const name = encoder.encode(e.name)
    const time = dosTime(options.nowMs, fields)
    const crc = crc32(e.data)
    const offset = out.length
    if (options.deflateRaw) {
      const compressed = options.deflateRaw(e.data)
      const flag = USE_UTF8 | DATA_DESCRIPTOR
      out.u32(LOCSIG); out.u16(20); out.u16(flag); out.u16(8); out.u32(time)
      out.u32(0); out.u32(0); out.u32(0); out.u16(name.length); out.u16(0); out.u8(name)
      out.u8(compressed)
      out.u32(EXTSIG); out.u32(crc); out.u32(compressed.length); out.u32(e.data.length)
      central.push({ name, flag, method: 8, version: 20, time, crc, csize: compressed.length, size: e.data.length, offset })
    } else {
      const flag = USE_UTF8
      out.u32(LOCSIG); out.u16(10); out.u16(flag); out.u16(0); out.u32(time)
      out.u32(crc); out.u32(e.data.length); out.u32(e.data.length); out.u16(name.length); out.u16(0); out.u8(name)
      out.u8(e.data)
      central.push({ name, flag, method: 0, version: 10, time, crc, csize: e.data.length, size: e.data.length, offset })
    }
  }

  const cenOffset = out.length
  for (const c of central) {
    out.u32(CENSIG); out.u16(c.version); out.u16(c.version); out.u16(c.flag); out.u16(c.method); out.u32(c.time)
    out.u32(c.crc); out.u32(c.csize); out.u32(c.size); out.u16(c.name.length); out.u16(0); out.u16(0)
    out.u16(0); out.u16(0); out.u32(0); out.u32(c.offset); out.u8(c.name)
  }
  const cenSize = out.length - cenOffset
  out.u32(ENDSIG); out.u16(0); out.u16(0); out.u16(central.length); out.u16(central.length)
  out.u32(cenSize); out.u32(cenOffset); out.u16(0)
  return out.bytes()
}
