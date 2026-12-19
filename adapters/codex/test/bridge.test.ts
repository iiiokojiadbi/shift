import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, isolateClients, scratch } from '../../npm/test/scratch'
import { Bridge } from '../bridge'
import { bindRole, checkpointRole, sessionState } from '../hooks'
import { embeddedCommand, nonInteractiveCommand } from '../host'
import { stateFile } from '../profile'
import { fields, type Packet, textInput } from '../protocol'
import { namespace as shiftNamespace } from '../session'

beforeAll(isolateClients)

afterAll(cleanup)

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
  await writeFile(join(root, '.shift/board.md'), '## Goal\nWork.')
  await writeFile(join(root, '.shift/SHIFT.md'), '# Worker map')
  await writeFile(join(root, '.shift/USER.md'), '# Shared decisions')
  await writeFile(join(root, '.shift/GLOSSARY.md'), '# Shared term')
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

    await writeFile(join(root, '.shift/SHIFT.md'), '# Worker map after compaction')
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
    await writeFile(path, '{"type":"session_meta","payload":{"forked_from_id":"same"}}\n')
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
