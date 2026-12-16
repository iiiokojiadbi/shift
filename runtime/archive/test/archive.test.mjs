import { Database } from 'bun:sqlite'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import {
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { archiveCall } from '../archive.mjs'
import { migrationMarker } from '../bbolt.mjs'
import { lockLegacy } from '../migration.mjs'
import { transact } from '../operations.mjs'
import { contentID, recordKey } from '../records.mjs'
import { dataPath } from '../sqlite.mjs'
import { legacyStore, openStore } from '../store.mjs'

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url))
const exec = promisify(execFile)

function temporary(t) {
  const base = join(tmpdir(), 'shift')
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, 'archive-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'history.db')
}

function cliCall(path, request) {
  const task = exec(process.execPath, [cli, path])
  task.child.stdin.end(JSON.stringify(request))
  return task.then(({ stdout }) => JSON.parse(stdout))
}

const begin = key => ({ action: 'begin', key, about: key, files: { 'board.md': 'board', 'letter.md': `letter ${key}` } })
const outcome = (id, options) => ({ action: 'finish', id, about: 'complete', state: 'complete', limit: 1, ...options })
const write = (file, text, revision = '', session = '') => ({ action: 'working-write', session, changes: { [file]: { text, revision } } })

test('working batches and snapshot acceptance use the same revision rules', async t => {
  const path = temporary(t)
  const call = r => archiveCall(path, r)
  assert.deepEqual(await call({ action: 'working-list' }), {})
  const initial = await call(write('letter.md', 'shared'))
  assert.equal(initial['letter.md'].revision, 'r-0000000000000001')
  const local = await call(write('letter.md', 'local', initial['letter.md'].revision, 'writer'))
  assert.equal((await call({ action: 'working-list', session: 'reader' }))['letter.md'].text, 'shared')

  const board = (await call(write('board.md', 'current')))['board.md']
  await assert.rejects(
    call({
      action: 'working-write',
      changes: { 'board.md': { text: 'rolled back', revision: board.revision }, 'OWNER.md': { revision: 'stale', text: 'owner' } },
    }),
    /changed/,
  )
  const records = await call({ action: 'working-list', session: 'writer' })
  assert.deepEqual(records, { 'board.md': board, ...local })
  assert.deepEqual((await call(write('board.md', board.text, board.revision)))['board.md'], board)

  const snapshot = {
    ...begin('first'),
    session: 'writer',
    expected: { 'board.md': board.revision, 'letter.md': local['letter.md'].revision },
  }
  const id = await call(snapshot)
  const edited = (await call(write('board.md', 'edited', board.revision)))['board.md']
  assert.equal(edited.revision, 'r-0000000000000004')
  assert.equal(await call(snapshot), id)
  await assert.rejects(call({ ...snapshot, key: 'stale', files: { ...snapshot.files, 'board.md': 'edited' } }), /changed before saving/)
  await call(outcome(id))
  await call({ action: 'delete', id })
  assert.equal((await call({ action: 'working-list' }))['board.md'].text, 'edited')
})

test('a pending shift from before the archive format change still matches a retry', async t => {
  const path = temporary(t)
  const pending = { ...begin('original'), about: '---\ntokens: unknown\nsession: writer\n---' }
  const old = pending.about.replace('session:', 'summary_chars: unknown\nsession:')
  const id = await archiveCall(path, { ...pending, about: old })
  assert.equal((await archiveCall(path, { action: 'read', id })).about, pending.about)
  assert.equal(await archiveCall(path, pending), id)
  assert.equal(await archiveCall(path, { ...pending, key: 'retry' }), id)
  await assert.rejects(archiveCall(path, { ...pending, about: pending.about.replace('writer', 'other') }), /already used/)
  await archiveCall(path, outcome(id))
  const saved = await archiveCall(path, { action: 'read', id })
  assert.deepEqual(saved.files, pending.files)
  assert.equal(saved.about, 'complete')
})

test('an older live client can finish without adding a digest or losing a waiting letter', async t => {
  const path = temporary(t)
  const call = request => archiveCall(path, request)
  const about = '---\ntokens: 13K → 3K\nsession: writer\n---\n'
  const files = { 'summary.md': 'host text\n' }
  for (const state of ['failed', 'unsettled', 'complete']) {
    const request = { ...begin(state), about: '---\ntokens: unknown\nsession: writer\n---' }
    const id = await call(request)
    const retry = request.about.replace('session:', 'summary_chars: unknown\nsession:')
    assert.equal(await call({ ...request, about: retry, key: 'retry' }), id)
    const complete = state === 'complete'
    const count = complete ? files['summary.md'].length : 'unknown'
    const old = outcome(id, {
      state,
      session: 'writer',
      wait: complete,
      about: about.replace('session:', `summary_chars: ${count}\nsession:`),
      files: complete ? files : {},
    })
    await assert.rejects(call({ ...old, files: { ...files, 'letter.md': 'rewrite' } }), /fixed at acceptance/)
    assert.equal(await call(old), id)
    assert.equal(await call(old), id)
    const saved = await call({ action: 'read', id })
    assert.equal(saved.about, about)
    assert.equal(saved.state, state)
    assert.deepEqual(saved.files, request.files)
    assert.equal(await call({ action: 'waiting', session: 'writer' }), complete ? id : '')
  }
})

