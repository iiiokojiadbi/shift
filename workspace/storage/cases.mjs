import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { criteria } from '../criteria.mjs'
import { statusValues, workspaceSettings } from '../project.mjs'
import { privateDirectory, transact } from './transactions.mjs'
export const statuses = Object.values(statusValues)
const fields = ['title', 'source', 'description', 'criteria', 'status', 'decision', 'summary', 'archived', 'kind', 'parent']

const range = { start: 'case/', end: 'case0' }

// Older cases have neither field. Reading them must not advance their revision.
function normalize(row) {
  delete row.shiftId
  row.kind ??= 'case'
  row.parent ??= ''
  return row
}

function editor(db, id) {
  const row = id ? db?.get(`case/${id}`) : null
  if (id && !row) throw Error('Case not found')
  const links = [],
    candidates = []
  if (db) {
    for (const { value: other } of db.getRange(range)) {
      if (other.kind !== 'epic' && other.id !== id && ((!other.parent && !other.archived) || (id && other.parent === id))) {
        const { id: childId, title, revision, parent, status, archived } = normalize(other)
        candidates.push({ id: childId, title, revision, parent, status, archived })
      }
      if ((other.kind === 'epic' && other.id !== id && (!other.archived || row?.parent === other.id)) || (id && other.parent === id)) {
        const { id, title, archived, status, kind } = normalize(other)
        links.push({ id, title, archived, status, kind })
      }
    }
  }
  return { row: row && normalize(row), links, candidates }
}

function checkHierarchy(db, row, previous) {
  if (!['case', 'epic'].includes(row.kind)) throw Error('Invalid case kind')
  if (row.parent) {
    const parent = db.get(`case/${row.parent}`)
    if (row.kind !== 'case' || row.parent === row.id || parent?.kind !== 'epic' || (parent.archived && previous?.parent !== row.parent))
      throw Error('Invalid parent epic')
  }
  if (previous?.kind === 'epic' && row.kind !== 'epic') {
    for (const { value: other } of db.getRange(range)) {
      if (other.parent === row.id) throw Error('Epic still has cases')
    }
  }
}

function changeRelations(db, epic, changes) {
  if (epic.kind !== 'epic' || !Array.isArray(changes)) throw Error('Only epics can link cases')
  const seen = new Set()
  for (const { id, revision, linked } of changes) {
    const child = db.get(`case/${id}`)
    if (!child || child.kind === 'epic' || typeof linked !== 'boolean' || seen.has(id) || id === epic.id) throw Error('Invalid linked case')
    seen.add(id)
    if (
      (revision !== undefined && child.revision !== revision) ||
      (linked ? child.parent || child.archived || epic.archived : child.parent !== epic.id)
    )
      throw Error(`Revision conflict: linked case ${id} changed. Reread both cases and reconsider the link.`)
    normalize(child)
    child.parent = linked ? epic.id : ''
    child.updatedAt = epic.updatedAt
    child.revision++
    db.putSync(`case/${id}`, child)
  }
}

function changeSources(row, sources) {
  if (!Array.isArray(sources) || sources.some(value => typeof value !== 'string' || !value.trim())) throw Error('Invalid sources')
  // Keep the single-source representation readable by existing clients.
  row.source = sources[0] ?? ''
  if (sources.length > 1) row.sources = sources
  else delete row.sources
}

function changeComment(row, action, input) {
  if (row.kind === 'epic') throw Error('Comments are only available on cases')
  const { index } = input
  let { text } = input
  if (action !== 'comment' && (!Number.isInteger(index) || !row.comments[index])) throw Error('Comment not found')
  if (action === 'deleteComment') {
    row.comments.splice(index, 1)
    return
  }
  if (typeof text !== 'string' || !text.trim()) throw Error('A comment needs text')
  const now = new Date().toISOString()
  if (action === 'comment' && input.replyTo !== undefined) {
    const item = row.comments[input.replyTo]
    if (!Number.isInteger(input.replyTo) || !item) throw Error('Comment not found')
    text = `${item.text
      .split(/\r?\n/)
      .map(line => `> ${line}`)
      .join('\n')}\n\n${text}`
  }
  if (action === 'comment') row.comments.push({ text, at: now })
  else Object.assign(row.comments[index], { text, editedAt: now })
}

