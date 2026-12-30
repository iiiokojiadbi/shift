import { beforeAll, expect, test } from 'bun:test'
import { mkdir, symlink, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { BOARD, DECISIONS, LETTER } from '../../../core/test/data'
import { readFixture, writeFixture } from '../../../core/test/project-fixture'
import { nodeStore } from '../../../storage/node'
import { isolateWorkspace, scratch } from '../../npm/test/scratch'
import { bindRole } from '../checkpoint'
import { deferred, type Fields, fields } from '../protocol'
import { Session } from '../session'
import { useHistoryRuntime } from './history'

beforeAll(isolateWorkspace)
useHistoryRuntime()

test('a scripted edit leaves the authored map intact and names only the affected sections in the notice', async () => {
  const root = await scratch('codex-map')
  const docs = join(root, 'docs')
  const records = join(root, '.shift')
  await Promise.all([mkdir(docs), mkdir(records)])
  await writeFixture(join(records, 'settings.toml'), 'schema_version = 4\n[files]\n[docs]\nsources = ["docs"]\ntoc = true\n')
  await writeFixture(join(records, 'map'), '# Rules\nKeep knowledge in project docs.\n')
  const file = join(docs, 'build.md')
  await writeFixture(file, '---\ndescription: Build procedure\n---\n# Build\n\n## Start\n')
  const calls: Fields[] = []
  const session = new Session(
    'thread',
    root,
    undefined,
    async (method, params) => {
      if (method === 'turn/start') calls.push(params)
      return {}
    },
    () => {},
  )
  await session.ownerRequest('turn/start', { input: [] })
  await writeFixture(
    file,
    '---\ndescription: Build procedure\n---\n# Build\n\n## Verify\n\n> [!IMPORTANT]\n> Inspect the produced binary.\n',
  )
  await session.ownerRequest('turn/start', { input: [] })
  const context = fields(fields(calls[1]?.additionalContext).shift).value
  expect(context).not.toContain('Keep knowledge in project docs.')
  expect(context).not.toContain('Inspect the produced binary.')
  expect(context).toContain('docs/build.md')
  expect(context).toContain('Verify (new)')
  expect(context).toContain('Start (deleted)')
  expect(await readFixture(join(records, 'map'))).toBe('# Rules\nKeep knowledge in project docs.\n')
  const local = await readFixture(join(records, 'map'))
  expect(local).not.toContain('Inspect the produced binary.')
  expect(local).toContain('Keep knowledge in project docs.')
  expect(await session.tool('doc_outline', { path: 'docs/build.md' }, 'turn')).toContain('Verify')
  await writeFixture(join(records, 'workspace-id'), '3ae6434e-2939-48f5-bc7d-f64660177371')
  const reply = await session.tool('shift_read', { path: 'docs/build.md', section: 'Verify' }, 'turn')
  expect(reply).toBe('## Verify\n\n> [!IMPORTANT]\n> Inspect the produced binary.')
  const query = async (request: object) => JSON.parse((await nodeStore.archive?.(root, JSON.stringify(request))) ?? 'null')
  const reads = await query({ action: 'context-list', kind: 'read' })
  expect(reads).toMatchObject([{ kind: 'read', host: 'codex', role: 'main', session: 'thread', path: 'docs/build.md', heading: 'Verify' }])
  expect(await query({ action: 'context-read', id: reads[0].id })).toEqual({ ...reads[0], glossaryPath: '.shift/glossary', text: reply })
  const selection = [{ name: 'map' }, { name: 'missing-name' }, { path: '../outside.md' }, { path: 'docs/build.md', section: 'Verify' }]
  await expect(session.tool('shift_read', { reads: selection }, 'turn')).rejects.toThrow('Shift name')
  const mixed = await session.tool('shift_read', { reads: selection, partial: true }, 'turn')
  expect(mixed).toContain('[1/4] map')
  expect(mixed).toContain('[2/4] ERROR')
  expect(mixed).toContain('[3/4] ERROR')
  expect(mixed).toContain('inside this project')
  expect(mixed).toContain('[4/4] docs/build.md → Verify')
  expect(mixed).toContain(reply)
  await expect(session.tool('shift', { letter: '../outside', review: 'no_changes_needed' }, 'turn')).rejects.toThrow('Remove letter')
  await expect(session.tool('shift', { after: 'wait' }, 'turn')).rejects.toThrow('Pass review')
  const outside = join(await scratch('outside'), 'letter')
  await writeFixture(outside, LETTER)
  await symlink(outside, join(records, 'letter'))
  await expect(session.tool('shift', { after: 'wait', review: 'updated' }, 'turn')).rejects.toThrow('inside this project')
  await unlink(join(records, 'letter'))
  await writeFixture(join(records, 'settings.toml'), 'schema_version = 4\nenabled = false')
  await session.ownerRequest('turn/start', { input: [] })
  expect(calls[2]?.additionalContext).toBeUndefined()
  await expect(session.tool('shift_guide', {}, 'turn')).rejects.toThrow('disabled')
})

test('a launcher read does not depend on acceptance of a concurrent creation notice', async () => {
  const root = await scratch('launcher-read')
  await mkdir(join(root, '.shift'))
  await mkdir(join(root, 'docs'))
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]')
  await writeFixture(join(root, 'docs/a.md'), '# Existing')
  const sent = deferred<string>()
  const accepted = deferred<void>()
  const session = new Session(
    'thread',
    root,
    undefined,
    async (method, params) => {
      if (method === 'thread/inject_items' && fields((params.items as unknown[])[0]).role === 'user') {
        sent.resolve(JSON.stringify(params.items))
        await accepted.promise
      }
      return {}
    },
    message => sent.reject(Error(message)),
  )
  try {
    await session.ownerRequest('turn/start', { input: [] })
    await writeFixture(join(root, 'docs/b.md'), '# Added')
    session.event('item/started', { item: { id: 'batch', type: 'dynamicToolCall' } })
    expect(await sent.promise).toContain('New: docs/b.md')
    const reads = [{ path: 'docs/a.md' }, { path: 'docs/b.md' }]
    const read = () => session.tool('shift_read', { reads }, 'turn')
    const first = await read()
    expect(first).toContain('# Existing')
    expect(first).toContain('# Added')
    expect(first).not.toMatch(/No navigation hints:|The next agent/)
    accepted.resolve()
    expect(await read()).toBe(first)
  } finally {
    accepted.resolve()
    session.close()
  }
}, 10000)