test('completion order, retention preview, history search and receipt protection survive reopening', async t => {
  const path = temporary(t)
  const call = r => archiveCall(path, r)
  const first = await call(begin('first'))
  const held = await call(begin('held'))
  const pending = await call(begin('pending'))
  await call(outcome(held, { session: 'reader', wait: true }))
  await call(outcome(first))
  assert.equal(await call({ action: 'waiting', session: 'reader' }), held)
  assert.deepEqual(
    (await call({ action: 'list', limit: 1, upcoming: true, session: 'writer' })).map(entry => entry.id),
    [held, pending],
  )
  assert.deepEqual(
    (await call({ action: 'list', letters: 1, completedOnly: true })).map(entry => entry.files),
    [null, { 'letter.md': 'letter held' }],
  )

  await assert.rejects(call({ action: 'delete', id: pending }), /pending letter/)
  await assert.rejects(call({ action: 'delete', id: held }), /waiting letter/)
  for (const name of ['board.md', 'summary.md']) {
    await assert.rejects(call(outcome(pending, { files: { [name]: 'bad rewrite' } })), /fixed at acceptance/)
  }
  assert.equal((await call({ action: 'read', id: pending, file: 'letter.md' })).state, 'pending')
  await call(outcome(pending, { state: 'unsettled' }))
  await assert.rejects(call(outcome(pending, { state: 'failed' })), /unsettled letter/)
  assert.equal(await call({ action: 'received', session: 'reader', id: first, limit: 1 }), held)
  await call({ action: 'received', session: 'reader', id: held, limit: 1 })
  assert.equal(await call({ action: 'waiting', session: 'reader' }), '')
  assert.deepEqual(
    (await call({ action: 'page', limit: 1, before: pending })).entries.map(entry => entry.id),
    [first],
  )
  assert.deepEqual(await call({ action: 'search', limit: 5, query: ' LETTER ' }), [`${pending} · letter.md`, `${first} · letter.md`])
  assert.equal((await call({ action: 'read', id: first })).files['board.md'], 'board')
})

test('a receipt is recorded only when acknowledging the current waiting letter', async t => {
  const path = temporary(t)
  const call = r => archiveCall(path, r)
  const first = await call(begin('first'))
  const second = await call(begin('second'))
  for (const id of [first, second]) await call(outcome(id, { session: 'reader', wait: true, limit: 2 }))

  const read = id => call({ action: 'read', id })
  const receive = (id, limit = 2) => call({ action: 'received', id, session: 'reader', limit })
  assert.equal(await receive(first), second)
  assert.equal((await read(first)).receipt, undefined)
  assert.equal((await read(second)).receipt, undefined)

  await assert.rejects(receive(second, 0), /missing retention limit/)
  assert.equal(await call({ action: 'waiting', session: 'reader' }), second)
  assert.equal((await read(second)).receipt, undefined)

  assert.equal(await receive(second), second)
  assert.equal(await call({ action: 'waiting', session: 'reader' }), '')
  const delivered = (await read(second)).receipt
  assert.equal(delivered.session, 'reader')
  assert.equal(new Date(delivered.at).toISOString(), delivered.at)
  assert.equal(await receive(second), '')
  assert.deepEqual((await read(second)).receipt, delivered)
  assert.equal((await call({ action: 'list' })).find(entry => entry.id === second).receipt, undefined)
})

test('concurrent CLI operations deduplicate acceptance and serialize revision checks', async t => {
  const path = temporary(t)
  const ids = await Promise.all(Array.from({ length: 6 }, () => cliCall(path, begin('replayed'))))
  assert.deepEqual([...new Set(ids)], ['s-0000000000000001'])
  const board = (await cliCall(path, write('board.md', 'board')))['board.md']
  const edits = await Promise.allSettled(['one', 'two'].map(text => cliCall(path, write('board.md', text, board.revision))))
  assert.equal(edits.filter(result => result.status === 'fulfilled').length, 1)
  assert.match(edits.find(result => result.status === 'rejected').reason.stderr, /BOARD\.md changed/)
  assert.equal((await cliCall(path, { action: 'working-list' }))['board.md'].revision, 'r-0000000000000002')
})

test('draft checkout preserves a concurrent edit and uses the same filesystem identity as the legacy runtime', async t => {
  const path = temporary(t)
  const checkout = { action: 'draft-open', file: 'letter.md', session: 'writer', text: 'original' }
  const draft = await archiveCall(path, checkout)
  writeFileSync(draft, 'edited')
  assert.equal(await archiveCall(path, checkout), draft)
  assert.deepEqual(await archiveCall(path, { ...checkout, action: 'draft-list' }), { new: draft })
  await assert.rejects(archiveCall(path, { ...checkout, action: 'draft-remove' }), /draft changed/)
  assert.equal(readFileSync(draft, 'utf8'), 'edited')
  assert.equal(await archiveCall(path, { ...checkout, action: 'draft-remove', text: 'edited' }), '')
  assert.deepEqual(await archiveCall(path, { ...checkout, action: 'draft-list' }), {})
})

test('long session IDs and file names are preserved', async t => {
  const path = temporary(t)
  const session = 'session'.repeat(500)
  const request = begin('long')
  const name = `knowledge/${'x'.repeat(4000)}.md`
  const records = await archiveCall(path, write(name, 'note'))
  assert.equal((await archiveCall(path, { action: 'working-list' }))[name].text, 'note')
  await archiveCall(path, { action: 'working-delete', file: name, revision: records[name].revision })
  request.files = { ...request.files, ['__proto__']: 'name from the request' }
  const id = await archiveCall(path, request)
  await archiveCall(path, outcome(id, { session, wait: true }))
  assert.equal(await archiveCall(path, { action: 'waiting', session }), id)
  const entry = await archiveCall(path, { action: 'read', id })
  assert.equal(Object.getOwnPropertyDescriptor(entry.files, '__proto__').value, 'name from the request')
})

