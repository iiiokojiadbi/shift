// Temporary offline bridge. The normal runtime never loads the old database driver.
import { deepStrictEqual } from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { syncDirectory, useLegacy } from './migration.mjs'
import { contentID } from './records.mjs'
import { dataPath, exclusive, formatOf, openStore, requireCleanTarget } from './sqlite.mjs'

const stores = ['history.db', 'documents.db', 'context.db', 'cases', 'ideas']
const info = path => lstatSync(path, { throwIfNoEntry: false })
const hash = path => contentID(readFileSync(path))

function reader() {
  const base = resolve(process.env.SHIFT_RUNTIME_CACHE || join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'shift', 'archive'))
  const lock = join(import.meta.dirname, 'bun.lock')
  const target = join(base, `legacy-${hash(lock)}-${process.platform}-${process.arch}`)
  const load = dir => createRequire(join(dir, 'package.json'))(join(dir, 'node_modules/lmdb'))
  if (!info(target)) {
    mkdirSync(base, { recursive: true, mode: 0o700 })
    const temp = mkdtempSync(join(base, '.legacy-'))
    try {
      for (const file of ['package.json', 'bun.lock']) copyFileSync(join(import.meta.dirname, file), join(temp, file))
      execFileSync(process.execPath, ['--no-env-file', 'install', '--ignore-scripts', '--frozen-lockfile'], {
        cwd: temp,
        timeout: 120000,
        stdio: 'pipe',
      })
      try {
        renameSync(temp, target)
      } catch (error) {
        if (!info(target)) throw error
      }
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }
  return load(target)
}

function validate(name, db, sqlite = false) {
  const formats = {
    'history.db': sqlite ? 'shift-sqlite-v1' : 'shift-lmdb-v1',
    'context.db': 'shift-context-v1',
    'documents.db': 'shift-documents-v1',
  }
  if (formats[name]) {
    if (db.get(name === 'history.db' ? 'meta:format' : 'format') !== formats[name]) throw Error(`Unrecognized legacy ${name}`)
  } else {
    const prefix = { cases: 'case/', ideas: 'idea/', catalog: 'project/' }[name]
    for (const key of db.getKeys()) {
      if (
        typeof key === 'string' &&
        (key.startsWith(prefix) || (name !== 'catalog' && ['sequence', 'prefix', 'backup:queue'].includes(key)))
      )
        continue
      throw Error(`Unrecognized legacy ${name}`)
    }
  }
}

async function convertCopy(name, source, target, driver) {
  // The copy is offline. The original lock file is never opened or modified.
  const old = driver.open(dirname(source), { noSubdir: false, readOnly: true, compression: false })
  try {
    validate(name, old)
    function* entries() {
      for (const { key, value } of old.getRange()) {
        if (typeof key !== 'string' || !key || key.includes('\0')) throw Error('Invalid legacy key')
        yield [key, key === 'meta:format' ? 'shift-sqlite-v1' : value]
      }
    }
    const fresh = openStore(target)
    try {
      fresh.transactionSync(() => {
        for (const [key, value] of entries()) fresh.putSync(key, value)
      })
    } finally {
      fresh.close()
    }
    const reopened = openStore(target, true)
    try {
      reopened.verify()
      let count = 0
      for (const [key, value] of entries()) {
        deepStrictEqual(reopened.get(key), value, `Value mismatch during ${name} verification`)
        count++
      }
      if (count !== reopened.getCount() || count !== old.getCount()) throw Error(`Record count mismatch in ${name}`)
      return count
    } finally {
      reopened.close()
    }
  } finally {
    await old.close()
  }
}

function inspect(dir, name) {
  const path = join(dir, name)
  if (!info(path)) return { name, format: 'missing' }
  const file = dataPath(path)
  if (['cases', 'ideas', 'catalog'].includes(name) && file === path) throw Error(`Expected a database directory for ${name}`)
  const format = formatOf(file)
  if (format === 'sqlite') {
    const db = openStore(file, true, { inspecting: true })
    try {
      db.verify()
      db.read(() => validate(name, db, true))
    } finally {
      db.close()
    }
  } else {
    if (format !== 'lmdb' && !(name === 'history.db' && file === path && ['bbolt', 'retired'].includes(format)))
      throw Error(`Unrecognized database at ${name}`)
    requireCleanTarget(file)
  }
  return { name, file, format }
}

function protect(root) {
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } })
  const repo = git('rev-parse', '--is-inside-work-tree')
  if (repo.error?.code === 'ENOENT' || repo.stderr?.startsWith('fatal: not a git repository')) return
  if (repo.status !== 0 || repo.stdout.trim() !== 'true') throw Error('Cannot check Git exclusions')
  const paths = stores.flatMap(name =>
    ['', '.lmdb', '.stage-test', '-journal', '-shm', '-wal', '.migrating', '.migration-lock', '.bbolt'].map(
      suffix => `.shift/${name}${name.endsWith('.db') ? '' : '/data.mdb'}${suffix}`,
    ),
  )
  const check = () => {
    const result = git('check-ignore', '--', ...paths)
    return result.status === 0 && result.stdout.trim().split('\n').length === paths.length
  }
  if (check()) return
  const result = git('rev-parse', '--git-path', 'info/exclude')
  if (result.status !== 0) throw Error('Cannot protect private databases')
  const file = resolve(root, result.stdout.trim())
  const patterns = stores.map(name => `**/.shift/${name}${name.endsWith('.db') ? '*' : '/'}`)
  const existing = info(file) ? readFileSync(file, 'utf8').split(/\r?\n/) : []
  const missing = patterns.filter(row => !existing.includes(row))
  if (missing.length) appendFileSync(file, `\n${missing.join('\n')}\n`)
  if (!check()) throw Error('Exclude private Shift databases and migration files from Git before migration')
}

