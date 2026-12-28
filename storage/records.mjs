import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { knowledgeFile } from './documents/anchors.mjs'

export const contentID = body => createHash('sha256').update(body).digest('hex')
const validRevision = /^r-[0-9a-f]{16}$/
const fixedRecords = new Set(['board', 'decisions', 'glossary', 'map', 'letter'])

export function writeMarkdown(store, name, text, origin, current) {
  const revision = `r-${store.next('working').toString(16).padStart(16, '0')}`
  const source = name !== 'letter' && ['Web', 'CLI', 'Main', 'Worker'].includes(origin)
  const next = { revision, text, ...(source && { origin, previous: current?.revision ?? '' }) }
  store.working.set(name, next)
  return next
}

function validRecord(name) {
  return fixedRecords.has(name) || !!knowledgeFile(name)
}

export function recordKey(name, session) {
  return name === 'letter' && session ? `letter:${contentID(session)}` : name
}

function revisionConflict(name) {
  return new Error(`${name} changed. Reread the whole record, review the changes and reapply only the edits still needed.`)
}

// Read the fixed records directly. An annotation has its own revision and
// can be requested lazily without transmitting every article to the caller.
export function fixedView(store, session) {
  const entries = []
  for (const name of fixedRecords) {
    const row = store.working.get(recordKey(name, session))
    if (row) entries.push([name, row])
  }
  return Object.fromEntries(entries)
}

export function currentRecords(store, session) {
  const records = Object.fromEntries([...store.working.entries()].filter(([name]) => !name.startsWith('letter:')))
  if (session) {
    delete records.letter
    const letter = store.working.get(recordKey('letter', session))
    if (letter) records['letter'] = letter
  }
  return records
}

export function workingOperation(store, r) {
  if (r.action === 'working-list') return currentRecords(store, r.session)

  if (r.action !== 'working-write') throw Error('Unknown record action.')

  const records = {}
  const changes = Object.entries(r.changes)
  if (!changes.length) throw new Error('no working record changes')
  for (const [name, change] of changes) {
    if (!validRecord(name)) throw new Error(`unknown working record ${JSON.stringify(name)}`)
    const key = recordKey(name, r.session)
    const current = store.working.get(key)
    if ((current?.revision ?? '') !== change.revision) throw revisionConflict(name)
    if (current?.text === change.text) {
      records[name] = current
      continue
    }
    if (knowledgeFile(name) && !current) throw new Error('Create an annotation with prepare and annotate.')
    if (knowledgeFile(name) && !change.text.trim()) throw new Error('Use an explicit deletion to clear an annotation.')
    records[name] = writeMarkdown(store, key, change.text, name === 'letter' ? null : r.origin, current)
  }
  return records
}

function publishDraft(root, path, text) {
  const temporary = join(root, `.draft-${randomUUID()}`)
  const fd = openSync(temporary, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, text)
    } finally {
      closeSync(fd)
    }
    try {
      linkSync(temporary, path)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  } finally {
    rmSync(temporary, { force: true })
  }
}

export function draftOperation(db, r) {
  if (!validRecord(r.file) || !r.session) throw new Error('a record name and session are required')
  if (r.revision && !validRevision.test(r.revision)) throw new Error('invalid working revision')
  const root = join(dirname(db), 'drafts')
  if (!['draft-list', 'draft-open', 'draft-read', 'draft-remove'].includes(r.action))
    throw new Error(`unknown draft operation ${JSON.stringify(r.action)}`)
  if (r.action === 'draft-open') {
    try {
      mkdirSync(root, { mode: 0o700 })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  const directory = lstatSync(root, { throwIfNoEntry: false })
  if (!directory) {
    if (r.action === 'draft-list') return {}
    throw new Error('draft unavailable; use drafts to locate it')
  }
  if (!directory.isDirectory()) throw new Error('expected a private drafts directory')

  const prefix = `${contentID(`${r.session}\x00${r.file}`)}-`
  if (r.action === 'draft-list') {
    return Object.fromEntries(
      readdirSync(root, { withFileTypes: true })
        .filter(entry => entry.isFile() && entry.name.startsWith(prefix) && entry.name.endsWith('.md'))
        .map(entry => [entry.name.slice(prefix.length, -3), join(root, entry.name)]),
    )
  }
  const path = join(root, `${prefix}${r.revision || 'new'}.md`)
  if (r.action === 'draft-open') publishDraft(root, path, r.text)
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error('draft unavailable; use drafts to locate it')
  if (r.action === 'draft-open') return path
  if (r.action === 'draft-read') return readFileSync(path, 'utf8')

  // Claim the name before comparing. A concurrent replacement stays at the original path.
  const claimed = `${path.slice(0, -3)}.recovery-${randomUUID()}.md`
  renameSync(path, claimed)
  if (lstatSync(claimed).isFile() && readFileSync(claimed, 'utf8') === r.text) {
    unlinkSync(claimed)
    return ''
  }
  try {
    linkSync(claimed, path)
  } catch (error) {
    throw new Error(`draft changed; recover its contents at ${claimed}: ${error.message}`)
  }
  unlinkSync(claimed)
  throw new Error('draft changed; kept its file')
}
