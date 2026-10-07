// java.util.zip.ZipInputStream / ZipOutputStream equivalents for the `.bsebackup` payload.
//
// Reader: walks local headers sequentially exactly like ZipInputStream — no central directory
// needed, the first non-LOC signature (or a short header) ends the archive, a DEFLATED entry's end
// is found by inflating it (RFC 1951 inflater below), an EXT data descriptor (flag bit 3, what
// Android's ZipOutputStream writes) is read after the data, and sizes/CRC are verified with the
// java.util.zip messages. Malformed data -> ZipException, truncated data -> EOFException.
//
// Writer: STORED or DEFLATED (CompressionStream 'deflate-raw' when the runtime has it) entries with
// sizes and CRC in the local header, UTF-8 names (flag 0x800), then a central directory and EOCD —
// a plain archive java.util.zip.ZipInputStream reads.
import { EOFException, ZipException } from './UserBackupModels'

const LOCSIG = 0x04034b50
const EXTSIG = 0x08074b50
const CENSIG = 0x02014b50
const ENDSIG = 0x06054b50
export const STORED = 0
export const DEFLATED = 8

// --- CRC-32 --------------------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

export function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

// --- Inflate (RFC 1951) ----------------------------------------------------------------------------

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258]
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0]
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577]
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13]
const CLEN_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]

/** Lookup table indexed by the next `bits` input bits (LSB first): entry = symbol << 4 | length. */
interface Huffman { table: Uint32Array; bits: number }

function buildHuffman(lengths: ArrayLike<number>, count: number, what: string): Huffman {
  let maxLen = 0
  const blCount = new Array<number>(16).fill(0)
  for (let i = 0; i < count; i++) {
    blCount[lengths[i]]++
    if (lengths[i] > maxLen) maxLen = lengths[i]
  }
  blCount[0] = 0
  // Over-subscribed code sets are invalid (zlib: "invalid ... set").
  let left = 1
  for (let len = 1; len <= 15; len++) {
    left = left * 2 - blCount[len]
    if (left < 0) throw new ZipException(`invalid ${what}`)
  }
  const bits = Math.max(maxLen, 1)
  const table = new Uint32Array(1 << bits)
  const nextCode = new Array<number>(16).fill(0)
  let code = 0
  for (let len = 1; len <= 15; len++) {
    code = (code + blCount[len - 1]) << 1
    nextCode[len] = code
  }
  for (let sym = 0; sym < count; sym++) {
    const len = lengths[sym]
    if (len === 0) continue
    let c = nextCode[len]++
    let rev = 0
    for (let i = 0; i < len; i++) { rev = (rev << 1) | (c & 1); c >>>= 1 }
    for (let r = rev; r < table.length; r += 1 << len) table[r] = (sym << 4) | len
  }
  return { table, bits }
}

const FIXED_LIT: Huffman = (() => {
  const l = new Array<number>(288)
  for (let i = 0; i < 144; i++) l[i] = 8
  for (let i = 144; i < 256; i++) l[i] = 9
  for (let i = 256; i < 280; i++) l[i] = 7
  for (let i = 280; i < 288; i++) l[i] = 8
  return buildHuffman(l, 288, 'literal/lengths set')
})()
const FIXED_DIST: Huffman = buildHuffman(new Array<number>(30).fill(5), 30, 'distances set')

class GrowableBytes {
  buf: Uint8Array
  length = 0
  constructor(initial: number, private readonly limit: number, private readonly onLimit: () => never) {
    this.buf = new Uint8Array(Math.max(64, Math.min(initial, limit + 1)))
  }
  ensure(extra: number): void {
    const need = this.length + extra
    if (need > this.limit) this.onLimit()
    if (need <= this.buf.length) return
    let cap = this.buf.length * 2
    while (cap < need) cap *= 2
    const next = new Uint8Array(cap)
    next.set(this.buf.subarray(0, this.length))
    this.buf = next
  }
  bytes(): Uint8Array { return this.buf.slice(0, this.length) }
}

/**
 * Inflate one raw DEFLATE stream starting at [start]. Returns the output and the offset of the
 * first byte after the stream (the final block's last byte), like Inflater.getBytesRead().
 * Output beyond [limit] bytes calls [onLimit] (which throws) — the Bounded*Stream checks.
 */
