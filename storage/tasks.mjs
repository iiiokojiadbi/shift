import { lstatSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { openStore, readStore } from './store.mjs'

// All task readers use one snapshot, including the revision for a board response.
// A missing task store is normal. An invalid one must never be reinitialized.
export function taskSnapshot(path, read, invalid = 'Invalid task store') {
  const parent = lstatSync(dirname(path), { throwIfNoEntry: false })
  if (parent && !parent.isDirectory()) throw Error('Expected a private directory')
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return read(null)
  if (!info.isDirectory()) throw Error(invalid)
  for (const file of ['data.mdb', 'lock.mdb']) {
    const item = lstatSync(join(path, file), { throwIfNoEntry: false })
    if (item && !item.isFile()) throw Error('Unexpected linked database file')
  }
  const db = openStore(path, true, { create: false })
  try {
    return readStore(db, () => read(db))
  } finally {
    db.close()
  }
}

const range = { start: 'case/', end: 'case0' }
export function taskCounts(dir) {
  const counts = { todo: 0, hold: 0, inProgress: 0, ideas: 0 }
  taskSnapshot(join(dir, 'cases'), db => {
    if (!db) return
    for (const { value: row } of db.getRange(range)) {
      if (row.archived) continue
      if (row.status === 'To Do') counts.todo++
      if (row.status === 'Hold') counts.hold++
      if (row.status === 'In Progress') counts.inProgress++
    }
  })
  counts.ideas = taskSnapshot(join(dir, 'ideas'), db => db?.getKeysCount({ start: 'idea/', end: 'idea0' }) ?? 0)
  return counts
}

function withCases(dir, missing, read) {
  return taskSnapshot(
    join(dir, 'cases'),
    db =>
      db
        ? read(
            () => db.getRange(range),
            id => db.get('case/' + id),
          )
        : missing,
    'Invalid case store.',
  )
}

// Use the case store directly so a read never initializes a board or loads
// the workspace server. Keep the card and its children in one snapshot.
export function readCases(dir, key) {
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

// Collect explicit questions in the same snapshot as the open cards.
// A paused task by itself says nothing about who needs to act.
export async function projectCases(dir, offset) {
  // Standalone archive readers ship without the workspace. Only the host
  // report needs the same checklist parser as the case editor.
  const { criteria } = await import('../workspace/criteria.mjs')
  const counts = { 'In Progress': 0, Hold: 0, 'To Do': 0 }
  const result = { counts, items: [], questions: [], totalQuestions: 0 }
  return withCases(dir, result, rows => {
    const active = []
    for (const { value: row } of rows()) {
      if (row.archived || !Object.hasOwn(counts, row.status)) continue
      const { id, status, title } = row
      counts[status]++
      active.push({ id, status, title, parent: row.parent || null, kind: row.kind || 'case' })
      if (row.kind === 'epic' || !row.criteria?.includes('@owner')) continue
      for (const { done, text } of criteria(row.criteria)) {
        const question = !done && /^@owner\s+(.+)/.exec(text.trim())
        if (!question) continue
        if (result.totalQuestions++ >= offset && result.questions.length < 20) result.questions.push({ id, text: question[1] })
      }
    }
    const order = Object.keys(counts)
    active.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status))
    result.items = active.slice(offset, offset + 20)
    if (offset + 20 < Math.max(active.length, result.totalQuestions)) result.next = offset + 20
    return result
  })
}

// Preparation only checks the references in the authored focus. A board
// preview needs a small sample of titles, never the cards or their comments.
export function boardCases(dir, references) {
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