function boardSnapshot(db, { archived, previous }) {
  // transactionSync serializes writers while we take the revision and the rows together.
  const revision = db ? db.revision() : 0
  const tag = `"board-sqlite-${archived ? 'archive' : 'active'}-${revision}"`
  if (tag === previous) return { tag, rows: null }
  const rows = []
  if (!db) return { tag, rows }
  // Filters and archiving a child must not change an epic's progress.
  const children = new Map()
  for (const { value: row } of db.getRange(range)) {
    if (row.parent) {
      const count = children.get(row.parent) ?? { done: 0, total: 0 }
      count.total++
      if (row.status === statusValues.done) count.done++
      children.set(row.parent, count)
    }
    if (row.archived !== !!archived) continue
    const { id, title, status, revision, updatedAt } = row
    const checks = row.kind === 'epic' ? [] : criteria(row.criteria)
    rows.push({
      kind: row.kind ?? 'case',
      parent: row.parent ?? '',
      id,
      title,
      status,
      revision,
      updatedAt,
      commentCount: row.kind === 'epic' ? 0 : row.comments.length,
      total: checks.length,
      done: checks.filter(c => c.done).length,
    })
  }
  for (const row of rows) {
    if (row.kind === 'epic' && children.has(row.id)) row.cases = children.get(row.id)
  }
  return { tag, rows }
}

export async function cases(root, action, input = {}) {
  const store = join(privateDirectory(root), 'cases')
  if (!existsSync(store)) {
    if (action === 'prefix' && input.prefix === undefined) return { prefix: 'CASE' }
    if (action === 'references') return []
    if (action === 'editor') return editor(null, input.id)
    if (action === 'board') return boardSnapshot(null, input)
    if (action === 'list') return []
    if (action === 'show') throw Error('Case not found')
  }
  const initial = action === 'create' ? statusValues[workspaceSettings(root).cases.default_status] : undefined
  return transact(store, db => {
    if (action === 'prefix') {
      const prefix = db.get('prefix') ?? 'CASE'
      if (input.prefix === undefined) return { prefix }
      if (input.previous !== undefined && input.previous !== prefix) throw Error('Revision conflict: prefix changed')
      if (typeof input.prefix !== 'string' || !/^[a-z][a-z0-9]{0,11}$/i.test(input.prefix)) throw Error('Invalid case prefix')
      db.putSync('prefix', input.prefix.toUpperCase())
      return { prefix: input.prefix.toUpperCase() }
    }
    if (action === 'references') return input.ids.filter(id => db.doesExist(`case/${id}`))
    if (action === 'editor') return editor(db, input.id)
    if (action === 'board') return boardSnapshot(db, input)
    if (action === 'list')
      return Array.from(db.getRange(range), row => normalize(row.value)).filter(row => row.archived === !!input.archived)
    if (action === 'show') {
      const row = db.get(`case/${input.id}`)
      if (!row) throw Error('Case not found')
      if (row.kind === 'epic')
        row.children = Array.from(db.getRange(range))
          .filter(({ value }) => value.parent === row.id)
          .map(({ value }) => value.id)
      return normalize(row)
    }
    if (!['create', 'update', 'comment', 'editComment', 'deleteComment'].includes(action)) throw Error('Unknown case operation')
    let row, previous
    if (action === 'create') {
      const seq = (db.get('sequence') || 0) + 1
      row = {
        id: `${db.get('prefix') ?? 'CASE'}-${seq}`,
        revision: 0,
        createdAt: new Date().toISOString(),
        title: '',
        kind: 'case',
        parent: '',
        status: initial,
        description: '',
        source: '',
        criteria: '',
        decision: '',
        comments: [],
        summary: '',
        archived: false,
      }
      db.putSync('sequence', seq)
    } else {
      row = db.get(`case/${input.id}`)
      if (!row) throw Error('Case not found')
      previous = { kind: row.kind, parent: row.parent }
      normalize(row)
      if ((action !== 'comment' || input.replyTo !== undefined) && row.revision !== input.revision)
        throw Error(`Revision conflict: reread the whole case ${input.id} and reassess the edit before saving.`)
    }
    if (action !== 'update' && action !== 'create') {
      changeComment(row, action, input)
    } else {
      if (input.sources !== undefined && input.source !== undefined) throw Error('Conflicting source fields')
      for (const [key, value] of Object.entries(input)) {
        if (key === 'relations') continue
        if (key === 'sources') {
          changeSources(row, value)
          continue
        }
        if (key === 'source') delete row.sources
        if (key === 'revision' || key === 'id') continue
        if (!fields.includes(key) || typeof value !== (key === 'archived' ? 'boolean' : 'string'))
          throw Error(`Unknown or invalid case field: ${key}`)
        row[key] = value
      }
      if (row.kind === 'epic' && input.criteria !== undefined) throw Error('Acceptance criteria are only available on cases')
      checkHierarchy(db, row, previous)
      if (!row.title.trim() || !statuses.includes(row.status)) throw Error('A case needs a title and a valid status')
    }
    row.updatedAt = new Date().toISOString()
    if (input.relations !== undefined && ['create', 'update'].includes(action)) changeRelations(db, row, input.relations)
    row.revision++
    db.putSync(`case/${row.id}`, row)
    return row
  })
}
