import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import * as lmdb from 'lmdb'
import { archiveCall } from '../archive.mjs'
import { migrate } from '../convert.mjs'
import { contentID } from '../records.mjs'
import { exclusive, formatOf, openStore } from '../sqlite.mjs'

function fixture(t) {
  const base = join(tmpdir(), 'shift')
  mkdirSync(base, { recursive: true })
  const root = mkdtempSync(join(base, 'conversion-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, '.shift'),
    state = join(root, 'state')
  mkdirSync(dir)
  mkdirSync(state)
  const path = join(dir, 'history.db')
  return { root, dir, state, path, run: () => migrate(root, state, () => lmdb) }
}

async function legacy(file, records, directory = false) {
  const db = lmdb.open(file, { noSubdir: !directory, compression: false, overlappingSync: false })
  try {
    db.transactionSync(() => {
      for (const [key, value] of Object.entries(records)) db.putSync(key, value)
    })
  } finally {
    await db.close()
  }
}
const history = {
  'meta:format': 'shift-lmdb-v1',
  'meta:initialized': true,
  'sequence:working': 0xfffffffffffffff0n,
  'meta:knowledge-links': [{ id: 'k-2', topic: '~i123' }],
  'meta:proof': { completion: 0x8000000000000000n },
  [`waiting:${contentID('chat')}`]: ['chat', 's-0000000000000001'],
  'backup:queue': { id: 'test', rows: [], gap: 'missing' },
}
const fixtureBytes = gunzipSync(readFileSync(new URL('fixtures/bbolt.db.gz', import.meta.url)))

test('all legacy stores reopen with exact keys, counters, metadata, queues and independent originals', async t => {
  const { dir, state, run, path } = fixture(t)
  await legacy(path, history)
  const docs = join(dir, 'documents.db')
  await legacy(docs, { format: 'shift-documents-v1', 'doc/a': { text: '~i12', revision: 'current' } })
  await legacy(join(dir, 'context.db'), { format: 'shift-context-v1', sequence: 42 })
  await legacy(join(dir, 'cases'), { prefix: 'DEMO', sequence: 23, 'case/DEMO-11': { revision: 4, id: 'DEMO-11', title: '~~~' } }, true)
  await legacy(join(dir, 'ideas'), { sequence: 100, 'idea/19': { id: 19, points: ['first'] } }, true)
  await legacy(join(state, 'catalog'), { 'project/example': { id: 'example' } }, true)
  const original = contentID(readFileSync(path))
  await assert.rejects(archiveCall(path, { action: 'working-list' }), /sft migrate/)
  const reports = await Promise.all([run(), run()])
  assert.equal(reports.flatMap(row => row.converted).length, 6)
  assert.equal(contentID(readFileSync(`${path}.lmdb`)), original)
  assert.equal(formatOf(path), 'sqlite')
  const db = openStore(path, true)
  try {
    for (const [key, value] of Object.entries(history)) assert.deepEqual(db.get(key), key === 'meta:format' ? 'shift-sqlite-v1' : value)
  } finally {
    db.close()
  }
  const result = await archiveCall(path, { action: 'working-write', changes: { 'board.md': { text: 'Changed' } } })
  assert.equal(result['board.md'].revision, 'r-fffffffffffffff1')
  assert.deepEqual((await run()).converted, [])
  copyFileSync(docs, path)
  await assert.rejects(run(), /Unrecognized/)
})

test('reject conflicts before publishing a mixed bbolt and LMDB project', async t => {
  const { dir, run, path } = fixture(t)
  writeFileSync(path, fixtureBytes)
  const cases = join(dir, 'cases')
  await legacy(cases, { sequence: 5 }, true)
  writeFileSync(join(cases, 'data.mdb.lmdb'), 'occupied')
  await assert.rejects(run(), /Conflicting/)
  assert.deepEqual(readFileSync(path), fixtureBytes)
  assert.equal(formatOf(join(cases, 'data.mdb')), 'lmdb')
})

test('a foreign SQLite sidecar cannot roll a fresh or migrated archive back', async t => {
  const { path } = fixture(t)
  const write = () => archiveCall(path, { action: 'working-write', changes: { 'board.md': { text: 'Changed' } } })
  for (const suffix of ['-wal', '-shm', '-journal']) {
    writeFileSync(path + suffix, 'unrelated')
    await assert.rejects(write(), /sidecar/)
    assert.equal(existsSync(path), false)
    if (process.platform !== 'win32') {
      writeFileSync(path, fixtureBytes)
      await assert.rejects(archiveCall(path, { action: 'migrate' }), /sidecar/)
      assert.deepEqual(readFileSync(path), fixtureBytes)
      rmSync(path)
    }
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

test('the first reader after a writer crash rolls back spilled pages', async t => {
  const { path } = fixture(t)
  const write = await archiveCall(path, { action: 'working-write', changes: { 'board.md': { text: 'Prior' } } })
  const result = child(
    `import {openStore} from '../sqlite.mjs'
 const db=openStore(process.argv[1])
 db.transactionSync(()=>{db.clearSync(); for(let i=0;i<160;i++)db.putSync(String(i),'x'.repeat(65536));process.kill(process.pid,'SIGKILL')})`,
    path,
  )
  assert.equal(result.signal, 'SIGKILL', result.stderr)
  assert.ok(existsSync(`${path}-journal`))
  assert.deepEqual(await archiveCall(path, { action: 'working-list' }), write)
})

test('a second local caller cannot release the publisher lock to another process', async t => {
  const { dir } = fixture(t)
  const path = join(dir, 'guard')
  let next
  await exclusive(path, async () => {
    next = exclusive(path, () => 2)
    const check = child(
      `import {Database} from 'bun:sqlite'
  const db=new Database(process.argv[1])
  try{db.exec('PRAGMA busy_timeout=10;BEGIN IMMEDIATE')}catch(e){if(e.code==='SQLITE_BUSY')process.exit(89);throw e}`,
      path,
    )
    assert.equal(check.status, 89, check.stderr)
  })
  assert.equal(await next, 2)
})

function interrupted(root, state, hook) {
  const preload = join(root, 'fault.cjs')
  writeFileSync(
    preload,
    `const fs=require('node:fs')
 ${hook}
 require('node:module').syncBuiltinESMExports()`,
  )
  return spawnSync(
    process.execPath,
    [
      '--require',
      preload,
      '-e',
      `import * as lmdb from 'lmdb'
 import {migrate} from '../convert.mjs'
 await migrate(process.argv[1],process.argv[2],()=>lmdb)`,
      root,
      state,
    ],
    { cwd: import.meta.dirname, encoding: 'utf8', timeout: 10000 },
  )
}

test('restarting a partial migration retains published databases and removes private staging files', async t => {
  const { dir, run, root, state, path } = fixture(t)
  await legacy(path, history)
  await legacy(join(dir, 'cases'), { sequence: 27 }, true)
  const result = interrupted(
    root,
    state,
    `const rename=fs.renameSync
 fs.renameSync=(a,b)=>{rename(a,b);if(b.endsWith('history.db'))process.exit(88)}`,
  )
  assert.equal(result.status, 88, result.stderr)
  await assert.rejects(archiveCall(path, { action: 'working-list' }), /rerun sft migrate/)
  const prior = contentID(readFileSync(path))
  assert.equal((await run()).converted.length, 1)
  assert.equal(contentID(readFileSync(path)), prior)
  assert.deepEqual(
    readdirSync(dir).filter(p => p.startsWith('history.db.stage-')),
    [],
  )
  assert.deepEqual((await run()).converted, [])
})

test('out of space while preparing SQLite preserves old databases', async t => {
  const { root, dir, state, path } = fixture(t)
  await legacy(path, history)
  const before = contentID(readFileSync(path))
  const result = interrupted(
    root,
    state,
    `const write=fs.writeFileSync
 fs.writeFileSync=(path,...args)=>{if(String(path).includes('converted.db.stage-'))throw Error('ENOSPC');return write(path,...args)}`,
  )
  assert.match(result.stderr, /ENOSPC/)
  assert.equal(contentID(readFileSync(path)), before)
  assert.equal(existsSync(join(dir, 'history.db.migrating')), false)
})

test(
  'a crash after saving a bbolt backup leaves one recoverable, private staging area',
  { skip: process.platform === 'win32' },
  async t => {
    const { root, state, dir, path, run } = fixture(t)
    writeFileSync(path, fixtureBytes)
    const result = interrupted(
      root,
      state,
      `const rename=fs.renameSync
 fs.renameSync=(a,b)=>{rename(a,b);if(b.endsWith('history.db.bbolt'))process.exit(87)}`,
    )
    assert.equal(result.status, 87, result.stderr)
    const { converted } = await run()
    assert.equal(converted[0].counts.working, 83)
    assert.deepEqual(readFileSync(`${path}.bbolt`), fixtureBytes)
    assert.deepEqual(
      readdirSync(dir).filter(name => name.startsWith('history.db.stage-')),
      [],
    )
  },
)

test('recover the exact staging link after a crash during initial publication', async t => {
  const { path } = fixture(t)
  const result = child(
    `const fs=require('node:fs')
 const {archiveCall}=await import('../archive.mjs')
 await archiveCall(process.argv[1],{action:'working-write',changes:{'board.md':{text:'First'}}})`,
    path,
  )
  assert.equal(result.status, 0, result.stderr)
  const { linkSync } = await import('node:fs')
  linkSync(path, `${path}.another`)
  assert.throws(() => openStore(path), /independent/)
  rmSync(`${path}.another`)
  const stage = `${path}.stage-${crypto.randomUUID()}`
  linkSync(path, stage)
  assert.equal(formatOf(path), 'sqlite')
  assert.equal(existsSync(stage), false)
  assert.equal((await archiveCall(path, { action: 'working-list' }))['board.md'].text, 'First')
})
