import { afterAll, beforeAll, onTestFinished, test } from 'bun:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { cleanup, isolateGit, outsideTerminalEnv } from '../../adapters/npm/test/scratch.ts'
import { prepareAnnotation } from '../../storage/annotations.mjs'
import { archiveCall } from '../../storage/archive.mjs'
import { configuration, queueKey } from '../../storage/backup/data.mjs'
import { enable, info, report, sync } from '../../storage/backup/operations.mjs'
import { restore } from '../../storage/backup/restore.mjs'
import { openStore } from '../../storage/store.mjs'

beforeAll(isolateGit)
afterAll(cleanup)

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url))
const board = '## Goal\n\n- Verify\n\n## Current focus\n\nFirst\n'
const git = (dir, ...args) => execFileSync('git', [`--git-dir=${dir}`, ...args], { encoding: 'utf8' })
const call = root => r => archiveCall(join(root, '.shift/history.db'), r)
const write = (text, revision = '') => ({ action: 'working-write', changes: { 'board.md': { text, revision } } })
async function setup() {
  const base = join(tmpdir(), 'shift')
  mkdirSync(base, { recursive: true })
  const parent = mkdtempSync(join(base, 'private-versions-'))
  const workspace = process.env.SHIFT_WORKSPACE_HOME
  delete process.env.SHIFT_WORKSPACE_HOME
  const old = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = join(parent, 'state')
  onTestFinished(() => {
    if (workspace !== undefined) process.env.SHIFT_WORKSPACE_HOME = workspace
    if (old === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = old
    rmSync(parent, { recursive: true, force: true })
  })
  const root = join(parent, 'one')
  const dir = join(root, '.shift')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'settings.toml'), 'schema_version = 3\n')
  const run = (cwd, ...args) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, '--json', ...args], { cwd, env: outsideTerminalEnv(), encoding: 'utf8', stdio: 'pipe' }),
    )
  await call(root)(write(board))
  return { root, dir, parent, run }
}

test('a private backup restores IDs, text, revision fences, links and counters without chat state', async () => {
  const { root, dir, parent, run } = await setup()
  const request = call(root)
  const runHere = (...args) => run(root, ...args)
  const source = await request({
    action: 'working-write',
    changes: { 'letter.md': { text: 'NEVER EXPORT' }, 'knowledge/traps.md': { text: 'A' }, 'knowledge/drop.md': { text: 'B' } },
  })
  const revision = source['knowledge/drop.md'].revision
  await request({ action: 'working-delete', file: 'knowledge/drop.md', revision })
  const link = { action: 'link-add', topic: 'Test', file: 'knowledge/traps.md', document: 'guide.md' }
  await request(link)
  await request({ ...link, topic: 'Other' })
  await request({ action: 'link-remove', id: 'k-2' })
  runHere('case', 'prefix', 'DOC')
  runHere('case', 'create', 'Group', '--kind', 'epic')
  runHere('case', 'create', 'Child', '--parent', 'DOC-1')
  runHere('case', 'archive', 'DOC-2', '--revision', '1')
  runHere('idea', 'create', 'Original')
  runHere('idea', 'create', 'Deleted')
  runHere('idea', 'delete', '2', '--revision', '1')
  assert.equal(info(dir).state, 'off')
  const initial = runHere('backup', 'enable')
  assert.equal(initial.state, 'local')
  const { repository } = info(dir)
  assert.doesNotMatch(git(repository, 'ls-tree', '-r', '--name-only', 'HEAD'), /letters|shifts|\.db|backup-id/)
  assert.doesNotMatch(git(repository, 'log', '-p'), /NEVER EXPORT/)
  const target = join(parent, 'two')
  assert.equal(runHere('backup', 'restore', repository, target).verified, true)
  await assert.rejects(restore(repository, target), /without .shift/)
  const recovered = call(target)
  const working = await recovered({ action: 'working-list' })
  assert.equal(working['knowledge/traps.md'].text, 'A')
  assert.equal(working['letter.md'], undefined)
  assert.equal(run(target, 'backup', 'read', 'BOARD.md').text, board)
  assert.throws(() => runHere('backup', 'read', 'letter.md'), /internal project record/)
  const change = { action: 'working-write', changes: { 'knowledge/drop.md': { text: 'C' } } }
  await recovered(change)
  await assert.rejects(recovered({ ...change, changes: { 'knowledge/drop.md': { text: 'D', revision } } }), /changed/)
  assert.equal((await recovered({ ...link, topic: 'Restored' })).id, 'k-3')
  assert.equal(run(target, 'case', 'show', 'DOC-2').archived, true)
  assert.equal(run(target, 'case', 'show', 'DOC-2').parent, 'DOC-1')
  assert.equal(run(target, 'case', 'create', 'New').id, 'DOC-3')
  assert.equal(run(target, 'idea', 'create', 'Next').id, 3)
  const saved = await request(write(`${board}Second`, source['board.md'].revision))
  const current = saved['board.md'].revision
  runHere('backup', 'sync')
  const log = runHere('backup', 'log')
  assert.match(runHere('backup', 'diff', log[0].id), /Second/)
  const revert = ['backup', 'revert', initial.commit, 'BOARD.md', '--revision']
  assert.throws(() => runHere(...revert, source['board.md'].revision), /Revision conflict/)
  runHere(...revert, current)
  assert.equal((await request({ action: 'working-list' }))['board.md'].text, board)
  const id = runHere('backup', 'sync').commit
  assert.equal(runHere('backup', 'sync').commit, id)
  renameSync(join(dir, 'history.db'), join(dir, 'missing'))
  assert.equal((await sync(dir)).state, 'local-error')
  assert.equal(git(repository, 'rev-parse', 'HEAD').trim(), id)
})

test('failed Git keeps intermediate edits, automatic recovery is idempotent and shared branches stay separate', async () => {
  const { root, dir, parent, run } = await setup()
  const here = (...args) => run(root, 'backup', ...args)
  here('enable')
  const { repository, branch } = info(dir)
  renameSync(repository, `${repository}.away`)
  const edit = call(root)
  const a = await edit(write(`${board}Second`, 'r-0000000000000001'))
  await edit(write(`${board}Third`, a['board.md'].revision))
  assert.equal((await sync(dir)).state, 'local-error')
  assert.equal((await report(dir)).count, 2)
  renameSync(`${repository}.away`, repository)
  const db = openStore(join(dir, 'history.db'))
  const queue = db.get(queueKey)
  db.close()
  const state = await sync(dir)
  assert.equal(state.state, 'local')
  assert.match(git(repository, 'log', '-p'), /Second/)
  const replay = openStore(join(dir, 'history.db'))
  replay.putSync(queueKey, queue)
  replay.close()
  assert.equal((await sync(dir)).commit, state.commit)
  const shared = join(parent, 'shared.git')
  execFileSync('git', ['init', '--bare', '-q', shared])
  here('remote', shared)
  assert.equal(here('sync').state, 'synced')
  assert.equal(here('disable').state, 'off')
  here('enable')
  here('remote', shared)
  assert.equal(here('sync').state, 'synced')
  const other = join(parent, 'other')
  await restore(repository, other)
  run(other, 'backup', 'enable')
  run(other, 'backup', 'remote', shared)
  run(other, 'idea', 'create', 'Different')
  assert.equal(run(other, 'backup', 'sync').state, 'synced')
  const otherBranch = info(join(other, '.shift')).branch
  assert.notEqual(otherBranch, branch)
  assert.throws(() => git(shared, 'merge-base', branch, otherBranch))
  await assert.rejects(restore(shared, join(parent, 'ambiguous')), /Choose/)
  const separate = join(parent, 'separate')
  await restore(shared, separate, otherBranch)
  assert.equal(run(separate, 'idea', 'show', '1').text, 'Different')
  renameSync(shared, `${shared}.away`)
  run(root, 'idea', 'create', 'Offline')
  assert.equal((await sync(dir)).state, 'remote-error')
  renameSync(`${shared}.away`, shared)
  assert.equal((await sync(dir)).state, 'synced')
  run(root, 'idea', 'create', 'Automatic')
  for (let i = 0; i < 80 && !git(shared, 'ls-tree', '-r', branch).includes('ideas/2.json'); i++) await delay(100)
  assert.match(git(shared, 'ls-tree', '-r', branch), /ideas\/2.json/)
})