// Created by the previous Go runtime with branch pages, overflow contents,
// pending and waiting letters, and sequences beyond every live record.
const fixture = gunzipSync(readFileSync(new URL('fixtures/bbolt.db.gz', import.meta.url)))
const windows = process.platform === 'win32'
const held = 's-0000000000000001'
const pending = 's-0000000000000003'
const waiting = { action: 'waiting', session: 'reader' }
const current = { action: 'working-list', session: 'reader' }
const migrate = { action: 'migrate' }

test('legacy reads and verified migration preserve receipts, pending replay and sequence gaps', { skip: windows }, async t => {
  const path = temporary(t)
  const call = r => archiveCall(path, r)
  writeFileSync(path, fixture)
  assert.equal(await call(waiting), held)
  const working = await call(current)
  assert.equal(working['letter.md'].text, 'private')
  const audit = { ...current, key: 'migration' }
  const old = await call(audit)
  assert.equal(old.format, 'bbolt')
  assert.equal(old.waiting, 1)
  assert.equal(old.pending, 1)
  assert.notEqual(old.records['letter.md']?.text, 'private')
  assert.equal((await call({ ...current, key: 'with-links' })).upgrade, true)
  const letter = (await call({ action: 'read', id: held })).files['letter.md']
  assert.equal(letter, 'overflow segment & '.repeat(800))
  const entries = await call({ action: 'list' })
  assert.deepEqual(
    entries.map(entry => entry.id),
    [held, pending],
  )
  assert.deepEqual(readFileSync(path), fixture)
  assert.equal(existsSync(`${path}.bbolt`), false)

  const report = await call(migrate)
  assert.deepEqual(report, { sha256: contentID(fixture), counts: { contents: 8, shifts: 2, waiting: 1, working: 83 } })
  assert.deepEqual(readFileSync(`${path}.bbolt`), fixture)
  assert.equal(await call(waiting), held)
  assert.deepEqual(await call(current), working)
  assert.deepEqual(await call(audit), { ...old, format: 'SQLite', converted: true })
  assert.equal(await call({ ...current, key: 'upgrade' }), true)
  assert.deepEqual(await call({ action: 'list' }), entries)
  await assert.rejects(call({ action: 'delete', id: held }), /waiting letter/)

  const pendingEntry = await call({ action: 'read', id: pending })
  assert.equal(await call({ ...pendingEntry, action: 'begin', about: pendingEntry.about.replace('at: old', 'at: retry') }), pending)
  assert.equal(await call(begin('new')), 's-0000000000000064')
  assert.equal((await call(write('board.md', 'changed', working['board.md'].revision)))['board.md'].revision, 'r-00000000000003e8')
  assert.deepEqual(await call(migrate), report)
  assert.equal(await call(waiting), held)
  await call({ action: 'received', id: held, session: 'reader', limit: 1 })
  assert.equal(await call(waiting), '')
  assert.deepEqual(readFileSync(`${path}.bbolt`), fixture)
})

test('migration waits for the legacy writer lock and concurrent retries preserve a receipt', { skip: windows }, async t => {
  const path = temporary(t)
  writeFileSync(path, fixture)
  const fd = openSync(path, 'r+')
  let completed = false
  let calls
  try {
    await lockLegacy(fd, true)
    calls = Promise.all([cliCall(path, migrate), cliCall(path, migrate), cliCall(path, waiting)]).finally(() => {
      completed = true
    })
    await setTimeout(200)
    assert.equal(completed, false)
    assert.deepEqual(readFileSync(path), fixture)
    assert.equal(existsSync(`${path}.bbolt`), false)
  } finally {
    closeSync(fd)
  }
  const [first, second, receipt] = await calls
  assert.deepEqual(first, second)
  assert.equal(receipt, held)
})

test('migration recovers a process interrupted between retiring bbolt and publishing SQLite', { skip: windows }, async t => {
  const path = temporary(t)
  writeFileSync(path, fixture)
  const preloader = join(dirname(path), 'interrupt.cjs')
  // Interrupt only the final rename. The backup exists and the old inode has been retired.
  writeFileSync(
    preloader,
    `const fs = require('node:fs')
const rename = fs.renameSync
fs.renameSync = (from, to) => {
  if (to === process.argv[2]) process.exit(83)
  return rename(from, to)
}
require('node:module').syncBuiltinESMExports()
`,
  )
  const task = exec(process.execPath, ['--require', preloader, cli, path])
  task.child.stdin.end(JSON.stringify(migrate))
  await assert.rejects(task, { code: 83 })
  assert.deepEqual(readFileSync(path), migrationMarker)
  assert.deepEqual(readFileSync(`${path}.bbolt`), fixture)
  assert.equal(await archiveCall(path, waiting), held)
  assert.equal((await archiveCall(path, migrate)).sha256, contentID(fixture))
  assert.equal(await archiveCall(path, waiting), held)
  assert.equal((await archiveCall(path, { action: 'read', id: pending })).state, 'pending')
})

test('damaged legacy data refuses migration before making changes', { skip: windows }, async t => {
  const path = temporary(t)
  const damaged = Buffer.from(fixture)
  const pattern = 'overflow segment'
  for (let offset = damaged.indexOf(pattern); offset >= 0; offset = damaged.indexOf(pattern, offset + 1)) damaged[offset] = 0x58
  writeFileSync(path, damaged)
  await assert.rejects(archiveCall(path, migrate), /damaged bbolt archive/)
  assert.deepEqual(readFileSync(path), damaged)
  assert.equal(existsSync(`${path}.bbolt`), false)
})

