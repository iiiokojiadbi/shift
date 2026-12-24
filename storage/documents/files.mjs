import { isUtf8 } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { contentID } from '../records.mjs'
import { documentFile } from './anchors.mjs'

export const format = 'shift-documents-v1'

export function physical(root, path, document = true) {
  if (
    typeof path !== 'string' ||
    (document && !documentFile(path, true)) ||
    /[\\:\0]/.test(path) ||
    path.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')
  )
    throw Error('Invalid document path')
  let file = root
  for (const part of path.split('/')) {
    file = join(file, part)
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (stat && !(stat.isFile() || stat.isDirectory())) return null
  }
  return file
}

export function fileSignature(info) {
  return [info.dev, info.ino, info.nlink, info.size, info.mtimeNs, info.ctimeNs].join(':')
}

function fileDigest(fd) {
  const hash = createHash('sha256')
  const buffer = Buffer.alloc(64 * 1024)
  for (;;) {
    const n = readSync(fd, buffer, 0, buffer.length, null)
    if (!n) return hash.digest('hex')
    hash.update(buffer.subarray(0, n))
  }
}

export function contents(file, info = lstatSync(file, { bigint: true, throwIfNoEntry: false }), digestOnly = false) {
  if (!info) return null
  if (!info.isFile() || info.nlink !== 1n) throw Error('Linked or invalid Markdown file')
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const actual = fstatSync(fd, { bigint: true })
    if (!actual.isFile() || fileSignature(actual) !== fileSignature(info) || realpathSync(file) !== file)
      throw Error('Document changed during read')
    const bytes = digestOnly ? fileDigest(fd) : readFileSync(fd)
    if (
      fileSignature(fstatSync(fd, { bigint: true })) !== fileSignature(actual) ||
      fileSignature(lstatSync(file, { bigint: true })) !== fileSignature(actual)
    )
      throw Error('Document changed during read')
    if (digestOnly) return bytes
    if (!isUtf8(bytes) || bytes.includes(0)) throw Error('Expected UTF-8 text')
    return bytes.toString('utf8')
  } finally {
    closeSync(fd)
  }
}

// Ordinary glossary reads must not populate the document editor cache.
// Older settings also accept filenames without a .md suffix.
export function glossaryText(history, path) {
  const root = realpathSync(dirname(dirname(history)))
  const file = physical(root, path, false)
  return file ? contents(file) : null
}

export function checkCache(db) {
  if (db.get('format') !== format) {
    if (db.getCount()) throw Error('Unrecognized document cache')
    db.putSync('format', format)
  }
}

export function document(db, root, request) {
  checkCache(db)
  const { file: path, revision, text } = request
  const key = `doc/${contentID(path)}`
  let current = db.get(key)
  function observe(value) {
    const digest = value === null ? null : contentID(value)
    // Keep an outstanding editor's revision when upgrading a v1 text row.
    if (!current || current.digest !== digest) {
      const same = current && current.text === value
      current = { path, revision: same ? current.revision : `d-${randomUUID()}`, digest }
      db.putSync(key, current)
    }
    return { path, revision: current.revision, text: value }
  }

  // Even an unavailable file invalidates an outstanding editor revision.
  if (request.action === 'document-read' && request.shadow) {
    const source = shadowFile(root, path)
    const observed = observe(source ? contents(source.file, source.stat) : null)
    if (request.navigation && source) observed.stamp = source.stamp
    return observed
  }
  const file = physical(root, path)
  if (!file) throw Error('Linked or invalid Markdown path')
  const base = contents(file)
  const observed = observe(base)
  if (request.action === 'document-read') return observed
  // Return a conflict instead of throwing inside the transaction. The new
  // baseline must commit even when an editor submitted an obsolete revision.
  const create = base === null && request.create === true && revision === 'new'
  if (!create && (base === null || revision !== current.revision)) return null
  if (typeof text !== 'string' || !text.trim() || text.includes('\0') || !text.isWellFormed()) throw Error('Expected nonempty UTF-8 text')
  if (base === text) return observed
  const conflict = replaceFile(root, path, file, base, text, create)
  if (conflict) {
    observe(conflict.last)
    return null
  }
  return observe(text)
}

export function replaceFile(root, path, file, base, text, create, markdown = true) {
  const temporary = join(dirname(file), `.shift-${randomUUID()}.tmp`)
  writeFileSync(temporary, text, { flag: 'wx', mode: 0o600 })
  try {
    const mode = lstatSync(file, { throwIfNoEntry: false })?.mode
    if (mode !== undefined) chmodSync(temporary, mode & 0o777)
    const actual = physical(root, path, markdown)
    if (!actual) throw Error('Linked or invalid Markdown path')
    const last = contents(actual)
    if (last !== base) return { last }
    if (create) linkSync(temporary, file)
    else renameSync(temporary, file)
  } finally {
    if (lstatSync(temporary, { throwIfNoEntry: false })) unlinkSync(temporary)
  }
}

// The archive retains only authored hints. The document cache is disposable.
// A revision covers both the exact bytes read and the last annotation transaction.
export function shadowFile(root, path) {
  if (path.split('/').some(part => /^\.(git|shift)$/i.test(part))) throw Error('Private document path')
  const file = physical(root, path)
  if (!file) return null
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false })
  if (!stat?.isFile() || stat.nlink !== 1n) return null
  const millis = ns => Number(ns / 1000000n) + Number(ns % 1000000n) / 1e6
  return { file, stat, stamp: `${millis(stat.mtimeNs)}:${stat.size}:${millis(stat.ctimeNs)}` }
}

// Absence must be established independently of the visibility and read checks.
// A link, unreadable component or directory is never proof of deletion.
export function absentAddress(history, store, path, diskKnowledge) {
  try {
    const knowledge = path.startsWith('.shift/knowledge/')
    // A legacy key with a colon has no permissible disk counterpart.
    if (knowledge && path.includes(':')) return !store.working.get(path.slice(7))
    if (knowledge && diskKnowledge !== true && !diskKnowledge?.includes(path) && store.working.get(path.slice(7))) return false
    const file = physical(realpathSync(dirname(dirname(history))), path, !knowledge)
    if (file) lstatSync(file)
  } catch (error) {
    return error.code === 'ENOENT'
  }
  return false
}

export function knowledgeContents(history, path) {
  const file = physical(realpathSync(dirname(dirname(history))), path, false)
  return file ? contents(file) : null
}

export const cleanupConflict = 'Revision conflict. Preview Shadow Docs cleanup again.'

export const settingsPath = '.shift/settings.toml'

export function checkSettings(root, expected, conflict = cleanupConflict) {
  const file = physical(root, settingsPath, false)
  if (!file || contents(file) !== expected) throw conflict instanceof Error ? conflict : Error(conflict)
  return file
}