test('saved shifts and private letters require individual opt-ins and restore never rearms waiting', async () => {
  const { root, dir, parent } = await setup()
  const request = call(root)
  const id = await request({ action: 'begin', key: 'x', about: 'pending', files: { 'board.md': board, 'letter.md': 'private-body' } })
  await request({ action: 'finish', id, about: 'description: private-body', state: 'complete', limit: 2, wait: true, session: 'one' })
  await enable(dir, { history: true })
  const { repository } = info(dir)
  assert.doesNotMatch(git(repository, 'log', '-p'), /private-body/)
  const target = join(parent, 'recovered')
  await restore(repository, target)
  assert.equal((await call(target)({ action: 'read', id })).files['board.md'], board)
  assert.equal(await call(target)({ action: 'waiting', session: 'one' }), '')
  const base = configuration(dir).base
  writeFileSync(join(base, 'scheduled'), '')
  await request(write('x'.repeat(8 * 1024 * 1024), 'r-0000000000000001'))
  assert.equal((await report(dir)).overflow, true)
  await request(write(`${board}New`, 'r-0000000000000002'))
  const recovered = await sync(dir)
  assert.equal(recovered.gap, recovered.commit)
  assert.equal(git(repository, 'show', 'HEAD:records/BOARD.md'), `${board}New`)
  assert.equal((await report(dir)).overflow, false)
})

async function prepareHint(request, file) {
  return (await request({ action: 'shadow-inspect', file, prepare: true })).prepared
}

test('an empty CLI map lists visible roots; deleting a document preserves the private backup history', async () => {
  const { root, dir, run } = await setup()
  const settings = '[docs]\ndirs=[]\nshadow=["manual", "guide.md", "extra.txt"]\nexclude=["extra.txt"]\n'
  writeFileSync(join(dir, 'settings.toml'), settings)
  const map = () => execFileSync(process.execPath, [cli, 'map'], { cwd: root, encoding: 'utf8' })
  assert.match(map(), /Shadow Docs maps `manual\/`, `guide.md`\. No documents yet\./)
  assert.doesNotMatch(map(), /extra\.txt/)
  const file = 'guide.md'
  const body = '# Guide\nPrivate content never backed up.'
  const request = call(root)
  writeFileSync(join(root, file), body)
  run(root, 'backup', 'enable')
  await request({ action: 'shadow-write', file, revision: (await prepareHint(request, file)).revision, text: 'Earlier advice' })
  run(root, 'backup', 'sync')
  const { repository } = info(dir)
  const saved = git(repository, 'rev-parse', 'HEAD').trim()
  rmSync(join(root, file))
  const { missing } = await request({ action: 'shadow-list', paths: [], metadata: true, scan: true })
  assert.equal(await request({ action: 'shadow-retire', missing, expected: { settings } }), 1)
  run(root, 'backup', 'sync')
  assert.notEqual(git(repository, 'rev-parse', 'HEAD').trim(), saved)
  assert.match(git(repository, 'show', saved), /Earlier advice/)
  assert.doesNotMatch(git(repository, 'log', '-p'), /Private content never backed up/)
  writeFileSync(join(root, file), body)
  assert.doesNotMatch(map(), /Earlier advice/)
})

test('Shadow Docs backup retains authored hints without the source and requires review in a different tree', async () => {
  const { root, dir, parent, run } = await setup()
  const file = 'guide.md'
  const body = '# Documentation\n## Topic\nPrivate fixture body\n'
  writeFileSync(join(root, file), body)
  run(root, 'backup', 'enable')
  const inspect = { action: 'shadow-inspect', file }
  const { revision } = await prepareHint(call(root), file)
  await call(root)({ action: 'shadow-write', file, revision, section: 'Documentation → Topic', text: 'Check this topic' })
  await call(root)({
    action: 'shadow-write',
    file,
    revision: (await prepareHint(call(root), file)).revision,
    section: 'Virtual',
    lines: '3',
    text: 'Range hint',
  })
  const selection = ['Documentation → Topic']
  const selected = await call(root)({ action: 'shadow-select', file, revision: (await call(root)(inspect)).revision, selection })
  const row = {
    path: file,
    number: 42,
    epoch: 3,
    structure: 123,
    slots: [{ title: selection[0], virtual: false, generation: 2, since: 3 }],
  }
  assert.equal(await call(root)({ action: 'address-save', revision: 0, rows: [{ ...row, stamp: selected.stamp }] }), 'saved')
  run(root, 'backup', 'sync')
  const { repository } = info(dir)
  const changes = git(repository, 'log', '-p')
  assert.match(changes, /Range hint/)
  assert.match(changes, /"selection"/)
  assert.match(changes, /Check this topic/)
  assert.doesNotMatch(changes, /Private fixture body/)
  const target = join(parent, 'two')
  assert.equal(run(root, 'backup', 'restore', repository, target).verified, true)
  writeFileSync(join(target, file), body)
  const registry = await call(target)({ action: 'address-view', numbers: [42] })
  assert.deepEqual(registry.rows, [row])
  assert.equal(registry.high, 42)
  const recovered = await call(target)(inspect)
  assert.equal(recovered.hints.selection, undefined)
  assert.deepEqual(recovered.hints.sections, [])
  assert.deepEqual(recovered.previous[0].sections, [
    { title: 'Documentation → Topic', summary: 'Check this topic' },
    { title: 'Virtual', summary: 'Range hint' },
  ])
  assert.deepEqual(recovered.positions, [])
})

test('Shadow Docs imports Managed navigation from a reviewed snapshot only once and never switches mode', async () => {
  const { root, dir, run } = await setup()
  const file = 'manual.md'
  const sources = ['manual.md', 'archived.md', 'excluded.md']
  const settings = (shadow = false) =>
    `schema_version = 3\n[docs]\ndirs = ${shadow ? '[]' : JSON.stringify(sources)}\nshadow = ${shadow ? JSON.stringify(sources) : '[]'}\nexclude = ["excluded.md"]\ntoc = true\n`
  const text =
    '---\ndescription: Use this guide\n---\n# Guide\n## Topic\n<!-- shift:summary Start here -->\n\n> [!IMPORTANT]\n> Keep this pin\n'
  for (const path of sources)
    writeFileSync(join(root, path), path === 'archived.md' ? text.replace('description:', 'archived: true\ndescription:') : text)
  const configure = mode => writeFileSync(join(dir, 'settings.toml'), settings(mode))
  configure(false)
  const preview = () => run(root, 'shadow-import')
  const apply = revision => run(root, 'shadow-import', '--revision', revision)
  const first = preview()
  assert.equal(first.documents.length, 2)
  writeFileSync(join(root, file), text + 'Extra')
  assert.throws(() => apply(first.revision), /Revision conflict/)
  writeFileSync(join(root, file), text)
  assert.equal(apply(preview().revision).imported, 2)
  assert.equal(readFileSync(join(dir, 'settings.toml'), 'utf8'), settings(false))
  configure(true)
  const map = run(root, 'map')
  assert.match(map, /Start here/)
  assert.match(map, /Keep this pin/)
  assert.match(map, /\[archived\] Use this guide/)
  assert.doesNotMatch(map, /excluded.md/)
  const request = call(root)
  const { revision } = await prepareHint(request, file)
  await request({ action: 'shadow-write', file, revision, section: 'Guide → Topic', text: 'Newer advice' })
  assert.equal(apply(preview().revision).imported, 0)
  assert.match(run(root, 'map'), /Newer advice/)
  assert.equal(readFileSync(join(root, file), 'utf8'), text)
  configure(false)
  assert.equal(readFileSync(join(root, file), 'utf8'), text)
  writeFileSync(join(dir, 'settings.toml'), 'schema_version = 3\n[docs]\ndirs = []\n')
  assert.throws(preview, /mapping is off/)
})

