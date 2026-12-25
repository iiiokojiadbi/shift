// Seed virtual record paths through the real SQLite port and project documents on disk.
import { readFile, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { agentName, knowledgeFile } from '../src/records/names'

async function record(path: string) {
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
  const all = await archiveCall(db, { action: 'working-list' })
  return { db, archiveCall, name, entry: all[name] }
}

export async function writeFixture(path: string, text: string, options?: { mode: number }) {
  const current = await record(path)
  if (!current) return writeFile(path, text, options)
  const { archiveCall, db, name, entry } = current
  await archiveCall(db, { action: 'working-write', changes: { [name]: { text, revision: entry?.revision ?? '' } } })
}
export async function readFixture(path: string) {
  const current = await record(path)
  if (!current) return readFile(path, 'utf8')
  return current.entry?.text as string | undefined
}