test('a converted data.mdb opens in the SQLite directory layout', { skip: windows }, async t => {
  const source = temporary(t)
  const destination = temporary(t)
  writeFileSync(source, fixture)
  const report = await archiveCall(source, migrate)
  mkdirSync(destination)
  writeFileSync(join(destination, 'data.mdb'), readFileSync(source))
  assert.deepEqual(await archiveCall(destination, migrate), report)
  assert.equal(await archiveCall(destination, waiting), held)
  assert.equal(await archiveCall(destination, begin('portable')), 's-0000000000000064')
})

test('Windows refuses in-place bbolt migration and creates fresh SQLite archives in a directory', { skip: !windows }, async t => {
  const legacy = temporary(t)
  const fresh = temporary(t)
  writeFileSync(legacy, fixture)
  assert.equal(await archiveCall(legacy, waiting), held)
  await assert.rejects(archiveCall(legacy, migrate), /offline copy/)
  assert.deepEqual(readFileSync(legacy), fixture)
  assert.equal(existsSync(`${legacy}.bbolt`), false)
  assert.equal(await archiveCall(fresh, begin('fresh')), 's-0000000000000001')
  assert.equal(existsSync(join(fresh, 'data.mdb')), true)
})

const workspaceID = '3ae6434e-2939-48f5-bc7d-f64660177371'
const contextFile = path => join(dirname(path), 'context.db')
const contextFor = (session, fields) => ({
  action: 'context-put',
  session,
  host: 'pi',
  role: 'main',
  source: 'prompt',
  doctrine: 'Prepared doctrine',
  files: 'Prepared files',
  ...fields,
})
const contextList = { action: 'context-list' }

test('context records require a workspace identity and store only the prepared sections', async t => {
  const path = temporary(t)
  const call = r => archiveCall(path, r)
  const identity = join(dirname(path), 'workspace-id')
  const main = contextFor('session', { ownerInput: 'Never copied' })
  assert.equal(await call(main), null)
  assert.deepEqual(await call(contextList), [])
  assert.equal(existsSync(contextFile(path)), false)
  writeFileSync(identity, workspaceID)
  const row = await call(main)
  assert.equal(await call({ ...main, source: 'shift-start' }), null)
  const child = await call(contextFor('session', { host: 'codex', role: 'worker', map: 'Prepared map' }))
  const prepared = { doctrine: 'Worker instructions', files: 'Shared records', glossaryPath: 'terms.md' }
  const worker = await call(contextFor('session', { host: 'codex', role: 'worker', ...prepared }))
  assert.deepEqual(await call({ action: 'context-read', id: worker.id }), { ...worker, ...prepared })
  const updated = await call({ ...main, doctrine: 'New doctrine' })
  assert.deepEqual(await call(contextList), [updated, worker, child, row])
  assert.deepEqual(await call({ ...contextList, host: 'pi', role: 'main', session: 'session', limit: 1 }), [updated])
  assert.deepEqual(await call({ action: 'context-read', id: row.id }), { ...row, doctrine: main.doctrine, files: main.files })
  assert.deepEqual(await call({ action: 'context-read', id: child.id }), { ...child, map: 'Prepared map' })
  assert.equal(existsSync(path), false)

  writeFileSync(identity, '09bfee0f-8d38-45cf-aa4c-66ca30be6f3e')
  assert.deepEqual(await call(contextList), [])
  const replacement = await call(main)
  assert.notEqual(replacement.id, row.id)
  assert.deepEqual(await call(contextList), [replacement])
  assert.equal(await call({ action: 'context-read', id: row.id }), null)
})

test('context retention bounds the history across a session and across the project', async t => {
  const path = temporary(t)
  const call = r => archiveCall(path, r)
  writeFileSync(join(dirname(path), 'workspace-id'), workspaceID)
  for (let i = 0; i < 103; i++) await call(contextFor(`session ${i}`))
  assert.equal((await call({ ...contextList, limit: 100 })).length, 100)
  for (let i = 0; i < 10; i++) await call(contextFor('one', { files: String(i) }))
  const rows = await call({ ...contextList, session: 'one' })
  assert.equal(rows.length, 8)
  assert.equal((await call({ action: 'context-read', id: rows[0].id })).files, '9')
  assert.equal((await call({ action: 'context-read', id: rows.at(-1).id })).files, '2')
})

test('successful reads retain exact answers separately from prepared context', async t => {
  const path = temporary(t)
  const call = r => archiveCall(path, r)
  const read = {
    action: 'context-put',
    kind: 'read',
    session: 'session',
    host: 'pi',
    role: 'main',
    source: 'shift-read',
    path: 'docs/fixture.md',
    heading: 'Section',
    text: '## Section\n\n  Text with space.\n',
  }
  assert.equal(await call(read), null)
  assert.equal(existsSync(contextFile(path)), false)
  writeFileSync(join(dirname(path), 'workspace-id'), workspaceID)
  const prepared = contextFor(read.session)
  const block = await call(prepared)
  const first = await call(read)
  const repeated = await call(read)
  assert.notEqual(first.id, repeated.id)
  assert.deepEqual(await call(contextList), [repeated, first, block])
  assert.deepEqual(await call({ ...contextList, kind: 'read' }), [repeated, first])
  assert.deepEqual(await call({ action: 'context-read', id: first.id }), { ...first, text: read.text })
  assert.equal(first.heading, 'Section')
  assert.equal(await call(prepared), null)

  for (let i = 0; i < 8; i++) await call(read)
  assert.equal((await call({ ...contextList, kind: 'read' })).length, 8)
  assert.deepEqual(await call({ ...contextList, kind: 'prepared' }), [block])
  assert.equal(await call({ action: 'context-read', id: first.id }), null)
  assert.equal(existsSync(path), false)
})