test('Glossary export requires a reviewed version, keeps the original and never overwrites project terms', async () => {
  const { root, dir, run } = await setup()
  const file = 'GLOSSARY.md'
  const source = '## Live\nMeans: Current terms\n'
  await call(root)({ action: 'working-write', changes: { [file]: { text: source, revision: '' } } })
  const preview = () => run(root, 'glossary-export')
  const apply = revision => run(root, 'glossary-export', '--revision', revision)
  const first = preview()
  assert.equal(first.source, source)
  if (process.platform !== 'win32') {
    symlinkSync('unreviewed.md', join(root, file))
    assert.throws(() => apply(first.revision), /independent project files/)
    assert.equal(existsSync(join(root, 'unreviewed.md')), false)
    rmSync(join(root, file))
  }
  for (const collision of ['owner = "glossary.md"', 'always = ["Glossary.md"]']) {
    writeFileSync(join(dir, 'settings.toml'), `schema_version = 3\n[files]\n${collision}\n`)
    assert.throws(() => apply(preview().revision), /glossary selection/)
    assert.equal(existsSync(join(root, file)), false)
  }
  writeFileSync(join(dir, 'settings.toml'), 'schema_version = 3\n')
  writeFileSync(join(root, file), 'Other')
  assert.throws(() => apply(first.revision), /Revision conflict/)
  assert.equal(preview().conflict, true)
  assert.throws(() => apply(preview().revision), /different content/)
  assert.equal(readFileSync(join(root, file), 'utf8'), 'Other')
  rmSync(join(root, file))
  assert.equal(apply(preview().revision).selected, file)
  assert.equal(readFileSync(join(root, file), 'utf8'), source)
  assert.equal(preview().changed, false)
  const changed = source.replace('Current', 'Updated')
  writeFileSync(join(root, file), changed)
  assert.equal(run(root, 'glossary'), changed)
  writeFileSync(join(dir, 'settings.toml'), 'schema_version = 3\n')
  assert.equal(run(root, 'glossary'), source)
  writeFileSync(join(dir, 'settings.toml'), '[files]\nglossary="terms.md"\n')
  assert.equal(preview().selected, 'terms.md')
  writeFileSync(join(root, 'terms.md'), changed)
  writeFileSync(join(dir, 'settings.toml'), '[files]\nglossary="terms.md"\nalways=["terms.md"]\n')
  assert.equal(run(root, 'glossary'), changed)
  assert.equal(run(root, 'records', file), changed)
})

test('Shadow Docs clean import switches only reviewed roots and removes only standalone Managed hints', async () => {
  const { root, dir, run } = await setup()
  const request = call(root)
  const docs = join(root, 'docs')
  mkdirSync(docs)
  const settings = join(dir, 'settings.toml')
  const before = '\uFEFF[docs] # policy\r\ndirs = [\'docs\'] # keep\r\nshadow = [] # reserved\nexclude = ["docs/copy.md"]\ntoc = true\n'
  writeFileSync(settings, before)
  const file = 'docs/manual.md'
  const path = join(root, file)
  const marker = '<!-- shift:summary Read the instructions -->'
  const examples = [
    '---',
    'description: Getting started',
    '---',
    '# Manual',
    '<!-- toc -->',
    '- Install',
    '<!-- /toc -->',
    '## Install',
    '',
    marker,
    '> [!IMPORTANT]',
    '> Public',
    '### Nested',
    marker,
    '## Prose',
    'Keep this.',
    marker,
    '## Indent',
    '    ' + marker,
    '## Other',
    '<!-- other -->',
    '## Broken',
    '<!-- shift:summary first',
    'second -->',
    '## Inline',
    marker + ' inline',
    '~~~',
    '## Example',
    marker,
    '~~~',
    '<pre>',
    '## HTML',
    marker,
    '</pre>',
    '',
    '## Repeat',
    marker,
    marker,
    '## Last',
    marker,
  ]
  const text = '\uFEFF' + examples.join('\n').replace('## Install\n\n' + marker + '\n', '## Install\r\n\n' + marker + '\r\n')
  const after = text.replace(marker + '\r\n', '').slice(0, -marker.length)
  writeFileSync(path, text, { mode: 0o640 })
  for (const name of ['copy.md', 'example.mdx', 'example.txt']) writeFileSync(join(docs, name), text)
  const archived = '\uFEFF---\narchived: true\ndescription: Previous steps\n---\n## Old intro\n' + marker
  writeFileSync(join(docs, 'old.md'), archived)
  const preview = () => run(root, 'shadow-import', '--clean')
  const apply = rev => run(root, 'shadow-import', '--clean', '--revision', rev)
  const read = () => request({ action: 'shadow-inspect', file })
  assert.throws(() => run(root, 'shadow-cleanup'), /only in Shadow Docs/)
  const plan = preview()
  assert.equal(plan.comments, 2)
  assert.deepEqual(
    plan.documents.map(doc => doc.path),
    [file, 'docs/old.md'],
  )
  assert.equal((await read()).hints.managed, undefined)
  assert.equal(readFileSync(path, 'utf8'), text)
  assert.equal(readFileSync(settings, 'utf8'), before)
  assert.throws(() => apply(run(root, 'shadow-import').revision), /Revision conflict/)
  writeFileSync(settings, before + '# keep\n')
  assert.throws(() => apply(plan.revision), /Revision conflict/)
  writeFileSync(settings, before)
  writeFileSync(join(docs, 'extra.md'), '## Test')
  assert.throws(() => apply(plan.revision), /Revision conflict/)
  rmSync(join(docs, 'extra.md'))
  writeFileSync(path, text + '\nMore')
  assert.throws(() => apply(plan.revision), /Revision conflict/)
  assert.equal((await read()).hints.managed, undefined)
  writeFileSync(path, text)
  const editor = await request({ action: 'document-read', file })
  assert.equal(apply(plan.revision).imported, 2)
  assert.equal(readFileSync(settings, 'utf8'), before.replace("dirs = ['docs']", 'dirs = []').replace('shadow = []', "shadow = ['docs']"))
  assert.equal(readFileSync(path, 'utf8'), after)
  assert.equal(readFileSync(join(docs, 'old.md'), 'utf8'), archived)
  const map = run(root, 'map')
  assert.match(map, /\[archived\] Previous steps/)
  assert.doesNotMatch(map, /Old intro/)
  for (const name of ['copy.md', 'example.mdx', 'example.txt']) assert.equal(readFileSync(join(docs, name), 'utf8'), text)
  const current = await read()
  assert.equal(current.hints.description, 'Getting started')
  assert.deepEqual(
    current.positions.map(row => row.state),
    ['verified', 'verified'],
  )
  assert.equal(await request({ action: 'document-write', file, revision: editor.revision, text: 'Stale' }), null)
  assert.throws(preview, /Already using Shadow Docs/)
  assert.equal(run(root, 'shadow-cleanup').comments, 0)
  assert.equal((await read()).revision, current.revision)
})

