// The working tree owns the file. The SQLite writer lock serializes participating
// editors, and a fresh disk read reconciles external edits and interrupted commits.
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { anchorIndex, managedNavigation } from './anchors.mjs'
import { contentID } from './records.mjs'
import { openStore } from './store.mjs'

const format = 'shift-documents-v1'

function physical(root, path, markdown = true) {
  if (
    typeof path !== 'string' ||
    (markdown && !path.endsWith('.md')) ||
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
    if (!actual.isFile() || actual.nlink !== 1 || actual.dev !== info.dev || actual.ino !== info.ino || realpathSync(file) !== file)
      throw Error('Document changed during read')
    const text = readFileSync(fd, 'utf8')
    if (/[\0\ufffd]/.test(text)) throw Error('Expected UTF-8 Markdown')
    return text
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
  const create = base === null && request.create === true && revision === 'new'
  if (!create && (base === null || revision !== current.revision)) return null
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
    if (create) linkSync(temporary, file)
    else renameSync(temporary, file)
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

// Prefer a snapshot of this exact version. Otherwise only the last local
// version may supply anchors. An empty version also records intentional removal.
function navigation(root, record, source) {
  const tree = contentID(root)
  const base = source.current ?? record.versions.find(row => row.tree === tree)
  const saved = base?.hints ?? { description: '', sections: [] }
  const hints = { description: source.current?.hints.description ?? '', sections: [] }
  if (record.managed?.includes(tree)) hints.managed = true
  const positions = []
  let index
  const anchors = () => (index ??= anchorIndex(source.text))
  for (const row of saved.sections) {
    const { title, summary, virtual } = row
    if (!row.anchor && source.current) {
      hints.sections.push({ title, summary })
      continue
    }
    const { verified, ...match } =
      row.source === source.digest
        ? { verified: true, location: 'exact', first: row.anchor.first, after: row.anchor.after }
        : anchors().locate(row)
    const state = verified ? (summary ? 'verified' : 'empty') : 'review'
    positions.push({ title, virtual, state, ...match, ...(!verified && summary ? { unverified: summary } : {}) })
    if (verified) hints.sections.push({ title, summary, ...(virtual ? { first: match.first, after: match.after } : {}) })
  }
  return { tree, saved, hints, positions, anchors }
}

function previousHints({ hints }) {
  return { description: hints.description, sections: hints.sections.map(({ title, summary }) => ({ title, summary })) }
}

export function shadowOperation(history, store, r) {
  const root = realpathSync(dirname(dirname(history)))
  if (r.action === 'shadow-preview' || r.action === 'shadow-import') return importManaged(root, store, r)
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
          const snapshot = sourceAt(root, source, record)
          entry.text = snapshot.text
          bytes += source.stat.size
          if (record.versions.length || record.managed) entry.hints = navigation(root, record, snapshot).hints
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
  const snapshot = sourceAt(root, source, record)
  const { text, digest, revision, current } = snapshot
  const { tree, saved, hints, positions, anchors } = navigation(root, record, snapshot)
  if (r.action === 'shadow-inspect')
    return { text, revision, hints, positions, previous: record.versions.filter(row => row !== current).map(previousHints) }
  if (r.revision !== revision) throw Error('Revision conflict: reread the document and inspect its annotations again.')
  if (/[\r\n\0]/.test(r.section + r.text)) throw Error('Use one line per navigation hint.')
  const value = r.text.trim()
  if (/<!--\s*\/?shift:docs/.test(value)) throw Error('Reserved map marker in navigation hint.')
  const title = r.section
  const next = { description: hints.description, sections: saved.sections.filter(row => row.anchor || current) }
  if (!title) {
    if (r.lines) throw Error('Supply a virtual section title with lines.')
    next.description = value
  } else {
    if (!title.trim() || title.trim() !== title || (r.lines && /<!--|\\$/.test(title))) throw Error('Invalid section title.')
    const old = next.sections.find(row => row.title === title)
    next.sections = next.sections.filter(row => row !== old)
    if (r.lines === 'remove') {
      if (!old?.virtual || value) throw Error('Remove an existing virtual section with an empty replacement.')
    } else {
      if (old?.virtual && !r.lines) throw Error('Supply the current lines for a virtual section, or "remove".')
      if (value || r.lines)
        next.sections.push({
          title,
          summary: value,
          source: digest,
          anchor: anchors().capture(title, r.lines),
          ...(r.lines ? { virtual: true } : {}),
        })
    }
  }
  const versions = record.versions.filter(row => row !== current)
  versions.unshift({ digest, tree, hints: next })
  const updated = { ...record, revision: randomUUID(), versions }
  store.setProof(shadowKey(path), updated)
  return { revision: 'a-' + contentID(JSON.stringify([path, digest, updated.revision])) }
}

// Rebuild the preview under the same SQLite writer as the commit. A single
// conflict prevents all writes. Per-tree receipts protect subsequent removals.
function importManaged(root, store, request) {
  const tree = contentID(root)
  const reports = []
  const changes = []
  const revisions = []
  for (const path of request.paths) {
    const record = annotation(store, path)
    const file = shadowFile(root, path)
    if (!file) throw Error('Document selection changed. Preview again.')
    const snapshot = sourceAt(root, file, record)
    revisions.push([path, snapshot.revision])
    const { description, sections, archived, pins } = managedNavigation(snapshot.text)
    const report = { path, description, sections, archived, pins }
    reports.push(report)
    if (record.managed?.includes(tree)) {
      report.status = 'already imported'
      continue
    }
    const { saved, anchors } = navigation(root, record, snapshot)
    const next = { description: saved.description || description, sections: [...saved.sections] }
    const conflicts = []
    if (description && saved.description && description !== saved.description) conflicts.push('description')
    if (/<!--\s*\/?shift:docs/.test(description)) conflicts.push('reserved marker')
    for (const { title, summary } of sections) {
      try {
        if (!title || /<!--\s*\/?shift:docs/.test(title + summary)) throw Error('Invalid heading or hint')
        const old = next.sections.find(row => row.title === title)
        if (old && (old.summary !== summary || old.virtual)) throw Error('Different private hint')
        if (!old) next.sections.push({ title, summary, source: snapshot.digest, anchor: anchors().capture(title) })
      } catch (error) {
        conflicts.push(`${title}: ${error.message}`)
      }
    }
    // Never promote a previous description or a stale section to a new file version.
    if (!snapshot.current && (saved.description || saved.sections.length)) conflicts.push('previous version')
    if (conflicts.length) {
      report.conflicts = conflicts
      continue
    }
    report.status = 'ready'
    const versions = record.versions.filter(row => row !== snapshot.current)
    versions.unshift({ digest: snapshot.digest, tree, hints: next })
    changes.push({ ...record, versions, managed: [...(record.managed ?? []), tree], revision: randomUUID() })
  }
  const revision = contentID(JSON.stringify(revisions))
  if (request.action === 'shadow-preview') return { revision, documents: reports }
  if (request.revision !== revision) throw Error('Revision conflict. Preview Shadow Docs again.')
  if (reports.some(row => row.conflicts)) throw Error('Resolve conflicts in the Shadow Docs preview first.')
  for (const row of changes) store.setProof(shadowKey(row.path), row)
  return { imported: changes.length, skipped: reports.length - changes.length }
}
