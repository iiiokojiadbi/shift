import { lstatSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { characterCount, outlineText, shadowMode, shadowShape } from './anchors.mjs'
import { localAdvice, navigation, sourceAt } from './annotations.mjs'
import { absentAddress, checkCache, fileSignature, format, shadowFile } from './document-files.mjs'
import { contentID } from './records.mjs'
import { openStore } from './store.mjs'

function cacheForMap(history) {
  const path = join(dirname(history), 'documents.db')
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (info && !info.isFile()) return
  return openStore(path, false, { busyTimeout: 40 })
}

// A second edit in the same filesystem tick can leave size and time unchanged.
// Trust a signature only after a read made outside that window. Never refresh
// an access time on hits or stamp a failed read as clean.
const tick = 2000

// Includes file and outline sizes measured with o200k_base. Bump when either representation changes.
const indexVersion = 12

// Keep large outlines off SQLite overflow pages as far as possible. A scan
// looks up adjacent keys repeatedly, even when none of the Markdown changed.
function packShape(data) {
  const json = JSON.stringify(data)
  return json.length < 1024 ? data : Buffer.from(Bun.zstdCompressSync(json)).toString('base64')
}

function unpackShape(saved) {
  return typeof saved === 'string' ? JSON.parse(Buffer.from(Bun.zstdDecompressSync(Buffer.from(saved, 'base64'))).toString()) : saved
}

// Persist only the verified ranges. For pinned documents even a warm hit
// checks the live bytes before quoting them, reusing the outline on a match.
function withPassages(data, snapshot) {
  const ranges = data.hints?.sections.filter(row => row.pin)
  if (!ranges?.length) return data
  const lines = snapshot.text.split(/\r?\n/)
  const pins = ranges.map(({ title, first, after }) => ({ section: title, text: lines.slice(first, after).join('\n'), virtual: true }))
  return { ...data, hints: { ...data.hints, pins } }
}

function projectedEntry(db, updates, root, source, record) {
  const key = contentID(record.path)
  const statKey = 'shadow-stat/' + key
  const shapeKey = 'shadow-shape/' + key
  const checked = Date.now()
  const signature = fileSignature(source.stat)
  const trusted = Math.max(Number(source.stat.mtimeMs), Number(source.stat.ctimeMs)) < checked - tick
  const tree = contentID(root)
  let previous, data
  try {
    // A concurrent publisher must not pair an old signature with a newer outline.
    db?.read(() => {
      const row = db.get(statKey)
      if (row?.version !== indexVersion || row.tree !== tree || row.annotation !== record.revision) return
      data = unpackShape(db.get(shapeKey))
      if (data?.shape && Array.isArray(data.shape.boundaries)) previous = row
    })
  } catch {
    previous = undefined
  }
  if (
    previous?.trusted &&
    trusted &&
    previous.signature === signature &&
    checked >= previous.checked &&
    !data.hints?.sections.some(row => row.pin)
  )
    return data
  const snapshot = sourceAt(root, source, record)
  const { digest } = snapshot
  if (previous?.digest !== digest) {
    const hints = record.versions.length || record.managed || record.selection ? navigation(root, record, snapshot).hints : undefined
    const shape = shadowShape(snapshot.text, hints?.managed, shadowMode(record.path))
    data = { shape, ...(hints ? { hints } : {}) }
    try {
      const { tokens } = require('./tokens.mjs')
      const size = text => ({ characters: characterCount(text), tokens: tokens(text) })
      data.sizes = { file: size(snapshot.text), outline: size(outlineText(record.path, shape, hints)) }
    } catch {
      // Tokenizer availability must not decide whether a document exists.
      return withPassages(data, snapshot)
    }
    if (db) {
      try {
        updates.set(shapeKey, packShape(data))
      } catch {
        // Never advance the signature without its matching outline.
        return withPassages(data, snapshot)
      }
    }
  }
  if (
    !previous ||
    previous.signature !== signature ||
    previous.trusted !== trusted ||
    previous.digest !== digest ||
    checked < previous.checked
  )
    updates.set(statKey, { version: indexVersion, tree, annotation: record.revision, signature, trusted, checked, digest })
  return withPassages(data, snapshot)
}

export function shadowMap(history, records, cache, sameDirectory, missing) {
  const present = sameDirectory()
  const root = realpathSync(dirname(dirname(history)))
  const entries = {}
  const updates = new Map()
  let db
  let generation
  let bytes = 0
  let next
  try {
    if (present && cache) {
      try {
        db = cacheForMap(history)
        if (db) {
          generation = db.revision()
          if (db.get('format') !== format && db.getCount()) throw Error('Unknown cache')
        }
      } catch {
        db?.close()
        db = undefined
      }
    }
    for (const [i, record] of records.entries()) {
      if (bytes >= 4 * 1024 * 1024) {
        next = i
        break
      }
      const path = record.path
      try {
        const source = shadowFile(root, path)
        if (!source) {
          if (record.revision) missing?.push(record)
          continue
        }
        const data = projectedEntry(db, updates, root, source, record)
        const entry = { stamp: source.stamp + '#' + record.revision, ...data }
        entries[path] = entry
        bytes += Buffer.byteLength(JSON.stringify(entry))
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') entries[path] = { stamp: 'unavailable' }
      }
    }
    if (db && updates.size && sameDirectory()) {
      try {
        db.transactionSync(() => {
          if (db.revision() !== generation) return
          checkCache(db)
          for (const [key, value] of updates) db.putSync(key, value)
        })
      } catch {
        // A busy or unavailable cache must never prevent a live observation.
      }
    }
    if (!missing?.length) return { entries, next }
    const tree = contentID(root)
    const absent = missing.filter(row => localAdvice(row, tree) && absentAddress(history, null, row.path))
    return { entries, next, missing: absent.map(row => [row.path, row.revision]) }
  } finally {
    db?.close()
  }
}