export function inflateRaw(input: Uint8Array, start: number, limit = Number.MAX_SAFE_INTEGER, onLimit: () => never = () => { throw new ZipException('inflated size limit exceeded') }): { output: Uint8Array; end: number } {
  let pos = start
  let bitBuf = 0
  let bitCnt = 0
  const out = new GrowableBytes((input.length - start) * 3, limit, onLimit)
  const eof = () => new EOFException('Unexpected end of ZLIB input stream')

  const need = (n: number) => {
    while (bitCnt < n) {
      if (pos >= input.length) throw eof()
      bitBuf |= input[pos++] << bitCnt
      bitCnt += 8
    }
  }
  const bitsOf = (n: number): number => {
    if (n === 0) return 0
    need(n)
    const v = bitBuf & ((1 << n) - 1)
    bitBuf >>>= n
    bitCnt -= n
    return v
  }
  const decode = (h: Huffman): number => {
    // Fill up to h.bits without running past the input; a short final code is still decodable.
    while (bitCnt < h.bits && pos < input.length) {
      bitBuf |= input[pos++] << bitCnt
      bitCnt += 8
    }
    const entry = h.table[bitBuf & ((1 << h.bits) - 1)]
    const len = entry & 15
    if (len === 0) throw new ZipException('invalid code -- missing end-of-block')
    if (len > bitCnt) throw eof()
    bitBuf >>>= len
    bitCnt -= len
    return entry >>> 4
  }

  let final = 0
  do {
    final = bitsOf(1)
    const type = bitsOf(2)
    if (type === 0) {
      // Align to the byte boundary, handing back whole bytes a Huffman lookahead prefetched.
      pos -= bitCnt >> 3
      bitBuf = 0
      bitCnt = 0
      if (pos + 4 > input.length) throw eof()
      const len = input[pos] | (input[pos + 1] << 8)
      const nlen = input[pos + 2] | (input[pos + 3] << 8)
      pos += 4
      if (len !== (~nlen & 0xffff)) throw new ZipException('invalid stored block lengths')
      if (pos + len > input.length) throw eof()
      out.ensure(len)
      out.buf.set(input.subarray(pos, pos + len), out.length)
      out.length += len
      pos += len
    } else if (type === 1 || type === 2) {
      let lit = FIXED_LIT
      let dist = FIXED_DIST
      if (type === 2) {
        const hlit = bitsOf(5) + 257
        const hdist = bitsOf(5) + 1
        const hclen = bitsOf(4) + 4
        if (hlit > 286 || hdist > 30) throw new ZipException('too many length or distance symbols')
        const clens = new Array<number>(19).fill(0)
        for (let i = 0; i < hclen; i++) clens[CLEN_ORDER[i]] = bitsOf(3)
        const clh = buildHuffman(clens, 19, 'code lengths set')
        const lens = new Array<number>(hlit + hdist).fill(0)
        let i = 0
        while (i < hlit + hdist) {
          const sym = decode(clh)
          if (sym < 16) { lens[i++] = sym; continue }
          let repeat: number
          let value = 0
          if (sym === 16) {
            if (i === 0) throw new ZipException('invalid bit length repeat')
            value = lens[i - 1]
            repeat = 3 + bitsOf(2)
          } else if (sym === 17) repeat = 3 + bitsOf(3)
          else repeat = 11 + bitsOf(7)
          if (i + repeat > hlit + hdist) throw new ZipException('invalid bit length repeat')
          while (repeat-- > 0) lens[i++] = value
        }
        if (lens[256] === 0) throw new ZipException('invalid code -- missing end-of-block')
        lit = buildHuffman(lens.slice(0, hlit), hlit, 'literal/lengths set')
        dist = buildHuffman(lens.slice(hlit), hdist, 'distances set')
      }
      for (;;) {
        const sym = decode(lit)
        if (sym < 256) {
          out.ensure(1)
          out.buf[out.length++] = sym
        } else if (sym === 256) {
          break
        } else {
          const li = sym - 257
          if (li >= 29) throw new ZipException('invalid literal/length code')
          const length = LEN_BASE[li] + bitsOf(LEN_EXTRA[li])
          const di = decode(dist)
          if (di >= 30) throw new ZipException('invalid distance code')
          const distance = DIST_BASE[di] + bitsOf(DIST_EXTRA[di])
          if (distance > out.length) throw new ZipException('invalid distance too far back')
          out.ensure(length)
          const b = out.buf
          let from = out.length - distance
          for (let k = 0; k < length; k++) b[out.length++] = b[from++]
        }
      }
    } else {
      throw new ZipException('invalid block type')
    }
  } while (!final)
  // Give back whole bytes that were only peeked.
  return { output: out.bytes(), end: pos - (bitCnt >> 3) }
}

