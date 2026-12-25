import { afterAll, beforeAll, onTestFinished, test, vi } from 'bun:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { link, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { outsideTerminalEnv } from '../../adapters/npm/test/scratch.ts'
import { idleServer } from '../server/lifecycle.mjs'
import { startServer } from './ready.mjs'

let originalState, isolatedState
beforeAll(async () => {
  originalState = process.env.SHIFT_WORKSPACE_HOME
  const base = join(tmpdir(), 'shift')
  await mkdir(base, { recursive: true })
  isolatedState = await mkdtemp(join(base, 'cli-state-'))
  process.env.SHIFT_WORKSPACE_HOME = isolatedState
})
afterAll(async () => {
  if (originalState === undefined) delete process.env.SHIFT_WORKSPACE_HOME
  else process.env.SHIFT_WORKSPACE_HOME = originalState
  await rm(isolatedState, { recursive: true, force: true })
})

const exec = promisify(execFile),
  cli = fileURLToPath(new URL('../cli.mjs', import.meta.url))
test('command help exposes accepted options outside a project', async () => {
  const run = (...args) => exec(process.execPath, [cli, ...args], { cwd: tmpdir(), env: outsideTerminalEnv() })
  const { stdout } = await run('case', 'edit', '--help')
  assert.match(stdout, /--criteria/)
  assert.doesNotMatch(stdout, /--shiftId/)
  assert.match(stdout, /Example: sft case edit CASE-1/)
  assert.equal((await run('help', 'case', 'edit')).stdout, stdout)
  await assert.rejects(run('case', 'comment', 'CASE-1', 'comment', '--title', 'ignored'), /Option --title is unavailable/)
})

