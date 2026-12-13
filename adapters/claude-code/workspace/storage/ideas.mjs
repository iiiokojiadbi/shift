import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { privateDirectory, transact } from './transactions.mjs'

// Capture an idea and its points as one revision, independent of the board sequence and ETag.
export async function ideas(root, action, input = {}, { changesOnly = false } = {}) {
  const store = join(privateDirectory(root), 'ideas')
  if (!existsSync(store)) {
    if (action === 'list') return []
    if (action === 'show') throw Error('Idea not found. Run sft idea list.')
  }
  return transact(store, db => {
    const list = () => Array.from(db.getRange({ start: 'idea/', end: 'idea0' }), row => row.value).sort((a, b) => b.id - a.id)
    if (action === 'list') return list()
    if (action === 'show') {
      const row = db.get(`idea/${input.id}`)
      if (!row) throw Error('Idea not found. Run sft idea list.')
      return row
    }
    if (action !== 'save') return change(db, action, input)
    // A page can touch several groups. One stale revision must roll back every edit.
    if (!Array.isArray(input)) throw Error('Expected idea changes')
    const changes = input.map(edit => change(db, edit.action, edit.input))
    return changesOnly ? changes : list()
  })
}

function change(db, action, input) {
  const creating = action === 'create'
  if (!creating && action !== 'update' && action !== 'delete') throw Error('Unknown idea operation')
  const id = creating ? (db.get('sequence') || 0) + 1 : input.id
  if (!Number.isSafeInteger(id) || id < 1) throw Error('Invalid idea ID')
  const key = `idea/${id}`
  const current = creating ? null : db.get(key)
  if (!creating && (!current || input.revision !== current.revision))
    throw Error(`Revision conflict: reread the whole idea ${id} and reassess the edit. No changes from this request were saved.`)
  if (action === 'delete') {
    db.removeSync(key)
    return { id }
  }
  const { text = current?.text, points = current?.points ?? [] } = input
  if (typeof text !== 'string' || !text.trim() || !Array.isArray(points) || points.some(p => typeof p !== 'string' || !p.trim()))
    throw Error('Expected idea text and nonempty points')
  const idea = { id, revision: (current?.revision || 0) + 1, text: text.trim(), points: points.map(p => p.trim()) }
  if (creating) db.putSync('sequence', id)
  db.putSync(key, idea)
  return idea
}
