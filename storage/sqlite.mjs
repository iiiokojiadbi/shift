// One file per store. Retain the physical path so an older client cannot recreate a missing store.
import { Database } from 'bun:sqlite'
import { closeSync, linkSync, lstatSync, openSync, readdirSync, readSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

const signature = Buffer.from('SQLite format 3\0')
const applicationId = 1397118001

export function dataPath(path) {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ? join(path, 'data.mdb') : path
}

// A crash after link() can leave the private staging name on a freshly created
// store. Only remove that exact link, never an arbitrary second name.
function finishPublication(file) {
  const dir = dirname(file)
  const prefix = `${basename(file)}.stage-`
  const current = lstatSync(file, { bigint: true })
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.name.startsWith(prefix)) continue
    const id = entry.name.slice(prefix.length)
    let candidate
    if (entry.isFile() && /^[a-f0-9-]{36}$/.test(id)) candidate = join(dir, entry.name)
    else if (entry.isDirectory() && /^[a-zA-Z0-9]{6}$/.test(id)) candidate = join(dir, entry.name, 'archive.db')
    else continue
    const stage = lstatSync(candidate, { bigint: true, throwIfNoEntry: false })
    if (stage?.isFile() && stage.dev === current.dev && stage.ino === current.ino) {
      rmSync(candidate, { force: true })
      break
    }
  }
}

export function formatOf(file) {
  let stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return 'missing'
  if (!stat.isFile()) throw Error('Expected an independent regular database file')
  const fd = openSync(file, 'r')
  try {
    const header = Buffer.alloc(signature.length)
    if (readSync(fd, header) !== signature.length || !header.equals(signature)) return 'unknown'
  } finally {
    closeSync(fd)
  }
  if (stat.nlink === 2) {
    // A staging name alone cannot establish ownership of a foreign or truncated database.
    const db = new Database(file, { readonly: true })
    try {
      db.exec('PRAGMA trusted_schema=OFF')
      if (db.query('PRAGMA application_id').get().application_id !== applicationId) throw Error('Not a Shift SQLite store')
      db.query('SELECT key, value FROM entries LIMIT 1').get()
      db.query('SELECT revision FROM generation WHERE id=1').get()
    } finally {
      db.close()
    }
    finishPublication(file)
    stat = lstatSync(file)
  }
  if (stat.nlink !== 1) throw Error('Expected an independent regular database file')
  return 'sqlite'
}

// JSON numbers cannot hold the uint64 counters and completion IDs. Escape literal strings in the same namespace.
function encode(value) {
  return JSON.stringify(value, (_, item) => {
    if (typeof item === 'bigint') return `~i${item}`
    if (typeof item === 'string' && item.startsWith('~')) return `~${item}`
    return item
  })
}
function decode(text) {
  return JSON.parse(text, (_, item) => {
    if (typeof item !== 'string') return item
    if (item.startsWith('~~')) return item.slice(1)
    return item.startsWith('~i') ? BigInt(item.slice(2)) : item
  })
}

// Publish a fully initialized database. Never interpret a truncated file as a new store.
function initialize(file) {
  const stage = `${file}.stage-${crypto.randomUUID()}`
  const db = new Database(':memory:')
  try {
    db.exec(`PRAGMA application_id=${applicationId};
      CREATE TABLE entries (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE generation (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL);
      INSERT INTO generation VALUES(1,0)`)
    writeFileSync(stage, db.serialize(), { flag: 'wx', mode: 0o600, flush: true })
    try {
      linkSync(stage, file)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    } finally {
      rmSync(stage, { force: true })
    }
  } finally {
    db.close()
  }
}

export function requireReady(dir) {
  if (lstatSync(join(dir, 'history.db.migrating'), { throwIfNoEntry: false }))
    throw Error('Interrupted storage migration. Preserve all files and finish conversion with Shift 0.63.0 before upgrading.')
}

export function requireCleanTarget(file) {
  for (const suffix of ['-journal', '-shm', '-wal']) {
    if (lstatSync(file + suffix, { throwIfNoEntry: false })) throw Error(`Unexpected SQLite sidecar at ${file}`)
  }
}