test('working records omit directories, private aliases and links outside the project', async () => {
  const { projectView, workspaceProject } = await import('../project.mjs')
  const base = join(tmpdir(), 'shift')
  await mkdir(base, { recursive: true })
  const dir = await mkdtemp(join(base, 'record-alias-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, 'project')
  const letter = join(root, '.shift/letter.md')
  await mkdir(join(root, '.shift'), { recursive: true })
  await writeFile(letter, 'Private')
  await writeFile(join(root, 'rules.md'), 'Rules')
  await mkdir(join(root, 'dir.md'))
  await link(letter, join(root, 'hard.md'))
  await link(join(root, 'rules.md'), join(root, '.shift/board.md'))
  const aliases = ['.shift/letter.md', 'rules.md', 'hard.md', 'dir.md']
  if (process.platform !== 'win32') {
    await writeFile(join(dir, 'external.md'), 'Outside')
    await symlink(letter, join(root, 'alias.md'))
    await symlink('../external.md', join(root, 'outside.md'))
    await symlink(letter, join(root, '.shift/SHIFT.md'))
    aliases.push('alias.md', 'outside.md')
  }
  for (const name of aliases) {
    await writeFile(
      join(root, '.shift/settings.toml'),
      `schema_version = 4\ncommit = true\n[files]\nowner = "rules.md"\nglossary = "${name}"\n`,
    )
    const project = await workspaceProject(root)
    assert.deepEqual(await projectView(project, 'navigation'), { map: '', records: [], glossaryPath: name })
    assert.equal(await projectView(project, 'glossary'), '')
    assert.equal(await projectView(project, 'map'), '')
    await assert.rejects(projectView(project, 'records', 'GLOSSARY.md'), /Unknown Shift record/)
    await assert.rejects(projectView(project, 'records', 'board.md'), /Unknown Shift record/)
  }
  await writeFile(join(root, '.shift/USER.md'), 'Selected glossary')
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[files]\nowner = "rules.md"\nglossary = ".shift/USER.md"')
  assert.equal(await projectView(await workspaceProject(root), 'glossary'), 'Selected glossary')
  await writeFile(join(root, 'terms.markdown'), 'Common terms')
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[files]\nglossary = "terms.markdown"\n')
  const project = await workspaceProject(root)
  assert.equal(await projectView(project, 'glossary'), 'Common terms')
  assert.equal(await projectView(project, 'records', 'GLOSSARY.md'), 'Common terms')
})

test('an obsolete map setting prevents workspace access without rewriting records', async () => {
  const { workspaceProject } = await import('../project.mjs')
  const base = join(tmpdir(), 'shift')
  await mkdir(base, { recursive: true })
  const root = await mkdtemp(join(base, 'pending-map-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const settings = join(root, '.shift/settings.toml')
  await mkdir(join(root, '.shift'))
  await writeFile(join(root, '.shift/SHIFT.md'), '<!-- shift:map-import 1985668915 "old.md" -->\nStaged only\n')
  await writeFile(settings, 'schema_version = 4\ncommit = true\n[files]\nshift = "old.md"\n')
  assert.equal(await workspaceProject(root), null)
  assert.equal(await readFile(settings, 'utf8'), 'schema_version = 4\ncommit = true\n[files]\nshift = "old.md"\n')
  assert.match(await readFile(join(root, '.shift/SHIFT.md'), 'utf8'), /Staged only/)
})

test('cases retire the old shift field without changing a revision on read', async () => {
  const { cases } = await import('../storage/cases.mjs')
  const { transact } = await import('../storage/transactions.mjs')
  const base = join(tmpdir(), 'shift')
  await mkdir(base, { recursive: true })
  const root = await mkdtemp(join(base, 'case-legacy-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, '.shift'))
  const card = await cases(root, 'create', { title: 'Legacy' })
  assert.ok(!('shiftId' in card))
  const store = join(root, '.shift', 'cases')
  const key = `case/${card.id}`
  const shiftId = 's-0000000000000001'
  await transact(store, db => db.putSync(key, { ...card, shiftId }))
  assert.deepEqual(await cases(root, 'show', { id: card.id }), card)
  assert.equal((await transact(store, db => db.get(key))).shiftId, shiftId)
  await assert.rejects(cases(root, 'create', { title: 'No link', shiftId }), /invalid case field/)
  await cases(root, 'update', { id: card.id, revision: card.revision, title: 'Current' })
  assert.ok(!('shiftId' in (await transact(store, db => db.get(key)))))
})

test('the idle countdown starts after the last overlapping request finishes', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const server = idleServer(async (req, res) => {
    if (req.url === '/slow') {
      started.resolve()
      await release.promise
    }
    res.end('ok')
  })
  onTestFinished(() => {
    vi.useRealTimers()
    release.resolve()
    if (server.listening) server.close()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = `http://127.0.0.1:${server.address().port}`
  assert.equal(vi.getTimerCount(), 1)
  vi.advanceTimersByTime(599999)
  const slow = fetch(origin + '/slow').then(res => res.text())
  await started.promise
  assert.equal(await (await fetch(origin)).text(), 'ok')
  assert.equal(vi.getTimerCount(), 0)
  vi.advanceTimersByTime(600000)
  assert.ok(server.listening)
  release.resolve()
  assert.equal(await slow, 'ok')
  vi.advanceTimersByTime(599999)
  assert.ok(server.listening)
  const closed = once(server, 'close')
  vi.advanceTimersByTime(1)
  await closed
  assert.equal(server.listening, false)
})

test('parallel servers resolve a port collision without sharing a catalog', async () => {
  const first = { ...process.env, SHIFT_WORKSPACE_HOME: join(isolatedState, 'first'), SHIFT_WEB_PORT: undefined }
  const origin = await startServer(isolatedState, first)
  const second = { ...first, SHIFT_WORKSPACE_HOME: join(isolatedState, 'second') }
  const other = await startServer(isolatedState, second)
  assert.notEqual(other, origin)
  const health = async url => (await fetch(`${url}/api/health`)).json()
  assert.notEqual((await health(origin)).catalog, (await health(other)).catalog)
})

test('CLI and browser share cases, revisions and a single project catalog', async () => {
  const base = join(tmpdir(), 'shift')
  await mkdir(base, { recursive: true })
  const dir = await mkdtemp(join(base, 'workspace-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const state = join(dir, 'state'),
    env = {
      ...outsideTerminalEnv(),
      HOME: join(dir, 'home'),
      USERPROFILE: join(dir, 'home'),
      SHIFT_WORKSPACE_HOME: state,
      SHIFT_WEB_PORT: '',
    }
  const p = join(dir, 'one'),
    other = join(dir, 'two')
  for (const root of [p, other]) {
    await mkdir(join(root, '.shift'), { recursive: true })
    await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4')
    await writeFile(join(root, '.shift/board.md'), '# Stage goals')
    await writeFile(join(root, '.shift/USER.md'), '# Owner rule')
  }
  async function run(cwd, ...args) {
    return JSON.parse((await exec(process.execPath, [cli, ...args, '--json'], { cwd, env })).stdout)
  }
  const first = await run(p, 'case', 'create', 'Первая задача', '--criteria', '[x] Собрать\n[ ] Проверить', '--description', 'Внутри тела')
  const subdir = join(p, 'subdir')
  await mkdir(subdir)
  assert.equal(await run(subdir, 'decisions'), '# Owner rule')
  assert.equal(first.id, 'CASE-1')
  assert.ok(Number.isFinite(Date.parse(first.createdAt)))
  assert.equal((await run(other, 'case', 'list')).length, 0)
  await Promise.all(['one', 'two'].map(body => run(p, 'case', 'comment', first.id, body)))
  const read = await run(p, 'case', 'show', first.id)
  assert.equal(read.comments.length, 2)
  const comment = (...args) => run(p, 'case', 'comment', first.id, 'Reply', ...args)
  await assert.rejects(comment('--revision', String(read.revision)), /Nothing posted.*omit --revision/)
  await assert.rejects(comment('--reply', '1'), /Nothing posted.*verify the quote/)
  await assert.rejects(comment('--reply', '0', '--revision', '3'), /positive integer for --reply/)
  await assert.rejects(comment('--reply', '1', '--revision', 'wrong'), /positive integer for --revision/)
  assert.deepEqual(await run(p, 'case', 'show', first.id), read)
  assert.equal(read.createdAt, first.createdAt)
  assert.ok(Date.parse(read.updatedAt) >= Date.parse(first.updatedAt))
  await assert.rejects(run(p, 'case', 'archive', first.id, '--revision', '1'), /conflict/)
  // Start a controllable server before the two independent CLI clients connect.
  const origin = await startServer(dir, env)
  const web = await run(p, 'web', '--no-open')
  assert.equal(web.origin, origin)
  const printed = (await exec(process.execPath, [cli, 'web', '--no-open'], { cwd: p, env })).stdout.trim()
  assert.equal(printed, web.url)
  assert.equal(printed, `${origin}/?project=${(await readFile(join(p, '.shift/workspace-id'), 'utf8')).trim()}`)
  await assert.rejects(readFile(join(state, 'web-token')), { code: 'ENOENT' })
  assert.equal((await run(other, 'web', '--no-open')).origin, origin)
  assert.equal((await run(dir, 'web', '--no-open')).url, `${origin}/`)
  const projects = await run(dir, 'projects')
  assert.equal(projects.length, 2)
  const api = `${origin}/api/project/${projects.find(item => item.root === p).id}`
  assert.equal((await fetch(`${api}/cases`)).status, 200)
  assert.equal((await fetch(`${api}/cases`, { headers: { origin: 'https://example.org' } })).status, 403)
  assert.equal(await (await fetch(`${api}/decisions`)).json(), '# Owner rule')
  const board = `${api}/cases?view=board`
  const otherBoard = `${origin}/api/project/${projects.find(item => item.root === other).id}/cases?view=board`
  const poll = (url, etag) => fetch(url, { headers: { 'If-None-Match': etag } })
  const empty = await fetch(otherBoard)
  assert.deepEqual(await empty.json(), [])
  assert.equal((await poll(otherBoard, empty.headers.get('etag'))).status, 304)
  await assert.rejects(readFile(join(other, '.shift/cases/data.mdb')), { code: 'ENOENT' })
  const loaded = await fetch(board)
  const tag = loaded.headers.get('etag')
  assert.ok(tag)
  const [card] = await loaded.json()
  assert.equal(card.revision, read.revision)
  assert.deepEqual([card.done, card.total, card.commentCount], [1, 2, 2])
  for (const field of ['criteria', 'description', 'comments', 'decision', 'summary', 'source']) assert.ok(!(field in card))
  const unchanged = await poll(board, tag)
  assert.equal(unchanged.status, 304)
  assert.equal(await unchanged.text(), '')
  assert.deepEqual(await (await poll(`${board}&archive=true`, tag)).json(), [])
  assert.equal((await poll(`${board}&q=missing`, tag)).status, 304)
  assert.deepEqual(await (await fetch(`${board}&q=missing`)).json(), [card])
  assert.deepEqual(await (await fetch(`${api}/cases?id=${read.id}`)).json(), read)
  const commented = await run(p, 'case', 'comment', read.id, 'Another writer')
  const changed = await poll(board, tag)
  assert.equal(changed.status, 200)
  assert.notEqual(changed.headers.get('etag'), tag)
  assert.equal((await changed.json())[0].commentCount, 3)
  assert.equal((await poll(board, changed.headers.get('etag'))).status, 304)
  const headers = { origin, 'content-type': 'application/json' }
  const blocked = await fetch(`${api}/cases`, {
    method: 'POST',
    headers: { ...headers, origin: 'https://example.org' },
    body: JSON.stringify({ action: 'create', input: { title: 'Foreign request' } }),
  })
  assert.equal(blocked.status, 403)
  assert.equal((await fetch(`${api}/cases`, { method: 'POST', body: '{}' })).status, 415)
  const update = await fetch(`${api}/cases`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      action: 'update',
      input: { id: read.id, revision: commented.revision, title: 'Новое название', status: 'Done', decision: 'Согласовано' },
    }),
  })
  assert.equal(update.status, 200)
  const revised = await update.json()
  await run(p, 'case', 'archive', read.id, '--revision', String(revised.revision))
  assert.deepEqual(await run(p, 'case', 'list'), [])
  assert.equal((await run(p, 'case', 'list', '--archive'))[0].id, read.id)
  assert.equal((await run(p, 'case', 'show', read.id)).decision, 'Согласовано')
  assert.deepEqual(await (await poll(board, changed.headers.get('etag'))).json(), [])
  assert.equal((await (await fetch(`${board}&archive=true`)).json())[0].id, read.id)
  const globalDir = join(env.HOME, '.shift')
  await mkdir(globalDir, { recursive: true })
  await writeFile(join(globalDir, 'workspace.toml'), 'schema_version=1\n[ui]\nlanguage="en"\n[cases]\ndefault_status="hold"')
  await writeFile(join(p, '.shift/workspace.toml'), 'schema_version=1\n[ui]\ntheme="dark"')
  const globalSettings = await run(dir, 'settings')
  const local = await run(subdir, 'settings')
  assert.deepEqual(globalSettings.ui, { language: 'en', theme: 'light' })
  assert.deepEqual(local.ui, { language: 'en', theme: 'dark' })
  assert.deepEqual(await (await fetch(`${origin}/api/settings`)).json(), globalSettings)
  assert.deepEqual(await (await fetch(`${api}/settings`)).json(), local)
  const create = async input => fetch(`${api}/cases`, { method: 'POST', headers, body: JSON.stringify({ action: 'create', input }) })
  assert.equal((await (await create({ title: 'Default' })).json()).status, 'Hold')
  assert.equal((await (await create({ title: 'Explicit', status: 'Done' })).json()).status, 'Done')
  await writeFile(join(p, '.shift/workspace.toml'), 'schema_version=2')
  assert.equal((await create({ title: 'Blocked' })).status, 400)
  assert.equal((await fetch(`${api}/settings`)).status, 400)
  assert.equal((await run(p, 'case', 'list')).length, 2)
  await mkdir(join(dir, '.shift'))
  await writeFile(join(dir, '.shift/settings.toml'), 'schema_version = 4')
  await writeFile(join(dir, '.shift/board.md'), '# Parent')
  await rename(join(other, '.shift'), join(other, '.saved'))
  assert.equal((await poll(otherBoard, empty.headers.get('etag'))).status, 409)
  assert.match(await (await fetch(origin)).text(), /<div id="projects"><\/div>/)
  const moved = join(dir, 'moved')
  await rename(p, moved)
  await run(moved, 'web', '--no-open')
  const reconnected = await run(dir, 'projects')
  assert.equal(reconnected.length, 2)
  assert.equal(reconnected.find(item => item.root === moved).id, projects.find(item => item.root === p).id)
  assert.equal((await run(moved, 'case', 'show', read.id)).title, 'Новое название')
})

test('versioned workspace settings merge by field without starting a project or rewriting either file', async () => {
  const base = join(tmpdir(), 'shift')
  await mkdir(base, { recursive: true })
  const home = await mkdtemp(join(base, 'settings-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const root = join(home, 'project'),
    env = { ...outsideTerminalEnv(), HOME: home, USERPROFILE: home }
  const run = async (cwd, ...args) => JSON.parse((await exec(process.execPath, [cli, ...args, '--json'], { cwd, env })).stdout)
  const globalPath = join(home, '.shift/workspace.toml'),
    localPath = join(root, '.shift/workspace.toml')
  const defaults = await run(home, 'settings')
  assert.deepEqual(defaults, {
    schema_version: 1,
    ui: { language: 'ru', theme: 'light' },
    cases: { language: 'ru', default_status: 'todo' },
    board: { statuses: ['hold', 'todo', 'in_progress', 'done'] },
  })
  await assert.rejects(readFile(globalPath), { code: 'ENOENT' })
  await mkdir(join(home, '.shift'))
  await mkdir(join(root, '.shift'), { recursive: true })
  const global = 'schema_version=1\n[ui]\nlanguage="en"\ntheme="dark"\n[cases]\nlanguage="fr"\ndefault_status="in_progress"\n'
  await writeFile(globalPath, global)
  await assert.rejects(run(home, 'case', 'list'), /started Shift project/)
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4')
  await writeFile(join(root, '.shift/board.md'), '# Goals')
  const local = 'schema_version=1\n[ui]\ntheme="light"\n[board]\nstatuses=["done","todo","hold","in_progress"]'
  await writeFile(localPath, local)
  assert.deepEqual(await run(root, 'settings'), {
    schema_version: 1,
    ui: { language: 'en', theme: 'light' },
    cases: { language: 'fr', default_status: 'in_progress' },
    board: { statuses: ['done', 'todo', 'hold', 'in_progress'] },
  })
  assert.equal((await run(root, 'case', 'create', 'Default')).status, 'In Progress')
  assert.equal((await run(root, 'case', 'create', 'Explicit', '--status', 'To Do')).status, 'To Do')
  assert.equal(await readFile(localPath, 'utf8'), local)
  for (const invalid of [
    '',
    'schema_version=0',
    'schema_version=22',
    'schema_version=1\ninvalid=true',
    'schema_version=1\nui=2026-01-01',
    'schema_version=1\ncases=05:00:00',
    'schema_version=1\n[ui]\nlanguage="unknown"',
    'schema_version=1\n[board]\nstatuses=["hold","hold","todo","done"]',
    'schema_version=1\n[board]\nstatuses=["todo"]',
    'schema_version=1\n[cases]\ndefault_status="missing"',
    'schema_version=1\n[broken',
  ]) {
    await writeFile(localPath, invalid)
    await assert.rejects(run(root, 'settings'), /workspace\.toml/)
    assert.equal(await readFile(localPath, 'utf8'), invalid)
  }
  await assert.rejects(run(root, 'case', 'create', 'Rejected'), /workspace\.toml/)
  assert.equal((await run(root, 'case', 'list')).length, 2)
  assert.equal(await readFile(globalPath, 'utf8'), global)
})

test('epic membership and comment edits are checked against the current transaction', async () => {
  const { cases } = await import('../storage/cases.mjs')
  const dir = await mkdtemp(join(tmpdir(), 'shift', 'cases-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, '.shift'))
  const write = (action, input) => cases(dir, action, input)
  const epic = await write('create', { title: 'Plan', kind: 'epic' })
  const child = await write('create', { title: 'Part', parent: epic.id })
  assert.equal(child.kind, 'case')
  await assert.rejects(write('create', { title: 'Nested', kind: 'epic', parent: epic.id }), /parent/)
  await assert.rejects(write('create', { title: 'Wrong', parent: child.id }), /parent/)
  await assert.rejects(write('update', { id: epic.id, revision: 1, kind: 'case' }), /still has/)
  await write('update', { id: epic.id, revision: 1, archived: true })
  await assert.rejects(write('create', { title: 'New', parent: epic.id }), /parent/)
  const link = await write('editor', { id: child.id })
  assert.equal(link.links[0].archived, true)
  await write('comment', { id: child.id, text: 'Original' })
  await write('comment', { id: child.id, text: 'Another' })
  await assert.rejects(write('deleteComment', { id: child.id, revision: 2, index: 0 }), /conflict/)
  await assert.rejects(write('editComment', { id: child.id, revision: 2, index: 0, text: 'Stale' }), /conflict/)
  const changed = await write('update', { id: child.id, revision: 3, parent: '' })
  assert.equal(changed.comments.length, 2)
  assert.equal((await write('update', { id: epic.id, revision: 2, kind: 'case' })).kind, 'case')
})

test('a session counts active cards and idea groups without creating stores or touching history', async () => {
  const { archiveCall } = await import('../../storage/archive.mjs')
  const { ideas } = await import('../storage/ideas.mjs')
  const { cases } = await import('../storage/cases.mjs')
  const root = await mkdtemp(join(tmpdir(), 'shift', 'task-counts-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, '.shift')
  await mkdir(dir)
  const counts = () => archiveCall(join(dir, 'history.db'), { action: 'task-counts' })
  assert.deepEqual(await counts(), { todo: 0, hold: 0, inProgress: 0, ideas: 0 })
  const cards = key => archiveCall(join(dir, 'history.db'), { action: 'case-read', key })
  assert.deepEqual(await cards('list'), [])
  assert.equal(await cards('CASE-1'), null)
  assert.deepEqual(await readdir(dir), [])
  const discarded = await ideas(root, 'create', { text: 'Removed' })
  await ideas(root, 'delete', discarded)
  await ideas(root, 'create', { text: 'Private', points: ['First', 'Second'] })
  assert.deepEqual(await counts(), { todo: 0, hold: 0, inProgress: 0, ideas: 1 })
  const epic = await cases(root, 'create', { title: 'Plan', kind: 'epic', status: 'Hold' })
  await cases(root, 'create', { title: 'Private', parent: epic.id, status: 'In Progress' })
  for (const status of ['To Do', 'Done', 'To Do']) await cases(root, 'create', { title: 'Task', status })
  const archived = await cases(root, 'create', { title: 'Hidden', status: 'Hold' })
  await cases(root, 'update', { id: archived.id, revision: 1, archived: true })
  const before = await cases(root, 'board')
  assert.deepEqual(await counts(), { todo: 2, hold: 1, inProgress: 1, ideas: 1 })
  assert.deepEqual(await cases(root, 'board'), before)
  assert.deepEqual((await readdir(dir)).sort(), ['cases', 'ideas'])
  await rename(join(dir, 'ideas'), join(root, 'outside'))
  await symlink(join(root, 'outside'), join(dir, 'ideas'), 'dir')
  await assert.rejects(counts(), /Invalid task store/)
  assert.equal((await cards(epic.id)).kind, 'epic')
  await rename(join(dir, 'cases'), join(root, 'outside-cases'))
  await symlink(join(root, 'outside-cases'), join(dir, 'cases'), 'dir')
  await assert.rejects(cards('list'), /Invalid case store/)
})

test('ideas are private to the project, detect stale writes and never advance the case sequence or ETag', async () => {
  const { ideas } = await import('../storage/ideas.mjs')
  const { cases } = await import('../storage/cases.mjs')
  const root = await mkdtemp(join(tmpdir(), 'shift', 'ideas-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, '.shift'))
  const board = await cases(root, 'board')
  const idea = await ideas(root, 'create', { text: 'Think', points: ['Point'] })
  await ideas(root, 'update', { ...idea, text: 'New' })
  await assert.rejects(ideas(root, 'update', idea), /conflict/)
  await assert.rejects(ideas(root, 'delete', idea), /conflict/)
  assert.deepEqual(await ideas(root, 'list'), [{ ...idea, revision: 2, text: 'New' }])
  const create = { action: 'create', input: { text: 'Next' } }
  await assert.rejects(ideas(root, 'save', [create, { action: 'delete', input: idea }]), /conflict/)
  const updated = { ...idea, revision: 2, text: 'New' }
  assert.deepEqual(await ideas(root, 'list'), [updated])
  assert.deepEqual(await ideas(root, 'save', [create, { action: 'update', input: { ...updated, points: ['First', 'Second'] } }]), [
    { id: 2, revision: 1, text: 'Next', points: [] },
    { ...updated, revision: 3, points: ['First', 'Second'] },
  ])
  assert.deepEqual(await cases(root, 'board'), board)
  assert.equal((await cases(root, 'create', { title: 'Task' })).id, 'CASE-1')
})

test('the CLI manages card sources, epic links, comment revisions and per-project prefixes', async () => {
  const { cases } = await import('../storage/cases.mjs')
  const root = await mkdtemp(join(tmpdir(), 'shift', 'features-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, '.shift'))
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4')
  await writeFile(join(root, '.shift/board.md'), '# Project')
  const run = async (...args) =>
    JSON.parse(
      (
        await exec(process.execPath, [cli, 'case', ...args, '--json'], {
          cwd: root,
          env: { ...outsideTerminalEnv(), HOME: root, USERPROFILE: root },
        })
      ).stdout,
    )
  const first = await run('create', 'First', '--source', 'line 1\nline 2', '--source', 'https://example.org/')
  assert.equal(first.source, 'line 1\nline 2')
  assert.equal(first.sources.length, 2)
  await assert.rejects(run('prefix', '3bad'), /Invalid case prefix/)
  await run('prefix', 'test')
  const epic = await run('create', 'Plan', '--kind', 'epic', '--link', first.id)
  assert.equal(epic.id, 'TEST-2')
  await assert.rejects(run('comment', epic.id, 'Wrong'), /Comments/)
  await assert.rejects(run('edit', epic.id, '--revision', '1', '--criteria', 'No'), /criteria/)
  await assert.rejects(run('edit', epic.id, '--revision', '1', '--criteria', ''), /criteria/)
  await assert.rejects(cases(root, 'prefix', { prefix: 'NEW', previous: 'CASE' }), /conflict/)
  assert.deepEqual(await cases(root, 'references', { ids: ['OTHER-1', first.id, epic.id] }), [first.id, epic.id])
  await run('edit', epic.id, '--revision', '1', '--unlink', first.id)
  const next = await run('create', 'Next')
  await assert.rejects(
    cases(root, 'update', {
      id: epic.id,
      revision: 2,
      relations: [
        { id: first.id, revision: 3, linked: true },
        { id: next.id, revision: 2, linked: true },
      ],
    }),
    /conflict/,
  )
  assert.equal((await run('show', first.id)).parent, '')
  await run('comment', first.id, 'Before')
  await run('edit-comment', first.id, '1', 'After', '--revision', '4')
  assert.equal((await run('show', first.id)).comments[0].text, 'After')
  await run('delete-comment', first.id, '1', '--revision', '5')
  assert.equal((await run('show', first.id)).comments.length, 0)
})

test('a CLI writer cannot replace a loose record while another process is publishing it', async () => {
  const { workspaceProject, editRecord } = await import('../project.mjs')
  await mkdir(join(tmpdir(), 'shift'), { recursive: true })
  const dir = await mkdtemp(join(tmpdir(), 'shift', 'owner-write-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, '.shift'))
  await writeFile(join(dir, '.shift/settings.toml'), 'schema_version = 4')
  await writeFile(join(dir, '.shift/USER.md'), 'none')
  const project = await workspaceProject(dir)
  const { revision } = await editRecord(project, 'decisions')
  const publish = project.store.write
  project.store.write = async (...args) => {
    await assert.rejects(
      exec(process.execPath, [cli, 'decisions', 'permanent', 'Second', '--group', 'Rules'], { cwd: dir }),
      /Revision conflict/,
    )
    return publish(...args)
  }
  await editRecord(project, 'decisions', undefined, { text: '- First\n  Permanent', revision })
  const { stdout } = await exec(process.execPath, [cli, 'decisions', 'permanent', 'Last', '--group', 'Rules'], { cwd: dir })
  const receipt = JSON.parse(stdout)
  assert.equal(receipt.group, 'Rules')
  assert.equal(receipt.page, 'permanent')
  const current = await editRecord(project, 'decisions')
  assert.equal(receipt.revision, current.revision)
  assert.match(current.text, /First[\s\S]*Last/)
  assert.doesNotMatch(current.text, /Second/)
})

test('loose record editing recovers after a process exits while holding the file lock', async () => {
  await mkdir(join(tmpdir(), 'shift'), { recursive: true })
  const dir = await mkdtemp(join(tmpdir(), 'shift', 'owner-retry-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, '.shift'))
  await writeFile(join(dir, '.shift/settings.toml'), 'schema_version = 4')
  await writeFile(join(dir, '.shift/USER.md'), 'none')
  const probe = `
   import {editRecord,workspaceProject} from '${new URL('../project.mjs', import.meta.url).href}'
   const project=await workspaceProject(process.cwd())
   const {revision}=await editRecord(project,'decisions')
   project.store.write=async ()=>process.exit(77)
   await editRecord(project,'decisions',undefined,{text:'- Broken\\n  Permanent',revision})
 `
  await assert.rejects(exec(process.execPath, ['--input-type=module', '-e', probe], { cwd: dir }), { code: 77 })
  const { stdout } = await exec(process.execPath, [cli, 'decisions', 'permanent', 'Recovered', '--group', 'Rules'], { cwd: dir })
  assert.equal(JSON.parse(stdout).group, 'Rules')
  const saved = await readFile(join(dir, '.shift/USER.md'), 'utf8')
  assert.match(saved, /Recovered/)
  assert.doesNotMatch(saved, /Broken/)
})

test('a bare command explains the next action without touching a project', async () => {
  const run = (...args) => exec(process.execPath, [cli, ...args], { cwd: tmpdir(), env: outsideTerminalEnv() })
  const map = (await run()).stdout
  for (const item of ['CASES AND EPICS', 'IDEAS', 'PROJECT KNOWLEDGE', 'SESSION RECORDS', 'sft idea edit', 'sft case list', '--json'])
    assert.ok(map.includes(item))
  for (const group of ['case', 'idea']) {
    assert.equal((await run(group)).stdout, (await run('help', group)).stdout)
    assert.match((await run(group)).stdout, /--help/)
    await assert.rejects(run(group, 'edit'), /Example: sft .* edit/)
  }
  assert.match((await run('idea', 'edit', '--help')).stdout, /--point MD/)
  assert.match((await run('case', 'list', '--help')).stdout, /any\|todo\|none/)
})

test('CLI searches the same idea groups and applies revision-checked changes as a page', async () => {
  const base = join(tmpdir(), 'shift')
  await mkdir(base, { recursive: true })
  const cwd = await mkdtemp(join(base, 'cli-ideas-'))
  onTestFinished(() => rm(cwd, { recursive: true, force: true }))
  await mkdir(join(cwd, '.shift'))
  await writeFile(join(cwd, '.shift/settings.toml'), 'schema_version = 4')
  await writeFile(join(cwd, '.shift/board.md'), '# Stage')
  const run = async (...args) =>
    JSON.parse(
      (await exec(process.execPath, [cli, ...args, '--json'], { cwd, env: { ...outsideTerminalEnv(), HOME: cwd, USERPROFILE: cwd } }))
        .stdout,
    )
  const first = await run('idea', 'create', 'One', '--point', 'ABC', '--point', 'Second')
  const next = await run('idea', 'create', 'Two')
  assert.deepEqual(await run('idea', 'list', '--search', 'abc'), [first])
  assert.deepEqual(await run('idea', 'list'), [first, next])
  const updated = await run('idea', 'edit', '1', '--revision', '1', '--point', 'Only')
  assert.deepEqual(updated, { ...first, revision: 2, points: ['Only'] })
  const edit = { action: 'update', input: { ...updated, text: 'Renamed' } }
  await assert.rejects(run('idea', 'delete', '2', '--revision', '1', '--project', ''), /nonempty path/)
  const drop = { action: 'delete', input: { id: 2, revision: 1 } }
  const invalid = { action: 'update', input: { id: 1, revision: 2, title: 'Unexpected', point: ['Invalid'] } }
  await writeFile(join(cwd, 'bad.json'), JSON.stringify([drop, invalid]))
  await assert.rejects(run('idea', 'save', '--from', 'bad.json'), /Invalid idea changes/)
  assert.deepEqual(await run('idea', 'list'), [updated, next])
  drop.input.revision = 3
  const save = async () => {
    await writeFile(join(cwd, 'edits.json'), JSON.stringify([edit, drop]))
    return run('idea', 'save', '--from', 'edits.json')
  }
  await assert.rejects(save(), /Revision conflict/)
  assert.deepEqual(await run('idea', 'show', '1'), updated)
  drop.input.revision = 1
  assert.deepEqual(await save(), [{ ...updated, revision: 3, text: 'Renamed' }, { id: 2 }])
  await assert.rejects(run('idea', 'delete', '1', '--revision', '2'), /Revision conflict/)
  assert.deepEqual((await run('idea', 'edit', '1', '--revision', '3', '--clear-points')).points, [])
  await run('idea', 'delete', '1', '--revision', '4')
  assert.deepEqual(await run('idea', 'list'), [])
  await run('case', 'create', 'Z', '--criteria', '- [ ] test')
  await run('case', 'create', 'A', '--status', 'Done', '--criteria', '- [x] finished')
  await run('case', 'create', 'B')
  const list = async (...args) => (await run('case', 'list', ...args)).map(item => item.title)
  assert.deepEqual(await list('--criteria', 'todo'), ['Z'])
  assert.deepEqual(await list('--criteria', 'any', '--order', 'title'), ['A', 'Z'])
  assert.deepEqual(await list('--open', '--criteria', 'none'), ['B'])
  assert.deepEqual(await list('--status', 'Done'), ['A'])
  await assert.rejects(list('--criteria', 'wrong'), /Choose --criteria/)
  const quoted = await run('case', 'comment', 'CASE-1', 'Line one\nLine two')
  const reply = await run('case', 'comment', 'CASE-1', 'OK', '--reply', '1', '--revision', String(quoted.revision))
  assert.equal(reply.comments[1].text, '> Line one\n> Line two\n\nOK')
  await assert.rejects(run('case', 'comment', 'CASE-1', 'Stale', '--reply', '1', '--revision', String(quoted.revision)), /conflict/)
  await assert.rejects(run('case', 'create', 'Epic', '--kind', 'epic', '--link', 'CASE-1:1'), /conflict/)
  const epic = await run('case', 'create', 'Epic', '--kind', 'epic', '--link', `CASE-1:${reply.revision}`)
  assert.equal((await run('case', 'show', 'CASE-1')).parent, epic.id)
  await assert.rejects(run('case', 'prefix', 'ABC', '--previous', 'OLD'), /conflict/)
})

test('CLI writes return small receipts and numbered edits check the revision before changing one item', async () => {
  const base = join(tmpdir(), 'shift')
  await mkdir(base, { recursive: true })
  const cwd = await mkdtemp(join(base, 'cli-items-'))
  onTestFinished(() => rm(cwd, { recursive: true, force: true }))
  await mkdir(join(cwd, '.shift'))
  await writeFile(join(cwd, '.shift/settings.toml'), 'schema_version = 4')
  await writeFile(join(cwd, '.shift/board.md'), '# Stage')
  const run = async (...args) =>
    JSON.parse(
      (await exec(process.execPath, [cli, ...args], { cwd, env: { ...outsideTerminalEnv(), HOME: cwd, USERPROFILE: cwd } })).stdout,
    )
  const body = 'Repeated text. '.repeat(400)
  const card = await run(
    'case',
    'create',
    'One',
    '--description',
    body,
    '--criteria',
    '* [X] Old\r\n\r\n- [ ] Two\r\n',
    '--decision',
    '- A\n  - Nested\n- B',
  )
  assert.deepEqual(card, { id: 'CASE-1', revision: 1 })
  const { id } = card
  assert.deepEqual(await run('case', 'edit', id, '--revision', '1', '--status', 'Done'), { id, revision: 2 })
  assert.deepEqual(await run('case', 'comment', id, body), { id, revision: 3 })
  const item = (...args) => run('case', 'item', id, ...args)
  const checks = (...args) => item('criteria', ...args)
  assert.deepEqual((await checks()).items, [
    { number: 1, text: 'Old', done: true },
    { number: 2, text: 'Two', done: false },
  ])
  await assert.rejects(checks('2', '--check'), /Missing revision/)
  await assert.rejects(checks('2', '--check', '--revision', '2'), /Revision conflict/)
  await assert.rejects(checks('1', '--delete', '--check', '--revision', '3'), /--delete/)
  await assert.rejects(checks('0', '--delete', '--revision', '3'), /Unknown item/)
  await assert.rejects(checks('new', 'Bad\nnew line', '--revision', '3'), /one line/)
  assert.deepEqual(await checks('2', '--check', '--revision', '3'), { id, revision: 4 })
  const full = await checks('1', 'Renamed', '--revision', '4', '--json')
  assert.equal(full.criteria, '* [x] Renamed\r\n\r\n- [x] Two\r\n')
  assert.equal(full.description, body)
  assert.equal(full.comments[0].text, body)
  await checks('1', '--uncheck', '--revision', '5')
  assert.equal((await checks()).items[0].done, false)
  await assert.rejects(item('decision', '2', '--check', '--revision', '6'), /criteria only/)
  assert.deepEqual(await item('decision', '2', 'C', '--revision', '6'), { id, revision: 7 })
  assert.deepEqual((await item('decision')).items, [
    { number: 1, text: 'A\n- Nested' },
    { number: 2, text: 'C' },
  ])
  await item('decision', 'new', 'D', '--revision', '7')
  await item('decision', '2', '--delete', '--revision', '8')
  assert.equal((await run('case', 'show', id)).decision, '- A\n  - Nested\n- D')
  assert.deepEqual(await run('idea', 'create', 'Plan', '--point', 'One'), { id: 1, revision: 1 })
  const point = (...args) => run('idea', 'item', '1', ...args)
  await point('new', 'Two', '--revision', '1')
  await assert.rejects(point('1', '--delete', '--revision', '1'), /Revision conflict/)
  await point('1', '--delete', '--revision', '2')
  assert.deepEqual((await point()).items, [{ number: 1, text: 'Two' }])
  await run('idea', 'create', 'Unrelated')
  await writeFile(join(cwd, 'edits.json'), JSON.stringify([{ action: 'create', input: { text: 'New' } }]))
  assert.deepEqual(await run('idea', 'save', '--from', 'edits.json'), [{ id: 3, revision: 1 }])
  assert.deepEqual(await run('idea', 'save', '--from', 'edits.json', '--json'), [{ id: 4, revision: 1, text: 'New', points: [] }])
})

test('the browser and tool use the same document revision across sessions', async () => {
  const { workspaceProject, editRecord } = await import('../project.mjs')
  const { archiveCall } = await import('../../storage/archive.mjs')
  const dir = await mkdtemp(join(tmpdir(), 'shift', 'doc-revision-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, '.shift'))
  await mkdir(join(dir, 'docs'))
  await writeFile(join(dir, '.shift/settings.toml'), 'schema_version = 4')
  await writeFile(join(dir, '.shift/USER.md'), 'none')
  await writeFile(join(dir, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["docs"]\n')
  const file = 'docs/guide.md'
  await writeFile(join(dir, file), 'Before')
  const project = await workspaceProject(dir)
  const initial = await editRecord(project, 'docs', file)
  const fromTool = await archiveCall(join(dir, '.shift/history.db'), {
    action: 'document-write',
    file,
    revision: initial.revision,
    text: 'Tool edit',
  })
  assert.ok(fromTool)
  await assert.rejects(editRecord(project, 'docs', file, { revision: initial.revision, text: 'Outdated' }), /Revision conflict/)
  const next = await editRecord(project, 'docs', file, { revision: fromTool.revision, text: 'Browser edit' })
  assert.equal((await archiveCall(join(dir, '.shift/history.db'), { action: 'document-read', file })).revision, next.revision)
  assert.equal(await readFile(join(dir, file), 'utf8'), 'Browser edit')
  await mkdir(join(dir, '.shift/docs'))
  const local = '.shift/docs/notes.md'
  await writeFile(join(dir, local), 'Local')
  await assert.rejects(editRecord(project, 'docs', local))
  assert.equal(await readFile(join(dir, local), 'utf8'), 'Local')
  await assert.rejects(editRecord(project, 'docs', '.shift/board.md'))
})

test('case text files support retries, stdin and exact Markdown without silent field conflicts', async () => {
  const base = join(tmpdir(), 'shift')
  await mkdir(base, { recursive: true })
  const cwd = await mkdtemp(join(base, 'case-file-'))
  onTestFinished(() => rm(cwd, { recursive: true, force: true }))
  await mkdir(join(cwd, '.shift'))
  await writeFile(join(cwd, '.shift/settings.toml'), 'schema_version = 4')
  await writeFile(join(cwd, '.shift/board.md'), '# Stage goals')
  const env = { ...outsideTerminalEnv(), HOME: cwd, USERPROFILE: cwd, SHIFT_WORKSPACE_HOME: join(cwd, 'state') }
  const run = async (...args) => JSON.parse((await exec(process.execPath, [cli, 'case', ...args, '--json'], { cwd, env })).stdout)
  const text = '## Итог\r\n\r\n- Проверили **текст**.\r\n'
  await writeFile(join(cwd, 'text.md'), text)
  await assert.rejects(run('create', 'Example', '--from', 'text.md', '--status', 'hold'), /Choose a status/)
  await assert.rejects(run('create', 'Example', '--from', 'missing.md'), /missing.md/)
  await assert.rejects(run('create', 'Example', '--from', 'text.md', '--description', 'oops'), /inline/)
  await writeFile(join(cwd, 'bad.md'), Buffer.from([0xc3, 0x28]))
  await assert.rejects(run('create', 'Example', '--from', 'bad.md'), /valid UTF-8/)
  for (const flag of ['--from', '--summary-from']) {
    await assert.rejects(run('create', 'Example', flag, 'text.md', `${flag}=text.md`), /only once/)
  }
  const item = await run('create', 'Example', '--from', 'text.md', '--status', 'Hold')
  assert.equal(item.description, text)
  assert.equal((await run('list')).length, 1)
  await assert.rejects(run('edit', item.id, '--from', '-', '--summary-from', '-', '--revision', '1'), /stdin/)
  await writeFile(join(cwd, 'text.md'), `${text}More`)
  const saved = await run('edit', item.id, '--revision', '1', '--from', 'text.md')
  assert.equal(saved.description, `${text}More`)
  const child = spawn(process.execPath, [cli, 'case', 'edit', item.id, '--revision', '2', '--summary-from', '-'], { cwd, env })
  child.stdin.end(text)
  assert.equal((await once(child, 'exit'))[0], 0)
  assert.equal((await run('show', item.id)).summary, text)
  await run('comment', item.id, '--from', 'text.md')
  const updated = await run('edit-comment', item.id, '1', '--revision', '4', '--from', 'text.md')
  assert.equal(updated.comments[0].text, `${text}More`)
})

test('usage separates roots, counts CLI and tool batches and never stores input or report reads', async () => {
  const base = join(tmpdir(), 'shift')
  await mkdir(base, { recursive: true })
  const dir = await mkdtemp(join(base, 'usage-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const state = join(dir, 'state')
  const env = { ...outsideTerminalEnv(), SHIFT_WORKSPACE_HOME: state }
  const run = async (cwd, ...args) => JSON.parse((await exec(process.execPath, [cli, ...args, '--json'], { cwd, env })).stdout)
  const first = join(dir, 'one')
  const second = join(dir, 'two')
  for (const cwd of [first, second]) {
    await mkdir(join(cwd, '.shift'), { recursive: true })
    await writeFile(join(cwd, '.shift/settings.toml'), 'schema_version = 4')
    await writeFile(join(cwd, '.shift/BOARD.md'), 'none')
    await run(cwd, 'settings')
  }
  const archive = fileURLToPath(new URL('../../storage/cli.mjs', import.meta.url))
  for (let i = 0; i < 2; i++)
    execFileSync(process.execPath, [archive, join(first, '.shift/history.db')], {
      env,
      input: JSON.stringify({ action: 'usage-count', label: 'shift_read', items: 3 }),
    })
  await run(first, 'case', 'create', 'private case title')
  const changes = ['one', 'two'].map(text => ({ action: 'create', input: { text } }))
  await writeFile(join(first, 'ideas.json'), JSON.stringify(changes))
  await run(first, 'idea', 'save', '--from', 'ideas.json')
  await assert.rejects(run(first, 'backup', 'restore', 'missing.git', first))
  await assert.rejects(run(first, 'backup', 'restore', 'missing.git', join(dir, 'new')))
  assert.equal((await run(first, 'usage')).find(row => row.name === 'sft backup restore').calls, 2)
  await exec(process.execPath, [cli, 'case'], { cwd: first, env })
  assert.equal((await run(first, 'usage')).find(row => row.name === 'sft help').calls, 1)
  const rows = await run(first, 'usage', '--project', '.')
  assert.deepEqual(rows, [
    { name: 'shift_read', calls: 2, items: 6 },
    { name: 'sft backup restore', calls: 1, items: 1 },
    { name: 'sft case create', calls: 1, items: 1 },
    { name: 'sft idea save', calls: 1, items: 2 },
    { name: 'sft settings', calls: 1, items: 1 },
  ])
  assert.deepEqual(await run(first, 'usage', '--project', '.'), rows)
  assert.equal((await run(first, 'usage')).find(row => row.name === 'sft settings').calls, 2)
  const bytes = await readFile(join(state, 'usage.db'))
  assert.ok(!bytes.includes('private case title') && !bytes.includes(first))
  await rename(join(state, 'usage.db'), join(state, 'original'))
  await symlink(join(state, 'original'), join(state, 'usage.db'))
  await run(first, 'settings')
  assert.deepEqual(await readFile(join(state, 'original')), bytes)
})

test('a helper CLI can inspect cases and epics but cannot change cards or comments', async () => {
  const { cases } = await import('../storage/cases.mjs')
  const root = await mkdtemp(join(tmpdir(), 'shift', 'case-reader-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, '.shift'))
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4')
  await writeFile(join(root, '.shift/board.md'), '# Project')
  const epic = await cases(root, 'create', { title: 'Plan', kind: 'epic' })
  const card = await cases(root, 'create', { title: 'Work', parent: epic.id, criteria: '- [ ] Check' })
  const before = await cases(root, 'comment', { id: card.id, text: 'Existing comment' })
  const rev = ['--revision', String(before.revision)]
  const call = (env, ...args) =>
    exec(process.execPath, [cli, 'case', ...args, '--json'], {
      cwd: root,
      env: { ...outsideTerminalEnv(), ...env },
    })
  const sub = { SHIFT_PROFILE: 'sub' }
  const worker = { HC_PARENT: 'parent' }
  assert.equal(JSON.parse((await call(worker, 'list')).stdout).length, 2)
  assert.deepEqual(JSON.parse((await call(sub, 'show', epic.id)).stdout).children, [card.id])
  assert.equal(JSON.parse((await call(worker, 'item', card.id, 'criteria')).stdout).items.length, 1)
  for (const [i, args] of [
    ['create', 'Another'],
    ['comment', card.id, 'Reply'],
    ['comment', card.id, 'Reply', '--reply', '1', ...rev],
    ['edit-comment', card.id, '1', 'Updated', ...rev],
    ['delete-comment', card.id, '1', ...rev],
    ['edit', card.id, '--status', 'Done', ...rev],
    ['edit', epic.id, '--unlink', card.id, '--revision', String(epic.revision)],
    ['item', card.id, 'criteria', '1', '--check', ...rev],
    ['archive', card.id, ...rev],
    ['restore', card.id, ...rev],
    ['prefix', 'NEW'],
  ].entries())
    await assert.rejects(call(i % 2 ? worker : sub, ...args), /read-only for helpers/)
  assert.deepEqual(await cases(root, 'show', { id: card.id }), before)
  assert.equal((await cases(root, 'list')).length, 2)
  await call({}, 'edit', card.id, '--status', 'Done', ...rev)
  assert.equal((await cases(root, 'show', { id: card.id })).status, 'Done')
})
