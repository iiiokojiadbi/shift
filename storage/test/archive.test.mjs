import { Database } from 'bun:sqlite'
import { onTestFinished, test } from 'bun:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { archiveCall } from '../archive.mjs'
import { dataPath } from '../sqlite.mjs'
import { openStore } from '../store.mjs'

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url))
const exec = promisify(execFile)

function temporary() {
  const base = join(tmpdir(), 'shift')
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, 'archive-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'history.db')
}

function cliCall(path, request) {
  const task = exec(process.execPath, [cli, path])
  task.child.stdin.end(JSON.stringify(request))
  return task.then(({ stdout }) => JSON.parse(stdout))
}

const begin = key => ({
  action: 'begin',
  key,
  about: `---\ndescription: ${key}\nafter: wait\n---`,
  files: { board: 'board', letter: `letter ${key}` },
})
const outcome = (id, options) => ({
  action: 'finish',
  id,
  about: '---\nafter: wait\nresult: shifted\n---',
  state: 'complete',
  limit: 1,
  ...options,
})
const write = (file, text, revision = '', session = '') => ({ action: 'working-write', session, changes: { [file]: { text, revision } } })

test('history reads and incomplete writes never initialize a missing archive', async () => {
  const path = join(dirname(temporary()), 'private', 'history.db')
  const call = request => archiveCall(path, request)
  for (const [action, empty] of [
    ['working-list', {}],
    ['page', { entries: [], total: 0 }],
    ['list', { entries: [] }],
    ['annotation-index', []],
    ['search', []],
    ['letter-state', 'missing'],
  ])
    assert.deepEqual(await call({ action }), empty)
  for (const action of ['waiting', 'read']) await assert.rejects(call({ action }), /no saved shifts/)
  for (const action of ['begin', 'finish']) await assert.rejects(call({ action }), /missing initial records/)
  await assert.rejects(call({ action: 'invalid-operation' }), /unknown archive operation/)
  const draft = { file: 'board', session: 'reader' }
  assert.deepEqual(await call({ ...draft, action: 'draft-list' }), {})
  await assert.rejects(call({ ...draft, action: 'draft-read' }), /draft unavailable/)
  await assert.rejects(call({ ...draft, action: 'draft-unknown' }), /unknown draft operation/)
  await assert.rejects(call({ action: 'shadow-unknown' }), /unknown archive operation/)
  assert.equal(existsSync(dirname(path)), false)
  await call(write('board', 'first'))
  assert.equal((await call({ action: 'working-list' }))['board'].text, 'first')
  await assert.rejects(call({ action: 'invalid-operation' }), /unknown archive operation/)
})

test('a failed first transaction leaves empty history usable by the next writer', async () => {
  const path = temporary()
  const call = request => archiveCall(path, request)
  await assert.rejects(call(write('board', 'stale', 'invalid')), /changed/)
  assert.equal(existsSync(path), true)
  assert.deepEqual(await call({ action: 'working-list' }), {})
  assert.deepEqual(await call({ action: 'list' }), { entries: [] })
  await assert.rejects(call({ action: 'link-add' }), /unknown archive operation/)
  const id = await call(begin('valid'))
  assert.equal((await call({ action: 'read', id })).id, id)
})

