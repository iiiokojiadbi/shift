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
import { dirname, join, posix } from 'node:path'

export const contentID = body => createHash('sha256').update(body).digest('hex')
const validRevision = /^r-[0-9a-f]{16}$/
const fixedRecords = new Set(['board.md', 'letter.md', 'OWNER.md', 'GLOSSARY.md', 'SHIFT.md'])

function validRecord(name) {
  if (fixedRecords.has(name)) return true
  if (!name.startsWith('knowledge/')) return false
  const short = name.slice('knowledge/'.length)
  return short !== '.md' && posix.basename(short) === short && short.endsWith('.md') && !short.includes('\\') && !short.includes('\x00')
}

export function recordKey(name, session) {
  return name === 'letter.md' && session ? `session/${contentID(session)}/letter.md` : name
}

function revisionConflict(name) {
  const label = name === 'board.md' ? 'BOARD.md' : name === 'OWNER.md' ? 'USER.md' : name
  return new Error(`${label} changed. Reread the whole record, review the changes and reapply only the edits still needed.`)
}

export function currentRecords(store, session) {
  const records = Object.fromEntries([...store.working.entries()].filter(([name]) => !name.startsWith('session/')))
  if (session) {
    const letter = store.working.get(recordKey('letter.md', session))
    if (letter) records['letter.md'] = letter
  }
  return records
}

export function workingOperation(store, r) {
  const records = currentRecords(store, r.session)
  if (r.action === 'working-list') return records

  if (r.action === 'working-delete') {
    if (!validRecord(r.file) || !r.file.startsWith('knowledge/')) throw new Error('only knowledge records can be deleted')
    if (!r.revision || records[r.file]?.revision !== r.revision) {
      throw revisionConflict(r.file)
    }
    store.working.delete(r.file)
    return r.file
  }

  const changes = Object.entries(r.changes)
  if (!changes.length) throw new Error('no working record changes')
  for (const [name, change] of changes) {
    if (!validRecord(name)) throw new Error(`unknown working record ${JSON.stringify(name)}`)
    const current = records[name]
    if ((current?.revision ?? '') !== change.revision) throw revisionConflict(name)
    if (current?.text === change.text) continue
    const revision = `r-${store.next('working').toString(16).padStart(16, '0')}`
    const origin = name !== 'letter.md' && ['Web', 'CLI', 'Main', 'Worker'].includes(r.origin) ? r.origin : null
    const next = { revision, text: change.text, ...(origin ? { origin, previous: current?.revision ?? '' } : {}) }
    store.working.set(recordKey(name, r.session), next)
    records[name] = next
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
