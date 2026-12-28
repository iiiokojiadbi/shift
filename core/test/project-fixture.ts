// Seed virtual record paths through the real SQLite port and project documents on disk.
import { readFile, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { agentName, knowledgeFile } from '../src/records/names'

async function record(path: string, session?: string) {
  const index = path.lastIndexOf(sep + '.shift' + sep)
  if (index === -1) return
  const file = path
    .slice(index + 8)
    .split(sep)
    .join('/')
  const name = agentName(file)
  if (!['decisions', 'board', 'map', 'glossary', 'letter'].includes(file) && knowledgeFile(name) !== file) return
  const db = join(path.slice(0, index), '.shift/history.db')
  const runtime = '../../storage/archive.mjs'
  const { archiveCall } = await import(runtime)
  const all = await archiveCall(db, { action: 'working-list', session })
  return { db, archiveCall, name, entry: all[name] }
}

export async function writeFixture(path: string, text: string, options?: { mode?: number; session?: string }) {
  const session = options?.session
  const current = await record(path, session)
  if (!current) return writeFile(path, text, { mode: options?.mode })
  const { archiveCall, db, name, entry } = current
  if (!entry && name.startsWith('#')) {
    const settings = await readFile(join(db, '../settings.toml'), 'utf8').catch(() => null)
    const fields = { settings, id: 'new', places: [], detach: [], replacement: text }
    const { revision } = await archiveCall(db, { action: 'annotation-preview', ...fields })
    const saved = await archiveCall(db, { action: 'annotation-save', ...fields, revision })
    if (saved.id !== name) throw Error('Unexpected annotation fixture ID')
    return
  }
  await archiveCall(db, { action: 'working-write', session, changes: { [name]: { text, revision: entry?.revision ?? '' } } })
}
export async function readFixture(path: string) {
  const current = await record(path)
  if (!current) return readFile(path, 'utf8')
  return current.entry?.text as string | undefined
}

// A startup map gets its document labels from the private archive.
export async function describeFixture(root: string, file: string, description: string) {
  const runtime = '../../storage/archive.mjs'
  const { archiveCall } = await import(runtime)
  const history = join(root, '.shift/history.db')
  const { prepared } = await archiveCall(history, { action: 'shadow-inspect', file, prepare: true, descriptionOnly: true })
  await archiveCall(history, { action: 'shadow-annotate', file, revision: prepared.revision, hints: [{ section: '', text: description }] })
}
