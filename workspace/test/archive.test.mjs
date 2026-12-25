import { onTestFinished, test } from 'bun:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { archiveCall } from '../../storage/archive.mjs'
import { projectView, workspaceProject } from '../project.mjs'
import { webArchive } from '../server/archive.mjs'
import { projectIdentity } from '../storage/catalog.mjs'

const write = (text, revision = '') => ({ action: 'working-write', changes: { 'board.md': { text, revision } } })
const list = { action: 'working-list' }

async function fixture(options = {}, firstReply) {
  const base = join(tmpdir(), 'shift')
  await mkdir(base, { recursive: true })
  const dir = await mkdtemp(join(base, 'web-archive-'))
  const children = []
  const archive = webArchive({
    ...options,
    spawn(cmd, settings) {
      const child = Bun.spawn(cmd, !children.length && firstReply ? { ...settings, ipc: firstReply } : settings)
      children.push(child)
      return child
    },
  })
  onTestFinished(async () => {
    await archive.close()
    await rm(dir, { recursive: true, force: true })
  })
  async function project(name) {
    const root = join(dir, name)
    await mkdir(join(root, '.shift'), { recursive: true })
    await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4')
    const id = projectIdentity(root, true)
    const path = join(root, '.shift/history.db')
    const actions = []
    const open = () =>
      workspaceProject(root, {
        exact: true,
        archive: (location, request) => {
          actions.push(JSON.parse(request).action)
          return archive.call(id, location, request)
        },
      })
    const call = async (request, signal) => JSON.parse(await archive.call(id, root, JSON.stringify(request), signal))
    return { root, id, path, actions, open, call }
  }
  return { archive, children, project }
}

test('one web archive serves both projects, including contexts, and reopens replaced stores', async () => {
  const { archive, children, project } = await fixture()
  const a = await project('a'),
    b = await project('b')
  assert.equal(children.length, 0)
  const [first, second] = await Promise.all([a.call(write('First')), b.call(write('Second'))])
  const reports = await Promise.all(
    [a, b].flatMap(p =>
      ['main', 'worker'].map(async role => {
        const result = await projectView(await p.open(), 'sizes', role)
        assert.equal(result.role, role)
        assert.equal(result.method, 'o200k_base')
        return result
      }),
    ),
  )
  assert.notDeepEqual(reports[0], reports[2])
  assert.deepEqual(await a.call(list), first)
  assert.deepEqual(await b.call(list), second)
  await archiveCall(a.path, {
    action: 'context-put',
    session: 'a',
    host: 'pi',
    role: 'main',
    source: 'startup',
    doctrine: 'Start',
    files: null,
  })
  const [entry] = await projectView(await a.open(), 'contexts')
  assert.equal((await projectView(await a.open(), 'contexts', entry.id)).doctrine, 'Start')
  assert.deepEqual(await projectView(await b.open(), 'contexts'), [])
  assert.deepEqual(
    a.actions.filter(action => action.startsWith('context-')),
    ['context-list', 'context-read'],
  )
  const edited = await archiveCall(b.path, write('Changed elsewhere', second['board.md'].revision))
  await assert.rejects(b.call(write('Stale', second['board.md'].revision)), /BOARD.md changed/)
  assert.deepEqual(await b.call(list), edited)
  await rename(b.path, b.path + '.old')
  assert.deepEqual(await b.call(list), {})
  await writeFile(join(b.root, '.shift/workspace-id'), a.id)
  await assert.rejects(b.call(write('Wrong project')), /unavailable/)
  assert.deepEqual(await a.call(list), first)
  assert.equal(children.length, 1)
  await archive.close()
  await assert.rejects(a.call(list), /closed/)
  assert.ok(children[0].signalCode || children[0].exitCode !== null)
})

test('a lost response never replays a committed write and only unsent requests move to the next child', async () => {
  const { project, children } = await fixture({}, (_, child) => child.kill('SIGKILL'))
  const a = await project('a')
  const failed = assert.rejects(a.call(write('Saved')), /process exited/)
  const after = a.call(list)
  await failed
  assert.equal((await after)['board.md'].text, 'Saved')
  assert.equal(children.length, 2)
})

test('memory pressure retires the worker between successful requests', async () => {
  const { project, children } = await fixture({ maxRss: 1 })
  const a = await project('a')
  const [saved, read] = await Promise.all([a.call(write('Keep')), a.call(list)])
  assert.deepEqual(read, saved)
  assert.equal(children.length, 2)
  assert.ok(children[0].signalCode || children[0].exitCode !== null)
})

test('aborted reads and rejected requests release queue capacity', async () => {
  const { archive, project } = await fixture()
  const a = await project('a')
  const first = a.call(list)
  const controller = new AbortController()
  const cancelled = assert.rejects(a.call(list, controller.signal), { name: 'AbortError' })
  const waiting = Array.from({ length: 63 }, () => a.call(list))
  const full = assert.rejects(a.call(list), /queue is full/)
  controller.abort()
  const last = a.call(list)
  await Promise.all([cancelled, full, first, ...waiting, last])
  await assert.rejects(a.call(list, controller.signal), { name: 'AbortError' })
  const stopped = [a.call(list), a.call(list), a.call(list)].map(request => assert.rejects(request, /closed/))
  await archive.close()
  await Promise.all(stopped)
})

test('the byte budget includes the active call and is released after settlement', async () => {
  const { project } = await fixture({ maxBytes: 4096 })
  const a = await project('a')
  const large = { ...list, text: 'x'.repeat(2400) }
  const request = a.call(large)
  await assert.rejects(a.call(large), /queue is full/)
  await request
  assert.deepEqual(await a.call(large), {})
})

test('a stalled reply cannot block the web archive indefinitely', async () => {
  const { archive, project, children } = await fixture({ timeout: 100 }, () => {})
  const a = await project('a')
  await assert.rejects(a.call(list), /timed out/)
  await archive.close()
  assert.ok(children[0].signalCode || children[0].exitCode !== null)
})

test('a slow spawn cannot send an expired write before the timeout callback runs', async () => {
  const sent = []
  const archive = webArchive({
    timeout: 50,
    spawn(_, settings) {
      const child = {
        send({ id, request }) {
          sent.push(JSON.parse(request).action)
          queueMicrotask(() => settings.ipc({ id, result: '{}' }, child))
        },
        kill() {},
      }
      Bun.sleepSync(60)
      return child
    },
  })
  onTestFinished(() => archive.close())
  await assert.rejects(archive.call('a', 'root', JSON.stringify(write('Expired'))), /timed out/)
  assert.deepEqual(sent, [])
  assert.equal(await archive.call('a', 'root', JSON.stringify(list)), '{}')
  assert.deepEqual(sent, ['working-list'])
})