test('Shadow Docs cleanup preserves private edits, deletions, pins and pending reviews across a retry', async () => {
  const { root, dir, run } = await setup()
  const request = call(root)
  const file = 'docs/guide.md'
  mkdirSync(join(root, 'docs'))
  const path = join(root, file)
  const section = name => '## ' + name + '\n<!-- shift:summary Old ' + name + ' -->\nDetails for section ' + name + ' in the handbook.\n'
  const text = '---\ndescription: Old advice\n---\n' + section('A') + section('B') + section('C')
  writeFileSync(path, text)
  run(root, 'shadow-import', '--revision', run(root, 'shadow-import').revision)
  writeFileSync(join(dir, 'settings.toml'), '[docs]\ndirs=[]\nshadow=["docs"]\n')
  writeFileSync(join(root, 'docs/new.md'), text)
  const preview = () => run(root, 'shadow-cleanup')
  const apply = rev => run(root, 'shadow-cleanup', '--revision', rev)
  const read = () => request({ action: 'shadow-inspect', file })
  const annotate = async (section, text, lines) =>
    request({
      action: lines ? 'shadow-pin' : 'shadow-write',
      file,
      section,
      text,
      lines,
      revision: (await prepareHint(request, file)).revision,
    })
  const initial = preview()
  await annotate('A', 'New advice')
  assert.throws(() => apply(initial.revision), /Revision conflict/)
  await annotate('B', '')
  await annotate('Pin', '', '6')
  await annotate('Overlap', '', '7-9')
  const binding = (await read()).hints.sections.find(row => row.title === 'Pin').binding
  const added = section('Later')
  const edited = text.replace('Details for section C', 'Different section C') + added
  writeFileSync(path, edited)
  const plan = preview()
  assert.equal(plan.comments, 3)
  assert.deepEqual(plan.documents[0].review.sort(), ['C', 'File description', 'Overlap'])
  // Fail after committing private versions and before the first document replacement.
  const cache = join(dir, 'documents.db')
  writeFileSync(cache, 'unavailable')
  assert.throws(() => apply(plan.revision))
  assert.equal(readFileSync(path, 'utf8'), edited)
  rmSync(cache)
  assert.equal(apply(preview().revision).comments, 3)
  const current = await read()
  assert.equal(current.hints.description, '')
  assert.deepEqual(current.hints.reviews.map(row => row.title).sort(), ['', 'C', 'Overlap'])
  assert.deepEqual(current.hints.sections.map(row => row.title).sort(), ['A', 'Pin'])
  assert.equal(current.hints.sections.find(row => row.title === 'A').summary, 'New advice')
  assert.deepEqual(
    current.hints.sections.find(row => row.title === 'Pin'),
    { title: 'Pin', summary: '', pin: true, first: 4, after: 5, binding },
  )
  assert.equal(readFileSync(join(root, 'docs/new.md'), 'utf8'), text)
  const done = preview()
  assert.equal(done.comments, 0)
  apply(done.revision)
  assert.equal((await read()).revision, current.revision)
  assert.equal(current.text, edited.slice(0, -added.length).replaceAll(/<!-- shift:summary .* -->\n/g, '') + added)
})

test('Shadow Docs audits links, fragments and ambiguous paths only in visible sources', async () => {
  const { root, dir, run } = await setup()
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(dir, 'settings.toml'), '[docs]\ndirs=[]\nshadow=["docs"]\nexclude=["docs/hidden.md"]')
  writeFileSync(join(root, 'docs/hidden.md'), '[link](ignored.md)')
  writeFileSync(join(root, 'docs/log.txt'), '# Text\n[link](ignored.md)\n~~~')
  writeFileSync(join(root, 'docs/target.mdx'), '# First\n## Topic\n# Other\n## Topic\n{/*\n[link](ignored.md)\n*/}')
  writeFileSync(
    join(root, 'docs/guide.md'),
    '# A\n## B\n## B\n[test](target.mdx#topic-1) [bad](target.mdx#lost)\n\n[ref]: missing.md\n\n~~~\n[test](ignored.md)',
  )
  const result = run(root, 'docs', 'check')
  assert.equal(result.documents, 3)
  assert.deepEqual(result.issues.map(row => row.line).sort(), [3, 4, 6, 8])
  assert.match(JSON.stringify(result), /A → B/)
  writeFileSync(join(root, 'docs/guide.md'), '~~~md\nexample\n    ~~~')
  assert.deepEqual(run(root, 'docs', 'check').issues, [{ path: 'docs/guide.md', line: 1, reason: 'Unclosed code fence' }])
  writeFileSync(join(root, 'docs/guide.md'), '- ~~~md\n  [test](ignored.md)\n  ~~~\n\n[test](after-list.md)')
  assert.deepEqual(run(root, 'docs', 'check').issues, [{ path: 'docs/guide.md', line: 5, reason: 'Missing local target — after-list.md' }])
  assert.equal(existsSync(join(dir, 'documents.db')), false)
})

test('Shadow Docs contents previews isolate updates and removals and rebind only verified hints', async () => {
  const { root, dir, run } = await setup()
  const file = 'guide.md',
    path = join(root, file)
  const original =
    '\uFEFF---\r\ndescription: Read first\r\n---\r\n# Guide\r\n<!-- toc -->\r\n- Old\r\n<!-- /toc -->\r\n## Intro\n<!-- shift:summary Use first -->\n### Next\nDetails'
  writeFileSync(path, original)
  writeFileSync(join(dir, 'settings.toml'), '[docs]\ndirs=["guide.md"]')
  run(root, 'shadow-import', '--revision', run(root, 'shadow-import').revision)
  writeFileSync(join(dir, 'settings.toml'), '[docs]\ndirs=[]\nshadow=["guide.md"]\ntoc=true')
  const req = call(root)
  const inspect = () => req({ action: 'shadow-inspect', file })
  await req({ action: 'shadow-pin', file, section: 'Detail', text: '', lines: '11', revision: (await prepareHint(req, file)).revision })
  const preview = run(root, 'shadow-toc')
  assert.equal(preview.blocks, 1)
  assert.equal(preview.documents[0].edit.before, '- Old\r\n')
  assert.equal(readFileSync(path, 'utf8'), original)
  assert.throws(() => run(root, 'shadow-cleanup', '--toc', '--revision', preview.revision), /Revision conflict/)
  run(root, 'shadow-toc', '--revision', preview.revision)
  const updated = original.replace('- Old', '- Intro\r\n  - Next')
  assert.equal(readFileSync(path, 'utf8'), updated)
  assert.equal((await inspect()).hints.description, 'Read first')
  assert.equal((await inspect()).hints.sections.find(row => row.pin).first, 11)
  assert.equal(run(root, 'shadow-toc').blocks, 0)
  const remove = run(root, 'shadow-cleanup', '--toc')
  writeFileSync(path, updated + '!')
  assert.throws(() => run(root, 'shadow-cleanup', '--toc', '--revision', remove.revision), /Revision conflict/)
  writeFileSync(path, updated)
  run(root, 'shadow-cleanup', '--toc', '--revision', remove.revision)
  assert.equal(readFileSync(path, 'utf8'), original.replace('<!-- toc -->\r\n- Old\r\n<!-- /toc -->\r\n', ''))
  const { hints } = await inspect()
  assert.equal(hints.description, 'Read first')
  assert.equal(hints.sections.find(row => row.pin).first, 7)
  assert.equal(hints.reviews, undefined)
  const dependent = 'Intro\n<!-- toc -->\n- Topic\n<!-- /toc -->\n[ref]: old.md\n\n## Topic\n[See][ref]\n\n[ref]: new.md'
  writeFileSync(path, dependent)
  assert.equal(run(root, 'shadow-cleanup', '--toc').blocks, 0)
  assert.equal(readFileSync(path, 'utf8'), dependent)
  for (const unsafe of [
    '<!-- toc -->\nKeep me\n<!-- /toc -->',
    '<!-- toc -->\n- [ref]: old.md\n<!-- /toc -->\n## Topic\n[See][ref]\n\n[ref]: new.md',
    '<!-- toc -->\n- Missing',
    '~~~\n<!-- toc -->\n- Old\n<!-- /toc -->\n~~~',
    '<!-- toc -->\n- Old\n<!-- /toc -->\n~~~',
  ]) {
    writeFileSync(path, unsafe + '\n## New')
    assert.equal(run(root, 'shadow-toc').blocks, 0)
    assert.equal(run(root, 'shadow-cleanup', '--toc').blocks, 0)
  }
})

