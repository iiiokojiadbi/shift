import { afterAll, expect, test } from 'bun:test'
import { execFileSync, spawn } from 'node:child_process'
import { cp, mkdir, readdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { LETTER } from '../../../core/test/data'
import { cleanup, isolateGit, outsideTerminalEnv, scratch } from './scratch'

// Exercise the portable product so source files cannot mask a missing module.
const entry = join(import.meta.dirname, '../../../dist/runtime/host.ts')
function start(home: string) {
  const child = spawn(process.execPath, ['--no-env-file', '--no-install', entry], {
    cwd: home,
    env: {
      ...outsideTerminalEnv(),
      HOME: home,
      USERPROFILE: home,
      SHIFT_WORKSPACE_HOME: join(home, 'state'),
      XDG_STATE_HOME: join(home, 'xdg'),
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const replies = new Map<string, (x: any) => void>()
  createInterface({ input: child.stdout }).on('line', line => {
    const data = JSON.parse(line)
    const id = data.id ?? ''
    replies.get(id)?.(data)
    replies.delete(id)
  })
  const closed = new Promise<void>(done =>
    child.once('exit', () => {
      for (const resolve of replies.values()) resolve({ error: 'disconnected' })
      done()
    }),
  )
  let n = 0
  const send = (m: Record<string, unknown> | null, id = String(++n)) =>
    new Promise<any>(resolve => {
      replies.set(m ? id : '', resolve)
      child.stdin.write((m ? JSON.stringify({ version: 1, id, ...m }) : 'invalid') + '\n')
    })
  const request = async (m: Record<string, unknown>) => {
    const reply = await send(m)
    if (reply.error) throw Error(reply.error)
    return reply.result
  }
  return {
    send,
    request,
    stop: async (kill = false) => {
      if (kill) child.kill()
      else child.stdin.end()
      await closed
    },
  }
}
afterAll(cleanup)

test('standalone archive readers do not need the workspace or its checklist parser', async () => {
  const home = await scratch('archive-only')
  const path = join(home, 'archive')
  await cp(join(import.meta.dirname, '../../../dist/runtime/archive'), path, { recursive: true })
  const read = (request: object) =>
    JSON.parse(
      execFileSync(process.execPath, ['--no-env-file', '--no-install', join(path, 'cli.mjs'), join(home, '.shift/history.db')], {
        cwd: home,
        input: JSON.stringify(request),
        encoding: 'utf8',
      }),
    )
  expect(read({ action: 'count-tokens', texts: ['hello'] })).toEqual([1])
  expect(read({ action: 'case-read', key: 'list' })).toEqual([])
  expect(await readdir(home)).not.toContain('.shift')
})

test('negotiation, invalid input, queued cancellation and disconnect', async () => {
  const home = await realpath(await scratch('host-cancel'))
  const pipe = start(home)
  const scope = { root: home, session: 'alpha', branch: '1', role: 'main' }
  try {
    expect((await pipe.send(null)).error).toContain('Invalid JSON')
    expect((await pipe.send({ op: 'hello', version: 3 })).error).toContain('version')
    expect((await pipe.send({ op: 'context', scope })).error).toContain('hello')
    expect((await pipe.request({ op: 'hello' })).version).toBe(1)
    expect((await pipe.send({ op: 'context', scope: { ...scope, role: 'other' } })).error).toContain('scope')
    const [first, second, cancelled] = await Promise.all([
      pipe.send({ op: 'context', scope }),
      pipe.send({ op: 'tool', scope, name: 'shift_start', args: {} }, 'do-not-start'),
      pipe.send({ op: 'cancel', target: 'do-not-start' }),
    ])
    expect(cancelled.result.stopped).toBe(true)
    expect(first.result.started).toBe(false)
    expect(second.error).toContain('cancelled')
    expect(await readdir(home)).not.toContain('.shift')
  } finally {
    await pipe.stop(true)
  }
})

test('independent projects, shared references, counters and receipt across process loss', async () => {
  const home = await realpath(await scratch('host-scope'))
  const chat = join(home, 'global')
  const root = join(home, 'project')
  const other = join(home, 'other')
  for (const dir of [chat, root, other, join(home, '.shift')]) await mkdir(dir)
  await writeFile(join(home, '.shift/global.toml'), 'folder = "~/global"\n')
  const a = { root, session: 'alpha', role: 'main', branch: '1', explicit: true }
  const b = { ...a, root: other }
  const g = { ...a, global: true }
  const worker = { ...a, role: 'worker' }
  let pipe = start(home)
  const tool = (scope: object, name: string, args: object = {}) => pipe.request({ op: 'tool', scope, name, args })
  const read = async (scope: object, name: string) => (await tool(scope, 'shift_read', { name })).text
  const save = async (scope: object, replacement: string) => {
    const annotate = { annotation: 'new', replacement }
    const { revision } = JSON.parse((await tool(scope, 'shift_record', { ...annotate, action: 'prepare' })).text)
    const commit = () => tool(scope, 'shift_record', { ...annotate, action: 'annotate', revision })
    expect(JSON.parse((await commit()).text).id).toBe('#1')
    expect(JSON.parse((await commit()).text).id).toBe('#1')
  }
  try {
    await pipe.request({ op: 'hello' })
    expect((await pipe.request({ op: 'context', scope: worker })).tools).toEqual([])
    for (const s of [g, a, b]) await tool(s, 'shift_start', { sources: [] })
    await save(g, 'Shared trail')
    await save(a, 'Root trail')
    await save(b, 'Other trail')
    const { text } = await pipe.request({ op: 'context', scope: a })
    expect(text).toContain('C#1')
    await read(a, 'map')
    expect(await read(a, 'map')).toContain('up to date')
    expect(await Promise.all([read(a, '#1'), read(b, '#1'), read(a, 'C#1'), read(worker, 'C#1')])).toEqual([
      expect.stringContaining('Root trail'),
      expect.stringContaining('Other trail'),
      expect.stringContaining('Shared trail'),
      expect.stringContaining('Shared trail'),
    ])
    const reference = { op: 'reference', annotation: 'C#1' }
    const ref = await pipe.request({ ...reference, scope: g })
    expect((await pipe.request({ ...reference, scope: a, expected: ref.digest })).text).toContain('Shared trail')
    const summary = { op: 'project', scope: g, scopeKey: (await pipe.request({ op: 'catalog', scope: g })).identity, target: root }
    expect((await pipe.send({ ...reference, scope: b, expected: 'stale' })).error).toContain('changed')
    expect((await pipe.send({ op: 'tool', name: 'shift_record', scope: worker, args: {} })).error).toContain('unavailable')
    expect((await pipe.request({ op: 'usage', scope: a })).shift_read).toBe(4)
    await tool(a, 'shift_record', { action: 'replace', name: 'letter', revision: 'new', lines: 'all', replacement: LETTER })
    const { pending } = await tool(a, 'shift', { after: 'wait', review: 'updated' })
    expect(pending.after).toBe('wait')
    await pipe.stop(true)
    pipe = start(home)
    await pipe.request({ op: 'hello' })
    const event = { op: 'boundary', scope: a, pending: pending.id, identity: pending.identity, boundary: 'two' }
    const report = await pipe.request(summary)
    expect(report.shifts).toMatchObject([{ id: 's-1', state: 'pending', description: 'fixing tests' }])
    expect(JSON.stringify(report)).not.toContain('HOLD-THIS')
    expect(report.cases.items).toEqual([])
    expect((await pipe.send({ op: 'tool', scope: a, name: 'shift', args: { after: 'continue', review: 'updated' } })).error).toContain(
      'pending',
    )
    expect((await pipe.send({ ...event, failed: 'true' })).error).toContain('boolean')
    expect((await pipe.send({ ...event, scope: { ...a, branch: 'fork' } })).error).toContain('identity')
    const downgraded = { ...a, explicit: false }
    expect((await pipe.request({ ...event, scope: downgraded })).state).toBe('complete')
    expect((await pipe.request({ op: 'waiting', scope: downgraded })).explicit).toBe(false)
    expect(
      (await pipe.send({ op: 'tool', scope: downgraded, name: 'shift', args: { after: 'continue', review: 'updated' } })).error,
    ).toContain('unavailable')
    expect((await pipe.request(event)).state).toBe('complete')
    const offered = await pipe.request({ op: 'context', scope: a })
    expect(offered.waiting).toBe(pending.id)
    expect(await pipe.request({ op: 'waiting', scope: a })).toEqual({ waiting: pending.id, identity: pending.identity, explicit: true })
    expect((await pipe.request(event)).repeated).toBe(true)
    expect((await pipe.request({ op: 'context', scope: a })).text).toBeUndefined()
    expect((await pipe.send({ op: 'tool', scope: a, name: 'shift', args: { after: 'continue', review: 'updated' } })).error).toContain(
      'awaiting delivery',
    )
    expect(offered.recovery).toContain(LETTER.split('\n')[1])
    await pipe.request({ op: 'ack', scope: a, waiting: pending.id })
    expect((await pipe.request({ op: 'context', scope: a })).waiting).toBe('')
    await tool(b, 'shift_record', { action: 'replace', name: 'letter', revision: 'new', lines: 'all', replacement: LETTER })
    const native = { op: 'boundary', scope: b, boundary: 'installed' }
    const made = await pipe.request(native)
    expect(made.snapshot.id).toBeTruthy()
    await pipe.stop(true)
    pipe = start(home)
    await pipe.request({ op: 'hello' })
    await pipe.request({ op: 'context', scope: b })
    expect(await pipe.request(native)).toEqual(made)
    for (let i = 0; i < 16; i++) await pipe.request({ ...native, boundary: 'next-' + i })
    await pipe.request({ op: 'context', scope: b })
    expect(await pipe.request(native)).toEqual(made)
    expect((await pipe.request({ op: 'context', scope: b })).text).toBeUndefined()
    expect(
      (await pipe.request({ op: 'native', scope: b, snapshot: made.snapshot.id, revision: made.snapshot.revision })).recovery,
    ).toContain('HOLD-THIS')
    expect(await readFile(join(home, 'state/usage.db')).catch(() => null)).toBeNull()
  } finally {
    await pipe.stop()
  }
}, 15000)

test('subscriber receipts distinguish annotation saves, evidence changes and removals', async () => {
  const home = await realpath(await scratch('host-events'))
  const pipe = start(home)
  const scope = { root: home, session: 'own', role: 'main', branch: '1' }
  const record = (args: object) => pipe.request({ op: 'tool', scope, name: 'shift_record', args })
  try {
    await pipe.request({ op: 'hello' })
    await pipe.request({ op: 'tool', scope, name: 'shift_start', args: { sources: [] } })
    const note = { annotation: 'new', replacement: 'Expected limit.' }
    const preview = await record({ ...note, action: 'prepare' })
    expect(preview.changes).toBeUndefined()
    const save = { ...note, action: 'annotate', revision: JSON.parse(preview.text).revision }
    const first = await record(save)
    const again = await record(save)
    expect(first.changes[0].kind).toBe('annotation')
    expect(again.changes).toEqual(first.changes)
    const { id, revision } = JSON.parse(first.text)
    const removed = await record({ action: 'delete', annotation: id, revision })
    expect(removed.changes[0].id).not.toBe(first.changes[0].id)
    await writeFile(join(home, 'limit.ts'), 'export const limit=3')
    const another = { annotation: 'new', replacement: 'Read this limit.' }
    const ready = await record({ ...another, action: 'prepare' })
    const saved = JSON.parse((await record({ ...another, action: 'annotate', revision: JSON.parse(ready.text).revision })).text)
    const bind = { action: 'bind', name: saved.id, reason: 'Checked limit.', sources: [{ path: 'limit.ts', symbol: 'limit' }] }
    const check = await record({ ...bind, revision: saved.revision })
    expect(check.changes).toBeUndefined()
    const change = await record({ ...bind, revision: JSON.parse(check.text).revision })
    expect(change.changes[0].kind).toBe('annotation')
    const map = await pipe.request({ op: 'tool', scope, name: 'shift_read', args: { name: saved.id, sources: 'map' } })
    const source = map.text.match(/([a-f0-9]{12}\.1) /)[1]
    const label = { name: saved.id, action: 'label', source, replacement: 'Follow this code.' }
    const proposed = await record(label)
    expect(proposed.changes).toBeUndefined()
    const updated = await record({ ...label, revision: JSON.parse(proposed.text).revision })
    expect(updated.changes).toHaveLength(1)
    expect(updated.changes[0].kind).toBe('annotation')
    expect(updated.changes[0].id).not.toBe(change.changes[0].id)
  } finally {
    await pipe.stop()
  }
})

test('an interrupted call can reconcile its own accepted intent without the original reply', async () => {
  const home = await realpath(await scratch('host-interrupted'))
  const scope = { root: home, session: 'owner', branch: '1', role: 'main', explicit: true }
  const intent = 'handoff-one'
  let pipe = start(home)
  try {
    await pipe.request({ op: 'hello' })
    await pipe.request({ op: 'tool', scope, name: 'shift_start', args: { sources: [] } })
    await pipe.request({
      op: 'tool',
      scope,
      name: 'shift_record',
      args: { action: 'replace', name: 'letter', revision: 'new', lines: 'all', replacement: LETTER },
    })
    const request = { op: 'tool', scope, name: 'shift', args: { after: 'continue', review: 'updated' }, intent }
    const saved = await pipe.request(request)
    await pipe.stop(true)
    pipe = start(home)
    await pipe.request({ op: 'hello' })
    const look = { op: 'pending', scope, intent }
    expect((await pipe.request({ ...look, intent: 'wrong' })).pending).toBeNull()
    expect((await pipe.request({ ...look, scope: { ...scope, branch: '2' } })).pending).toBeNull()
    expect((await pipe.send({ ...request, intent: undefined })).error).toContain('pending')
    expect((await pipe.send({ ...request, intent: 'two' })).error).toContain('pending')
    const { pending } = await pipe.request(look)
    expect(pending.id).toBe(saved.pending.id)
    const failed = await pipe.request({
      op: 'boundary',
      scope,
      boundary: intent,
      failed: true,
      pending: pending.id,
      identity: pending.identity,
    })
    expect(failed.state).toBe('failed')
    expect((await pipe.send(request)).error).toContain('closed')
    expect((await pipe.request(look)).pending).toBeNull()
    const native = await pipe.request({ op: 'boundary', scope, boundary: intent })
    expect(native.snapshot.id).toBeTruthy()
    expect((await pipe.request({ ...request, intent: 'two' })).pending.id).not.toBe(saved.pending.id)
  } finally {
    await pipe.stop()
  }
})

test('a profile change in a live pipe can settle and release the original acceptance', async () => {
  const home = await realpath(await scratch('host-role'))
  const pipe = start(home)
  const scope = { root: home, session: 'profile', branch: '1', role: 'main', explicit: true }
  const plain = { ...scope, explicit: false }
  const invoke = (intent: string) => pipe.request({ op: 'tool', scope, intent, name: 'shift', args: { after: 'wait', review: 'updated' } })
  try {
    await pipe.request({ op: 'hello' })
    await pipe.request({ op: 'tool', scope, name: 'shift_start', args: { sources: [] } })
    const write = {
      op: 'tool',
      scope,
      name: 'shift_record',
      args: { action: 'replace', name: 'letter', lines: 'all', revision: 'new', replacement: LETTER },
    }
    const revision = (await pipe.request(write)).text.split(' ')[1]
    for (const failed of [true, false]) {
      const { pending } = await invoke('test-' + failed)
      await pipe.request({
        op: 'boundary',
        scope: plain,
        boundary: 'event-' + failed,
        identity: pending.identity,
        pending: pending.id,
        failed,
      })
      if (!failed) await pipe.request({ op: 'ack', scope: plain, waiting: pending.id })
    }
    await pipe.request({ ...write, args: { ...write.args, revision, replacement: LETTER + ' added' } })
    expect((await invoke('last')).pending.id).toBeTruthy()
  } finally {
    await pipe.stop()
  }
})

test('task commands bind to the host project even in global scratch sessions and never grant a child write access', async () => {
  const home = await realpath(await scratch('host-tasks'))
  const chat = join(home, 'chat')
  const root = join(home, 'project')
  const cwd = join(home, 'scratch')
  for (const path of [chat, root, cwd, join(home, '.shift')]) await mkdir(path)
  await writeFile(join(home, '.shift/global.toml'), 'folder = "~/chat"\n')
  const pipe = start(home)
  const project = { root, session: 'one', branch: 'main', role: 'main' }
  const global = { ...project, root: cwd, global: true }
  const child = { ...project, role: 'worker' }
  const tool = (scope: object, name: string, args: object) => pipe.request({ op: 'tool', scope, name, args })
  const tasks = async (scope: object, ...args: unknown[]) => JSON.parse((await tool(scope, 'shift_tasks', { args })).text)
  try {
    expect((await pipe.request({ op: 'hello' })).capabilities).toContain('context-parts')
    for (const scope of [project, global]) await tool(scope, 'shift_start', { sources: [] })
    expect((await tasks(project, 'case', 'create', 'Local')).id).toBe('CASE-1')
    const main = await pipe.request({ op: 'context', scope: project })
    const worker = await pipe.request({ op: 'context', scope: child })
    for (const view of [main, worker]) {
      const { instructionsEnd, countsStart } = view.parts
      const instructions = view.text.slice(0, instructionsEnd)
      const records = view.text.slice(instructionsEnd, countsStart)
      expect(instructions).not.toContain('<shift-record')
      expect(records).toStartWith('\n\n<')
      expect(records).toContain('<shift-record name="map">')
      expect(records).not.toContain('Cases · To Do')
    }
    expect(main.text.slice(0, main.parts.instructionsEnd)).toBe((await tool(project, 'shift_guide', {})).text)
    expect(main.text.slice(main.parts.countsStart)).toStartWith('\n\n<shift note="Cases · To Do 1 ')
    expect(worker.text.slice(0, worker.parts.instructionsEnd)).toEndWith('</shift>')
    expect(worker.parts.countsStart).toBeUndefined()
    expect((await pipe.request({ op: 'context', scope: project })).parts).toBeUndefined()
    expect((await tasks(global, 'case', 'create', 'Shared')).id).toBe('CASE-1')
    await tasks(global, 'case', 'edit', 'CASE-1', '--revision', '1', '--status', 'Done')
    expect((await tasks(project, 'case', 'show', 'CASE-1')).title).toBe('Local')
    expect((await tasks(global, 'case', 'show', 'CASE-1')).revision).toBe(2)
    expect((await tasks(project, 'case', 'show', 'CASE-1')).revision).toBe(1)
    expect(await readdir(cwd)).not.toContain('.shift')
    expect((await tool(child, 'shift_read', { case: 'CASE-1' })).text).toContain('Local')
    for (const args of [
      ['case', 'comment', 'CASE-1', 'test'],
      ['idea', 'create', 'test'],
    ]) {
      expect((await pipe.send({ op: 'tool', scope: child, name: 'shift_tasks', args: { args } })).error).toContain('unavailable')
    }
    expect(
      (await pipe.send({ op: 'tool', scope: project, name: 'shift_tasks', args: { args: ['case', 'create', 'Bad', '--project', chat] } }))
        .error,
    ).toContain('current project')
    expect((await tasks(project, 'case', 'list')).length).toBe(1)
    const scopeKey = (await pipe.request({ op: 'catalog', scope: global })).identity
    const query = { op: 'project', scope: global, scopeKey, target: root }
    const before = await pipe.request(query)
    expect(before.board).toContain('## Current focus')
    expect(before.cases.items).toMatchObject([{ id: 'CASE-1', title: 'Local' }])
    expect(before.shifts).toEqual([])
    await tasks(project, 'case', 'create', 'Paused', '--status', 'Hold')
    await tasks(project, 'case', 'create', 'Ask', '--criteria', '- [ ] @owner Which route?\n- [x] @owner Closed')
    const open = (await pipe.request(query)).cases
    expect(open.counts.Hold).toBe(1)
    expect(open.questions).toEqual([{ id: 'CASE-3', text: 'Which route?' }])
    await tasks(project, 'case', 'edit', 'CASE-3', '--kind', 'epic', '--revision', '1')
    const epic = (await pipe.request(query)).cases
    expect(epic.items.find((item: { id: string }) => item.id === 'CASE-3').kind).toBe('epic')
    expect(epic.totalQuestions).toBe(0)
    await tasks(project, 'case', 'edit', 'CASE-3', '--kind', 'case', '--revision', '2')
    expect((await pipe.request(query)).cases.questions).toEqual(open.questions)
    const questions = Array.from({ length: 20 }, (_, i) => '- [ ] @owner Which stop ' + i + '?').join('\n')
    await tasks(project, 'case', 'create', 'Many', '--criteria', questions)
    const page = (await pipe.request(query)).cases
    expect(page.totalQuestions).toBe(21)
    expect(page.next).toBe(20)
    const last = (await pipe.request({ ...query, offset: page.next })).cases
    expect(last.questions).toHaveLength(1)
    expect(last.next).toBeUndefined()
    expect((await pipe.request({ ...query, case: 'CASE-1' })).card.title).toBe('Local')
    expect((await pipe.request({ ...query, case: 'CASE-5' })).card).toBeNull()
    expect((await pipe.send({ ...query, case: 'list' })).error).toContain('case ID')
    expect((await pipe.send({ ...query, offset: -1 })).error).toContain('offset')
    expect((await pipe.send({ ...query, target: chat })).error).toContain('Global')
    for (const scope of [project, { ...global, role: 'worker' }]) {
      const own = (await pipe.request({ op: 'catalog', scope })).identity
      expect((await pipe.send({ ...query, scope, scopeKey: own })).error).toContain('Global main')
    }
    expect(await pipe.request({ ...query, target: cwd })).toEqual({ state: 'not_started' })
    expect(await readdir(cwd)).not.toContain('.shift')
  } finally {
    await pipe.stop()
  }
})

test('Global shares work but keeps history, delivery and retention in each conversation', async () => {
  const home = await realpath(await scratch('host-chat-history'))
  const root = join(home, 'scratch')
  const chat = join(home, 'chat')
  for (const dir of [root, chat, join(home, '.shift')]) await mkdir(dir)
  await writeFile(join(home, '.shift/global.toml'), 'folder = "~/chat"\n')
  const a = { root, global: true, explicit: true, role: 'main', session: 'alpha', branch: '1' }
  const b = { ...a, session: 'beta' }
  const pipe = start(home)
  const tool = async (scope: object, name: string, args: object) => pipe.request({ op: 'tool', scope, name, args })
  const history = async (scope: object, args: object = {}) => (await tool(scope, 'shift_history', args)).text
  const write = async (scope: object, text: string, revision = 'new') =>
    (
      await tool(scope, 'shift_record', {
        action: 'replace',
        name: 'letter',
        revision,
        lines: 'all',
        replacement: LETTER.replace('fixing tests', text),
      })
    ).text
  try {
    const hello = await pipe.request({ op: 'hello' })
    await tool(a, 'shift_start', { sources: [] })
    await write(a, 'Private Alpha')
    const { pending } = await tool(a, 'shift', { after: 'wait', review: 'updated' })
    const migration = async () => (await tool(b, 'shift_setup', { section: 'migration' })).text
    expect(await migration()).toContain('Waiting letters: 0. Pending or unsettled shifts: 1.')
    expect(await history(b)).not.toContain('Private Alpha')
    await pipe.request({ op: 'boundary', scope: a, pending: pending.id, identity: pending.identity, boundary: 'reset' })
    expect(await migration()).toContain('Waiting letters: 1. Pending or unsettled shifts: 0.')
    expect(await history(a)).toContain('Private Alpha')
    for (const scope of [b, { ...a, branch: '2' }]) {
      expect(await history(scope)).not.toContain('Private Alpha')
      expect(await history(scope, { action: 'search', query: 'Alpha' })).toBe('No matches.')
      expect(JSON.stringify(await pipe.request({ op: 'context', scope }))).not.toContain('s-1')
      for (const action of ['read', 'export', 'take', 'delete']) {
        const denied = await pipe.send({ op: 'tool', name: 'shift_history', scope, args: { action, id: 's-1' } })
        expect(denied.error).toBeTruthy()
      }
    }
    let revision = 'new'
    for (let i = 0; i < 11; i++) {
      const changed = await write(b, 'Private Beta ' + i, revision)
      revision = changed.match(/r-[0-9a-f]+/)[0]
      const next = await pipe.request({ op: 'boundary', scope: b, boundary: 'beta-' + i })
      expect(next.snapshot.id).toBeTruthy()
    }
    const waiting = await pipe.request({ op: 'context', scope: a })
    expect(waiting.waiting).toBe(pending.id)
    expect(waiting.recovery).toContain('Private Alpha')
    expect(waiting.recovery).not.toContain('Private Beta')
    await pipe.request({ op: 'ack', scope: a, waiting: pending.id })
    expect(await history(a, { action: 'read', id: 's-1' })).toContain('Private Alpha')
    expect(await history(b)).toContain('Private Beta 10')
    expect(await history(b, { action: 'search', query: 'Beta 0' })).toBe('No matches.')
    expect(await readdir(root)).not.toContain('.shift')
    expect(hello.capabilities).toContain('private-history')
    isolateGit()
    const backup = (...args: string[]) =>
      JSON.parse(
        execFileSync(process.execPath, [join(entry, '../workspace/cli.mjs'), '--json', 'backup', ...args], {
          cwd: chat,
          env: {
            ...outsideTerminalEnv(),
            HOME: home,
            USERPROFILE: home,
            XDG_STATE_HOME: join(home, 'xdg'),
            SHIFT_WORKSPACE_HOME: join(home, 'state'),
          },
          encoding: 'utf8',
        }),
      )
    backup('enable', '--history', '--letters')
    const { repository } = backup('status')
    await rename(join(chat, '.shift'), join(home, 'original'))
    expect(backup('restore', repository, chat).verified).toBe(true)
    expect(await history(a, { action: 'read', id: 's-1' })).toContain('Private Alpha')
    expect(await history(b)).not.toContain('Private Alpha')
    expect(await history(b)).toContain('Private Beta 10')
    expect(await history(a)).not.toContain('Private Beta')
    expect(await migration()).toContain('Waiting letters: 0. Pending or unsettled shifts: 0.')
  } finally {
    await pipe.stop()
  }
})