test('working batches and snapshot acceptance use the same revision rules', async () => {
  const path = temporary()
  const call = r => archiveCall(path, r)
  assert.deepEqual(await call({ action: 'working-list' }), {})
  const initial = await call(write('letter', 'shared'))
  assert.equal(initial['letter'].revision, 'r-0000000000000001')
  const local = await call(write('letter', 'local', '', 'writer'))
  assert.equal((await call({ action: 'working-list', session: 'reader' })).letter, undefined)

  const board = (await call(write('board', 'current')))['board']
  await assert.rejects(
    call({
      action: 'working-write',
      changes: { board: { text: 'rolled back', revision: board.revision }, decisions: { revision: 'stale', text: 'owner' } },
    }),
    /changed/,
  )
  const records = await call({ action: 'working-list', session: 'writer' })
  assert.deepEqual(records, { board: board, ...local })
  assert.deepEqual(await call(write('board', board.text, board.revision)), { board })

  const snapshot = {
    ...begin('first'),
    session: 'writer',
    expected: { board: board.revision, letter: local['letter'].revision },
  }
  const id = await call(snapshot)
  const edited = (await call(write('board', 'edited', board.revision)))['board']
  assert.equal(edited.revision, 'r-0000000000000004')
  assert.equal(await call(snapshot), id)
  await assert.rejects(call({ ...snapshot, key: 'stale', files: { ...snapshot.files, board: 'edited' } }), /changed before saving/)
  await call(outcome(id))
  await call({ action: 'delete', id })
  assert.equal((await call({ action: 'working-list' }))['board'].text, 'edited')
})

test('an outdated or ambiguous mode cannot create or settle a shift', async () => {
  const path = temporary()
  const call = request => archiveCall(path, request)
  const pending = { ...begin('session'), about: modeAbout('wait') }
  const id = await call(pending)
  const before = await call({ action: 'read', id })
  for (const about of [
    'summary_chars: 3\nthen: continue',
    '---\nafter: wait\n---broken\nafter: continue\n---\n',
    '---\nafter: wait\nbroken\n---',
  ]) {
    await assert.rejects(call({ ...pending, about }), /Outdated shift format/)
    await assert.rejects(call(outcome(id, { about, session: 'writer', wait: true })), /Outdated shift format/)
    assert.deepEqual(await call({ action: 'read', id }), before)
  }
  for (const mode of [
    'after:wait',
    'after: wait ',
    'after:  wait',
    'then: wait',
    'then: continue',
    'after: wait\nthen: continue',
    'after: wait\nafter: wait',
    'after: other',
  ]) {
    const about = pending.about.replace('after: wait', mode)
    await assert.rejects(call({ ...pending, about }), /Outdated shift format/)
    await assert.rejects(call(outcome(id, { about, session: 'writer', wait: true })), /Outdated shift format/)
    assert.deepEqual(await call({ action: 'read', id }), before)
  }
  await call(outcome(id, { about: pending.about, session: 'writer', wait: true }))
  assert.equal(await call({ action: 'waiting', key: 'missed', session: 'reader' }), id)
})

test.each(['then: wait', 'after:wait', 'after: wait\nafter: native', 'after: wait\n---broken\nafter: continue'])(
  'pre-existing metadata %s cannot authorize a restore or be replaced by a current client',
  async mode => {
    const path = temporary()
    const call = request => archiveCall(path, request)
    const about = modeAbout('wait')
    const id = await call({ ...begin('old'), about })
    await call(outcome(id, { about, session: 'owner', wait: true }))
    const pending = await call({ ...begin('pending'), about })
    const db = openStore(path)
    try {
      db.transactionSync(() => {
        for (const key of ['shifts:' + id, 'shifts:' + pending])
          db.putSync(key, { ...db.get(key), about: about.replace('after: wait', mode) })
      })
    } finally {
      db.close()
    }
    const before = await call({ action: 'list' })
    assert.equal(await call({ action: 'waiting', key: 'missed', session: 'reader' }), '')
    assert.equal(await call({ action: 'take', id, session: 'reader' }), '')
    await assert.rejects(call({ action: 'waiting', session: 'owner', file: 'letter' }), /Outdated shift format/)
    await assert.rejects(call({ action: 'received', session: 'owner', id, limit: 1 }), /Outdated shift format/)
    await assert.rejects(call(outcome(pending, { about })), /Outdated shift format/)
    assert.deepEqual(await call({ action: 'list' }), before)
    assert.equal((await call({ action: 'waiting', session: 'owner' })).id, id)
  },
)

