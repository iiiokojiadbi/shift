import { lstatSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { contentID } from './records.mjs'
import { openStore, readStore } from './store.mjs'

const hosts = ['pi', 'omp', 'opencode', 'codex', 'claude-code']
const roles = ['main', 'worker']
const kinds = ['prepared', 'read']
const historyLimit = 100
const sessionLimit = 8
const totalBytes = 32 * 1024 * 1024
const blockBytes = 4 * 1024 * 1024
const contextFormat = 'shift-context-v1'
const rows = { start: 'row0', end: 'row/', reverse: true }
const empty = action => (action === 'context-list' ? [] : null)

function workspace(dir) {
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return null
  const marker = join(dir, 'workspace-id')
  const info = lstatSync(marker, { throwIfNoEntry: false })
  if (!info?.isFile() || info.size > 128) return null
  const id = readFileSync(marker, 'utf8').trim()
  return /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(id) ? id : null
}

function publicRow(row) {
  const { digest: _digest, bytes: _bytes, kind = 'prepared', ...summary } = row
  return { ...summary, kind }
}

function sameStream(previous, current) {
  return (
    previous.session === current.session &&
    previous.host === current.host &&
    previous.role === current.role &&
    (previous.kind ?? 'prepared') === current.kind
  )
}

function observedContent(view, kind) {
  if (kind === 'read') {
    const { source, path, heading, text } = view
    if (
      source !== 'shift-read' ||
      typeof path !== 'string' ||
      !path ||
      (heading !== undefined && (typeof heading !== 'string' || !heading.trim())) ||
      typeof text !== 'string'
    )
      throw new Error('invalid context read')
    return { metadata: { path, ...(heading === undefined ? {} : { heading }) }, body: { text } }
  }
  // Older adapters send only a map for workers. Keep those snapshots in their original shape.
  if (view.role === 'worker' && typeof view.map === 'string' && view.map) return { metadata: {}, body: { map: view.map } }
  if (typeof view.doctrine === 'string' && view.doctrine && (view.files === null || typeof view.files === 'string')) {
    return { metadata: {}, body: { doctrine: view.doctrine, files: view.files } }
  }
  throw new Error('invalid prepared context')
}

function saveContext(db, view) {
  const { session, host, role, source, kind = 'prepared' } = view
  if (
    typeof session !== 'string' ||
    !session ||
    session.length > 4096 ||
    !hosts.includes(host) ||
    !roles.includes(role) ||
    !kinds.includes(kind) ||
    typeof source !== 'string' ||
    !source ||
    source.length > 128
  )
    throw new Error('invalid context identity')

  const { metadata, body } = observedContent(view, kind)
  if (typeof view.glossaryPath === 'string' && view.glossaryPath) body.glossaryPath = view.glossaryPath
  const bytes = [...Object.values(metadata), ...Object.values(body)].reduce((sum, text) => sum + Buffer.byteLength(text ?? ''), 0)
  if (bytes > blockBytes) return null
  const digest = kind === 'prepared' ? contentID(JSON.stringify(body)) : undefined
  const current = [...db.getRange(rows)].map(({ value }) => value)
  const stream = { session, host, role, kind }
  if (digest && current.find(row => sameStream(row, stream))?.digest === digest) return null

  const sequence = (db.get('sequence') ?? 0) + 1
  const id = `c-${sequence.toString(16).padStart(12, '0')}`
  const row = { id, ...stream, source, at: new Date().toISOString(), bytes, ...(digest ? { digest } : {}), ...metadata }
  db.putSync('sequence', sequence)
  db.putSync(`row/${id}`, row)
  db.putSync(`body/${id}`, body)

  let total = bytes
  let retained = 1
  let sessionCount = 1
  for (const previous of current) {
    const same = sameStream(previous, row)
    if (retained >= historyLimit || total + previous.bytes > totalBytes || (same && sessionCount >= sessionLimit)) {
      db.removeSync(`row/${previous.id}`)
      db.removeSync(`body/${previous.id}`)
      continue
    }
    total += previous.bytes
    retained++
    if (same) sessionCount++
  }
  return publicRow(row)
}

function listContext(db, request, transaction) {
  const { session, host, role, kind, limit = 50 } = request
  if (
    (session !== undefined && typeof session !== 'string') ||
    (host !== undefined && !hosts.includes(host)) ||
    (role !== undefined && !roles.includes(role)) ||
    (kind !== undefined && !kinds.includes(kind)) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > historyLimit
  )
    throw new Error('invalid context filters')
  const result = []
  for (const { value } of db.getRange({ ...rows, transaction })) {
    if (session !== undefined && session !== value.session) continue
    if (host !== undefined && host !== value.host) continue
    if (role !== undefined && role !== value.role) continue
    if (kind !== undefined && kind !== (value.kind ?? 'prepared')) continue
    result.push(publicRow(value))
    if (result.length === limit) break
  }
  return result
}

export async function contextCall(archivePath, request) {
  const dir = dirname(archivePath)
  const identity = workspace(dir)
  if (!identity) return empty(request.action)
  const path = join(dir, 'context.db')
  const existing = lstatSync(path, { throwIfNoEntry: false })
  if (existing && !existing.isFile()) throw new Error('expected a regular Shift context database')
  const write = request.action === 'context-put'
  if (!write && !existing) return empty(request.action)
  const db = openStore(path, !write)
  try {
    if (write)
      return db.transactionSync(() => {
        const format = db.get('format')
        if (format !== contextFormat && db.getCount() > 0) throw new Error('unrecognized Shift context database')
        if (db.get('workspace') !== identity) {
          const sequence = db.get('sequence')
          db.clearSync()
          db.putSync('format', contextFormat)
          db.putSync('workspace', identity)
          if (sequence !== undefined) db.putSync('sequence', sequence)
        }
        return saveContext(db, request)
      })

    return readStore(db, transaction => {
      if (db.get('format', { transaction }) !== contextFormat) return empty(request.action)
      if (db.get('workspace', { transaction }) !== identity) return empty(request.action)
      if (request.action === 'context-list') return listContext(db, request, transaction)
      const { id } = request
      if (typeof id !== 'string' || !/^c-[a-f0-9]{12}$/.test(id)) return null
      const row = db.get(`row/${id}`, { transaction })
      return row ? { ...publicRow(row), ...db.get(`body/${id}`, { transaction }) } : null
    })
  } finally {
    await db.close()
  }
}
