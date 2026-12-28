import { Database } from 'bun:sqlite'
import { onTestFinished, test } from 'bun:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { archiveCall } from '../archive.mjs'
import { dataPath, exclusive, formatOf, openStore } from '../sqlite.mjs'

function fixture() {
  const base = join(tmpdir(), 'shift')
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, 'sqlite-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, path: join(dir, 'history.db') }
}

const read = { action: 'working-list' }
const write = { action: 'working-write', changes: { board: { text: 'Prior' } } }

test('SQLite archives reopen in either layout with the same revisions and delivery state', async () => {
  const { path } = fixture()
  const records = await archiveCall(path, write)
  const id = await archiveCall(path, {
    action: 'begin',
    key: 'first',
    about: '---\ndescription: Starting\nafter: wait\n---',
    files: { board: 'Prior', letter: 'Next' },
  })
  await archiveCall(path, {
    action: 'finish',
    id,
    about: '---\ndescription: Complete\nafter: wait\n---',
    state: 'complete',
    limit: 2,
    session: 'reader',
    wait: true,
  })
  assert.equal(dataPath(path), process.platform === 'win32' ? join(path, 'data.mdb') : path)
  for (const directory of [false, true]) {
    const target = fixture().path
    if (directory) mkdirSync(target)
    copyFileSync(dataPath(path), dataPath(target))
    assert.deepEqual(await archiveCall(target, read), records)
    assert.equal((await archiveCall(target, { action: 'waiting', session: 'reader' })).id, id)
    const revision = records['board'].revision
    const next = await archiveCall(target, { action: 'working-write', changes: { board: { text: 'After', revision } } })
    assert.notEqual(next['board'].revision, revision)
    assert.deepEqual(await archiveCall(target, read), next)
  }
})

test('an incompatible archive directs the reader to a separate project and preserves every byte', async () => {
  const { path } = fixture()
  const db = openStore(path)
  try {
    db.transactionSync(() => {
      db.putSync('meta:format', 'shift-sqlite-v2')
      db.putSync('record:board', { text: 'Preserve this' })
    })
  } finally {
    db.close()
  }
  const before = readFileSync(dataPath(path))
  for (const action of [read, write]) {
    await assert.rejects(archiveCall(path, action), /matching Shift version.*separate project/)
    assert.deepEqual(readFileSync(dataPath(path)), before)
  }
})

test('unknown and truncated stores are never initialized or replaced', async () => {
  for (const directory of [false, true]) {
    for (const bytes of ['', 'unknown database', 'SQLite format 3\0invalid']) {
      const { path, dir } = fixture()
      if (directory) {
        mkdirSync(path)
        await assert.rejects(archiveCall(path, write))
        assert.deepEqual(readdirSync(path), [])
      }
      const file = dataPath(path)
      writeFileSync(file, bytes)
      await assert.rejects(archiveCall(path, read))
      await assert.rejects(archiveCall(path, write))
      assert.equal(readFileSync(file, 'utf8'), bytes)
      assert.deepEqual(readdirSync(dir), ['history.db'])
      if (directory) assert.deepEqual(readdirSync(path), ['data.mdb'])
    }
  }
})

test('unknown files keep links that resemble interrupted publication in either layout', async () => {
  for (const directory of [false, true]) {
    for (const bytes of ['unknown database', 'SQLite format 3\0invalid', null]) {
      const { path } = fixture()
      if (directory) mkdirSync(path)
      const file = dataPath(path)
      const stage = `${file}.stage-${crypto.randomUUID()}`
      if (bytes !== null) writeFileSync(file, bytes)
      else {
        const db = new Database(file, { create: true })
        db.exec('CREATE TABLE other(data TEXT)')
        db.close()
      }
      const original = readFileSync(file)
      linkSync(file, stage)
      for (const operation of [read, write]) {
        await assert.rejects(archiveCall(path, operation))
        assert.deepEqual(readFileSync(stage), original)
        assert.deepEqual(readFileSync(file), original)
      }
    }
  }
})

