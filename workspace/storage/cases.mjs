import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { criteria } from '../criteria.mjs'
import { privateDirectory, transact } from './transactions.mjs'
export const statuses = ['Hold', 'To Do', 'In Progress', 'Done']
const fields = ['title', 'source', 'description', 'criteria', 'status', 'decision', 'summary', 'archived', 'shiftId']

const range = { start: 'case/', end: 'case0' }

function boardSnapshot(db, { archived, previous, query }) {
  // transactionSync serializes writers while we take the revision and the rows together.
  const revision = db ? db.getStats().lastTxnId : 0
  const tag = `"board-${archived ? 'archive' : 'active'}-${revision}"`
  if (!query && tag === previous) return { tag, rows: null }
  const rows = []
  if (!db) return { tag, rows }
  for (const { value: row } of db.getRange(range)) {
    if (row.archived !== !!archived) continue
    if (
      query &&
      ![row.id, row.title, row.description, row.decision, row.source, row.criteria, row.summary].join(' ').toLowerCase().includes(query)
    )
      continue
    const { id, title, status, revision, updatedAt, shiftId } = row
    const checks = criteria(row.criteria)
    rows.push({
      id,
      title,
      status,
      revision,
      updatedAt,
      shiftId,
      commentCount: row.comments.length,
      total: checks.length,
      done: checks.filter(c => c.done).length,
    })
  }
  return { tag, rows }
}

export async function cases(root, action, input = {}) {
  const store = join(privateDirectory(root), 'cases')
  if (!existsSync(store)) {
    if (action === 'board') return boardSnapshot(null, input)
    if (action === 'list') return []
    if (action === 'show') throw Error('Case not found')
  }
  return transact(store, db => {
    if (action === 'board') return boardSnapshot(db, input)
    if (action === 'list') return Array.from(db.getRange(range), row => row.value).filter(row => row.archived === !!input.archived)
    if (action === 'show') {
      const row = db.get(`case/${input.id}`)
      if (!row) throw Error('Case not found')
      return row
    }
    if (!['create', 'update', 'comment'].includes(action)) throw Error('Unknown case operation')
    let row
    if (action === 'create') {
      const seq = (db.get('sequence') || 0) + 1
      row = {
        id: `CASE-${seq}`,
        revision: 0,
        createdAt: new Date().toISOString(),
        title: '',
        status: 'To Do',
        description: '',
        source: '',
        criteria: '',
        decision: '',
        comments: [],
        summary: '',
        archived: false,
        shiftId: '',
      }
      db.putSync('sequence', seq)
    } else {
      row = db.get(`case/${input.id}`)
      if (!row) throw Error('Case not found')
      if (action === 'update' && row.revision !== input.revision) throw Error('Revision conflict: reload the case before editing')
    }
    if (action === 'comment') {
      if (typeof input.text !== 'string' || !input.text.trim()) throw Error('A comment needs text')
      row.comments.push({ text: input.text, at: new Date().toISOString() })
    } else {
      for (const [key, value] of Object.entries(input)) {
        if (key === 'revision' || key === 'id') continue
        if (!fields.includes(key) || typeof value !== (key === 'archived' ? 'boolean' : 'string'))
          throw Error(`Unknown or invalid case field: ${key}`)
        row[key] = value
      }
      if (!row.title.trim() || !statuses.includes(row.status)) throw Error('A case needs a title and a valid status')
      if (row.shiftId && !/^s-[a-f0-9]{16}$/.test(row.shiftId)) throw Error('Invalid shift ID')
    }
    row.updatedAt = new Date().toISOString()
    row.revision++
    db.putSync(`case/${row.id}`, row)
    return row
  })
}
