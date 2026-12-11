import {
  closeSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { archiveFormat, migrationMarker, readBbolt } from './bbolt.mjs'
import dependency from './dependencies.cjs'
import { contentID } from './records.mjs'
import { openStore, populateStore, verifyStore } from './store.mjs'

function syncDirectory(path) {
  // Node cannot fsync a directory on Windows. In-place legacy retirement requires it.
  if (process.platform === 'win32') return
  const fd = openSync(path, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function readRegular(path) {
  if (!lstatSync(path).isFile()) throw new Error(`expected a regular archive file: ${path}`)
  return readFileSync(path)
}

export async function publishArchive(path, snapshot, migration, beforePublish) {
  const dir = dirname(path)
  const stage = mkdtempSync(join(dir, `.${basename(path)}-`))
  const directory = process.platform === 'win32'
  const staged = join(stage, directory ? 'archive' : 'archive.db')
  try {
    if (directory) mkdirSync(staged, { mode: 0o700 })
    const db = openStore(staged)
    try {
      populateStore(db, snapshot, migration)
    } finally {
      await db.close()
    }
    const reopened = openStore(staged, true)
    try {
      verifyStore(reopened, snapshot, migration)
    } finally {
      await reopened.close()
    }
    if (beforePublish) {
      beforePublish(stage)
      renameSync(staged, path)
    } else {
      try {
        if (directory) renameSync(staged, path)
        else linkSync(staged, path)
      } catch (error) {
        if (error.code !== 'EEXIST' && !(directory && lstatSync(path, { throwIfNoEntry: false }))) throw error
      }
    }
    syncDirectory(dir)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

async function lockLegacy(fd, write) {
  let locking
  try {
    locking = dependency('fs-ext-extra-prebuilt')
  } catch (error) {
    throw new Error('Cannot lock the legacy bbolt archive. Install the Shift archive locking dependency and retry.', { cause: error })
  }
  const deadline = Date.now() + 5000
  for (;;) {
    try {
      if (process.platform === 'win32') {
        // bbolt locks its own sentinel byte at uint64(-1), beyond the last data page.
        locking.lockFileExSync(fd, write ? 3 : 1, 0xffffffff, 0xffffffff, 1, 0)
      } else {
        locking.flockSync(fd, write ? 'exnb' : 'shnb')
      }
      return
    } catch (error) {
      if (!['EAGAIN', 'EWOULDBLOCK', 'EINTR'].includes(error.code)) {
        throw new Error(`Cannot lock the legacy bbolt archive: ${error.message}`, { cause: error })
      }
      if (Date.now() >= deadline) throw new Error('legacy bbolt archive is busy; retry after the other archive operation finishes')
      await setTimeout(50)
    }
  }
}

function saveBackup(path, stage, source) {
  const previous = lstatSync(path, { throwIfNoEntry: false })
  if (previous) {
    const old = readRegular(path)
    if (old.equals(source)) {
      syncDirectory(dirname(path))
      return
    }
    // A prior attempt may have saved a backup before another old client committed.
    // Preserve that copy as well before updating the recovery source for this attempt.
    readBbolt(old)
    const retained = `${path}.${contentID(old)}`
    try {
      linkSync(path, retained)
    } catch (error) {
      if (error.code !== 'EEXIST' || !readRegular(retained).equals(old)) throw error
    }
    syncDirectory(dirname(path))
  }

  const copy = join(stage, 'legacy.db')
  const fd = openSync(copy, 'wx', 0o600)
  try {
    writeFileSync(fd, source)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  if (!readRegular(copy).equals(source)) throw new Error('legacy archive backup verification failed')
  renameSync(copy, path)
  syncDirectory(dirname(path))
}

function requireIndependentArchive(stat) {
  if (stat.nlink !== 1n) throw new Error('Cannot migrate a bbolt archive with a hard link. Replace it with an independent copy first.')
}

function retireLegacy(fd) {
  requireIndependentArchive(fstatSync(fd, { bigint: true }))
  // The backup is durable before we modify the old inode. A Go writer already
  // waiting on it will see an invalid nonempty file as soon as it gets the lock.
  if (writeSync(fd, migrationMarker, 0, migrationMarker.length, 0) !== migrationMarker.length) {
    throw new Error('incomplete legacy archive retirement marker')
  }
  fsyncSync(fd)
  ftruncateSync(fd, migrationMarker.length)
  fsyncSync(fd)
}

export async function useLegacy(path, write, read) {
  const fd = openSync(path, write ? 'r+' : 'r')
  try {
    const detected = archiveFormat(fd)
    if (!['retired', 'bbolt'].includes(detected)) return { retry: true }
    await lockLegacy(fd, write)
    const current = lstatSync(path, { bigint: true, throwIfNoEntry: false })
    const opened = fstatSync(fd, { bigint: true })
    // A concurrent migrator may have published LMDB while we waited on the old inode.
    if (!current?.isFile() || current.dev !== opened.dev || current.ino !== opened.ino) return { retry: true }

    const retired = archiveFormat(fd) === 'retired'
    if (write && !retired) requireIndependentArchive(opened)
    const backup = `${path}.bbolt`
    let source = retired ? readRegular(backup) : readFileSync(fd)
    // If interrupted between writing the header marker and truncating it, the
    // metadata itself is intact. Reuse the unmodified backup when it matches.
    if (!retired && source.subarray(0, migrationMarker.length).equals(migrationMarker) && lstatSync(backup, { throwIfNoEntry: false })) {
      const prior = readRegular(backup)
      if (prior.subarray(migrationMarker.length).equals(source.subarray(migrationMarker.length))) source = prior
    }
    const snapshot = readBbolt(source)
    if (!write) return { result: read(snapshot) }

    const migration = {
      sha256: contentID(source),
      counts: Object.fromEntries(Object.entries(snapshot.buckets).map(([name, records]) => [name, records.size])),
    }
    await publishArchive(path, snapshot, migration, stage => {
      if (!retired) {
        saveBackup(backup, stage, source)
        retireLegacy(fd)
      }
    })
    return { retry: true }
  } finally {
    closeSync(fd)
  }
}