test('shared answers are written once and survive until their last event expires', async t => {
  const path = temporary(t)
  const call = r => archiveCall(path, r)
  writeFileSync(join(dirname(path), 'workspace-id'), workspaceID)
  const read = contextFor('one', { kind: 'read', source: 'shift-read', path: 'guide.md', text: 'x'.repeat(116312) })
  const first = await call(read)
  const db = new Database(dataPath(contextFile(path)))
  try {
    const bodies = () => db.query("SELECT key FROM entries WHERE key LIKE 'payload/%'").all()
    const original = bodies()
    assert.equal(original.length, 1)
    db.exec(`CREATE TRIGGER no_copy BEFORE INSERT ON entries WHEN new.key LIKE 'payload/%'
      BEGIN SELECT raise(ABORT, 'repeated answer'); END`)
    const other = await call({ ...read, session: 'two', role: 'worker', path: 'other.md', heading: 'Details' })
    for (let i = 0; i < 10; i++) await call(read)
    assert.equal(await call({ action: 'context-read', id: first.id }), null)
    assert.deepEqual(bodies(), original)
    assert.equal('payload' in other, false)
    db.exec('DROP TRIGGER no_copy')
    for (let i = 0; i < 8; i++) await call({ ...read, text: 'changed' })
    assert.equal(bodies().length, 2)
    assert.deepEqual(await call({ action: 'context-read', id: other.id }), { ...other, text: read.text })
    for (let i = 0; i < 8; i++) await call({ ...read, session: 'two', role: 'worker', text: 'changed' })
    assert.equal(await call({ action: 'context-read', id: other.id }), null)
    assert.equal(bodies().length, 1)
    assert.notDeepEqual(bodies(), original)
  } finally {
    db.close()
  }
})

test('context retention charges repeated answers at full size across streams', async t => {
  const path = temporary(t)
  writeFileSync(join(dirname(path), 'workspace-id'), workspaceID)
  const read = { kind: 'read', source: 'shift-read', path: 'a.md', text: 'x'.repeat(4 * 1024 * 1024 - 4) }
  for (let i = 0; i < 9; i++) await archiveCall(path, contextFor(String(i), read))
  const rows = await archiveCall(path, contextList)
  assert.equal(rows.length, 8)
  assert.equal(rows.at(-1).session, '1')
})

test('legacy context bodies keep their original IDs, prepared digest and retention', async t => {
  const path = temporary(t)
  const call = r => archiveCall(path, r)
  writeFileSync(join(dirname(path), 'workspace-id'), workspaceID)
  const db = openStore(contextFile(path))
  const id = 'c-000000000001'
  const old = contextFor('old')
  const body = { doctrine: old.doctrine, files: old.files }
  const row = { id, session: old.session, host: old.host, role: old.role, source: old.source, at: new Date().toISOString() }
  try {
    db.transactionSync(() => {
      db.putSync('format', 'shift-context-v1')
      db.putSync('workspace', workspaceID)
      db.putSync('sequence', 1)
      db.putSync(`row/${id}`, { ...row, digest: contentID(JSON.stringify(body)), bytes: 31 })
      db.putSync(`body/${id}`, body)
      db.putSync('payload/orphan', { text: 'already expired' })
    })
    assert.equal(await call(old), null)
    await call(contextFor('new'))
    assert.equal(db.get('payload/orphan'), undefined)
    assert.deepEqual(await call({ action: 'context-read', id }), { ...row, kind: 'prepared', ...body })
    for (let i = 0; i < 8; i++) await call({ ...old, files: String(i) })
    assert.equal(db.get(`body/${id}`), undefined)
    assert.equal(await call({ action: 'context-read', id }), null)
    assert.equal((await call({ action: 'context-read', id: 'c-000000000002' })).files, old.files)
  } finally {
    db.close()
  }
})

test('migration never retires a legacy inode shared with another project or its own backup', { skip: windows }, async t => {
  for (const backup of [true, false]) {
    const path = temporary(t)
    const other = backup ? `${path}.bbolt` : temporary(t)
    writeFileSync(path, fixture)
    linkSync(path, other)
    assert.equal(await archiveCall(path, waiting), held)
    for (const operation of [migrate, write('OWNER.md', 'change')]) {
      await assert.rejects(archiveCall(path, operation), /hard link/)
      assert.deepEqual(readFileSync(path), fixture)
      assert.deepEqual(readFileSync(other), fixture)
      assert.equal(existsSync(`${path}.bbolt`), backup)
    }
  }
})

