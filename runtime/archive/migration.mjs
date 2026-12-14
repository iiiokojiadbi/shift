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
import { contentID } from './records.mjs'
import { requireCleanTarget } from './sqlite.mjs'
import { openStore, populateStore, verifyStore } from './store.mjs'

export function syncDirectory(path) {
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

export async function publishArchive(path, snapshot, migration, beforePublish, workDir) {
  const dir = dirname(path)
  const stage = mkdtempSync(join(workDir ?? dir, `${basename(path)}.stage-`))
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
      reopened.verify()
      verifyStore(reopened, snapshot, migration)
    } finally {
      await reopened.close()
    }
    if (beforePublish || !lstatSync(path, { throwIfNoEntry: false })) requireCleanTarget(path)
    if (beforePublish) {
      beforePublish(stage, staged)
      renameSync(staged, path)
    } else {
      try {
        if (directory) renameSync(staged, path)
        else {
          linkSync(staged, path)
          rmSync(staged, { force: true })
        }
      } catch (error) {
        if (error.code !== 'EEXIST' && !(directory && lstatSync(path, { throwIfNoEntry: false }))) throw error
      }
    }
    syncDirectory(dir)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

// bbolt participates in the kernel flock protocol on Unix. Only load this bridge for legacy files.
export async function lockLegacy(fd, write) {
  if (process.platform === 'win32') throw Error('Convert an offline copy of the legacy archive on Linux or macOS.')
  const { dlopen } = await import('bun:ffi')
  const libc =
    process.platform === 'darwin'
      ? '/usr/lib/libSystem.B.dylib'
      : process.report.getReport().header.glibcVersionRuntime
        ? 'libc.so.6'
        : 'libc.so'
  const library = dlopen(libc, { flock: { args: ['int', 'int'], returns: 'int' } })
  try {
    const deadline = Date.now() + 5000
    // LOCK_EX or LOCK_SH, always with LOCK_NB. The lock lives until close(fd).
    while (library.symbols.flock(fd, (write ? 2 : 1) | 4) !== 0) {
      if (Date.now() >= deadline) throw Error('Cannot lock the legacy bbolt archive. Stop old clients and retry.')
      await setTimeout(50)
    }
  } finally {
    library.close()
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

export async function useLegacy(path, write, read, onVerified, workDir) {
  const fd = openSync(path, write ? 'r+' : 'r')
  try {
    const detected = archiveFormat(fd)
    if (!['retired', 'bbolt'].includes(detected)) return { retry: true }
    await lockLegacy(fd, write)
    const current = lstatSync(path, { bigint: true, throwIfNoEntry: false })
    const opened = fstatSync(fd, { bigint: true })
    // A concurrent migrator may have published SQLite while we waited on the old inode.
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
    await publishArchive(
      path,
      snapshot,
      migration,
      (stage, staged) => {
        if (!retired) saveBackup(backup, stage, source)
        onVerified?.(migration, staged)
        if (!retired) retireLegacy(fd)
      },
      workDir,
    )
    return { retry: true }
  } finally {
    closeSync(fd)
  }
}