test.each(['turn/start', 'thread/queue/start'])(
  'after interruption a successful retry delivers only the new letter at %s',
  async method => {
    const root = await scratch('codex-interrupted')
    const records = join(root, '.shift')
    await mkdir(records)
    await writeFixture(join(records, 'settings.toml'), 'schema_version = 4')
    await writeFixture(join(records, 'board'), BOARD)
    await writeFixture(join(records, 'letter'), LETTER, { session: 'cid' })
    await writeFixture(join(records, 'decisions'), DECISIONS)
    const prompts: Fields[] = []
    const compactions: string[] = []
    const session = new Session(
      'cid',
      root,
      undefined,
      async (method, params) => {
        if (method === 'turn/start' || method === 'thread/queue/start' || method === 'thread/inject_items') prompts.push(params)
        if (method === 'thread/compact/start') {
          compactions.push(String(params.threadId))
          session.event('turn/started', { turn: { id: 'compact' } })
          session.event('item/completed', { item: { type: 'contextCompaction' }, turnId: 'compact' })
          session.event('turn/completed', { turn: { id: 'compact', status: 'completed' } })
        }
        return {}
      },
      () => {},
    )
    try {
      const args = { after: 'wait', review: 'updated' }
      session.event('turn/started', { turn: { id: 'first' } })
      await session.tool('shift', args, 'first')
      const input = [
        { type: 'text', text: 'Keep my edits' },
        { type: 'localImage', path: 'diagram.png' },
      ]
      const held = session.ownerRequest('turn/start', { input })
      session.event('turn/completed', { turn: { id: 'first', status: 'interrupted' } })
      await held
      expect(compactions).toEqual([])
      expect(prompts.filter(row => row.input)).toEqual([{ input }])
      prompts.length = 0
      await writeFixture(join(records, 'letter'), LETTER.replace('fixing tests', 'Retry with owner edits'), { session: 'cid' })
      session.event('turn/started', { turn: { id: 'retry' } })
      await session.tool('shift', args, 'retry')
      session.event('turn/completed', { turn: { id: 'retry', status: 'completed' } })
      await expect.poll(() => session.shifting, { interval: 10, timeout: 2000 }).toBe(false)
      expect(compactions).toEqual(['cid'])
      expect(prompts.filter(row => row.input)).toHaveLength(0)
      expect(JSON.stringify(prompts)).not.toContain('Retry with owner edits')
      if (method === 'thread/queue/start') {
        const queued = { threadId: 'cid', queuedSubmissionId: 'next' }
        await session.afterShift('thread/queue/add', { threadId: 'cid', input, clientUserMessageId: 'message' })
        expect(JSON.stringify(prompts)).not.toContain('Retry with owner edits')
        await session.ownerRequest(method, queued)
        expect(prompts.at(-1)).toEqual(queued)
        expect(JSON.stringify(prompts.at(-2))).toContain('Retry with owner edits')
        await session.ownerRequest('turn/start', { input })
      } else await session.ownerRequest(method, { input })
      expect(prompts.filter(row => row.input)).toHaveLength(1)
      const restored = JSON.stringify(prompts)
      expect(restored.split('Retry with owner edits')).toHaveLength(2)
      expect(restored).not.toContain('fixing tests')
    } finally {
      session.close()
    }
  },
)

