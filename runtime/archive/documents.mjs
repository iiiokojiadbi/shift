// The working tree owns the file. The SQLite writer lock serializes participating
// editors, and a fresh disk read reconciles external edits and interrupted commits.
import { randomUUID } from 'node:crypto'
import { chmodSync, lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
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
    if (stat && !(stat.isFile() || stat.isDirectory())) throw Error('Linked or invalid Markdown path')
  }
  return file
}

function contents(file) {
  const info = lstatSync(file, { throwIfNoEntry: false })
  if (!info) return null
  if (!info.isFile()) throw Error('Invalid Markdown file')
  const text = readFileSync(file, 'utf8')
  if (/[\0\ufffd]/.test(text)) throw Error('Expected UTF-8 Markdown')
  return text
}

function document(db, root, request) {
  if (db.get('format') !== format) {
    if (db.getCount()) throw Error('Unrecognized document cache')
    db.putSync('format', format)
  }
  const { file: path, revision, text } = request
  const file = physical(root, path)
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
    const last = contents(physical(root, path))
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
  physical(root, request.file)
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
