import { deepStrictEqual } from 'node:assert/strict'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import dependency from './dependencies.cjs'
import { contentID } from './records.mjs'

const bucketNames = ['shifts', 'contents', 'working', 'waiting']
const formatKey = 'meta:format'
export const migrationKey = 'meta:migration'

export function openStore(path, readOnly = false) {
  const directory = lstatSync(path, { throwIfNoEntry: false })?.isDirectory()
  const lock = lstatSync(directory ? join(path, 'lock.mdb') : `${path}-lock`, { throwIfNoEntry: false })
  if (lock && !lock.isFile()) throw new Error('expected a regular archive lock file')
  return dependency('lmdb').open(path, {
    readOnly,
    noSubdir: !directory,
    overlappingSync: false,
    permissionsMode: 0o600,
  })
}

export function readStore(db, callback) {
  const transaction = db.useReadTransaction()
  try {
    return callback(transaction)
  } finally {
    transaction.done()
  }
}

function table(db, name, transaction) {
  // Keep arbitrary session IDs and record names within LMDB's key-size limit.
  const hashed = name === 'waiting' || name === 'working'
  const prefix = `${name}:`
  const range = { start: prefix, end: `${name};`, transaction }
  const physicalKey = key => prefix + (hashed ? contentID(key) : key)
  // The message pack decoder rewrites __proto__ object properties. File names are data.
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
  if (db.get(formatKey, { transaction }) !== 'shift-lmdb-v1') throw new Error('unrecognized shift archive')
  const buckets = Object.fromEntries(bucketNames.map(name => [name, table(db, name, transaction)]))
  return {
    ...buckets,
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

export function legacyStore(snapshot) {
  return {
    legacy: true,
    ...Object.fromEntries(
      bucketNames.map(name => [
        name,
        {
          get: key => snapshot.buckets[name]?.get(key),
          *entries(reverse = false) {
            const rows = [...(snapshot.buckets[name] ?? [])]
            yield* reverse ? rows.reverse() : rows
          },
        },
      ]),
    ),
    initialized: snapshot.initialized,
  }
}

export function populateStore(db, snapshot, migration) {
  db.transactionSync(() => {
    db.putSync(formatKey, 'shift-lmdb-v1')
    if (!snapshot) return
    const store = archiveStore(db)
    if (snapshot.initialized) store.initialize()
    for (const name of bucketNames) {
      if (snapshot.sequences[name] !== undefined) db.putSync(`sequence:${name}`, snapshot.sequences[name])
      for (const [key, value] of snapshot.buckets[name] ?? []) store[name].set(key, value)
    }
    db.putSync(migrationKey, migration)
    db.putSync('meta:upgrade-review', true)
  })
}

export function verifyStore(db, snapshot, migration) {
  readStore(db, transaction => {
    const store = archiveStore(db, transaction)
    deepStrictEqual(store.initialized, snapshot?.initialized ?? false)
    for (const name of bucketNames) {
      deepStrictEqual(new Map(store[name].entries()), snapshot?.buckets[name] ?? new Map())
      deepStrictEqual(db.get(`sequence:${name}`, { transaction }), snapshot?.sequences[name])
    }
    deepStrictEqual(db.get(migrationKey, { transaction }), migration)
  })
}