function durable(file) {
  const fd = openSync(file, 'r+')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

async function stageLegacy(item, stage, driver) {
  const { file, name } = item
  const work = join(stage, name)
  mkdirSync(work, { mode: 0o700 })
  const copy = join(work, 'data.mdb')
  const backup = `${file}.lmdb`
  const target = join(work, 'converted.db')
  const bytes = readFileSync(file)
  const sha256 = contentID(bytes)
  writeFileSync(copy, bytes, { flag: 'wx', mode: 0o600 })
  durable(copy)
  if (hash(copy) !== sha256) throw Error('Legacy copy verification failed')
  const count = await convertCopy(name, copy, target, driver)
  durable(target)
  if (info(backup)) {
    if (formatOf(backup) !== 'lmdb' || hash(backup) !== sha256) throw Error(`Conflicting legacy backup for ${name}`)
  } else {
    if (hash(copy) !== sha256) throw Error('Legacy copy changed')
    renameSync(copy, backup)
    syncDirectory(dirname(backup))
  }
  return { name, file, sha256, count, target, sqlite: hash(target) }
}

// The journal records only logical names and hashes. Never take a filesystem path from it.
async function convert(dir, names, driver) {
  const mark = join(dir, 'history.db.migrating')
  const plan = names.map(name => inspect(dir, name)).filter(item => !['missing', 'sqlite'].includes(item.format))
  if (!plan.length && !info(mark)) return []
  return exclusive(join(dir, 'history.db.migration-lock'), async () => {
    const prior = info(mark)
    if (prior && (!prior.isFile() || prior.nlink !== 1)) throw Error('Invalid migration journal')
    const log = prior ? JSON.parse(readFileSync(mark, 'utf8')) : { rows: [], stages: [] }
    for (const name of log.stages) {
      if (!/^history\.db\.stage-[a-z0-9]{6}$/i.test(name)) throw Error('Invalid migration stage')
      const leftover = join(dir, name)
      if (info(leftover)?.isDirectory()) rmSync(leftover, { recursive: true })
    }
    const stage = mkdtempSync(join(dir, 'history.db.stage-'))
    let publishing = false
    function checkpoint(rows, stages) {
      const journal = join(stage, 'journal')
      writeFileSync(journal, JSON.stringify({ rows, stages }), { mode: 0o600, flag: 'wx' })
      durable(journal)
      renameSync(journal, mark)
      syncDirectory(dir)
    }
    try {
      checkpoint(log.rows, [basename(stage)])
      const pending = []
      const result = []
      let bolt
      for (const name of names) {
        const item = inspect(dir, name)
        const saved = log.rows.find(row => row.name === name)
        if (saved) {
          const backup = item.file + (saved.bolt ? '.bbolt' : '.lmdb')
          const expected = item.format === 'sqlite' ? saved.sqlite : saved.sha256
          if (!item.file || (!(saved.bolt && ['retired', 'bbolt'].includes(item.format)) && hash(item.file) !== expected))
            throw Error(`Database changed during interrupted migration: ${name}`)
          if (formatOf(backup) !== (saved.bolt ? 'bbolt' : 'lmdb') || hash(backup) !== saved.sha256)
            throw Error(`Legacy backup changed: ${name}`)
        }
        if (item.format === 'lmdb') pending.push(await stageLegacy(item, stage, driver()))
        else if (item.format === 'bbolt' || item.format === 'retired') bolt = item
      }
      function publishJournal(migration, staged) {
        const rows = pending.map(({ name, sha256, sqlite }) => ({ name, sha256, sqlite }))
        const stages = [basename(stage)]
        if (migration) {
          const saved = log.rows.find(row => row.bolt)
          if (saved && saved.sha256 !== migration.sha256) throw Error('Legacy archive changed')
          rows.push({ name: bolt.name, bolt: true, sha256: migration.sha256, sqlite: hash(staged) })
          result.push({ name: bolt.name, from: 'bbolt', backup: `${bolt.file}.bbolt`, ...migration })
        }
        for (const record of log.rows) if (!rows.some(row => row.name === record.name)) rows.push(record)
        checkpoint(rows, stages)
        publishing = true
      }
      if (bolt) {
        await useLegacy(bolt.file, true, undefined, publishJournal, stage)
        if (formatOf(bolt.file) !== 'sqlite') throw Error('Legacy archive changed. Retry sft migrate.')
      } else if (pending.length) publishJournal()
      for (const { name, file, sha256, count, target } of pending) {
        if (formatOf(file) !== 'lmdb' || hash(file) !== sha256) throw Error(`Legacy database changed: ${name}`)
        requireCleanTarget(file)
        renameSync(target, file)
        syncDirectory(dirname(file))
        result.push({ name, from: 'LMDB', count, sha256, backup: `${file}.lmdb` })
      }
      if (info(mark)) {
        rmSync(mark)
        syncDirectory(dir)
      }
      return result
    } catch (error) {
      if (!prior && !publishing) rmSync(mark, { force: true })
      throw error
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  })
}

export async function migrate(root, state, load = reader) {
  const project = realpathSync(root)
  const dir = join(project, '.shift')
  if (!info(dir)?.isDirectory()) throw Error('Select a project containing a .shift directory')
  let driver
  const getDriver = () => (driver ??= load())
  protect(project)
  const converted = await convert(dir, stores, getDriver)
  if (info(state) && !info(state).isDirectory()) throw Error('Invalid workspace state directory')
  if (info(state)?.isDirectory()) converted.push(...(await convert(realpathSync(state), ['catalog'], getDriver)))
  return { format: 'SQLite', verified: true, converted }
}