test.each(['autonomous', 'during replacement', 'during injection'])('launcher continues exactly once with owner input %s', async timing => {
  const root = await scratch('launcher-continue')
  const records = join(root, '.shift')
  await mkdir(records)
  await writeFixture(join(records, 'settings.toml'), 'schema_version = 4')
  await writeFixture(join(records, 'board'), BOARD)
  await writeFixture(join(records, 'letter'), LETTER, { session: 'cid' })
  await writeFixture(join(records, 'decisions'), DECISIONS)
  const turns: Fields[] = []
  const payloads: string[] = []
  let owner: Promise<unknown> | undefined
  const input = [{ text: 'New owner request' }, { url: 'fixture-image' }]
  const session = new Session(
    'cid',
    root,
    undefined,
    async (method, params) => {
      const payload = JSON.stringify(params)
      payloads.push(payload)
      if (method === 'turn/start') turns.push(params)
      if (method === 'thread/compact/start') {
        if (timing === 'during replacement') owner = session.ownerRequest('turn/start', { input })
        session.event('turn/started', { turn: { id: 'compact' } })
        session.event('item/completed', { item: JSON.parse('{"type":"contextCompaction"}'), turnId: 'compact' })
        session.event('turn/completed', { turn: { id: 'compact', status: 'completed' } })
      }
      if (timing === 'during injection' && method === 'thread/inject_items' && payload.includes('fixing tests') && !owner)
        owner = session.ownerRequest('turn/start', { input })
      return {}
    },
    () => {},
  )
  try {
    session.event('turn/started', { turn: { id: 't1' } })
    await session.tool('shift', { after: 'continue', review: 'updated' }, 't1')
    session.event('turn/completed', { turn: { id: 't1', status: 'completed' } })
    await expect.poll(() => session.shifting, { timeout: 4000 }).toBe(false)
    await owner
    expect(turns).toHaveLength(1)
    expect(payloads.filter(t => t.includes('fixing tests'))).toHaveLength(1)
    if (timing !== 'autonomous') expect(turns[0]?.input).toEqual(input)
    else expect(JSON.stringify(turns)).toContain('Resume only if')
  } finally {
    session.close()
  }
})

test('a rejected native injection is offered again only on real input', async () => {
  const root = await scratch('native-inject')
  const records = join(root, '.shift')
  await mkdir(records)
  await writeFixture(join(records, 'settings.toml'), 'schema_version = 4')
  await writeFixture(join(records, 'board'), BOARD)
  await writeFixture(join(records, 'letter'), LETTER, { session: 'cid' })
  await writeFixture(join(records, 'decisions'), DECISIONS)
  const seen: string[] = []
  let reject = true
  const session = new Session(
    'cid',
    root,
    undefined,
    async (method, params) => {
      const payload = JSON.stringify(params)
      if (method === 'thread/inject_items' && payload.includes('HOLD-THIS') && reject) {
        reject = false
        throw Error('Rejected before insertion')
      }
      seen.push(payload)
      return {}
    },
    () => {},
  )
  try {
    await session.ownerRequest('turn/start', { input: [] })
    session.event('item/completed', { item: JSON.parse('{"type":"contextCompaction","id":"first"}') })
    await expect.poll(() => reject).toBe(false)
    for (let i = 0; i < 2; i++) await session.ownerRequest('turn/start', { input: [] })
    expect(seen.filter(text => text.includes('HOLD-THIS'))).toHaveLength(1)
  } finally {
    session.close()
  }
}, 12000)