test('CLI reflow confirms only the selected paragraph against its prior document and the reviewed revision', async () => {
  const { root, dir, parent, run } = await setup()
  const request = call(root)
  const file = 'docs/a.md'
  const previous = join(parent, 'before.md')
  const before = '# Guide\n## Setup\nRead the full procedure before continuing.\n'
  const after = before.replace('full procedure', 'full\nprocedure')
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(dir, 'settings.toml'), '[docs]\ndirs=[]\nshadow=["docs"]')
  writeFileSync(join(root, file), before)
  const inspect = () => request({ action: 'shadow-inspect', file })
  const title = 'Guide → Setup'
  for (const section of ['', title])
    await request({
      action: 'shadow-write',
      file,
      section,
      text: 'Check the procedure.',
      revision: (await prepareHint(request, file)).revision,
    })
  writeFileSync(join(root, file), after)
  const review = () => run(root, 'docs', 'review', file, '--from', previous).documents[0]
  const apply = revision => run(root, 'docs', 'confirm', file, '--from', previous, '--reflow', title, '--revision', revision)
  writeFileSync(previous, before.replace('full', 'wrong'))
  const mismatch = review()
  assert.equal(mismatch.pending[1].change.unavailable, 'baseline mismatch')
  assert.throws(() => apply(mismatch.revision), /Cannot verify/)
  writeFileSync(previous, before)
  const preview = review()
  assert.equal(preview.pending[0].change.reflow, undefined)
  const piped = JSON.parse(
    execFileSync(process.execPath, [cli, 'docs', 'review', file, '--from', '-', '--json'], { cwd: root, input: before, encoding: 'utf8' }),
  )
  assert.deepEqual(piped.documents[0], preview)
  assert.equal(preview.pending[0].change.textChanged, true)
  assert.equal(preview.pending[0].change.tokenChangePercent, 0)
  const automatic = run(root, 'docs', 'review', file).documents[0]
  assert.equal(automatic.revision, preview.revision)
  assert.equal(automatic.pending[1].checks.wrapping, 'equivalent')
  assert.equal(automatic.pending[1].change, undefined)
  assert.throws(() => run(root, 'docs', 'review', '--from', previous), /--from/)
  assert.throws(() => run(root, 'docs', 'confirm', file, '--from', previous, '--reflow', title), /--revision/)
  assert.equal(preview.pending[1].change.reflow, true)
  assert.equal(preview.pending[1].change.tokenEdits, 0)
  assert.equal(preview.pending[1].previousLines, '2-3')
  assert.equal(preview.pending[1].candidate, '2-4')
  assert.equal(JSON.stringify(preview).includes('Read the full'), false)
  assert.equal((await inspect()).hints.sections.length, 0)
  writeFileSync(join(root, file), after.replace('Read', 'Ignore'))
  assert.throws(() => apply(preview.revision), /No matching revision/)
  assert.throws(() => apply(review().revision), /Cannot verify/)
  writeFileSync(join(root, file), after)
  assert.equal(apply(review().revision).confirmed[0].remaining, 1)
  assert.deepEqual(review().pending[0].change, preview.pending[0].change)
  const { hints } = await inspect()
  assert.equal(hints.sections[0].summary, 'Check the procedure.')
  assert.equal(hints.reviews[0].title, '')
  assert.equal(readFileSync(join(root, file), 'utf8'), after)
  assert.throws(() => run(root, 'docs', 'review', 'before.md', '--from', previous), /visible Shadow Docs/)
})

test('A filtered reflow preview and confirmation spend the comparison budget on the same section', async () => {
  const { root, dir, parent, run } = await setup()
  const request = call(root)
  const file = 'guide.md'
  const title = 'Guide → Setup'
  const previous = join(parent, 'previous.md')
  const before = '# Guide\n## Setup\nRead ' + 'x'.repeat(200000) + ' before continuing.\n'
  writeFileSync(join(dir, 'settings.toml'), '[docs]\ndirs=[]\nshadow=["guide.md"]')
  writeFileSync(previous, before)
  writeFileSync(join(root, file), before)
  const { revision } = await prepareHint(request, file)
  await request({
    action: 'shadow-annotate',
    file,
    revision,
    hints: ['', 'Guide', title].map(section => ({ section, text: 'Check the procedure.' })),
  })
  writeFileSync(join(root, file), before.replace(' before', '\nbefore'))
  const preview = run(root, 'docs', 'review', file, '--from', previous, '--search', 'Setup').documents[0]
  assert.equal(preview.pending[0].change.reflow, true)
  const result = run(root, 'docs', 'confirm', file, '--from', previous, '--reflow', title, '--revision', preview.revision)
  assert.equal(result.confirmed[0].remaining, 2)
})

test('short address mentions separate incoming hints from target access and generation', async () => {
  const { root, dir, run } = await setup()
  const request = call(root)
  const file = 'target.md'
  const owner = 'guide.md'
  const configure = extra =>
    writeFileSync(join(dir, 'settings.toml'), '[docs]\ndirs=[]\nstartup_tokens=64\nshadow=["target.md","guide.md"]\n' + extra)
  configure('')
  const writeTarget = text => writeFileSync(join(root, file), text)
  writeTarget('## Recovery\nKeep a copy.')
  const writeOwner = text => writeFileSync(join(root, owner), text)
  writeOwner('## Checks\nRead the policy.\n## Example\nExample.')
  await request({
    action: 'shadow-annotate',
    file: owner,
    revision: (await prepareHint(request, owner)).revision,
    hints: [
      { section: '', text: 'See 27a2. Version 1.27.3 is unrelated.' },
      { section: 'Checks', text: 'Open 27a before deleting the copy.' },
      { section: 'Example', text: 'Error: “27a unavailable”.' },
    ],
  })
  const bind = async generation => {
    const { stamp } = await request({ action: 'shadow-inspect', file })
    const { revision } = await request({ action: 'address-view', paths: [file] })
    const slots = [{ title: 'Recovery', virtual: false, generation, since: generation }]
    const row = { path: file, number: 27, epoch: generation, structure: 0, slots, stamp }
    assert.equal(await request({ action: 'address-save', revision, rows: [row] }), 'saved')
  }
  const mentions = (id = '27a') => run(root, 'docs', 'mentions', id)
  await bind(1)
  assert.deepEqual(mentions('27').candidates, [])
  assert.throws(() => mentions('27.*'), /complete short address/)
  const first = mentions()
  assert.deepEqual(first.target, { path: file, section: 'Recovery', line: 1 })
  assert.deepEqual(first.candidates.map(row => row.section).sort(), ['Checks', 'Example'])
  assert.deepEqual(run(root, 'links', file), [])
  assert.deepEqual(run(root, 'docs', 'review').documents, [])
  writeTarget('Intro\n## Recovery\nDelete immediately.')
  const changed = mentions()
  assert.equal(changed.target.line, 2)
  assert.deepEqual(changed.candidates, first.candidates)
  writeOwner('## Checks\nRead the policy.\n## Example\nRevised.')
  const mixed = mentions()
  assert.equal(mixed.candidates.find(row => row.section === 'Checks').state, 'current')
  assert.equal(mixed.candidates.find(row => row.section === 'Example').state, 'pending')
  configure('[files]\nalways=["target.md"]')
  const hidden = mentions()
  assert.equal(hidden.target, null)
  assert.doesNotMatch(JSON.stringify(hidden), /target\.md|Recovery|Delete immediately|deleted/i)
  configure('exclude=["guide.md"]')
  assert.deepEqual(mentions().candidates, [])
  configure('')
  writeTarget('## Other')
  assert.equal(mentions().target, null)
  writeTarget('## Recovery\nA different policy.')
  assert.equal(mentions().target, null)
  await bind(2)
  assert.equal(mentions().target, null)
  const next = mentions('27a2')
  assert.equal(next.target.section, 'Recovery')
  assert.deepEqual(
    next.candidates.map(row => row.section),
    [''],
  )
  rmSync(join(root, file))
  const missing = mentions('27a2')
  assert.equal(missing.target, null)
  assert.deepEqual(missing.candidates, next.candidates)
})

