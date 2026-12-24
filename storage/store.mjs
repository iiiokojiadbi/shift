import { closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, renameSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { openStore, requireCleanTarget } from './sqlite.mjs'
export { openStore }

import { contentID } from './records.mjs'

const bucketNames = ['shifts', 'contents', 'working', 'waiting']
const formatKey = 'meta:format'

export function readStore(db, callback) {
  return db.read(callback)
}

function table(db, name, transaction) {
  // Preserve hashed keys from previous archives.
  const hashed = name === 'waiting' || name === 'working'
  const prefix = `${name}:`
  const range = { start: prefix, end: `${name};`, transaction }
  const physicalKey = key => prefix + (hashed ? contentID(key) : key)
  // Keep the original entry array encoding for arbitrary file names.
  const decode = value => (name === 'shifts' && value !== undefined ? { ...value, files: Object.fromEntries(value.files) } : value)
  return {
    get(key) {
      if (!key) return undefined
      const value = db.get(physicalKey(key), { transaction })
      if (!hashed || value === undefined) return decode(value)
      if (value[0] !== key) throw new Error(`damaged archive key in ${name}`)
      return value[1]
    },
    has(key) {
      return key !== '' && db.get(physicalKey(key), { transaction }) !== undefined
    },
    set(key, value) {
      const encoded = name === 'shifts' ? { ...value, files: Object.entries(value.files) } : value
      db.putSync(physicalKey(key), hashed ? [key, encoded] : encoded)
    },
    delete(key) {
      if (key) db.removeSync(physicalKey(key))
    },
    *entries(reverse = false) {
      const bounds = reverse ? { start: range.end, end: range.start } : range
      for (const { key, value } of db.getRange({ ...bounds, transaction, reverse })) {
        yield hashed ? value : [key.slice(prefix.length), decode(value)]
      }
    },
    *keys() {
      for (const key of db.getKeys(range)) yield key.slice(prefix.length)
    },
  }
}

export function archiveStore(db, transaction) {
  if (db.get(formatKey, { transaction }) !== 'shift-sqlite-v1') throw new Error('unrecognized shift archive')
  const buckets = Object.fromEntries(bucketNames.map(name => [name, table(db, name, transaction)]))
  return {
    ...buckets,
    addressFiles: () => db.getRange({ start: 'address-file:', end: 'address-file;', transaction }),
    shadowKeys: () => db.getKeys({ start: 'shadow:', end: 'shadow;', transaction }),
    dropAddress: number => db.removeSync('address-file:' + number),
    proof: key => db.get(key, { transaction }),
    setProof: (key, value) => db.putSync(key, value),
    links: () => db.get('meta:knowledge-links', { transaction }) ?? [],
    setLinks: rows => db.putSync('meta:knowledge-links', rows),
    initialized: db.get('meta:initialized', { transaction }) === true,
    initialize: () => db.putSync('meta:initialized', true),
    next(name) {
      const key = `sequence:${name}`
      const sequence = (db.get(key) ?? 0n) + 1n
      if (sequence > 0xffffffffffffffffn) throw new Error(`archive sequence exhausted: ${name}`)
      db.putSync(key, sequence)
      return sequence
    },
  }
}

// Publish a complete, verified archive without replacing another starter's file.
export async function publishArchive(path) {
  const dir = dirname(path)
  const stage = mkdtempSync(join(dir, `${basename(path)}.stage-`))
  const directory = process.platform === 'win32'
  const staged = join(stage, directory ? 'archive' : 'archive.db')
  try {
    if (directory) mkdirSync(staged, { mode: 0o700 })
    const db = openStore(staged)
    try {
      db.transactionSync(() => db.putSync(formatKey, 'shift-sqlite-v1'))
    } finally {
      db.close()
    }
    const reopened = openStore(staged, true)
    try {
      reopened.verify()
      archiveStore(reopened)
    } finally {
      reopened.close()
    }
    if (!lstatSync(path, { throwIfNoEntry: false })) requireCleanTarget(path)
    try {
      if (directory) renameSync(staged, path)
      else {
        linkSync(staged, path)
        rmSync(staged, { force: true })
      }
    } catch (error) {
      if (error.code !== 'EEXIST' && !(directory && lstatSync(path, { throwIfNoEntry: false }))) throw error
    }
    if (!directory) {
      const fd = openSync(dir, 'r')
      try {
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
    }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