export function openStore(path, readOnly = false, { create = true, recover = true, busyTimeout = 10000 } = {}) {
  requireReady(dirname(path))
  const file = dataPath(path)
  for (const suffix of ['-journal', '-wal', '-shm']) {
    const sidecar = file + suffix
    let info = lstatSync(sidecar, { throwIfNoEntry: false })
    // A concurrent commit can unlink the journal during lstat. Check the current directory entry once.
    if (info?.isFile() && info.nlink === 0) info = lstatSync(sidecar, { throwIfNoEntry: false })
    if (info && (!info.isFile() || info.nlink !== 1)) throw Error('Unexpected linked SQLite sidecar')
  }
  const format = formatOf(file)
  if (format === 'missing' && !readOnly && create) {
    requireCleanTarget(file)
    initialize(file)
  } else if (format !== 'sqlite')
    throw Error('Unknown database format. Preserve the original. Convert older stores with Shift 0.63.0 before upgrading.')
  const db = new Database(file, { readonly: readOnly, readwrite: !readOnly, strict: true })
  try {
    db.exec(`PRAGMA busy_timeout=${busyTimeout}; PRAGMA trusted_schema=OFF`)
    if (db.query('PRAGMA application_id').get().application_id !== applicationId) throw Error('Not a Shift SQLite store')
    const get = db.query('SELECT value FROM entries WHERE key=?')
    const scalar = sql => db.query(sql).get().n
    let dirty = false
    function* range({ start, end, reverse = false, owner } = {}) {
      const bounds = start === undefined ? '' : reverse ? 'WHERE key <= ? AND key > ?' : 'WHERE key >= ? AND key < ?'
      const args = bounds ? [start, end] : []
      const ownerFilter = owner === undefined ? '' : " AND json_extract(value, '$.path') = ?"
      if (ownerFilter) args.push(owner)
      const statement = db.query(`SELECT key, value FROM entries ${bounds}${ownerFilter} ORDER BY key ${reverse ? 'DESC' : 'ASC'}`)
      for (const row of statement.all(...args)) yield { key: row.key, value: decode(row.value) }
    }
    const store = {
      get(key) {
        const row = get.get(key)
        return row ? decode(row.value) : undefined
      },
      doesExist: key => !!db.query('SELECT 1 FROM entries WHERE key=?').get(key),
      // Keep article bodies in SQLite when the caller only checks the working revision.
      recordRevision: key => db.query("SELECT json_extract(value, '$.revision') AS revision FROM entries WHERE key=?").get(key)?.revision,
      getRange: range,
      *getKeys({ start, end } = {}) {
        if (start === undefined) {
          for (const row of db.query('SELECT key FROM entries ORDER BY key').all()) yield row.key
          return
        }
        for (const row of db.query('SELECT key FROM entries WHERE key >= ? AND key < ? ORDER BY key').all(start, end)) yield row.key
      },
      getCount: () => scalar('SELECT count(*) n FROM entries'),
      getKeysCount: ({ start, end }) => db.query('SELECT count(*) n FROM entries WHERE key>=? AND key<?').get(start, end).n,
      revision: () => scalar('SELECT revision n FROM generation WHERE id=1'),
      putSync(key, value) {
        db.query('INSERT OR REPLACE INTO entries VALUES(?,?)').run(key, encode(value))
        if (!key.startsWith('backup:')) dirty = true
      },
      removeSync(key) {
        const changed = db.query('DELETE FROM entries WHERE key=?').run(key).changes
        if (changed && !key.startsWith('backup:')) dirty = true
        return !!changed
      },
      clearSync() {
        db.exec('DELETE FROM entries')
        dirty = true
      },
      transactionSync(fn) {
        return db
          .transaction(() => {
            dirty = false
            const value = fn()
            if (dirty) db.exec('UPDATE generation SET revision=revision+1 WHERE id=1')
            return value
          })
          .immediate()
      },
      read(fn) {
        return db.transaction(fn).deferred()
      },
      verify() {
        if (db.query('PRAGMA integrity_check').get().integrity_check !== 'ok') throw Error('SQLite verification failed')
      },
      close() {
        db.close()
      },
    }
    return store
  } catch (error) {
    db.close()
    if (readOnly && recover && error.code === 'SQLITE_READONLY_ROLLBACK') {
      // SQLite must undo spilled pages from a dead writer before any reader can proceed.
      const recovery = new Database(file, { readwrite: true, create: false })
      try {
        recovery.exec('PRAGMA busy_timeout=10000; PRAGMA trusted_schema=OFF; SELECT count(*) FROM sqlite_schema')
      } finally {
        recovery.close()
      }
      return openStore(path, true, { create, recover: false, busyTimeout })
    }
    throw error
  }
}

// Hold a separate lock across asynchronous Git operations. A killed process
// drops its lock without holding a transaction in any of the actual data stores.
export async function exclusive(file, fn) {
  // A raw open/close here would drop this process's existing POSIX locks on the inode.
  const info = lstatSync(file, { throwIfNoEntry: false })
  if (info && (!info.isFile() || info.nlink !== 1)) throw Error('Invalid lock file')
  const lock = new Database(file, { create: true })
  try {
    const deadline = Date.now() + 30000
    lock.exec('PRAGMA busy_timeout=50')
    for (;;) {
      try {
        lock.exec('BEGIN IMMEDIATE')
        break
      } catch (error) {
        if (error.code !== 'SQLITE_BUSY' || Date.now() > deadline) throw error
        await Bun.sleep(50)
      }
    }
    return await fn()
  } finally {
    lock.close()
  }
}