test('document revisions serialize processes and reconcile changed, removed and restored Markdown', async t => {
  const root = dirname(temporary(t))
  const history = join(root, '.shift/history.db')
  mkdirSync(dirname(history))
  const file = 'Readme.md'
  const path = join(root, file)
  const read = () => cliCall(history, { action: 'document-read', file })
  const commit = (revision, text) => cliCall(history, { action: 'document-write', file, revision, text })
  writeFileSync(path, 'original')
  const first = await read()
  assert.deepEqual(await read(), first)
  const saved = (await Promise.all(['one', 'two'].map(text => commit(first.revision, text)))).filter(Boolean)
  assert.equal(saved.length, 1)
  assert.equal(readFileSync(path, 'utf8'), saved[0].text)
  assert.deepEqual(await read(), saved[0])
  writeFileSync(path, 'external')
  assert.equal(await commit(saved[0].revision, 'ignored'), null)
  assert.equal(readFileSync(path, 'utf8'), 'external')
  // An observed change invalidates the old token even if the disk later reverts.
  writeFileSync(path, saved[0].text)
  const restored = await read()
  assert.notEqual(restored.revision, saved[0].revision)
  rmSync(path)
  assert.equal(await commit(restored.revision, 'ignored'), null)
  assert.equal(existsSync(path), false)
  writeFileSync(path, restored.text)
  assert.notEqual((await read()).revision, restored.revision)
  assert.equal(existsSync(history), false)
  await assert.rejects(archiveCall(history, { action: 'document-read', file: '../Readme.md' }), /Invalid document path/)
  if (process.platform !== 'win32') {
    symlinkSync(path, join(root, 'linked.md'))
    await assert.rejects(archiveCall(history, { action: 'document-read', file: 'linked.md' }), /Linked/)
  }
})

test('links are private metadata independent of record revisions, concurrent writers and snapshot rotation', async t => {
  const path = temporary(t)
  const call = r => archiveCall(path, r)
  const add = { action: 'link-add', file: '.shift/knowledge/traps.md', topic: 'Release', document: 'docs/guide.md' }
  assert.deepEqual(await call({ action: 'links-list' }), [])
  const first = await call(add)
  assert.deepEqual(await call({ action: 'search', query: 'Release' }), [])
  const saved = await call(write('board.md', 'original'))
  const extra = { ...add, section: 'Prepare' }
  const [a, b, c] = await Promise.all([cliCall(path, extra), cliCall(path, extra), cliCall(path, { ...add, topic: 'Checks' })])
  assert.equal(a.id, b.id)
  assert.notEqual(a.id, c.id)
  assert.equal((await call({ action: 'links-list' })).length, 3)
  await call({ action: 'link-remove', id: first.id })
  const again = await call(add)
  assert.notEqual(again.id, first.id)
  await assert.rejects(call({ action: 'link-remove', id: first.id }), /Revision conflict/)
  for (const key of ['one', 'two']) {
    const id = await call(begin(key))
    await call(outcome(id))
  }
  assert.deepEqual(await call({ action: 'working-list', key: 'with-links' }), {
    records: saved,
    links: await call({ action: 'links-list' }),
  })
  assert.equal((await call({ action: 'links-list' })).length, 3)
})

test('letter comparison uses the accepted private version only after delivery, across rotation and retries', async t => {
  const path = temporary(t)
  const call = r => archiveCall(path, r)
  const session = 'letter-branch',
    key = 'delivery-branch',
    file = 'letter.md'
  const state = () => call({ action: 'letter-state', session, key })
  const save = async (text, revision = '') => (await call(write(file, text, revision, session)))[file].revision
  assert.equal(await state(), 'missing')
  const shared = await call(write(file, 'shared'))
  assert.equal(await state(), 'missing')
  const first = await save('letter a', shared[file].revision)
  const request = { ...begin('a'), file, session, expected: { [file]: first } }
  const id = await call(request)
  const second = await save('letter b', first)
  assert.equal(await call(request), id)
  assert.equal(await state(), 'unknown')
  await call(outcome(id, { wait: true, session: key }))
  assert.equal(await state(), 'waiting')
  await call({ action: 'received', session: key, id: 'other', limit: 1 })
  assert.equal(await state(), 'waiting')
  await call({ action: 'received', session: key, id, limit: 1 })
  assert.equal(await state(), 'changed')
  assert.equal(await call({ action: 'letter-state', session: 'different' }), 'missing')
  const third = await save('letter a', second)
  assert.notEqual(third, first)
  assert.equal(await state(), 'same')
  const other = await call(begin('other'))
  await call(outcome(other, { session: 'someone' }))
  await assert.rejects(call({ action: 'read', id }), /unknown shift/)
  assert.equal(await state(), 'same')
  const fourth = await save('letter d', third)
  const carried = await call({ ...begin('d'), session, file, expected: { [file]: fourth } })
  assert.equal(await state(), 'changed')
  await call(outcome(carried, { session: key, wait: false }))
  assert.equal(await state(), 'same')
  assert.equal((await call({ action: 'read', id: carried })).letterSource, undefined)
  const last = await save('letter e', fourth)
  const alternate = await call({ ...begin('e'), session, expected: { [file]: last } })
  await call(outcome(alternate, { session: key, wait: false }))
  assert.equal(await state(), 'changed')
})

test('pending shifts with identical content keep independent private delivery channels', async t => {
  const path = temporary(t)
  const call = r => archiveCall(path, r)
  const file = 'letter.md'
  const branch = async session => {
    const saved = await call(write(file, 'letter shared', '', session))
    return { ...begin('shared'), key: `request-${session}`, session, file, expected: { [file]: saved[file].revision } }
  }
  const first = await branch('first')
  const second = await branch('second')
  const a = await call(first)
  const b = await call(second)
  assert.notEqual(a, b)
  assert.equal(await call({ ...first, key: 'retry' }), a)
  await call(outcome(b, { wait: true, session: 'delivery' }))
  await call({ action: 'received', session: 'delivery', id: b, limit: 2 })
  assert.equal(await call({ action: 'letter-state', session: first.session }), 'unknown')
  assert.equal(await call({ action: 'letter-state', session: second.session }), 'same')
})

