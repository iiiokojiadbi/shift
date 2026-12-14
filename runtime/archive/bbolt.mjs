// Read the two bbolt metadata pages and their current bucket trees.
// bbolt stores native-endian fixed-width integers and offsets relative to each page element.
import { readSync } from 'node:fs'
import { contentID } from './records.mjs'

export const migrationMarker = Buffer.from('Shift-LMDB-v1!!!')
const boltMagic = 0xed0cdaed
const lmdbMagic = 0xbeefc0de
const pageSizes = Array.from({ length: 15 }, (_, index) => 1024 * 2 ** index)
const bucketNames = new Map([
  ['shifts-v1', 'shifts'],
  ['contents-v1', 'contents'],
  ['waiting-v1', 'waiting'],
  ['working-v1', 'working'],
])

function hasMagic(buffer, offset, magic) {
  return buffer.readUInt32LE(offset) === magic || buffer.readUInt32BE(offset) === magic
}

export function archiveFormat(fd) {
  const header = Buffer.alloc(28)
  const bytes = readSync(fd, header, 0, header.length, 0)
  if (!bytes) return 'empty'
  if (header.subarray(0, 16).equals(Buffer.from('SQLite format 3\0'))) return 'sqlite'
  if (bytes === migrationMarker.length && header.subarray(0, bytes).equals(migrationMarker)) return 'retired'
  for (const offset of [0, ...pageSizes]) {
    const count = offset === 0 ? bytes : readSync(fd, header, 0, header.length, offset)
    if (count < 20) return 'unknown'
    if (hasMagic(header, 16, boltMagic)) return 'bbolt'
    if (hasMagic(header, 16, lmdbMagic) || (count >= 28 && hasMagic(header, 24, lmdbMagic))) return 'lmdb'
  }
  return 'unknown'
}

function checked(condition, message) {
  if (!condition) throw new Error(`damaged bbolt archive: ${message}`)
}

function checksum(bytes) {
  let hash = 0xcbf29ce484222325n
  for (const byte of bytes) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n)
  return hash
}

function integers(littleEndian) {
  return littleEndian
    ? { u16: Buffer.prototype.readUInt16LE, u32: Buffer.prototype.readUInt32LE, u64: Buffer.prototype.readBigUInt64LE }
    : { u16: Buffer.prototype.readUInt16BE, u32: Buffer.prototype.readUInt32BE, u64: Buffer.prototype.readBigUInt64BE }
}

function metadata(data) {
  const valid = []
  for (const offset of [0, ...pageSizes]) {
    if (offset + 80 > data.length) break
    const bytes = data.subarray(offset + 16, offset + 80)
    if (!hasMagic(bytes, 0, boltMagic)) continue
    const endian = integers(bytes.readUInt32LE(0) === boltMagic)
    const { u32, u64 } = endian
    const pageSize = u32.call(bytes, 8)
    if (u32.call(bytes, 4) !== 2 || !pageSizes.includes(pageSize) || (offset && offset !== pageSize)) continue
    if (u64.call(bytes, 56) !== checksum(bytes.subarray(0, 56))) continue
    valid.push({ pageSize, root: u64.call(bytes, 16), end: u64.call(bytes, 40), tx: u64.call(bytes, 48), ...endian })
    if (offset) break
  }
  checked(valid.length, 'no valid metadata page')
  const [first, second] = valid
  checked(!second || first.pageSize === second.pageSize, 'metadata page sizes differ')
  return second && second.tx > first.tx ? second : first
}