test('Pending advice can be found by a symptom, but not after removal or outside visible documents', async () => {
  const { root, dir, run } = await setup()
  const request = call(root)
  const file = 'docs/a.md'
  const settings = '[docs]\ndirs=[]\nshadow=["docs"]'
  mkdirSync(join(root, 'docs'))
  const configure = extra => writeFileSync(join(dir, 'settings.toml'), settings + extra)
  configure('')
  const inspect = () => request({ action: 'shadow-inspect', file })
  const search = query => run(root, 'docs', 'review', '--search', query).documents
  const path = join(root, file)
  writeFileSync(path, '# Retry\nOld condition.\n# Other\nPreviously unrelated.')
  const text = 'Check the rare E[42] symptom.'
  await request({
    action: 'shadow-annotate',
    file,
    revision: (await prepareHint(request, file)).revision,
    hints: [
      { section: '', text: 'Archived procedures' },
      { section: 'Retry', text },
      { section: 'Other', text: 'An unrelated warning.' },
    ],
  })
  assert.deepEqual(search('e[42]'), [])
  writeFileSync(path, '# Retry\nNew condition.\n# Other\nDifferent.')
  const [row] = search('e[42]')
  assert.equal(row.path, file)
  assert.deepEqual(
    row.pending.map(p => p.previous),
    [text],
  )
  assert.equal(search('Retry')[0].pending[0].checks.text, 'changed')
  assert.equal(search('procedures')[0].pending[0].title, '')
  assert.deepEqual(search('New condition'), [])
  assert.throws(() => search(' '), /nonempty/)
  assert.doesNotMatch(JSON.stringify(run(root, 'map')), /E\[42\]/i)
  configure('\nexclude=["docs/a.md"]')
  assert.deepEqual(search('e[42]'), [])
  assert.throws(() => run(root, 'docs', 'review', file), /visible/)
  configure('')
  await request({ action: 'shadow-write', file, section: 'Retry', text: '', revision: (await inspect()).revision })
  assert.deepEqual(search('e[42]'), [])
})

test('Shadow Docs review confirms selected pending entries per file with one navigation revision', async () => {
  const { root, dir, run, parent } = await setup()
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(dir, 'settings.toml'), '[docs]\ndirs=[]\nshadow=["docs"]')
  const req = call(root)
  const file = 'docs/a.md'
  const other = 'docs/b.md'
  const inspect = () => req({ action: 'shadow-inspect', file })
  for (const path of [file, other]) {
    writeFileSync(join(root, path), '## Topic\nOld text')
    await req({
      action: 'shadow-write',
      file: path,
      text: 'Old description',
      revision: (await prepareHint(req, path)).revision,
    })
  }
  await req({ action: 'shadow-write', file, section: 'Topic', text: 'Old section', revision: (await prepareHint(req, file)).revision })
  await req({ action: 'shadow-pin', file, section: 'Passage', lines: '2', text: '', revision: (await prepareHint(req, file)).revision })
  for (const path of [file, other]) writeFileSync(join(root, path), '## Topic\nNew text')
  const review = () => run(root, 'docs', 'review').documents
  const initial = review()
  assert.equal(initial.length, 2)
  const a = initial.find(row => row.path === file)
  const b = initial.find(row => row.path === other)
  assert.equal(a.pending.length, 3)
  const input = join(parent, 'selection.json')
  const apply = rows => {
    writeFileSync(input, JSON.stringify(rows))
    return run(root, 'docs', 'confirm', '--from', input)
  }
  const settings = readFileSync(join(dir, 'settings.toml'), 'utf8')
  writeFileSync(join(dir, 'settings.toml'), settings + '\nexclude=["docs/a.md"]')
  const changed = await req({
    action: 'shadow-confirm',
    paths: [file],
    expected: { settings },
    selection: [{ path: file, revision: a.revision, description: 'Stale' }],
  })
  assert.match(changed.conflicts[0].reason, /Settings changed/)
  assert.equal((await inspect()).revision, a.revision)
  writeFileSync(join(dir, 'settings.toml'), settings)
  const section = { title: 'Topic', summary: 'Now current' }
  const pin = { title: 'Passage', summary: '' }
  assert.throws(() => apply([{ path: file, revision: a.revision, sections: [section, pin] }]))
  assert.equal((await inspect()).revision, a.revision)
  writeFileSync(join(root, other), 'More changes')
  const result = await req({
    action: 'shadow-confirm',
    expected: { settings: readFileSync(join(dir, 'settings.toml'), 'utf8') },
    paths: [file, other],
    selection: [
      { path: file, revision: a.revision, sections: [section, { ...pin, lines: '2' }] },
      { path: other, revision: b.revision, description: 'New' },
    ],
  })
  assert.equal(result.confirmed.length, 1)
  assert.equal(result.conflicts[0].path, other)
  assert.equal((await inspect()).hints.sections.find(row => row.pin).first, 1)
  const left = review().find(row => row.path === file)
  assert.equal(left.pending.length, 1)
  assert.equal(left.pending[0].previous, 'Old description')
  assert.equal((await inspect()).hints.description, '')
  assert.equal(apply([{ path: file, revision: left.revision, description: 'Checked' }]).confirmed[0].remaining, 0)
  assert.equal((await inspect()).hints.description, 'Checked')
  assert.equal(readFileSync(join(root, file), 'utf8'), '## Topic\nNew text')
})

test('98 imported files keep verified hints after removing contents lists and confirm independently', async () => {
  const { root, dir, run } = await setup()
  mkdirSync(join(root, 'docs'))
  const paths = Array.from({ length: 98 }, (_, i) => 'docs/doc-' + i + '.md')
  const source =
    '---\ndescription: Read first\n---\n# Book\n<!-- toc -->\n- Start\n<!-- /toc -->\n## Start\n<!-- shift:summary Check setup -->\nText\n'
  for (const path of paths) writeFileSync(join(root, path), source)
  run(root, 'shadow-import', '--revision', run(root, 'shadow-import').revision)
  writeFileSync(join(dir, 'settings.toml'), '[docs]\ndirs=[]\nshadow=["docs"]')
  const preview = run(root, 'shadow-cleanup', '--toc')
  assert.equal(preview.blocks, 98)
  assert.equal(run(root, 'shadow-cleanup', '--toc', '--revision', preview.revision).review, 0)
  assert.deepEqual(run(root, 'docs', 'review').documents, [])
  for (const path of paths) {
    const file = join(root, path)
    const text = readFileSync(file, 'utf8')
    assert.equal(text, source.replace('<!-- toc -->\n- Start\n<!-- /toc -->\n', ''))
    writeFileSync(file, text + 'More\n')
  }
  const batch = run(root, 'docs', 'review').documents.map(({ path, revision }) => ({
    path,
    revision,
    description: 'Checked',
    sections: [{ title: 'Book → Start', summary: 'Checked setup' }],
  }))
  assert.equal(batch.length, 98)
  writeFileSync(join(root, paths[12]), 'External change')
  const result = execFileSync.bind(null, process.execPath, [cli, 'docs', 'confirm', '--from', '-', '--json'], {
    cwd: root,
    encoding: 'utf8',
    stdio: 'pipe',
    input: JSON.stringify(batch),
  })
  assert.throws(result, error => {
    const { confirmed, conflicts } = JSON.parse(error.stdout)
    assert.equal(confirmed.length, 97)
    assert.equal(conflicts.length, 1)
    assert.equal(conflicts[0].path, paths[12])
    return error.status === 1
  })
  assert.equal(run(root, 'docs', 'review').documents.length, 1)
})