// --- ZipInputStream ------------------------------------------------------------------------------

export interface ZipEntry {
  name: string
  method: number
  flag: number
  crc: number
  compressedSize: number
  size: number
  readonly isDirectory: boolean
}

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8)
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0
const hex = (n: number) => '0x' + n.toString(16)

export class ZipInputStream {
  private pos = 0
  private entry: ZipEntry | null = null
  private dataStart = 0
  private entryData: Uint8Array | null = null
  private readonly utf8 = new TextDecoder('utf-8')

  constructor(private readonly input: Uint8Array) {}

  /** ZipInputStream.getNextEntry: closes the current entry first; null at the end of the entries. */
  nextEntry(): ZipEntry | null {
    if (this.entry != null) this.closeEntry()
    const b = this.input
    if (this.pos + 30 > b.length) return null
    if (u32(b, this.pos) !== LOCSIG) return null
    const flag = u16(b, this.pos + 6)
    if ((flag & 1) === 1) throw new ZipException('encrypted ZIP entry not supported')
    const method = u16(b, this.pos + 8)
    const nameLen = u16(b, this.pos + 26)
    const extraLen = u16(b, this.pos + 28)
    let p = this.pos + 30
    if (p + nameLen > b.length) throw new EOFException()
    const name = this.utf8.decode(b.subarray(p, p + nameLen))
    p += nameLen
    if (p + extraLen > b.length) throw new EOFException()
    p += extraLen
    let crc = 0
    let compressedSize = 0
    let size = 0
    if ((flag & 8) === 8) {
      if (method !== DEFLATED) throw new ZipException('only DEFLATED entries can have EXT descriptor')
    } else {
      crc = u32(b, this.pos + 14)
      compressedSize = u32(b, this.pos + 18)
      size = u32(b, this.pos + 22)
    }
    if (method !== STORED && method !== DEFLATED) throw new ZipException(`invalid compression method`)
    this.dataStart = p
    this.entryData = null
    this.entry = { name, method, flag, crc, compressedSize, size, get isDirectory() { return name.endsWith('/') } }
    return this.entry
  }

  /**
   * Read the whole current entry (verified). More than [limit] bytes calls [onLimit] — the
   * BoundedInputStream / copyBounded checks of UserBackupManager.
   */
  readEntry(limit = Number.MAX_SAFE_INTEGER, onLimit?: () => never): Uint8Array {
    const e = this.entry
    if (e == null) throw new ZipException('no current ZIP entry')
    if (this.entryData != null) return new Uint8Array(0)
    const b = this.input
    let data: Uint8Array
    let end: number
    const exceeded: () => never = onLimit ?? (() => { throw new ZipException('entry too large') })
    if (e.method === STORED) {
      if (this.dataStart + e.size > b.length) throw new EOFException('Unexpected end of ZLIB input stream')
      if (e.size > limit) exceeded()
      data = b.slice(this.dataStart, this.dataStart + e.size)
      end = this.dataStart + e.size
      if (e.compressedSize !== e.size) {
        throw new ZipException(`invalid entry size (expected ${e.size} but got ${e.compressedSize} bytes)`)
      }
    } else {
      const inflated = inflateRaw(b, this.dataStart, limit, exceeded)
      data = inflated.output
      end = inflated.end
      const bytesRead = end - this.dataStart
      if ((e.flag & 8) === 8) {
        if (end + 4 > b.length) throw new EOFException()
        let d = end
        const sig = u32(b, d)
        if (sig === EXTSIG) {
          if (d + 16 > b.length) throw new EOFException()
          e.crc = u32(b, d + 4); e.compressedSize = u32(b, d + 8); e.size = u32(b, d + 12)
          d += 16
        } else {
          if (d + 12 > b.length) throw new EOFException()
          e.crc = sig; e.compressedSize = u32(b, d + 4); e.size = u32(b, d + 8)
          d += 12
        }
        end = d
      }
      if (e.size !== data.length) {
        throw new ZipException(`invalid entry size (expected ${e.size} but got ${data.length} bytes)`)
      }
      if (e.compressedSize !== bytesRead) {
        throw new ZipException(`invalid entry compressed size (expected ${e.compressedSize} but got ${bytesRead} bytes)`)
      }
    }
    const actual = crc32(data)
    if (actual !== e.crc) throw new ZipException(`invalid entry CRC (expected ${hex(e.crc)} but got ${hex(actual)})`)
    this.entryData = data
    this.pos = end
    return data
  }

