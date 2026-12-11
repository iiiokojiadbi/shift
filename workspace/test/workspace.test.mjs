import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { workspaceEndpoint } from '../server/lifecycle.mjs'

const exec = promisify(execFile),
  cli = fileURLToPath(new URL('../cli.mjs', import.meta.url))
test('command help exposes accepted options outside a project', async () => {
  const run = (...args) => exec(process.execPath, [cli, ...args], { cwd: tmpdir() })
  const { stdout } = await run('case', 'edit', '--help')
  assert.match(stdout, /--criteria/)
  assert.match(stdout, /Example: sft case edit CASE-1/)
  assert.equal((await run('help', 'case', 'edit')).stdout, stdout)
  await assert.rejects(run('case', 'comment', 'CASE-1', 'comment', '--title', 'ignored'), /Option --title is unavailable/)
})

test('CLI and browser share cases, revisions and a single project catalog', async t => {
  const base = join(tmpdir(), 'shift')
  await mkdir(base, { recursive: true })
  const dir = await mkdtemp(join(base, 'workspace-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const state = join(dir, 'state'),
    env = { ...process.env, SHIFT_WORKSPACE_HOME: state, SHIFT_WEB_PORT: '' }
  const p = join(dir, 'one'),
    other = join(dir, 'two')
  for (const root of [p, other]) {
    await mkdir(join(root, '.shift'), { recursive: true })
    await writeFile(join(root, '.shift/board.md'), '# Stage goals')
    await writeFile(join(root, '.shift/OWNER.md'), '# Owner rule')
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
  assert.equal(read.createdAt, first.createdAt)
  assert.ok(Date.parse(read.updatedAt) >= Date.parse(first.updatedAt))
  await assert.rejects(run(p, 'case', 'archive', first.id, '--revision', '1'), /conflict/)
  // Start a controllable server before the two independent CLI clients connect.
  const server = spawn(process.execPath, [cli, 'serve'], { cwd: dir, env, stdio: 'ignore' })
  const ended = once(server, 'exit')
  t.after(async () => {
    server.kill()
    await ended
  })
  const { origin } = workspaceEndpoint(state, '')
  for (let i = 0; i < 100; i++) {
    const response = await fetch(`${origin}/api/health`).catch(() => null)
    if (response?.ok) break
    await delay(30)
  }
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
  const search = await poll(`${board}&q=${encodeURIComponent('ВНУТРИ ТЕЛА')}`, tag)
  assert.deepEqual(await search.json(), [card])
  assert.deepEqual(await (await fetch(`${board}&q=missing`)).json(), [])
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
  await mkdir(join(dir, '.shift'))
  await writeFile(join(dir, '.shift/board.md'), '# Parent')
  await rename(join(other, '.shift'), join(other, '.saved'))
  assert.equal((await poll(otherBoard, empty.headers.get('etag'))).status, 409)
  assert.match(await (await fetch(origin)).text(), /Проекты/)
  const moved = join(dir, 'moved')
  await rename(p, moved)
  await run(moved, 'web', '--no-open')
  const reconnected = await run(dir, 'projects')
  assert.equal(reconnected.length, 2)
  assert.equal(reconnected.find(item => item.root === moved).id, projects.find(item => item.root === p).id)
  assert.equal((await run(moved, 'case', 'show', read.id)).title, 'Новое название')
})
