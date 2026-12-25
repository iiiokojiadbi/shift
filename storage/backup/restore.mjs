// Restore logical data from a trusted bare repository. Never check out repository paths.
import { lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { archiveStore, openStore, publishArchive, readStore } from '../store.mjs'
import { digest, json, stores, view } from './data.mjs'
import { repository } from './git.mjs'

function restoreMemory(db, files) {
  const store = archiveStore(db)
  store.initialize()
  const value = path => JSON.parse(files[path])
  if (files['map-entries.json']) db.putSync('meta:map-entries', value('map-entries.json'))
  if (files['annotations.json']) db.putSync('meta:annotations', value('annotations.json'))
  if (files['annotation-creations.json']) db.putSync('meta:annotation-creations', value('annotation-creations.json'))
  store.setLinks(value('links.json'))
  if (files['sources.json']) db.putSync('meta:sources', value('sources.json'))
  db.putSync('sequence:knowledge-links', BigInt(value('links-sequence.json')))
  if (files['addresses/index.json']) db.putSync('meta:addresses', value('addresses/index.json'))
  let high = 0n
  for (const path of Object.keys(files)) {
    if (/^addresses\/[0-9a-f]{64}\.json$/.test(path)) {
      const record = value(path)
      if (
        path !== `addresses/${digest(record.path)}.json` ||
        !Number.isSafeInteger(record.number) ||
        record.number < 1 ||
        !(record.number <= db.get('meta:addresses')?.high) ||
        db.get('address-file:' + record.number)
      )
        throw Error('Invalid address record')
      db.putSync('address:' + digest(record.path), record)
      if (!record.deleted) db.putSync('address-file:' + record.number, record.path)
    }
    if (/^shadow\/[0-9a-f]{64}\.json$/.test(path)) {
      const record = value(path)
      if (path !== `shadow/${digest(record.path)}.json`) throw Error('Invalid Shadow Docs record')
      db.putSync('shadow:' + digest(record.path), record)
    }
    if (path.startsWith('revisions/') || path.startsWith('letters/')) {
      const { name, revision, text } = value(path)
      const body = path.startsWith('letters/') ? text : files[`records/${name === 'board.md' ? 'BOARD.md' : name}`]
      if (!/^r-[a-f0-9]{16}$/.test(revision) || typeof body !== 'string') throw Error('Invalid record revision')
      const number = BigInt(`0x${revision.slice(2)}`)
      if (number > high) high = number
      store.working.set(name, { revision, text: body })
    }
    if (/^shifts\/s-[a-f0-9]{16}\.json$/.test(path)) {
      const { id, about, completion, files: rows } = value(path)
      if (!rows['letter.md']) rows['letter.md'] = '[Letter omitted from backup]'
      const hashes = Object.fromEntries(
        Object.entries(rows).map(([key, body]) => {
          const hash = digest(body)
          store.contents.set(hash, body)
          return [key, hash]
        }),
      )
      store.shifts.set(id, {
        id,
        about,
        key: `restored-${id}`,
        initial: digest(files[path]),
        state: 'complete',
        files: hashes,
        ...(completion ? { completion: BigInt(completion) } : {}),
      })
    }
  }
  const sequence = BigInt(value('working-sequence.json'))
  if (sequence < high) throw Error('Invalid working sequence')
  db.putSync('sequence:working', sequence)
  if (files['shifts/sequence.json']) db.putSync('sequence:shifts', BigInt(value('shifts/sequence.json')))
}
function restoreTasks(db, name, files) {
  for (const [path, text] of Object.entries(files)) {
    if (!path.startsWith(`${name}/`)) continue
    const stem = path.slice(name.length + 1, -5)
    const data = JSON.parse(text)
    if (stem === '_sequence' || stem === '_prefix') db.putSync(stem.slice(1), data)
    else {
      if (String(data.id) !== stem) throw Error('Invalid task ID')
      db.putSync((name === 'cases' ? 'case/' : 'idea/') + stem, data)
    }
  }
}
export async function restore(source, target, revision, protect) {
  const directory = resolve(source)
  if (!lstatSync(directory).isDirectory()) throw Error('Expected a trusted bare Git repository')
  const repo = repository(dirname(directory), directory)
  const branches = repo.git(['for-each-ref', '--format=%(refname)', 'refs/heads/shift/']).trim()
  if (branches && !revision) throw Error('Choose shift/PROJECT-ID or a commit ID in this shared repository')
  const commit =
    revision?.startsWith('shift/') && branches.split('\n').includes(`refs/heads/${revision}`)
      ? repo.git(['rev-parse', '--verify', `refs/heads/${revision}`]).trim()
      : revision
        ? repo.resolveCommit(revision)
        : repo.head()
  const files = Object.fromEntries(Object.keys(repo.tree(commit)).map(path => [path, repo.content(commit, path)]))
  const config = JSON.parse(files['format.json'])
  if (config.format !== 1 || !files['records/BOARD.md'] || !files['settings.toml']) throw Error('Expected a complete Shift backup')
  const root = resolve(target)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const destination = join(root, '.shift')
  const check = () => {
    if (lstatSync(destination, { throwIfNoEntry: false })) throw Error('Restore requires a project without .shift')
  }
  check()
  await protect?.(root)
  const dir = mkdtempSync(join(root, '.shift-restore-'))
  const verified = { 'format.json': json(config) }
  try {
    for (const key of ['settings.toml', 'workspace.toml'])
      if (files[key] !== undefined) {
        writeFileSync(join(dir, key), files[key], { mode: 0o600, flag: 'wx' })
        verified[key] = files[key]
      }
    for (const name of stores) {
      const path = join(dir, name)
      if (name === 'history.db') await publishArchive(path)
      else if (Object.keys(files).some(key => key.startsWith(`${name}/`))) mkdirSync(path, { mode: 0o700 })
      else continue
      const db = openStore(path)
      try {
        db.transactionSync(() => (name === 'history.db' ? restoreMemory(db, files) : restoreTasks(db, name, files)))
      } finally {
        db.close()
      }
      const checkDB = openStore(path, true)
      try {
        Object.assign(
          verified,
          readStore(checkDB, transaction => view(checkDB, name, config, transaction)),
        )
      } finally {
        checkDB.close()
      }
    }
    if (Object.keys(files).length !== Object.keys(verified).length || Object.keys(files).some(path => files[path] !== verified[path]))
      throw Error('Restored data differs from the selected backup')
    check()
    renameSync(dir, destination)
    return { commit, verified: true }
  } finally {
    rmSync(dir, { force: true, recursive: true })
  }
}