  /** ZipInputStream.closeEntry: consume (and verify) whatever is left of the current entry. */
  closeEntry(): void {
    if (this.entry == null) return
    if (this.entryData == null) this.readEntry()
    this.entry = null
    this.entryData = null
  }
}

// --- ZipOutputStream -----------------------------------------------------------------------------

export interface ZipWriteEntry {
  name: string
  data: Uint8Array
  /** DEFLATED is honored when the runtime has CompressionStream('deflate-raw'); otherwise STORED. */
  method: typeof STORED | typeof DEFLATED
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array | null> {
  const CS = (globalThis as { CompressionStream?: new (format: string) => TransformStream<Uint8Array, Uint8Array> }).CompressionStream
  if (!CS) return null
  let cs: TransformStream<Uint8Array, Uint8Array>
  try { cs = new CS('deflate-raw') } catch { return null }
  // Feed the transform directly: Blob.stream()/Response are not available in every runtime.
  const writer = cs.writable.getWriter()
  const written = writer.write(data).then(() => writer.close())
  const reader = cs.readable.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    total += value.length
  }
  await written
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length }
  return out
}

/** MS-DOS date/time of a local wall-clock instant (ZipEntry's default time). */
function dosDateTime(date: Date): { time: number; date: number } {
  const year = date.getFullYear()
  if (year < 1980) return { time: 0, date: (1 << 5) | 1 }
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  }
}

/** Build a complete archive from [entries] in order. */
export async function writeZip(entries: readonly ZipWriteEntry[], now: Date = new Date()): Promise<Uint8Array> {
  const enc = new TextEncoder()
  const dos = dosDateTime(now)
  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const e of entries) {
    const name = enc.encode(e.name)
    const crc = crc32(e.data)
    let method: number = STORED
    let body = e.data
    if (e.method === DEFLATED) {
      const compressed = await deflateRaw(e.data)
      if (compressed != null) { method = DEFLATED; body = compressed }
    }
    const local = new Uint8Array(30)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, LOCSIG, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x800, true); lv.setUint16(8, method, true)
    lv.setUint16(10, dos.time, true); lv.setUint16(12, dos.date, true); lv.setUint32(14, crc, true)
    lv.setUint32(18, body.length, true); lv.setUint32(22, e.data.length, true); lv.setUint16(26, name.length, true)
    parts.push(local, name, body)
    const cen = new Uint8Array(46)
    const cv = new DataView(cen.buffer)
    cv.setUint32(0, CENSIG, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x800, true)
    cv.setUint16(10, method, true); cv.setUint16(12, dos.time, true); cv.setUint16(14, dos.date, true)
    cv.setUint32(16, crc, true); cv.setUint32(20, body.length, true); cv.setUint32(24, e.data.length, true)
    cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true)
    central.push(cen, name)
    offset += local.length + name.length + body.length
  }
  const cenSize = central.reduce((s, p) => s + p.length, 0)
  const endRec = new Uint8Array(22)
  const ev = new DataView(endRec.buffer)
  ev.setUint32(0, ENDSIG, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true)
  ev.setUint32(12, cenSize, true); ev.setUint32(16, offset, true)
  const all = [...parts, ...central, endRec]
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0))
  let o = 0
  for (const p of all) { out.set(p, o); o += p.length }
  return out
}