test('removed digest fields cannot create or settle a different snapshot', async () => {
  const path = temporary()
  const call = r => archiveCall(path, r)
  const pending = { ...begin('original'), about: '---\nafter: wait\ntokens: unknown\nsession: writer\n---' }
  const old = pending.about.replace('session:', 'summary_chars: unknown\nsession:')
  await assert.rejects(call({ ...pending, about: old }), /Outdated shift format/)
  const id = await call(pending)
  assert.equal(await call({ ...pending, key: 'retry' }), id)
  await assert.rejects(call({ ...pending, about: pending.about.replace('writer', 'other') }), /already used/)
  await assert.rejects(call(outcome(id, { about: old })), /Outdated shift format/)
  await assert.rejects(call(outcome(id, { files: { 'summary.md': 'digest' } })), /Outdated shift format/)
  assert.equal((await call({ action: 'read', id })).state, 'pending')
  const done = outcome(id, { session: 'writer', wait: true })
  assert.equal(await call(done), id)
  assert.equal(await call(done), id)
  assert.equal((await call({ action: 'waiting', session: 'writer' })).id, id)
  assert.deepEqual((await call({ action: 'read', id })).files, pending.files)
})

test('completion order, retention preview, history search and receipt protection survive reopening', async () => {
  const path = temporary()
  const call = r => archiveCall(path, r)
  const first = await call(begin('first'))
  const held = await call(begin('held'))
  const pending = await call(begin('pending'))
  await call(outcome(held, { session: 'reader', wait: true }))
  await call(outcome(first))
  assert.equal((await call({ action: 'waiting', session: 'reader' })).id, held)
  assert.deepEqual(
    (await call({ action: 'list', limit: 1, upcoming: true, session: 'writer' })).entries.map(entry => entry.id),
    [held, pending],
  )
  assert.deepEqual(
    (await call({ action: 'list', letters: 1, completedOnly: true })).entries.map(entry => entry.files),
    [null, { letter: 'letter held' }],
  )

  await assert.rejects(call({ action: 'delete', id: pending }), /pending letter/)
  await assert.rejects(call({ action: 'delete', id: held }), /waiting letter/)
  for (const name of ['board', 'letter']) {
    await assert.rejects(call(outcome(pending, { files: { [name]: 'bad rewrite' } })), /fixed at acceptance/)
  }
  assert.equal((await call({ action: 'read', id: pending, file: 'letter' })).state, 'pending')
  await call(outcome(pending, { state: 'unsettled' }))
  await assert.rejects(call(outcome(pending, { state: 'failed' })), /unsettled letter/)
  assert.equal(await call({ action: 'received', session: 'reader', id: first, limit: 1 }), held)
  await call({ action: 'received', session: 'reader', id: held, limit: 1 })
  assert.equal((await call({ action: 'waiting', session: 'reader' })).id, '')
  assert.deepEqual(
    (await call({ action: 'page', limit: 1, before: pending })).entries.map(entry => entry.id),
    [first],
  )
  assert.deepEqual(await call({ action: 'search', limit: 5, query: ' LETTER ' }), [`${pending} · letter`, `${first} · letter`])
  assert.equal((await call({ action: 'read', id: first })).files['board'], 'board')
})

test('a receipt is recorded only when acknowledging the current waiting letter', async () => {
  const path = temporary()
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
  assert.equal((await call({ action: 'waiting', session: 'reader' })).id, second)
  assert.equal((await read(second)).receipt, undefined)

  assert.equal(await receive(second), second)
  assert.equal((await call({ action: 'waiting', session: 'reader' })).id, '')
  const delivered = (await read(second)).receipt
  assert.equal(delivered.session, 'reader')
  assert.equal(new Date(delivered.at).toISOString(), delivered.at)
  assert.equal(await receive(second), '')
  assert.deepEqual((await read(second)).receipt, delivered)
  assert.equal((await call({ action: 'list' })).entries.find(entry => entry.id === second).receipt, undefined)
})