function bucketReader(data, { pageSize, end, u16, u32, u64 }) {
  const visited = new Set()
  checked(end >= 4n && end <= BigInt(Math.floor(data.length / pageSize)), 'invalid high water mark')

  function page(id) {
    checked(id >= 2n && id < end && !visited.has(id), 'invalid or repeated page reference')
    const offset = Number(id) * pageSize
    const overflow = u32.call(data, offset + 12)
    checked(id + BigInt(overflow) < end && u64.call(data, offset) === id, 'invalid page extent')
    for (let index = 0n; index <= BigInt(overflow); index++) {
      checked(!visited.has(id + index), 'overlapping page extent')
      visited.add(id + index)
    }
    return data.subarray(offset, offset + (overflow + 1) * pageSize)
  }

  function readBucket(root, inline) {
    const pending = [root ? page(root) : inline]
    const rows = []
    let previous
    while (pending.length > 0) {
      const bytes = pending.pop()
      checked(bytes?.length >= 16, 'truncated page')
      const flags = u16.call(bytes, 8)
      const count = u16.call(bytes, 10)
      const elementsEnd = 16 + 16 * count
      checked([1, 2].includes(flags) && elementsEnd <= bytes.length, 'invalid page elements')

      if (flags === 1) {
        checked(root && count > 0, 'invalid branch page')
        for (let index = count - 1; index >= 0; index--) pending.push(page(u64.call(bytes, 16 + 16 * index + 8)))
        continue
      }

      for (let index = 0; index < count; index++) {
        const offset = 16 + 16 * index
        const kind = u32.call(bytes, offset)
        const start = offset + u32.call(bytes, offset + 4)
        const keyEnd = start + u32.call(bytes, offset + 8)
        const valueEnd = keyEnd + u32.call(bytes, offset + 12)
        checked(kind <= 1 && start >= elementsEnd && keyEnd > start && valueEnd <= bytes.length, 'invalid leaf element')
        const key = bytes.subarray(start, keyEnd)
        checked(!previous || Buffer.compare(previous, key) < 0, 'unordered bucket keys')
        previous = key
        rows.push({ key, kind, value: bytes.subarray(keyEnd, valueEnd) })
      }
    }
    return rows
  }
  return { readBucket, u64 }
}

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const text = bytes => decoder.decode(bytes)

function loadShift(raw) {
  const entry = JSON.parse(raw)
  // Read the original uint64 token before JavaScript rounds it to a Number.
  if (entry.completion !== undefined) {
    const digits = /"completion":\s*(\d+)/.exec(raw)?.[1]
    checked(digits, 'invalid completion sequence')
    entry.completion = BigInt(digits)
  }
  return entry
}

export function readBbolt(data) {
  const meta = metadata(data)
  const { readBucket, u64 } = bucketReader(data, meta)
  const buckets = {}
  const sequences = {}
  for (const { key, kind, value } of readBucket(meta.root)) {
    const name = bucketNames.get(text(key))
    checked(name && kind === 1 && value.length >= 16, 'unknown archive bucket')
    const root = u64.call(value, 0)
    sequences[name] = u64.call(value, 8)
    buckets[name] = new Map(
      readBucket(root, value.subarray(16)).map(row => {
        checked(row.kind === 0, 'unexpected nested bucket')
        const raw = text(row.value)
        const value = name === 'shifts' ? loadShift(raw) : name === 'working' ? JSON.parse(raw) : raw
        return [text(row.key), value]
      }),
    )
  }
  const { shifts, contents, working, waiting } = buckets
  const initialized = Boolean(shifts && contents)
  checked(initialized || !Object.keys(buckets).length, 'missing archive buckets')
  for (const [digest, body] of contents ?? []) checked(contentID(body) === digest, `content digest ${digest} differs`)
  for (const [id, entry] of shifts ?? []) {
    checked(
      /^s-[0-9a-f]{16}$/.test(id) && entry.id === id && typeof entry.key === 'string' && typeof entry.initial === 'string',
      'invalid shift identity',
    )
    checked(BigInt(`0x${id.slice(2)}`) <= sequences.shifts, 'shift ID exceeds sequence')
    checked(['pending', 'unsettled', 'complete', 'failed'].includes(entry.state) && typeof entry.about === 'string', 'invalid shift state')
    checked(entry.state !== 'complete' || (entry.completion > 0n && entry.completion <= sequences.shifts), 'invalid completion order')
    checked(entry.files && Object.values(entry.files).every(digest => contents.has(digest)), 'missing shift contents')
  }
  for (const [session, id] of waiting ?? []) checked(session && shifts.get(id)?.state === 'complete', 'invalid waiting receipt')
  for (const [, record] of working ?? []) {
    checked(/^r-[0-9a-f]{16}$/.test(record.revision) && typeof record.text === 'string', 'invalid working record')
    checked(BigInt(`0x${record.revision.slice(2)}`) <= sequences.working, 'working revision exceeds sequence')
  }
  return { buckets, sequences, initialized }
}
