import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { annotationIndex, annotationReport, prepareAnnotation } from './annotations.mjs'
import { commitWrite, report, retryIfNeeded } from './backup/operations.mjs'
import { contextCall } from './context.mjs'
import { addressOperation } from './documents/addresses.mjs'
import { shadowRecords } from './documents/annotations.mjs'
import { shadowMap } from './documents/cache.mjs'
import { checkoutGuard } from './documents/checkout.mjs'
import { glossaryText, physical } from './documents/files.mjs'
import { documentCall, shadowOperation } from './documents/operations.mjs'
import { mapEntries } from './map-entries.mjs'
import { historyAccess, missingArchive, transact } from './operations.mjs'
import { draftOperation } from './records.mjs'
import { globalNote, ownerSkills, rememberSkills, skillReport, skillView } from './skills.mjs'
import { prepareSource, sourceIndex, sourceReport } from './sources.mjs'
import { requireReady } from './sqlite.mjs'
import { archiveStore, openStore, publishArchive, readStore } from './store.mjs'

function request(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('expected an archive request object')
  const r = {}
  for (const key of [
    'action',
    'before',
    'origin',
    'text',
    'revision',
    'file',
    'compare',
    'session',
    'letterSession',
    'channel',
    'boundary',
    'delivery',
    'board',
    'query',
    'topic',
    'document',
    'section',
    'lines',
    'sectionAlias',
    'id',
    'key',
    'about',
    'state',
  ]) {
    r[key] = raw[key] ?? ''
    if (typeof r[key] !== 'string') throw new Error(`${key} must be a string`)
    r[key] = r[key].toWellFormed()
  }
  for (const key of ['deferRotation', 'completedOnly', 'upcoming', 'wait', 'expireWait', 'withIdentity', 'exclusive']) {
    r[key] = raw[key] ?? false
    if (typeof r[key] !== 'boolean') throw new Error(`${key} must be a boolean`)
  }
  for (const key of ['letters', 'limit']) {
    r[key] = raw[key] ?? 0
    if (!Number.isInteger(r[key])) throw new Error(`${key} must be an integer`)
  }
  for (const key of ['expected', 'files', 'changes']) {
    r[key] = raw[key] ?? (key === 'expected' ? undefined : {})
    if (r[key] === undefined) continue
    if (typeof r[key] !== 'object' || Array.isArray(r[key])) throw new Error(`${key} must be an object`)
    r[key] = Object.fromEntries(
      Object.entries(r[key]).map(([name, value]) => {
        if (key !== 'changes') {
          if (value != null && typeof value !== 'string') throw new Error(`${key} values must be strings`)
          return [name.toWellFormed(), (value ?? '').toWellFormed()]
        }
        if (value != null && (typeof value !== 'object' || Array.isArray(value))) throw new Error('expected a working record change')
        const revision = value?.revision ?? ''
        const text = value?.text ?? ''
        if (typeof revision !== 'string' || typeof text !== 'string') throw new Error('working revision and text must be strings')
        return [name.toWellFormed(), { revision: revision.toWellFormed(), text: text.toWellFormed() }]
      }),
    )
  }
  return r
}