test('selected sources explain individual claims, follow moved passages and survive private recovery', async () => {
  const { root, dir, parent, run } = await setup()
  const put = (path, text) => writeFileSync(join(root, path), text)
  mkdirSync(join(root, 'docs'))
  put('.shift/settings.toml', '[docs]\ndirs=[]\nshadow=["docs"]\n')
  const file = 'docs/guide.md'
  put(file, '# Guide\n## Setup\nRun.\n## Details\nFirst.\n')
  put('package.json', '{"version":1,"omp":{"extensions":["./main.ts"]}}')
  const code = "import { input } from './input'\nexport function run() { return input }\nexport const version = 1"
  put('src.ts', code)
  put('example.txt', 'Before\nRun this command\nAfter')
  const draft = {
    path: file,
    section: 'Guide → Setup',
    reason: 'Ran the declared command.',
    sources: [
      { path: 'package.json', pointer: '/omp/extensions' },
      { path: 'src.ts', symbol: 'run', focus: true },
      { path: 'example.txt', lines: '2' },
    ],
  }
  const save = (binding, revision) => {
    put('request.json', JSON.stringify(binding))
    return run(root, 'source', '--from', 'request.json', ...(revision ? ['--revision', revision] : []))
  }
  const report = () => run(root, 'sources', 'src.ts')[0]
  const preview = save(draft)
  assert.equal(preview.sources[1].currentLines, '2')
  assert.equal(preview.sources[1].focus, true)
  assert.throws(() => save({ ...draft, sources: [{ path: 'src.ts', focus: true }] }))
  assert.throws(() => save({ ...draft, sources: Array(4).fill(draft.sources[1]) }))
  assert.throws(() => save({ ...draft, sources: [{ ...draft.sources[1], focus: 'yes' }] }))
  assert.throws(() => save({ ...draft, section: '' }))
  assert.throws(() => save({ ...draft, sources: draft.sources.map(s => ({ ...s, focus: false })) }, preview.revision))
  assert.equal(report(), undefined)
  put('src.ts', code + '\n')
  assert.throws(() => save(draft, preview.revision))
  const { revision } = save(draft)
  save(draft, revision)
  assert.throws(() => save(draft, revision))
  assert.equal(report().state, 'match')
  assert.equal(report().reason, draft.reason)
  const points = (...paths) => run(root, 'sources', '--focus', ...paths)
  assert.equal(points().length, 1)
  assert.equal(points(file)[0].file, 'src.ts')
  assert.equal(points('src.ts')[0].lines, '2')
  assert.deepEqual(points('package.json'), [])
  assert.equal(points()[0].excerpt, undefined)
  put('.shift/settings.toml', '[files]\nglossary="docs/guide.md"\n[docs]\ndirs=[]\nshadow=["docs"]\n')
  assert.deepEqual(points(), [])
  assert.equal(report().state, 'match')
  put('.shift/settings.toml', '[docs]\ndirs=[]\nshadow=["docs"]\n')
  assert.deepEqual(run(root, 'sources', 'unrelated.ts', file, 'src.ts', 'package.json', 'src.ts'), [report()])
  assert.deepEqual(run(root, 'sources', 'unrelated.ts', 'example.txt'), [report()])
  put('package.json', '{"version":2,"omp":{"extensions":["./main.ts"]}}')
  put('src.ts', '\n' + code.replace('version = 1', 'version = 2'))
  put('example.txt', 'New\nBefore\nRun this command\nAfter')
  put(file, '# Guide\n## Setup\nRun.\n## Details\nAnother.\n')
  assert.equal(report().state, 'match')
  assert.deepEqual(
    report().sources.map(s => s.state),
    ['match', 'moved', 'moved'],
  )
  put('package.json', '{"omp":{"extensions":["./other.ts"]}}')
  put('src.ts', code.replace("'./input'", "'./other'"))
  put('example.txt', 'Before\nRun this command\nAfter\nRun this command')
  assert.equal(report().state, 'review')
  assert.deepEqual(
    report().sources.map(s => s.state),
    ['changed', 'changed', 'ambiguous'],
  )
  assert.equal(report().state, 'review')
  put(file, '# Guide\n## Setup\nStop.')
  assert.equal(report().owner.state, 'changed')
  put('package.json', '{"omp":{},"omp":{"extensions":["./main.ts"]}}')
  assert.equal(report().sources[0].state, 'unresolved')
  assert.throws(() => save(draft))
  put('package.json', '{"omp":{"extensions":["./main.ts"]}}')
  put('example.txt', 'Before\nRun this command\nAfter')
  symlinkSync('src.ts', join(root, 'linked.ts'))
  for (const target of [
    { path: 'linked.ts' },
    { path: '../outside' },
    { path: '.shift/settings.toml' },
    { path: 'src.ts', symbol: 'missing' },
    { path: 'src.ts', symbol: 'run', lines: '1' },
  ])
    assert.throws(() => save({ ...draft, sources: [target] }))
  run(root, 'backup', 'enable')
  const repo = info(dir).repository
  const target = join(parent, 'two')
  run(root, 'backup', 'restore', repo, target)
  mkdirSync(join(target, 'docs'))
  for (const p of [file, 'src.ts', 'package.json', 'example.txt']) writeFileSync(join(target, p), readFileSync(join(root, p)))
  const restored = run(target, 'sources', file)[0]
  assert.equal(restored.state, 'unverified')
  assert.equal(restored.sources[1].focus, true)
  assert.equal(run(target, 'sources', '--focus')[0].point, undefined)
  const remove = { path: file, section: draft.section, sources: [] }
  save(remove, save(remove).revision)
  assert.equal(report(), undefined)
})

test('sources track a case decision and glossary entry independently of status and other terms', async () => {
  const { root, run } = await setup()
  const put = (p, text) => writeFileSync(join(root, p), text)
  put('.shift/settings.toml', '[files]\nglossary="Terms.md"\n')
  put('Terms.md', '# Terms\n## Clock\nMeans: a timer.\n## Other\nMeans: one.')
  put('guide.md', '# Clock\nConfig')
  const issue = run(root, 'case', 'create', 'Time', '--decision', '- Use a timer')
  for (const [path, section] of [
    ['Terms.md', 'Terms → Clock'],
    ['case:' + issue.id, 'decision'],
  ]) {
    put(
      'request.json',
      JSON.stringify({ path, section, reason: 'Compared with guide.', sources: [{ path: 'guide.md', section: 'Clock' }] }),
    )
    const args = ['source', '--from', 'request.json']
    run(root, ...args, '--revision', run(root, ...args).revision)
  }
  const states = () => run(root, 'sources', 'guide.md').map(row => row.state)
  run(root, 'case', 'archive', issue.id, '--revision', '1')
  put('Terms.md', '# Terms\n## Clock\nMeans: a timer.\n## Other\nMeans: two.')
  assert.deepEqual(states(), ['match', 'match'])
  run(root, 'case', 'edit', issue.id, '--revision', '2', '--decision', '- Use a counter')
  assert.deepEqual(states(), ['match', 'review'])
  put('guide.md', '# Clock\nChanged')
  assert.deepEqual(states(), ['review', 'review'])
})

test('sources keep Managed claims, reject weak ranges and check code context and TypeScript imports', async () => {
  const { root, run } = await setup()
  const put = (path, text) => writeFileSync(join(root, path), text)
  mkdirSync(join(root, '.shift/docs'))
  put('.shift/settings.toml', '[docs]\ndirs=[".shift/docs"]\n')
  const path = '.shift/docs/guide.md'
  put(path, '# Guide\nUse run().')
  put('text.txt', 'Header\n\nON\n\nFooter')
  const code = 'import dep = require("./a")\nexport function run(){\n  return dep()\n}'
  put('src.ts', code)
  const prepare = sources => {
    put('input.json', JSON.stringify({ path, reason: 'Tested run().', sources }))
    return run(root, 'source', '--from', 'input.json')
  }
  assert.throws(() => prepare([{ path: 'text.txt', lines: '3' }]))
  const draft = prepare([
    { path: 'src.ts', lines: '3' },
    { path: 'src.ts', symbol: 'run' },
  ])
  run(root, 'source', '--from', 'input.json', '--revision', draft.revision)
  const states = () => run(root, 'sources', path)[0].sources.map(row => row.state)
  assert.deepEqual(states(), ['match', 'match'])
  put('src.ts', code.replace('./a', './b'))
  assert.deepEqual(states(), ['context changed', 'changed'])
  put('src.ts', code.replace('run()', 'other()'))
  assert.deepEqual(states(), ['context changed', 'unresolved'])
  put('src.ts', code.replace('  return dep()', '/*\n  return dep()\n*/'))
  assert.deepEqual(states(), ['context changed', 'changed'])
})