test.each(['wait', 'continue'])('a late RPC error cannot turn a completed %s replacement into a refusal', async after => {
  const root = await scratch('codex-conflict')
  const records = join(root, '.shift')
  await mkdir(records)
  await writeFixture(join(records, 'settings.toml'), 'schema_version = 4')
  await writeFixture(join(records, 'board'), BOARD)
  await writeFixture(join(records, 'letter'), LETTER, { session: 'cid' })
  await writeFixture(join(records, 'decisions'), DECISIONS)
  const calls: string[] = []
  await bindRole(root, join(root, 'session'), root, 'main')
  const session = new Session(
    'cid',
    root,
    undefined,
    async method => {
      calls.push(method)
      if (method === 'thread/compact/start') {
        session.event('turn/started', { turn: { id: 'compact' } })
        session.event('item/completed', { item: { type: 'contextCompaction' }, turnId: 'compact' })
        session.event('turn/completed', { turn: { id: 'compact', status: 'completed' } })
        throw Object.assign(Error('internal error'), { rpcError: { code: -32603 } })
      }
      return {}
    },
    () => {},
    join(root, 'session'),
  )
  session.event('turn/started', { turn: { id: 't1' } })
  await session.tool('shift', { after, review: 'updated' }, 't1')
  session.event('turn/completed', { turn: { id: 't1', status: 'completed' } })
  await expect.poll(() => session.shifting, { interval: 10, timeout: 2000 }).toBe(false)
  expect(calls).not.toContain('thread/queue/add')
  expect(calls).toContain('thread/compact/start')
  expect(calls).not.toContain('turn/start')
  const list = await nodeStore.archive?.(root, JSON.stringify({ action: 'list' }))
  expect(JSON.parse(list!).entries[0]?.state).toBe('unsettled')
})

test('a queued tool must still have the same caller role when it starts', async () => {
  let restricted = false
  const session = new Session(
    'queued',
    await scratch('queued-role'),
    undefined,
    async () => ({}),
    () => {},
    undefined,
    false,
    () => (restricted ? 'worker' : 'main'),
  )
  try {
    const queued = session.tool('shift_guide', {}, 'turn', 'main', 2)
    restricted = true
    await expect(queued).rejects.toThrow('Only the main')
  } finally {
    session.close()
  }
})

for (const source of ['launcher', 'hook'])
  test(`a ${source} read cannot return private data after the thread becomes a worker`, async () => {
    const root = await scratch('read-role')
    const home = await scratch('read-home')
    const file = join(home, 'session')
    await bindRole(home, file, root, 'main')
    const records = join(root, '.shift')
    await mkdir(records)
    await writeFixture(join(records, 'board'), BOARD)
    await writeFixture(join(records, 'settings.toml'), 'schema_version = 4\n[files]\nalways = ["docs/private.md"]')
    await mkdir(join(root, 'docs'))
    const path = join(root, 'docs/private.md')
    await writeFixture(path, 'Main only')
    let restricted = false
    const session = new Session(
      'read',
      root,
      undefined,
      async () => ({}),
      () => {},
      source === 'hook' ? file : undefined,
      false,
      source === 'launcher' ? () => (restricted ? 'worker' : 'main') : undefined,
    )
    const archive = nodeStore.archive!
    try {
      const call = () => session.tool('shift_read', { path: 'docs/private.md' }, 'turn')
      expect(await call()).toContain('Main only')
      nodeStore.archive = async (dir, request) => {
        const text = await archive(dir, request)
        if (dir === root && JSON.parse(request).action === 'always-list') {
          expect(JSON.parse(text)['docs/private.md']).toBe('Main only')
          await bindRole(home, file, root, 'worker')
          restricted = true
        }
        return text
      }
      await expect(call()).rejects.toThrow('Only the main')
      expect(restricted).toBe(true)
    } finally {
      nodeStore.archive = archive
      session.close()
    }
  })

test('a rejected turn retries the original user input without appending accepted launcher context twice', async () => {
  const root = await scratch('launcher-admission')
  await mkdir(join(root, '.shift'))
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4')
  await writeFixture(join(root, '.shift/board'), BOARD)
  const starts: Fields[] = []
  const injected: Fields[] = []
  const session = new Session(
    'thread',
    root,
    undefined,
    async (method, params) => {
      if (method === 'thread/inject_items') injected.push(params)
      if (method === 'turn/start') {
        starts.push(params)
        if (starts.length === 1) throw Error('Turn refused')
      }
      return {}
    },
    () => {},
  )
  try {
    const request = {
      input: ['Original task'],
      additionalContext: {
        other: { kind: 'untrusted', value: 'Client context' },
      },
    }
    const first = session.ownerRequest('turn/start', request)
    const second = session.ownerRequest('turn/start', request)
    await expect(first).rejects.toThrow('Turn refused')
    await second
    expect(starts).toEqual([request, request])
    expect(injected).toHaveLength(1)
    expect(JSON.stringify(injected)).toContain('## Working with Shift')
  } finally {
    session.close()
  }
})