test('concurrent CLI operations deduplicate acceptance and serialize revision checks', async () => {
  const path = temporary()
  const ids = await Promise.all(Array.from({ length: 6 }, () => cliCall(path, begin('replayed'))))
  assert.deepEqual([...new Set(ids)], ['s-0000000000000001'])
  const board = (await cliCall(path, write('board', 'board')))['board']
  const edits = await Promise.allSettled(['one', 'two'].map(text => cliCall(path, write('board', text, board.revision))))
  assert.equal(edits.filter(result => result.status === 'fulfilled').length, 1)
  assert.match(edits.find(result => result.status === 'rejected').reason.stderr, /board changed/)
  assert.equal((await cliCall(path, { action: 'working-list' }))['board'].revision, 'r-0000000000000002')
})

test('draft checkout preserves a concurrent edit and uses the same filesystem identity as the legacy runtime', async () => {
  const path = temporary()
  const checkout = { action: 'draft-open', file: 'letter', session: 'writer', text: 'original' }
  const draft = await archiveCall(path, checkout)
  writeFileSync(draft, 'edited')
  assert.equal(await archiveCall(path, checkout), draft)
  assert.deepEqual(await archiveCall(path, { ...checkout, action: 'draft-list' }), { new: draft })
  await assert.rejects(archiveCall(path, { ...checkout, action: 'draft-remove' }), /draft changed/)
  assert.equal(readFileSync(draft, 'utf8'), 'edited')
  assert.equal(await archiveCall(path, { ...checkout, action: 'draft-remove', text: 'edited' }), '')
  assert.deepEqual(await archiveCall(path, { ...checkout, action: 'draft-list' }), {})
})