test('a legacy archive can still distinguish waiting, missing and unverified private letters', () => {
  const session = 'branch'
  const waiting = new Map()
  const working = new Map()
  const store = legacyStore({ buckets: { working, waiting }, initialized: true })
  const state = () => transact(store, { action: 'letter-state', session, key: 'delivery' })
  assert.equal(state(), 'missing')
  working.set(recordKey('letter.md', session), { revision: 'r-1', text: 'draft' })
  assert.equal(state(), 'unknown')
  waiting.set('delivery', 's-0000000000000001')
  assert.equal(state(), 'waiting')
})

const modeAbout = mode => `---\nafter: ${mode}\nresult: shifted\n---\n`
test('wait expiry counts only completed shifts and grants existing waits a whole window', async t => {
  const path = temporary(t)
  const call = request => archiveCall(path, request)
  async function save(key, mode, expireWait) {
    const id = await call(begin(key))
    await call(outcome(id, { wait: true, session: key, limit: 2, expireWait, about: modeAbout(mode) }))
    return id
  }
  const old = await save('original', 'wait', false)
  const cont = await save('automatic', 'continue', false)
  const unknown = await save('unknown', 'other', false)
  const pending = await call(begin('unfinished'))
  const failed = await call(begin('failed'))
  await call(outcome(failed, { state: 'failed', expireWait: true }))
  const first = await save('one', 'wait', true)
  const status = (session, id) => call({ action: 'waiting', key: 'delivery', session, id })
  assert.equal((await status('original', old)).id, old)
  assert.equal((await call({ action: 'read', id: old, key: 'delivery', file: 'letter.md' })).newer, true)
  await call({ action: 'received', session: 'one', id: old, limit: 2 })
  assert.equal((await status('original', old)).id, old)
  await save('two', 'wait', true)
  assert.deepEqual(await status('original', old), { id: '', removed: true, notice: { id: old, reason: 'expired' } })
  await assert.rejects(call({ action: 'read', id: old }), /unknown shift/)
  await call({ action: 'received', session: 'original', id: old, limit: 2 })
  assert.equal((await status('original', old)).notice.reason, 'expired')
  await call({ action: 'received', key: 'notice', session: 'original', id: old })
  assert.deepEqual(await status('original', old), { id: '', removed: true })
  assert.equal((await status('one', first)).id, first)
  await save('three', 'wait', true)
  assert.equal((await status('one', first)).notice.id, first)
  assert.equal((await status('automatic', cont)).id, cont)
  assert.equal((await status('unknown', unknown)).id, unknown)
  assert.equal((await call({ action: 'read', id: pending })).state, 'pending')
})

test('owner cleanup is conditional on the exact interrupted operation and never clears a newer wait', async t => {
  const path = temporary(t)
  const call = request => archiveCall(path, request)
  const cleanup = async id => (await call({ action: 'read', key: 'cleanup', id })).cleanup
  const id = await call(begin('pending'))
  const discard = revision => call({ action: 'discard', id, revision })
  const token = await cleanup(id)
  await call(outcome(id, { state: 'unsettled' }))
  await assert.rejects(discard(token), /Revision conflict/)
  const next = await cleanup(id)
  await call(outcome(id, { session: 'reader', wait: true, about: modeAbout('continue') }))
  await assert.rejects(discard(next), /Revision conflict/)
  const stale = await cleanup(id)
  await call({ action: 'received', session: 'reader', id, limit: 4 })
  await assert.rejects(discard(stale), /Revision conflict/)
  assert.equal(await cleanup(id), undefined)
  for (const state of ['pending', 'unsettled', 'complete']) {
    const key = await call(begin(`test-${state}`))
    if (state !== 'pending') await call(outcome(key, { state, session: 'reader', wait: true, about: modeAbout('continue') }))
    const revision = await cleanup(key)
    assert.ok(revision)
    await call({ action: 'discard', id: key, revision })
    assert.equal(await call({ action: 'waiting', key: 'discarded', id: key }), true)
    await assert.rejects(call({ action: 'read', id: key }), /unknown shift/)
  }
  const kept = await call(begin('kept'))
  await call(outcome(kept, { session: 'reader', wait: true, about: modeAbout('wait') }))
  assert.equal(await cleanup(kept), undefined)
  await assert.rejects(call({ action: 'discard', id: kept, revision: token }), /Revision conflict/)
  assert.equal(await call({ action: 'waiting', session: 'reader' }), kept)
})