function privateDirectory(path, create) {
  if (create) {
    try {
      mkdirSync(path, { mode: 0o700 })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (info && !info.isDirectory()) throw new Error(`expected a private directory at ${path}`)
}

// The history reader releases its transaction before the document cache
// opens. Do not carry private annotations across a directory replacement.
async function withAnnotations(history, paths, use, scan = false) {
  const dir = dirname(history)
  const root = realpathSync(dirname(dir))
  const saved = lstatSync(dir, { bigint: true, throwIfNoEntry: false })
  if (saved && !saved.isDirectory()) throw Error('Expected a private directory')
  // Pin the inode across the await. A newly created directory can otherwise
  // reuse it immediately. Windows does not support opening directories here.
  const fd =
    saved && process.platform !== 'win32' ? openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW) : undefined
  try {
    const original = fd === undefined ? saved : fstatSync(fd, { bigint: true })
    function sameDirectory() {
      const current = lstatSync(dir, { bigint: true, throwIfNoEntry: false })
      if (
        realpathSync(dirname(dir)) !== root ||
        (current && !current.isDirectory()) ||
        current?.dev !== original?.dev ||
        current?.ino !== original?.ino ||
        (process.platform === 'win32' && current?.birthtimeNs !== original?.birthtimeNs)
      )
        throw Error('Private directory changed during document read')
      return !!current
    }
    const missing = scan ? [] : undefined
    const records = await onArchive(history, { action: 'shadow-list' }, store => shadowRecords(store, paths, missing))
    sameDirectory()
    return await use(records, sameDirectory, missing)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

// These optional stores never participate in a history transaction. Startup requests only counts. Reading cards is always explicit.
async function taskCounts(dir) {
  privateDirectory(dir, false)
  const counts = { todo: 0, hold: 0, inProgress: 0, ideas: 0 }
  for (const name of ['cases', 'ideas']) {
    const path = join(dir, name)
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (!info) continue
    if (!info.isDirectory() || !lstatSync(join(path, 'data.mdb')).isFile()) throw Error('Invalid task store')
    const db = openStore(path, true)
    try {
      readStore(db, transaction => {
        if (name === 'ideas') {
          counts.ideas = db.getKeysCount({ start: 'idea/', end: 'idea0', transaction })
          return
        }
        for (const { value: row } of db.getRange({ start: 'case/', end: 'case0', transaction })) {
          if (row.archived) continue
          if (row.status === 'To Do') counts.todo++
          if (row.status === 'Hold') counts.hold++
          if (row.status === 'In Progress') counts.inProgress++
        }
      })
    } finally {
      db.close()
    }
  }
  return counts
}

// Use the case store directly so a read never initializes a board or loads
// the workspace server. Keep the card and its children in one snapshot.
function readCases(dir, key) {
  const listing = key === 'list' || key === 'archived'
  if (!listing && (typeof key !== 'string' || !/^[A-Z][A-Z0-9]{0,11}-[1-9]\d*$/.test(key))) throw Error('Invalid case ID.')
  return withCases(dir, listing ? [] : null, (rows, get) => {
    if (listing) {
      const result = []
      for (const { value: row } of rows()) {
        if (!!row.archived !== (key === 'archived')) continue
        const { id, kind = 'case', status, title, parent = '' } = row
        result.push({ id, kind, status, title, parent })
      }
      return result
    }
    const row = get(key)
    if (!row) return null
    const {
      id,
      kind = 'case',
      parent = '',
      status,
      title,
      archived,
      description,
      source,
      sources,
      criteria,
      decision,
      summary,
      comments,
    } = row
    const children =
      kind === 'epic'
        ? Array.from(rows())
            .filter(({ value }) => value.parent === id)
            .map(({ value }) => value.id)
        : undefined
    return { id, kind, parent, status, title, archived, description, source, sources, criteria, decision, summary, comments, children }
  })
}

function withCases(dir, missing, read) {
  privateDirectory(dir, false)
  const path = join(dir, 'cases')
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return missing
  if (!info.isDirectory()) throw Error('Invalid case store.')
  const db = openStore(path, true, { create: false })
  try {
    return readStore(db, transaction =>
      read(
        () => db.getRange({ start: 'case/', end: 'case0', transaction }),
        id => db.get('case/' + id, { transaction }),
      ),
    )
  } finally {
    db.close()
  }
}

// Preparation only checks the references in the authored focus. A board
// preview needs a small sample of titles, never the cards or their comments.
function boardCases(dir, references) {
  return withCases(dir, null, (rows, get) => {
    if (references) return references.filter(id => get(id)?.status === 'Done')
    const active = []
    let total = 0
    for (const { value: row } of rows()) {
      if (row.archived || row.status !== 'In Progress') continue
      total++
      if (active.length < 5) active.push({ id: row.id, title: row.title })
    }
    return { active, total }
  })
}

// Prepare against a read snapshot. Publish only after rechecking the same
// directory on both sides of acquiring the writer, including retries.
function publishClaims(path, raw, preview, prepare) {
  return withAnnotations(path, [], async (_, sameDirectory) => {
    const plan = await onArchive(path, { action: preview }, store => prepare(path, store, raw)).catch(error => {
      // No write transaction has begun. Keep definitive rejections distinct
      // from losing the response after a successful creation.
      if (raw.action === 'annotation-save' && error.code !== 'ANNOTATION_CONFLICT')
        throw Object.assign(Error(error.message, { cause: error }), { code: 'ANNOTATION_REJECTED' })
      throw error
    })
    if (raw.action === preview) return plan.preview
    sameDirectory()
    if (plan.receipt) return plan.receipt
    return onArchive(path, raw, store => {
      sameDirectory()
      return plan.publish(store)
    })
  })
}

export async function archiveCall(path, raw) {
  if (raw?.action === 'owner-skills') return ownerSkills(archiveCall)
  if (raw?.action === 'skill-view') {
    const view = await skillView(raw.skills, archiveCall)
    if (view.index.length) {
      try {
        rememberSkills(
          view.skills,
          view.index.flatMap(row => row.paths),
        )
      } catch {
        /* Owner discovery cannot affect delivery. */
      }
    }
    return view
  }
  if (raw?.action === 'skill-report') return skillReport(raw, archiveCall)
  if (raw?.action === 'global-note') return globalNote(raw.file, raw.input, raw.revision, archiveCall)
  if (raw?.action === 'usage-count') {
    const { countUsage } = await import('./usage.mjs')
    countUsage(dirname(dirname(path)), raw.label, raw.items)
    return null
  }
  // Count the assembled map and its candidates in one process, without opening a database.
  if (raw?.action === 'startup-map' || raw?.action === 'count-tokens') {
    const { tokens, startupMap } = await import('./tokens.mjs')
    return raw.action === 'startup-map' ? startupMap(raw.budget) : raw.texts.map(tokens)
  }
  requireReady(dirname(path))
  if (raw?.action === 'backup-status') return raw.retry ? retryIfNeeded(dirname(path)) : report(dirname(path))
  if (raw?.action === 'case-read') return readCases(dirname(path), raw.key)
  if (raw?.action === 'board-cases') return boardCases(dirname(path), raw.references)
  if (raw?.action === 'task-counts') return taskCounts(dirname(path))
  if (raw?.action === 'asset-list') {
    const root = realpathSync(dirname(dirname(path)))
    return raw.paths.filter(name => {
      try {
        const file = physical(root, name, false)
        const info = file && lstatSync(file)
        return info?.isFile() && info.nlink === 1
      } catch {
        return false
      }
    })
  }
  if (raw?.action === 'always-list') {
    const files = Object.create(null)
    for (const file of raw.paths) {
      try {
        const text = glossaryText(path, file)
        if (text !== null) files[file] = text
      } catch {
        /* An unavailable extra does not suppress the rest of the session. */
      }
    }
    return files
  }
  if (raw?.action === 'document-read' && raw.navigation === true)
    return withAnnotations(path, [raw.file], ([record]) => documentCall(path, raw, record))
  if (raw?.action === 'document-read' || raw?.action === 'document-write') return documentCall(path, raw)
  if (raw?.action === 'context-put' && raw.kind === 'start') {
    if (!/^s-[a-f0-9]{16}$/.test(raw.shift)) return null
    // The history can be replaced independently of the local context database.
    const initial = await onArchive(path, { action: 'read' }, store => store?.shifts.get(raw.shift)?.initial)
    if (!initial || raw.initial !== initial) return null
    return contextCall(path, raw)
  }
  if (['context-put', 'context-list', 'context-read', 'context-start'].includes(raw?.action)) return contextCall(path, raw)
  if (raw?.action === 'address-view' || raw?.action === 'address-save')
    return onArchive(path, raw, store => addressOperation(path, store, raw))
  if (['map-entries', 'map-entry-prepare', 'map-entry-save'].includes(raw?.action))
    return onArchive(path, raw, store => mapEntries(path, store, raw))
  if (raw?.action === 'annotation-index') return onArchive(path, raw, store => annotationIndex(store, raw.graph, raw.filter))
  if (raw?.action === 'annotation-report') return onArchive(path, raw, store => annotationReport(path, store, raw))
  if (raw?.action === 'source-index') return onArchive(path, raw, store => sourceIndex(store))
  if (raw?.action === 'source-report') return onArchive(path, raw, store => sourceReport(path, store, raw))
  if (raw?.action === 'annotation-preview' || raw?.action === 'annotation-save') {
    const result = await publishClaims(path, raw, 'annotation-preview', prepareAnnotation)
    if (raw.action === 'annotation-save' && raw.origin === 'Main' && raw.skills?.length && raw.places?.length) {
      try {
        rememberSkills(
          raw.skills,
          raw.places.map(place => place.path),
        )
      } catch {
        /* Independent of the project transaction. */
      }
    }
    return result
  }
  if (raw?.action === 'source-preview' || raw?.action === 'source-save') return publishClaims(path, raw, 'source-preview', prepareSource)
  const r = request(raw)
  if (r.action === 'search' && Array.isArray(raw.visible)) r.visible = raw.visible
  if (r.action === 'shadow-retire') {
    if (
      !Array.isArray(raw.missing) ||
      !raw.missing.every(row => Array.isArray(row) && typeof row[0] === 'string' && typeof row[1] === 'string')
    )
      throw Error('Invalid document selection')
    r.checkout = checkoutGuard(path, raw.missing)
    if (!r.checkout()) return 0
    return onArchive(path, r, store => shadowOperation(path, store, { ...r, missing: raw.missing }))
  }
  if (r.action.startsWith('shadow-') && !historyAccess(r).readOnly) r.checkout = checkoutGuard(path)
  function inspection({ file, sections, prepare, explain, allowLarge, descriptionOnly }) {
    return {
      ...r,
      file,
      sections,
      prepare: prepare === true,
      descriptionOnly: descriptionOnly === true,
      explain: explain !== false,
      allowLarge: allowLarge === true,
    }
  }
  if (r.action.startsWith('draft-')) {
    privateDirectory(dirname(path), r.action === 'draft-open')
    return draftOperation(path, r)
  }
  // Amortize the runtime launch. Reads share one snapshot, while each
  // annotation still checks its revision inside its own writer transaction.
  if ((r.action === 'shadow-inspect' || r.action === 'shadow-annotate') && raw.targets !== undefined) {
    const targets = raw.targets
    if (
      !Array.isArray(targets) ||
      !targets.length ||
      targets.some(row => typeof row?.file !== 'string') ||
      new Set(targets.map(row => row.file)).size !== targets.length
    )
      throw Error('Supply one target per file.')
    if (r.action === 'shadow-inspect')
      return onArchive(path, r, store =>
        targets.map(target => {
          try {
            return shadowOperation(path, store, inspection(target))
          } catch {
            return { error: 'Choose a visible Shadow Docs path.' }
          }
        }),
      )
    const writes = targets.map(({ file, revision, hints }) => {
      if (typeof revision !== 'string' || !Array.isArray(hints) || !hints.length) throw Error('Supply navigation hints and a revision.')
      return { ...r, file, revision, hints }
    })
    const results = []
    for (const write of writes) {
      try {
        results.push(await onArchive(path, r, store => shadowOperation(path, store, write)))
      } catch (error) {
        results.push({ error: error.message })
      }
    }
    return results
  }
  if (r.action === 'shadow-review' || r.action === 'shadow-confirm') {
    if (!Array.isArray(raw.paths) || !raw.paths.every(file => typeof file === 'string')) throw Error('Invalid document selection')
    if (r.action === 'shadow-review')
      return onArchive(path, r, store => {
        const documents = [],
          unavailable = []
        for (const file of raw.paths) {
          try {
            const row = shadowOperation(path, store, { ...r, file })
            if (row) documents.push(row)
          } catch {
            unavailable.push(file)
          }
        }
        return { documents, unavailable }
      })
    const allowed = new Set(raw.paths)
    const batch = raw.selection
    if (
      !Array.isArray(batch) ||
      !batch.length ||
      batch.some(row => typeof row?.path !== 'string') ||
      new Set(batch.map(row => row.path)).size !== batch.length
    )
      throw Error('Supply one selection per file.')
    const confirmed = [],
      conflicts = []
    for (const selection of batch) {
      const file = selection.path
      try {
        if (!allowed.has(file)) throw Error('Choose a visible Shadow Docs path.')
        confirmed.push(
          await onArchive(path, r, store => shadowOperation(path, store, { ...r, file, selection, revision: selection.revision })),
        )
      } catch (error) {
        conflicts.push({ path: file, reason: error.message })
      }
    }
    return { confirmed, conflicts }
  }
  if (r.action === 'shadow-inspect') Object.assign(r, inspection(raw), { details: raw.details !== false && !raw.sections })
  if (r.action === 'shadow-annotate') {
    if (!Array.isArray(raw.hints) || !raw.hints.length) throw Error('Supply navigation hints.')
    r.hints = raw.hints
  }
  if (r.action === 'shadow-list') {
    if (!Array.isArray(raw.paths) || !raw.paths.every(path => typeof path === 'string')) throw Error('Invalid document selection')
    r.paths = raw.paths
    r.stampsOnly = raw.stampsOnly === true
  }
  if (r.action === 'shadow-list' && raw.metadata === true)
    return withAnnotations(
      path,
      r.paths,
      (records, sameDirectory, missing) =>
        shadowMap(path, records, raw.cache === true, sameDirectory, missing ?? (raw.observe ? [] : undefined)),
      raw.scan === true,
    )
  if (r.action.startsWith('shadow-')) return onArchive(path, r, store => shadowOperation(path, store, r))
  return onArchive(path, r)
}

async function onArchive(path, r, operation) {
  const { readOnly, create } = historyAccess(r)
  const run = operation ?? (store => transact(store, r))
  privateDirectory(dirname(path), create)
  for (;;) {
    if (!lstatSync(path, { throwIfNoEntry: false })) {
      if (readOnly) return operation ? run(null) : missingArchive(r.action)
      if (!create) throw new Error('no saved shift or missing initial records')
      await publishArchive(path)
      continue
    }
    const db = openStore(path, readOnly, { create: false })
    try {
      if (readOnly) return readStore(db, transaction => run(archiveStore(db, transaction)))
      return commitWrite(db, dirname(path), 'history.db', r.action, () => run(archiveStore(db)))
    } finally {
      db.close()
    }
  }
}