test('long session IDs and literal snapshot keys are preserved', async () => {
  const path = temporary()
  const session = 'session'.repeat(500)
  const request = begin('long')
  request.files = { ...request.files, ['__proto__']: 'name from the request' }
  const id = await archiveCall(path, request)
  await archiveCall(path, outcome(id, { session, wait: true }))
  assert.equal((await archiveCall(path, { action: 'waiting', session })).id, id)
  const entry = await archiveCall(path, { action: 'read', id })
  assert.equal(Object.getOwnPropertyDescriptor(entry.files, '__proto__').value, 'name from the request')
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

test('shift starts follow exact archive identities and never borrow another session or a later read', async () => {
  const path = temporary()
  const call = r => archiveCall(path, r)
  writeFileSync(join(dirname(path), 'workspace-id'), workspaceID)
  const make = async key => {
    const shift = await call(begin(key))
    await call(outcome(shift, { limit: 10 }))
    const { initial } = await call({ action: 'read', id: shift })
    return { action: 'context-start', shift, initial }
  }
  const one = await make('one')
  const two = await make('two')
  const first = contextFor('chat', { kind: 'start', shift: one.shift, initial: one.initial, source: 'shift-start', ownerInput: 'private' })
  assert.equal(await call({ ...first, initial: two.initial }), null)
  const partial = await call(first)
  assert.equal(await call({ action: 'context-read', id: partial.id }), null)
  assert.equal(await call(two), null)
  await call({ ...first, session: 'different', files: 'Other session' })
  await call({ ...first, host: 'omp', files: 'Other host' })
  await call({ ...first, doctrine: undefined, files: undefined, continuation: 'First letter' })
  await call({ ...first, shift: two.shift, initial: two.initial, continuation: 'Second letter' })
  const later = await call(contextFor('chat', { files: 'Updated files' }))
  assert.deepEqual(await call(contextList), [later])
  const snapshot = await call(one)
  assert.equal(snapshot.files, 'Prepared files')
  assert.equal(snapshot.continuation, 'First letter')
  assert.equal(snapshot.ownerInput, undefined)
  assert.equal((await call(two)).continuation, 'Second letter')
  assert.equal(await call({ ...one, initial: two.initial }), null)
  await assert.rejects(call({ ...first, role: 'worker' }), /invalid shift identity/)
})

test('context records require a workspace identity and store only the prepared sections', async () => {
  const path = temporary()
  const call = r => archiveCall(path, r)
  const identity = join(dirname(path), 'workspace-id')
  const main = contextFor('session', { ownerInput: 'Never copied' })
  assert.equal(await call(main), null)
  assert.deepEqual(await call(contextList), [])
  assert.equal(existsSync(contextFile(path)), false)
  writeFileSync(identity, workspaceID)
  const row = await call(main)
  assert.equal(await call({ ...main, source: 'shift-start' }), null)
  const incomplete = { action: 'context-put', session: 'session', host: 'codex', role: 'worker', source: 'prompt', map: 'Ignored' }
  await assert.rejects(call(incomplete), /invalid prepared context/)
  const prepared = { doctrine: 'Worker instructions', files: 'Shared records', glossaryPath: 'terms.md' }
  const worker = await call({ ...incomplete, ...prepared })
  assert.equal(await call(contextFor('session', { host: 'codex', role: 'worker', ...prepared })), null)
  assert.deepEqual(await call({ action: 'context-read', id: worker.id }), { ...worker, ...prepared })
  const updated = await call({ ...main, doctrine: 'New doctrine' })
  assert.deepEqual(await call(contextList), [updated, worker, row])
  assert.deepEqual(await call({ ...contextList, host: 'pi', role: 'main', session: 'session', limit: 1 }), [updated])
  assert.deepEqual(await call({ action: 'context-read', id: row.id }), { ...row, doctrine: main.doctrine, files: main.files })
  assert.equal(existsSync(path), false)

  writeFileSync(identity, '09bfee0f-8d38-45cf-aa4c-66ca30be6f3e')
  assert.deepEqual(await call(contextList), [])
  const replacement = await call(main)
  assert.notEqual(replacement.id, row.id)
  assert.deepEqual(await call(contextList), [replacement])
  assert.equal(await call({ action: 'context-read', id: row.id }), null)
})

test('context retention bounds the history across a session and across the project', async () => {
  const path = temporary()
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

test('successful reads retain exact answers separately from prepared context', async () => {
  const path = temporary()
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

test('shared answers are written once and survive until their last event expires', async () => {
  const path = temporary()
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

test('context retention charges repeated answers at full size across streams', async () => {
  const path = temporary()
  writeFileSync(join(dirname(path), 'workspace-id'), workspaceID)
  const read = { kind: 'read', source: 'shift-read', path: 'a.md', text: 'x'.repeat(4 * 1024 * 1024 - 4) }
  for (let i = 0; i < 9; i++) await archiveCall(path, contextFor(String(i), read))
  const rows = await archiveCall(path, contextList)
  assert.equal(rows.length, 8)
  assert.equal(rows.at(-1).session, '1')
})

test('an incompatible context database is preserved even when the workspace changes', async () => {
  const path = temporary()
  writeFileSync(join(dirname(path), 'workspace-id'), workspaceID)
  const file = contextFile(path)
  const db = openStore(file)
  try {
    db.transactionSync(() => {
      db.putSync('format', 'shift-context-v1')
      db.putSync('workspace', 'another workspace')
      db.putSync('row/c-000000000001', { session: 'prior' })
    })
  } finally {
    db.close()
  }
  const before = readFileSync(file)
  await assert.rejects(archiveCall(path, contextList), /Unrecognized Shift context database/)
  await assert.rejects(archiveCall(path, contextFor('new')), /Unrecognized Shift context database/)
  assert.deepEqual(readFileSync(file), before)
})

test('document revisions serialize processes and reconcile changed, removed and restored Markdown', async () => {
  const root = dirname(temporary())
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

test('letter comparison uses the accepted private version only after delivery, across rotation and retries', async () => {
  const path = temporary()
  const call = r => archiveCall(path, r)
  const session = 'letter-branch',
    key = 'delivery-branch',
    file = 'letter'
  const state = () => call({ action: 'letter-state', session, key })
  const save = async (text, revision = '') => (await call(write(file, text, revision, session)))[file].revision
  assert.equal(await state(), 'missing')
  await call(write(file, 'shared'))
  assert.equal(await state(), 'missing')
  const first = await save('letter a')
  const request = { ...begin('a'), file, session, expected: { [file]: first } }
  const id = await call(request)
  const compare = (before, letterSession = session) => call({ action: 'list', before, session: key, letterSession })
  assert.deepEqual(await compare(id), { entries: [], letterChanged: false })
  const second = await save('letter b', first)
  assert.deepEqual(await compare(id), { entries: [], letterChanged: true })
  assert.equal(await call(request), id)
  assert.equal(await state(), 'unknown')
  await call(outcome(id, { wait: true, session: key }))
  assert.equal(await state(), 'waiting')
  assert.equal((await compare(id)).letterChanged, true)
  await call({ action: 'received', session: key, id: 'other', limit: 1 })
  assert.equal(await state(), 'waiting')
  await call({ action: 'received', session: key, id, limit: 1 })
  assert.equal(await state(), 'changed')
  assert.equal(await call({ action: 'letter-state', session: 'different' }), 'missing')
  const third = await save('letter a', second)
  assert.notEqual(third, first)
  assert.equal((await compare(id)).letterChanged, false)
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
  assert.equal((await compare(alternate)).letterChanged, false)
  assert.equal(await state(), 'changed')
})

test('pending shifts with identical content keep independent private delivery channels', async () => {
  const path = temporary()
  const call = r => archiveCall(path, r)
  const file = 'letter'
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
  await call(write(file, 'different private text', first.expected[file], first.session))
  const compare = before => call({ action: 'list', before, letterSession: first.session })
  assert.equal((await compare(a)).letterChanged, true)
  assert.equal((await compare(b)).letterChanged, false)
  assert.equal(await call({ action: 'letter-state', session: first.session }), 'unknown')
  assert.equal(await call({ action: 'letter-state', session: second.session }), 'same')
})

const modeAbout = mode => `---\nafter: ${mode}\nresult: shifted\n---\n`
test('wait expiry counts only completed shifts and grants existing waits a whole window', async () => {
  const path = temporary()
  const call = request => archiveCall(path, request)
  async function save(key, mode, expireWait) {
    const id = await call(begin(key))
    await call(outcome(id, { wait: true, session: key, limit: 2, expireWait, about: modeAbout(mode) }))
    return id
  }
  const old = await save('original', 'wait', false)
  const cont = await save('automatic', 'continue', false)
  const unknown = await save('unknown', 'wait', false)
  const malformed = await save('malformed', 'wait', false)
  // A pre-existing unrecognized selection must survive rotation. Current writes reject it.
  const db = openStore(path)
  try {
    db.transactionSync(() => {
      const key = 'shifts:' + unknown
      db.putSync(key, { ...db.get(key), about: modeAbout('other') })
      const changed = 'shifts:' + malformed
      db.putSync(changed, { ...db.get(changed), about: modeAbout('wait').replace('after: wait', 'after:wait') })
    })
  } finally {
    db.close()
  }
  const pending = await call(begin('unfinished'))
  const failed = await call(begin('failed'))
  await call(outcome(failed, { state: 'failed', expireWait: true }))
  const first = await save('one', 'wait', true)
  const status = (session, id) => call({ action: 'waiting', session, id })
  assert.equal((await status('original', old)).id, old)
  assert.equal((await call({ action: 'read', id: old, key: 'delivery', file: 'letter' })).newer, true)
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
  assert.equal((await status('malformed', malformed)).id, malformed)
  assert.equal((await call({ action: 'read', id: pending })).state, 'pending')
})

test('owner cleanup is conditional on the exact interrupted operation and never clears a newer wait', async () => {
  const path = temporary()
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
  assert.equal((await call({ action: 'waiting', session: 'reader' })).id, kept)
})

test('a startup check can report an unfinished wait without offering its letter or changing delivery', async () => {
  const path = temporary()
  const call = r => archiveCall(path, r)
  const check = session => call({ action: 'waiting', key: 'missed', session })
  const about = modeAbout('wait')
  const pending = await call({ ...begin('private'), about })
  const before = await call({ action: 'read', id: pending })
  await call({ ...begin('other mode'), about: modeAbout('native') })
  await call(outcome(await call(begin('failed')), { state: 'failed', about }))
  const complete = await call(begin('newer'))
  await call(outcome(complete, { about, session: 'owner', wait: true }))
  assert.equal(await check('owner'), '')
  assert.equal(await check('reader'), complete)
  assert.equal(await call({ action: 'take', id: pending, session: 'reader' }), '')
  await call({ action: 'received', id: complete, session: 'owner', limit: 1 })
  assert.deepEqual(await check('reader'), { id: pending, state: 'pending' })
  assert.equal(await call({ action: 'take', id: pending, session: 'reader' }), '')
  assert.deepEqual(await call({ action: 'read', id: pending }), before)
  const latest = await call({ ...begin('latest'), about })
  await call(outcome(latest, { state: 'unsettled', about }))
  assert.deepEqual(await check('reader'), { id: latest, state: 'unsettled' })
  assert.equal(await call({ action: 'take', id: latest, session: 'reader' }), '')
  await call(outcome(latest, { about, session: 'other', wait: true }))
  assert.equal(await check('reader'), latest)
})

test('take reads just the latest waiting completion once per receiving chat across branches', async () => {
  const path = temporary()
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
  assert.deepEqual(
    race.sort((a, b) => a.localeCompare(b)),
    ['', 'letter second'],
  )
  assert.equal(await missed('reader'), '')
  assert.equal(await take('branch', newer, 'reader'), '')
  assert.equal(await take('third', newer), 'letter second')
  assert.equal((await call({ action: 'waiting', session: 'second' })).id, newer)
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

test('acknowledging one discard notice cannot acknowledge any other notice', async () => {
  const path = temporary()
  const call = r => archiveCall(path, r)
  const status = id => call({ action: 'waiting', session: 'a', id })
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

test('receipts apply the same wait expiry as the preview after a window change', async () => {
  const path = temporary()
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
    (await call({ action: 'list', ...options })).entries.map(e => e.id),
    [b],
  )
  await call({ action: 'received', ...options })
  assert.equal((await call({ action: 'waiting', session: 'a' })).notice.id, a)
})

for (const [mode, options] of Object.entries({
  'deferred rotation': { deferRotation: true },
  'an older client': { limit: 2 },
  'normal rotation': { limit: 2, expireWait: true },
})) {
  test(`a fresh wait gets its full window after ${mode}`, async () => {
    const path = temporary()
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
    const waiting = async () => (await call({ action: 'waiting', session: 'fresh' })).id
    assert.equal(await waiting(), fresh)
    await complete('next')
    assert.equal(await waiting(), fresh)
    await complete('last')
    assert.equal((await call({ action: 'waiting', session: 'fresh' })).notice.id, fresh)
  })
}

test('deleting newer snapshots does not extend the wait deadline', async () => {
  const path = temporary()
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
  assert.equal((await call({ action: 'waiting', session: 'a' })).id, id)
  assert.deepEqual(await call({ action: 'list', session: 'c', upcoming: true, limit: 2, expireWait: true }), { entries: [] })
  await complete('c')
  assert.equal((await call({ action: 'waiting', session: 'a' })).notice.id, id)
})

test('the size report counts locally without creating storage and reads the last completion alongside recent letters', async () => {
  const path = temporary()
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
  const { entries } = await call({ action: 'list', key: 'sizes', letters: 3 })
  assert.ok(entries[0].completion > entries[1].completion)
  assert.deepEqual(
    entries.filter(e => e.files).map(e => e.files['letter']),
    ['letter first', 'letter B', 'letter C', 'letter D'],
  )
  assert.equal((await call({ action: 'list', letters: 3 })).entries[0].files, null)
})

test('activity follows the accepting chat across retries, failed shifts and delayed host completion', async () => {
  const folder = dirname(temporary())
  const path = join(folder, '.shift/history.db')
  const call = input => archiveCall(path, input)
  const first = { channel: 'private-A', session: 'A', origin: 'Main' }
  const second = { channel: 'private-B', session: 'B', origin: 'Main' }
  const create = async (who, text) => {
    const fields = { ...who, replacement: text, settings: null, id: 'new', places: [], detach: [] }
    const { revision } = await call({ ...fields, action: 'annotation-preview' })
    return call({ ...fields, action: 'annotation-save', revision })
  }
  const read = async id => (await call({ action: 'read', id, key: 'activity', file: 'letter' })).activity
  const start = (key, who = first) => call({ ...begin(key), ...who })
  const finish = (id, state = 'complete') => call(outcome(id, { state, limit: 10, session: 'different-delivery-key' }))
  const prior = await call(begin('prior'))
  await finish(prior)
  assert.equal(await read(prior), undefined)
  const one = await create(first, 'One')
  await create(second, 'Two')
  await create({ origin: 'Web' }, 'Web')
  const failed = await start('failed')
  await call({ ...write(one.id, 'One edited', one.revision), ...first })
  await finish(failed, 'failed')
  assert.equal(await read(failed), undefined)
  const accepted = await start('accepted')
  assert.equal(await read(accepted), undefined)
  const next = await create(first, 'After acceptance')
  assert.equal(await start('accepted'), accepted)
  await finish(accepted)
  await finish(accepted)
  assert.deepEqual((await read(accepted)).notes, [{ id: '#1', created: 1, edited: 1 }])
  const following = await start('following')
  await finish(following)
  assert.deepEqual((await read(following)).notes, [{ id: next.id, created: 1 }])
  const other = await start('other', second)
  await finish(other)
  assert.deepEqual((await read(other)).notes, [{ id: '#2', created: 1 }])
  await create(first, 'Unsaved replacement')
  const cut = { action: 'window-cut', boundary: 'automatic', ...first }
  await call(cut)
  const later = await create(first, 'After replacement')
  await call(cut)
  const auto = await start('after')
  await finish(auto)
  assert.deepEqual((await read(auto)).notes, [{ id: later.id, created: 1 }])
  const quiet = await start('zero')
  await finish(quiet)
  assert.deepEqual(await read(quiet), { touched: 0, created: 0, edited: 0, confirmed: 0, files: 0, notes: [], paths: [] })
  const publicView = await call({ action: 'list', key: 'activity' })
  assert.doesNotMatch(JSON.stringify(publicView), /private-A|After replacement|activityKey|"paths"|"notes"/)
})

test('an evicted open window without a letter cannot report a complete zero', async () => {
  const path = join(dirname(temporary()), '.shift/history.db')
  mkdirSync(dirname(path))
  const call = input => archiveCall(path, input)
  const input = { settings: null, id: 'new', replacement: 'Earlier', places: [], detach: [], origin: 'Main', channel: 'first' }
  const { revision } = await call({ ...input, action: 'annotation-preview' })
  await call({ ...input, action: 'annotation-save', revision })
  for (let i = 1; i <= 64; i++) {
    const channel = 'chat-' + i
    await call({ ...write('letter', 'Test', '', channel), channel, origin: 'Main' })
  }
  await call({ ...write('letter', 'Test', '', 'first'), channel: 'first', origin: 'Main' })
  const id = await call({ ...begin('after-eviction'), session: 'first', channel: 'first' })
  await call(outcome(id))
  assert.equal((await call({ action: 'read', key: 'activity', id })).activity.partial, true)
})
