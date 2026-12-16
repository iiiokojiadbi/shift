// The working tree owns the file. The SQLite writer lock serializes participating
// editors, and a fresh disk read reconciles external edits and interrupted commits.
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { contentID } from './records.mjs'
import { openStore } from './store.mjs'

const format = 'shift-documents-v1'

function physical(root, path) {
  if (
    typeof path !== 'string' ||
    !path.endsWith('.md') ||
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

function contents(file, info = lstatSync(file, { throwIfNoEntry: false })) {
  if (!info) return null
  if (!info.isFile() || info.nlink !== 1) throw Error('Linked or invalid Markdown file')
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const actual = fstatSync(fd)
    if (!actual.isFile() || actual.nlink !== 1 || actual.dev !== info.dev || actual.ino !== info.ino)
      throw Error('Document changed during read')
    const text = readFileSync(fd, 'utf8')
    if (/[\0\ufffd]/.test(text)) throw Error('Expected UTF-8 Markdown')
    return text
  } finally {
    closeSync(fd)
  }
}

function document(db, root, request) {
  if (db.get('format') !== format) {
    if (db.getCount()) throw Error('Unrecognized document cache')
    db.putSync('format', format)
  }
  const { file: path, revision, text } = request
  const file = physical(root, path)
  if (!file) throw Error('Linked or invalid Markdown path')
  const key = `doc/${contentID(path)}`
  let current = db.get(key)
  function observe(value) {
    if (!current || current.text !== value) {
      current = { path, revision: `d-${randomUUID()}`, text: value }
      db.putSync(key, current)
    }
    return current
  }

  const base = contents(file)
  observe(base)
  if (request.action === 'document-read') return current
  // Return a conflict instead of throwing inside the transaction. The new
  // baseline must commit even when an editor submitted an obsolete revision.
  if (base === null || revision !== current.revision) return null
  if (typeof text !== 'string' || !text.trim() || /[\0\ufffd]/.test(text)) throw Error('Expected nonempty UTF-8 Markdown')
  if (base === text) return current
  const temporary = join(dirname(file), `.shift-${randomUUID()}.tmp`)
  writeFileSync(temporary, text, { flag: 'wx', mode: 0o600 })
  try {
    const mode = lstatSync(file, { throwIfNoEntry: false })?.mode
    if (mode !== undefined) chmodSync(temporary, mode & 0o777)
    const actual = physical(root, path)
    if (!actual) throw Error('Linked or invalid Markdown path')
    const last = contents(actual)
    if (last !== base) {
      observe(last)
      return null
    }
    renameSync(temporary, file)
  } finally {
    if (lstatSync(temporary, { throwIfNoEntry: false })) unlinkSync(temporary)
  }
  return observe(text)
}

export async function documentCall(history, request) {
  const dir = dirname(history)
  if (!lstatSync(dir).isDirectory()) throw Error('Expected a private directory')
  const root = realpathSync(dirname(dir))
  if (!physical(root, request.file)) throw Error('Linked or invalid Markdown path')
  const path = join(dir, 'documents.db')
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (info && !info.isFile()) throw Error('Invalid document cache')
  const db = openStore(path)
  try {
    return db.transactionSync(() => document(db, root, request))
  } finally {
    await db.close()
  }
}

// The archive retains only authored hints. The document cache is disposable.
// A revision covers both the exact bytes read and the last annotation transaction.
function shadowFile(root, path) {
  if (path.split('/').some(part => /^\.(git|shift)$/i.test(part))) throw Error('Private document path')
  const file = physical(root, path)
  if (!file) return null
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.nlink !== 1) return null
  return { file, stat, stamp: `${stat.mtimeMs}:${stat.size}:${stat.ctimeMs}` }
}
const shadowKey = path => 'shadow:' + contentID(path)

function annotation(store, path) {
  const saved = store?.proof?.(shadowKey(path))
  if (saved && saved.path !== path) throw Error('Invalid Shadow Docs record')
  return saved ?? { path, versions: [], revision: '' }
}

function sourceAt(root, source, record) {
  const text = contents(source.file, source.stat)
  if (text === null) throw Error('Document removed')
  const digest = contentID(root + '\0' + text)
  const revision = 'a-' + contentID(JSON.stringify([record.path, digest, record.revision]))
  const current = record.versions.find(row => row.digest === digest)
  return { text, digest, revision, current }
}

export function shadowOperation(history, store, r) {
  const root = realpathSync(dirname(dirname(history)))
  if (r.action === 'shadow-list') {
    const entries = {}
    let bytes = 0
    for (const [i, path] of r.paths.entries()) {
      // Keep a batch within the transport buffer even for a large documentation tree.
      if (bytes >= 4 * 1024 * 1024) return { entries, next: i }
      const record = annotation(store, path)
      try {
        const source = shadowFile(root, path)
        if (!source) continue
        const entry = { stamp: source.stamp + '#' + record.revision }
        if (!r.stampsOnly) {
          const { current, text } = sourceAt(root, source, record)
          entry.text = text
          bytes += source.stat.size
          if (current) entry.hints = current.hints
        }
        entries[path] = entry
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') entries[path] = { stamp: 'unavailable' }
      }
    }
    return { entries }
  }
  const { file: path } = r
  const source = shadowFile(root, path)
  if (!source) throw Error('Expected an independent Markdown file')
  const record = annotation(store, path)
  const { text, digest, revision, current } = sourceAt(root, source, record)
  const hints = current?.hints ?? { description: '', sections: [] }
  if (r.action === 'shadow-inspect')
    return { text, revision, hints, previous: record.versions.filter(row => row !== current).map(row => row.hints) }
  if (r.revision !== revision) throw Error('Revision conflict: reread the document and inspect its annotations again.')
  if (/[\r\n\0]/.test(r.section + r.text)) throw Error('Use one line per navigation hint.')
  const value = r.text.trim()
  if (/<!--\s*\/?shift:docs/.test(value)) throw Error('Reserved map marker in navigation hint.')
  const next = { ...hints }
  if (!r.section) next.description = value
  else {
    next.sections = hints.sections.filter(row => row.title !== r.section)
    if (value) next.sections.push({ title: r.section, summary: value })
  }
  const versions = record.versions.filter(row => row !== current)
  if (next.description || next.sections.length) versions.unshift({ digest, hints: next })
  const updated = { path, revision: randomUUID(), versions }
  store.setProof(shadowKey(path), updated)
  return { revision: 'a-' + contentID(JSON.stringify([path, digest, updated.revision])) }
}