test('interrupted conversions block access without touching journals or creating stores', async () => {
  const { path, dir } = fixture()
  const marker = path + '.migrating'
  writeFileSync(marker, 'preserve')
  for (const operation of [read, write, { action: 'context-list' }])
    await assert.rejects(archiveCall(path, operation), /Interrupted storage migration.*0.63.0/)
  assert.throws(() => openStore(join(dir, 'cases')), /Interrupted storage migration/)
  assert.equal(readFileSync(marker, 'utf8'), 'preserve')
  assert.deepEqual(readdirSync(dir), ['history.db.migrating'])
})

test('a foreign SQLite sidecar cannot roll a fresh archive back', async () => {
  const { path } = fixture()
  for (const suffix of ['-wal', '-shm', '-journal']) {
    writeFileSync(path + suffix, 'unrelated')
    await assert.rejects(archiveCall(path, write), /sidecar/)
    assert.equal(existsSync(path), false)
    rmSync(path + suffix)
  }
})

function child(source, ...args) {
  return spawnSync(process.execPath, ['--no-install', '--no-env-file', '-e', source, ...args], {
    cwd: import.meta.dirname,
    encoding: 'utf8',
    timeout: 10000,
  })
}

test('the first reader after a writer crash rolls back spilled pages', async () => {
  const { path } = fixture()
  const write = await archiveCall(path, { action: 'working-write', changes: { board: { text: 'Prior' } } })
  const result = child(
    `import {openStore} from '../sqlite.mjs'
 const db=openStore(process.argv[1])
 db.transactionSync(()=>{db.clearSync(); for(let i=0;i<160;i++)db.putSync(String(i),'x'.repeat(65536));process.kill(process.pid,'SIGKILL')})`,
    path,
  )
  assert.equal(result.signal, 'SIGKILL', result.stderr)
  assert.ok(existsSync(`${dataPath(path)}-journal`))
  assert.deepEqual(await archiveCall(path, { action: 'working-list' }), write)
})

test('a second local caller cannot release the publisher lock to another process', async () => {
  const { dir } = fixture()
  const path = join(dir, 'guard')
  const { next } = await exclusive(path, () => {
    const next = exclusive(path, () => 2)
    const check = child(
      `import {Database} from 'bun:sqlite'
  const db=new Database(process.argv[1])
  try{db.exec('PRAGMA busy_timeout=10;BEGIN IMMEDIATE')}catch(e){if(e.code==='SQLITE_BUSY')process.exit(89);throw e}`,
      path,
    )
    assert.equal(check.status, 89, check.stderr)
    return { next }
  })
  assert.equal(await next, 2)
})

test('recover the exact staging link after a crash during initial publication', async () => {
  const { path: archive } = fixture()
  const result = child(
    `const fs=require('node:fs')
 const {archiveCall}=await import('../archive.mjs')
 await archiveCall(process.argv[1],{action:'working-write',changes:{'board':{text:'First'}}})`,
    archive,
  )
  const path = dataPath(archive)
  assert.equal(result.status, 0, result.stderr)
  linkSync(path, `${path}.another`)
  assert.throws(() => openStore(path), /independent/)
  rmSync(`${path}.another`)
  const stage = `${path}.stage-${crypto.randomUUID()}`
  linkSync(path, stage)
  assert.equal(formatOf(path), 'sqlite')
  assert.equal(existsSync(stage), false)
  assert.equal((await archiveCall(path, { action: 'working-list' }))['board'].text, 'First')
})

test('a linked rollback journal is still rejected before opening an existing store', async () => {
  const { path } = fixture()
  await archiveCall(path, write)
  const file = dataPath(path)
  const original = file + '.copy'
  writeFileSync(original, 'independent content')
  linkSync(original, file + '-journal')
  assert.throws(() => openStore(path, true), /linked SQLite sidecar/)
  assert.equal(readFileSync(original, 'utf8'), 'independent content')
})