test('take reads just the latest waiting completion once per receiving chat across branches', async t => {
  const path = temporary(t)
  const call = r => archiveCall(path, r)
  const finish = (id, session, mode = 'wait') => call(outcome(id, { session, limit: 4, wait: true, about: modeAbout(mode) }))
  const newer = await call(begin('second'))
  const older = await call(begin('first'))
  await finish(older, 'first')
  const missed = session => call({ action: 'waiting', key: 'missed', session })
  const take = (session, id, compare) => call({ action: 'take', session, id, compare })
  assert.equal(await missed('reader'), older)
  await finish(newer, 'second')
  assert.equal(await missed('reader'), newer)
  assert.equal(await take('reader', older), '')
  assert.equal(await missed('second'), '')
  assert.equal(await take('first', newer), '')
  const race = await Promise.all([1, 2].map(() => cliCall(path, { action: 'take', session: 'reader', id: newer })))
  assert.deepEqual(race.sort(), ['', 'letter second'])
  assert.equal(await missed('reader'), '')
  assert.equal(await take('branch', newer, 'reader'), '')
  assert.equal(await take('third', newer), 'letter second')
  assert.equal(await call({ action: 'waiting', session: 'second' }), newer)
  const entry = await call({ action: 'read', id: newer })
  assert.equal(entry.receipt, undefined)
  assert.equal(entry.taken, undefined)
  await call({ action: 'received', session: 'second', id: newer, limit: 4 })
  assert.equal(await missed('fourth'), '')
  await call({ action: 'delete', id: newer })
  assert.equal(await missed('fourth'), '')
  const branch = await call(begin('branch'))
  await finish(branch, JSON.stringify(['pi', branch]))
  assert.equal(await take(JSON.stringify(['pi', null]), branch, 'pi'), '')
  await finish(await call(begin('auto')), 'auto', 'continue')
  assert.equal(await missed('fourth'), '')
})

test('acknowledging one discard notice cannot acknowledge any other notice', async t => {
  const path = temporary(t)
  const call = r => archiveCall(path, r)
  const status = id => call({ action: 'waiting', key: 'delivery', session: 'a', id })
  const ids = []
  for (const key of ['first', 'second']) {
    const id = await call(begin(key))
    ids.push(id)
    const { cleanup } = await call({ action: 'read', id, key: 'cleanup' })
    await call({ action: 'discard', id, revision: cleanup })
    assert.equal((await status(id)).notice.reason, 'discarded')
    await call({ action: 'received', key: 'notice', session: 'a', id })
  }
  for (const id of ids) assert.equal((await status(id)).notice, undefined)
})

test('receipts apply the same wait expiry as the preview after a window change', async t => {
  const path = temporary(t)
  const call = r => archiveCall(path, r)
  const complete = async (session, limit) => {
    const id = await call(begin(session))
    await call(outcome(id, { session, limit, expireWait: true, wait: true, about: modeAbout('wait') }))
    return id
  }
  const a = await complete('a', 2)
  const b = await complete('b', 2)
  const options = { session: 'b', id: b, expireWait: true, limit: 1 }
  assert.deepEqual(
    (await call({ action: 'list', ...options })).map(e => e.id),
    [b],
  )
  await call({ action: 'received', ...options })
  assert.equal((await call({ action: 'waiting', key: 'delivery', session: 'a' })).notice.id, a)
})

for (const [mode, options] of [
  ['deferred rotation', { deferRotation: true }],
  ['an older client', { limit: 2 }],
  ['normal rotation', { limit: 2, expireWait: true }],
]) {
  test(`a fresh wait gets its full window after ${mode}`, async t => {
    const path = temporary(t)
    const call = r => archiveCall(path, r)
    const policy = { limit: 2, expireWait: true }
    const complete = async (session, settings = policy) => {
      const id = await call(begin(session))
      await call(outcome(id, { session, wait: true, about: modeAbout('wait'), ...settings }))
      return id
    }
    await complete('a')
    const b = await complete('b')
    const fresh = await complete('fresh', options)
    await call({ action: 'received', session: 'b', id: b, ...policy })
    const waiting = () => call({ action: 'waiting', session: 'fresh' })
    assert.equal(await waiting(), fresh)
    await complete('next')
    assert.equal(await waiting(), fresh)
    await complete('last')
    assert.equal((await call({ action: 'waiting', session: 'fresh', key: 'delivery' })).notice.id, fresh)
  })
}

test('deleting newer snapshots does not extend the wait deadline', async t => {
  const path = temporary(t)
  const call = r => archiveCall(path, r)
  const complete = async session => {
    const id = await call(begin(session))
    await call(outcome(id, { session, limit: 2, expireWait: true, wait: true, about: modeAbout('wait') }))
    return id
  }
  const id = await complete('a')
  const next = await complete('b')
  await call({ action: 'received', session: 'b', id: next, limit: 2, expireWait: true })
  await call({ action: 'delete', id: next })
  assert.equal(await call({ action: 'waiting', session: 'a' }), id)
  assert.deepEqual(await call({ action: 'list', session: 'c', upcoming: true, limit: 2, expireWait: true }), [])
  await complete('c')
  assert.equal((await call({ action: 'waiting', session: 'a', key: 'delivery' })).notice.id, id)
})

test('the size report counts locally without creating storage and reads the last completion alongside recent letters', async t => {
  const path = temporary(t)
  const call = r => archiveCall(path, r)
  const texts = ['', 'Hello', 'Привет', '<|endoftext|>']
  const counts = await call({ action: 'count-tokens', texts })
  assert.deepEqual(counts, [0, 1, 2, 7])
  assert.equal(existsSync(path), false)
  const first = await call(begin('first'))
  const second = await call(begin('second'))
  await call(outcome(second, { limit: 10 }))
  await call(outcome(first, { limit: 10 }))
  for (const key of ['A', 'B', 'C', 'D']) await call(begin(key))
  const entries = await call({ action: 'list', key: 'sizes', letters: 3 })
  assert.ok(entries[0].completion > entries[1].completion)
  assert.deepEqual(
    entries.filter(e => e.files).map(e => e.files['letter.md']),
    ['letter first', 'letter B', 'letter C', 'letter D'],
  )
  assert.equal((await call({ action: 'list', letters: 3 }))[0].files, null)
})