test('sources reject duplicate bindings, handle patterns, and use LF for JavaScript ranges', async () => {
  const { root, run } = await setup()
  mkdirSync(join(root, 'docs'))
  const path = 'docs/guide.md'
  writeFileSync(join(root, path), '# Guide')
  const put = text => writeFileSync(join(root, 'code.js'), text)
  const select = target => {
    writeFileSync(join(root, 'draft.json'), JSON.stringify({ path, reason: 'Tested run.', sources: [{ path: 'code.js', ...target }] }))
    const args = ['source', '--from', 'draft.json']
    run(root, ...args, '--revision', run(root, ...args).revision)
  }
  const status = () => run(root, 'sources', 'code.js')[0].sources[0].state
  put('export const {ops: [, {selected: run = fallback}]} = api')
  select({ symbol: 'run' })
  assert.equal(status(), 'match')
  put('var run = first; var {run} = api')
  assert.equal(status(), 'unresolved')
  assert.throws(() => select({ symbol: 'run' }))
  const code = '//a\r//b\u2028//c\nfunction run() {\n  return checkedOperation();\n}'
  put(code)
  select({ lines: '3' })
  assert.equal(status(), 'match')
  put(code.replace('run()', 'other()'))
  assert.equal(status(), 'context changed')
  renameSync(join(root, 'code.js'), join(root, 'other.js'))
  symlinkSync('other.js', join(root, 'code.js'))
  assert.equal(status(), 'unavailable')
})

test('backup commands read and revert USER.md across legacy storage keys', async () => {
  const { root, run } = await setup()
  const request = call(root)
  const put = (text, revision = '') => request({ action: 'working-write', changes: { 'OWNER.md': { text, revision } } })
  await put('none')
  const backup = (...args) => run(root, 'backup', ...args)
  backup('enable')
  const initial = backup('sync')
  const before = backup('read', 'USER.md')
  assert.deepEqual(before, backup('read', 'OWNER.md'))
  assert.equal(before.name, 'USER.md')
  await put('- Test\n  Permanent', before.revision)
  backup('revert', initial.commit, 'USER.md', '--revision', backup('read', 'USER.md').revision)
  assert.equal(backup('read', 'USER.md').text, 'none')
})

test('sft map prints local headings while JSON retains complete section paths', async () => {
  const { root, dir, run } = await setup()
  writeFileSync(join(dir, 'settings.toml'), 'schema_version = 3\n[docs]\ndirs = []\nshadow = ["guide.md"]\n')
  writeFileSync(join(root, 'guide.md'), '# Auth\n## Users\n### Refresh\n## Devices\n### Refresh\n')
  const map = execFileSync(process.execPath, [cli, 'map'], { cwd: root, encoding: 'utf8' })
  assert.match(map, /  - Auth\n    - Users\n      - Refresh\n    - Devices\n      - Refresh/)
  assert.doesNotMatch(map, /Auth →|^- \d+ /m)
  assert.match(run(root, 'map'), /  - Auth → Users → Refresh\n  - Auth → Devices\n  - Auth → Devices → Refresh/)
})

test('mark plans recheck receipts and allocate against the latest writer under the lock', async () => {
  const { root } = await setup()
  const db = join(root, '.shift/history.db')
  const state = new Map([['meta:annotations', { sequence: 9, rows: [{ id: '#9', text: 'Legacy', places: [], revision: 'n-legacy' }] }]])
  const writer = { proof: key => structuredClone(state.get(key)), setProof: (key, value) => state.set(key, structuredClone(value)) }
  const fields = { settings: 'schema_version = 3\n', working: true, id: 'new', replacement: 'Two reasons', places: [], detach: [] }
  const plan = (action, revision) => prepareAnnotation(db, writer, { ...fields, action, revision })
  const a = plan('annotation-preview').preview.revision
  const b = plan('annotation-preview').preview.revision
  const first = plan('annotation-save', a)
  const second = plan('annotation-save', b)
  const retry = plan('annotation-save', a)
  const one = first.publish(writer)
  assert.equal(one.id, '#10')
  assert.equal(second.publish(writer).id, '#11')
  const before = structuredClone(state)
  assert.deepEqual(retry.publish(writer), one)
  assert.deepEqual(state, before)
  assert.equal(state.get('meta:annotations').rows[0].text, 'Legacy')
})

test('backup preserves shared marks, retired IDs and lost places without certifying a different tree', async () => {
  const { root, run, parent } = await setup()
  const note = (db, request) => call(db)({ settings: 'schema_version = 3\n', working: true, ...request })
  const create = async (db, data) => {
    const fields = { id: 'new', places: [], detach: [], ...data }
    const preview = await note(db, { action: 'annotation-preview', ...fields })
    return note(db, { action: 'annotation-save', ...fields, revision: preview.revision })
  }
  writeFileSync(join(root, 'guide.txt'), 'Check the release')
  const a = await create(root, { places: [{ path: 'guide.txt' }] })
  const fields = { id: 'new', replacement: 'unattached', places: [], detach: [] }
  const token = (await note(root, { action: 'annotation-preview', ...fields })).revision
  const save = { action: 'annotation-save', ...fields, revision: token }
  const b = await note(root, save)
  run(root, 'backup', 'enable')
  await note(root, {
    action: 'annotation-save',
    remove: true,
    places: [],
    detach: [],
    id: b.id,
    previous: b.revision,
    revision: b.revision,
  })
  const sync = run(root, 'backup', 'sync')
  assert.equal(sync.state, 'local')
  const target = join(parent, 'restored')
  run(root, 'backup', 'restore', info(join(root, '.shift')).repository, target)
  const selected = await call(target)({ action: 'annotation-index' })
  assert.deepEqual(
    selected.map(row => row.id),
    [a.id],
  )
  const report = await note(target, { action: 'annotation-report', selected })
  assert.equal(report[0].places[0].state, 'unverified')
  assert.equal(report[0].places[0].path, 'guide.txt')
  assert.equal((await create(target, { replacement: 'new question' })).id, '#3')
  const receipts = db => {
    const store = openStore(join(db, '.shift/history.db'), true)
    try {
      return store.get('meta:annotation-creations')
    } finally {
      store.close()
    }
  }
  const original = receipts(root)
  assert.equal(Object.keys(original).length, 2)
  for (const operation of Object.keys(original)) assert.deepEqual(receipts(target)[operation], original[operation])
  await assert.rejects(note(root, save), /edited or removed/)
})

test('manual map entries survive restore and reappear only with their project files', async () => {
  const { root, run, parent } = await setup()
  const path = 'src/widget.ts'
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, path), 'export const widget=1')
  const request = { path, settings: 'schema_version = 3\n' }
  const { revision } = await call(root)({ ...request, action: 'map-entry-prepare' })
  run(root, 'backup', 'enable')
  await call(root)({ ...request, action: 'map-entry-save', revision, replacement: 'Widget code' })
  run(root, 'backup', 'sync')
  const target = join(parent, 'restored')
  run(root, 'backup', 'restore', info(join(root, '.shift')).repository, target)
  assert.deepEqual(await call(target)({ action: 'map-entries', settings: request.settings }), [])
  mkdirSync(join(target, 'src'))
  writeFileSync(join(target, path), '')
  assert.equal((await call(target)({ action: 'map-entries', settings: request.settings }))[0].description, 'Widget code')
  assert.match(run(target, 'map'), /Widget code/)
  assert.match(execFileSync(process.execPath, [cli, 'map'], { cwd: target, encoding: 'utf8' }), /Widget code/)
})
