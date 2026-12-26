import { afterAll, beforeAll, expect, test } from 'bun:test'
import { appendFile, mkdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { LETTER } from '../../../core/test/data'
import { describeFixture, writeFixture } from '../../../core/test/project-fixture'
import { nodeStore } from '../../npm/store'
import { historyRuntime } from '../../npm/test/native-history'
import { cleanup, isolateClients, scratch } from '../../npm/test/scratch'
import { bindRole, checkpointRole, sessionState } from '../checkpoint'
import { embeddedCommand, nonInteractiveCommand } from '../host'
import { Bridge } from '../launcher/bridge'
import { contextItems, contextReader } from '../launcher/parts'
import { stateFile } from '../profile'
import { fields, type Packet, textInput } from '../protocol'
import { namespace as shiftNamespace } from '../session'

beforeAll(isolateClients)

const bundled = nodeStore.archive
beforeAll(async () => {
  const native = await historyRuntime()
  nodeStore.archive = native.run
}, 60000)
afterAll(async () => {
  nodeStore.archive = bundled
  await cleanup()
})

test('only an explicit noninteractive Codex command disables the plugin', () => {
  expect(nonInteractiveCommand(['exec', 'resume'])).toBe(true)
  expect(nonInteractiveCommand(['-c', 'x=true', 'e', 'prompt'])).toBe(true)
  expect(nonInteractiveCommand(['--profile=dev', 'review'])).toBe(true)
  for (const args of [
    ['app-server', 'exec'],
    ['resume', 'review'],
    ['--', 'exec'],
    ['--env', 'review'],
    ['--new-option', 'exec'],
    ['-m', 'exec'],
    ['review this'],
    ['', 'exec'],
  ]) {
    expect(nonInteractiveCommand(args)).toBe(false)
  }
})

test('app-server is recognized as a command, independent of the prompt or other option values', () => {
  expect(embeddedCommand(['-c', 'x=true', 'app-server', 'daemon', 'start'])).toBe(false)
  expect(embeddedCommand(['remote-control', '--no-daemon'])).toBe(false)
  expect(embeddedCommand(['--no-daemon', '--', 'app-server'])).toBe(true)
  expect(embeddedCommand(['--no-daemon', 'resume', 'app-server'])).toBe(true)
  expect(embeddedCommand(['-C', 'app-server', 'Do this'])).toBe(true)
  expect(embeddedCommand(['Explain app-server'])).toBe(true)
})

test('the source launcher binds a worker before sending a turn and carries its role into a fork', async () => {
  const root = await scratch('bridge-role')
  const home = await scratch('bridge-profile')
  await mkdir(join(root, '.shift'))
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4')
  await writeFixture(join(root, '.shift/board'), '## Goal\nWork.')
  await writeFixture(join(root, '.shift/map'), '# Worker map')
  await writeFixture(join(root, '.shift/decisions'), '# Shared decisions')
  await writeFixture(join(root, '.shift/glossary'), '# Shared term')
  const before = { CODEX_HOME: process.env.CODEX_HOME, HC_TERMINAL_ID: process.env.HC_TERMINAL_ID, HC_PARENT: process.env.HC_PARENT }
  Object.assign(process.env, { CODEX_HOME: home, HC_TERMINAL_ID: 't3', HC_PARENT: 't1' })
  const requests: Packet[] = []
  const replies: Packet[] = []
  const bridge = new Bridge(
    packet => {
      requests.push(packet)
      if (packet.id !== undefined && packet.method) {
        const result =
          packet.method.startsWith('thread/') && packet.method !== 'thread/queue/add'
            ? { thread: { id: packet.method === 'thread/fork' ? 'fork' : 'source', cwd: root } }
            : {}
        queueMicrotask(() => void bridge.server({ id: packet.id, result }))
      }
    },
    packet => replies.push(packet),
    root,
    () => {},
  )
  try {
    await bridge.client({ id: 1, method: 'thread/start', params: { cwd: root } })
    expect(checkpointRole(await sessionState(stateFile('source').file))).toBe('worker')
    const namespace = fields((requests[0]?.params?.dynamicTools as unknown[])?.[0])
    const names = (namespace.tools as unknown[]).map(tool => fields(tool).name)
    expect(names).toHaveLength(3)
    expect(names).toEqual(expect.arrayContaining(['doc_outline', 'docs_mentioning', 'shift_read']))
    const params = { threadId: 'source', input: [textInput('Original task.')] }
    await bridge.client({ id: 2, method: 'thread/queue/add', params })
    expect(requests.at(-1)?.params).toEqual(params)
    const injected = () => requests.filter(request => request.method === 'thread/inject_items')
    expect(injected()).toHaveLength(1)
    expect(JSON.stringify(injected()[0]?.params)).toContain('# Worker map')
    expect(JSON.stringify(injected()[0]?.params)).toContain('# Shared decisions')
    expect(JSON.stringify(injected()[0]?.params)).toContain('# Shared term')
    expect(JSON.stringify(injected()[0]?.params)).not.toContain('## Goal')
    await bridge.client({ id: 4, method: 'turn/start', params })
    expect(injected()).toHaveLength(1)

    await writeFixture(join(root, '.shift/map'), '# Worker map after compaction')
    await bridge.server({ method: 'item/completed', params: { threadId: 'source', item: { type: 'contextCompaction' } } })
    await bridge.client({ id: 5, method: 'turn/start', params })
    expect(injected()).toHaveLength(2)
    expect(JSON.stringify(injected()[1]?.params)).toContain('# Worker map after compaction')
    await bridge.client({ id: 3, method: 'thread/fork', params: { threadId: 'source' } })
    expect(checkpointRole(await sessionState(stateFile('fork').file))).toBe('worker')
    await bridge.server({
      id: 'direct',
      method: 'item/tool/call',
      params: { threadId: 'fork', namespace: shiftNamespace, tool: 'shift_status' },
    })
    expect(replies.find(reply => reply.id === 3)?.error).toBeUndefined()
    expect(requests.at(-1)?.result).toMatchObject({ success: false })
  } finally {
    bridge.close()
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

for (const worker of [false, true]) {
  test(`launcher resumes a delivered ${worker ? 'worker' : 'main'} block, not an offer or replaced history`, async () => {
    const root = await scratch('launcher-resume')
    const home = await scratch('launcher-profile')
    const path = join(root, 'rollout')
    const owner = join(root, '.shift/decisions')
    await mkdir(join(root, '.shift'))
    await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4')
    await writeFixture(join(root, '.shift/board'), '## Goal\nWork.')
    await writeFixture(join(root, '.shift/map'), '# Unique map')
    await writeFixture(owner, '- Main marker\n  Permanent main\n- Shared marker\n  Permanent')
    await writeFixture(path, '')
    const before = { CODEX_HOME: process.env.CODEX_HOME, SHIFT_PROFILE: process.env.SHIFT_PROFILE }
    const persist = (payload: unknown) => appendFile(path, JSON.stringify({ type: 'response_item', payload }) + '\n')
    const warnings: string[] = []
    const turn = async (method = 'thread/resume', interruption?: 'reject' | 'disconnect' | 'partial') => {
      const rejectFirst = interruption === 'reject'
      const disconnect = interruption === 'disconnect' || interruption === 'partial'
      const sent: string[] = []
      const errors: unknown[] = []
      const bridge = new Bridge(
        packet => {
          if (packet.method === 'thread/inject_items') {
            const items = (packet.params!.items as unknown[]).map(fields)
            sent.push(items.map(item => item.output ?? fields((item.content as unknown[])[0]).text).join(''))
            if (disconnect) {
              void (async () => {
                for (const item of interruption === 'partial' ? items.slice(0, -1) : items) await persist(item)
                bridge.close()
              })()
              return
            }
          } else if (packet.method === 'turn/start') {
            const context = fields(fields(packet.params?.additionalContext).shift)
            if (typeof context.value === 'string') sent.push(context.value)
          }
          if (packet.id !== undefined) {
            const response =
              rejectFirst && sent.length === 1 && (packet.method === 'turn/start' || packet.method === 'thread/inject_items')
                ? { error: { code: -1, message: 'Interrupted' } }
                : { result: { thread: { id: 'same', cwd: root, path } } }
            queueMicrotask(() => void bridge.server({ id: packet.id, ...response }))
          }
        },
        packet => {
          if (packet.error) errors.push(packet.error)
        },
        root,
        text => warnings.push(text),
      )
      try {
        await bridge.client({ id: 1, method, params: { threadId: 'same', cwd: root } })
        const params = { threadId: 'same', input: [textInput('Next')] }
        await bridge.client({ id: 2, method: 'turn/start', params })
        if (disconnect) {
          expect(JSON.stringify(errors)).toContain('disconnected')
          return sent.join('')
        }
        if (rejectFirst) {
          expect(errors).toHaveLength(1)
          await bridge.client({ id: 3, method: 'turn/start', params })
          expect(sent).toHaveLength(2)
          expect(sent[1]).toBe(sent[0])
        } else expect(errors).toEqual([])
        return sent.at(-1) ?? ''
      } finally {
        bridge.close()
      }
    }
    try {
      Object.assign(process.env, { CODEX_HOME: home, SHIFT_PROFILE: worker ? 'sub' : 'auto' })
      if (!worker) {
        const manual = join(root, 'docs', 'manual.md')
        await mkdir(join(root, 'docs'))
        const topics = (prefix: string) =>
          Array.from({ length: 72 }, (_, i) => '## ' + prefix + ' topic ' + i + ' — ' + 'Heading '.repeat(10)).join('\n')
        await writeFixture(manual, topics('Original'))
        await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]')
        await describeFixture(root, 'docs/manual.md', 'Original manual.')
        const initial = await turn('thread/start', 'disconnect')
        expect(initial).toContain('Original manual.')
        expect(initial).not.toContain('Original topic 71')
        expect(await turn()).toBe('')
        await writeFixture(manual, topics('Revised'))
        expect(await turn('thread/resume', 'disconnect')).toContain('Revised topic 71')
        expect(await turn()).toBe('')
        await writeFixture(path, '')
        await unlink(manual)
        await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4')
        const archive = async (request: object) => JSON.parse(await nodeStore.archive!(root, JSON.stringify(request)))
        const about = '---\nresult: shifted\nafter: wait\n---'
        const id = await archive({ action: 'begin', key: 'waiting', about, files: { board: 'Old board', letter: LETTER } })
        await archive({ action: 'finish', id, session: 'same', about, state: 'complete', wait: true, limit: 10 })
        expect(await turn('thread/start', 'partial')).toContain(LETTER.trim())
        expect(await turn('thread/resume', 'disconnect')).toContain(LETTER.trim())
        expect(await turn()).toBe('')
        await writeFixture(path, '')
      }
      const offered = await turn('thread/start')
      expect(offered).toContain('Shared marker')
      await persist({ type: 'message', role: 'assistant', content: [{ text: offered }] })
      const retry = await turn()
      expect(retry).toContain('Shared marker')
      const deliver = (text: string) =>
        persist(
          worker
            ? { type: 'message', role: 'user', content: [{ type: 'input_text', text }] }
            : { type: 'function_call_output', namespace: 'agent', name: 'shift', output: text },
        )
      if (worker) await deliver(retry)
      else {
        const parts = contextItems(retry)!
        expect(parts.length).toBeGreaterThan(1)
        for (const item of parts.slice(1)) await persist(item)
        expect(await turn()).toBe(retry)
        for (const item of parts) await persist(item)
      }
      expect(await turn()).toBe('')
      await writeFixture(owner, '- Main marker\n  Permanent main\n- Changed while away\n  Permanent')
      const notice = await turn()
      expect(notice).toContain('decisions')
      expect(notice).not.toContain('Unique map')
      expect(notice).not.toContain('Changed while away')
      expect(await turn()).toBe(notice)
      await deliver(notice)
      expect(await turn()).toBe('')
      const settings = join(root, '.shift/settings.toml')
      await writeFixture(settings, worker ? 'schema_version = 4\n[docs]\nsources=[]' : 'schema_version = 4\nknowledge="project"')
      const update = await turn('thread/resume', 'reject')
      expect(update).toContain(worker ? 'Use project tools and conventions' : 'Knowledge placement: project.')
      expect(update).not.toContain('Unique map')
      if (worker) await deliver(update)
      else for (const item of contextItems(update)!) await persist(item)
      expect(await turn()).toBe('')
      if (!worker) {
        await writeFixture(settings, 'enabled false')
        await turn()
        expect(warnings.join('\n')).toContain('line 1')
        await writeFixture(settings, 'schema_version = 4')
      }
      await appendFile(path, '{"type":"compacted","payload":{"replacement_history":[]}}\n')
      const reset = await turn()
      expect(reset).toContain('Changed while away')
      expect(reset.includes('Main marker')).toBe(!worker)
      await deliver(reset)
      expect(await turn()).toBe('')
      await appendFile(path, '{"type":"event_msg","payload":{"type":"thread_rolled_back"}}\n')
      expect(await turn()).toContain('Unique map')
      if (!worker) {
        process.env.SHIFT_PROFILE = 'sub'
        const restricted = await turn()
        expect(restricted).toContain('worker instructions')
        expect(restricted).not.toContain('Main marker')
      }
    } finally {
      for (const [key, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  }, 15000)
}

test('a live connection respects a second binding and off never serves a saved worker', async () => {
  const root = await scratch('bridge-session')
  const home = await scratch('bridge-home')
  const before = {
    CODEX_HOME: process.env.CODEX_HOME,
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    SHIFT_PROFILE: process.env.SHIFT_PROFILE,
    HC_TERMINAL_ID: process.env.HC_TERMINAL_ID,
  }
  const connections: Bridge[] = []
  const requests: Packet[] = []
  function connect(profile: string, thread: object = { id: 'same' }) {
    process.env.SHIFT_PROFILE = profile
    const bridge = new Bridge(
      packet => {
        requests.push(packet)
        if (packet.method === 'thread/resume' || packet.method === 'thread/fork')
          queueMicrotask(() => void bridge.server({ id: packet.id, result: { thread: { ...thread, cwd: root } } }))
      },
      () => {},
      root,
      () => {},
    )
    connections.push(bridge)
    return bridge
  }
  const resume = (bridge: Bridge) => bridge.client({ id: 1, method: 'thread/resume', params: { threadId: 'same' } })
  const direct = async (bridge: Bridge, tool: string) => {
    await bridge.server({ id: 2, method: 'item/tool/call', params: { threadId: 'same', namespace: shiftNamespace, tool } })
    return JSON.stringify(requests.at(-1)?.result)
  }
  try {
    Object.assign(process.env, { CODEX_HOME: home, HOME: home, USERPROFILE: home })
    delete process.env.HC_TERMINAL_ID
    const main = connect('auto')
    await resume(main)
    const role = async () => checkpointRole(await sessionState(stateFile('same').file))
    expect(await role()).toBe('main')
    const other = await scratch('moved-thread')
    const { dir, file } = stateFile('same')
    await bindRole(dir, file, other, 'main')
    expect(await direct(main, 'shift_guide')).toContain('Only the main')
    await bindRole(dir, file, root, 'main')
    await resume(connect('sub'))
    expect(await role()).toBe('worker')
    expect(await direct(main, 'shift_guide')).toContain('Only the main')
    const off = connect('off')
    await resume(off)
    expect(await direct(off, 'shift_read')).toContain('Only a thread opened')
    const path = join(root, 'rollout')
    await writeFixture(path, '{"type":"session_meta","payload":{"forked_from_id":"same"}}\n')
    for (const thread of [{ id: 'copy', path }, { id: 'child', forkedFromId: 'same' }, { id: 'unknown' }]) {
      const bridge = connect('auto', thread)
      await bridge.client({ id: 3, method: thread.id === 'unknown' ? 'thread/fork' : 'thread/resume', params: { threadId: thread.id } })
      expect(checkpointRole(await sessionState(stateFile(thread.id).file))).toBe('worker')
    }
  } finally {
    for (const bridge of connections) bridge.close()
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('launcher restores only complete ordered output, including a long line of multibyte text', () => {
  const text = '界🗺️'.repeat(5000)
  const items = contextItems(text)!
  expect(items.length).toBeGreaterThan(3)
  const read = contextReader(true)
  const worker = contextReader(false)
  for (const [i, item] of items.entries()) {
    expect(Buffer.byteLength(item.output)).toBeLessThan(12000)
    expect(worker(item, i)).toBeUndefined()
    const result = read(item, i + 10)
    if (i === items.length - 1) expect(result).toEqual({ text, offset: 10 })
    else expect(result).toBeUndefined()
  }
  for (const item of [items[0]!, ...items.slice(2)]) expect(read(item, 1)).toBeUndefined()
  for (const item of items) expect(read({ ...item, namespace: 'other' }, 1)).toBeUndefined()
})
