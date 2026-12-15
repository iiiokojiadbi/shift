import { afterAll, expect, test } from 'bun:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, scratch } from '../../npm/test/scratch'
import { Bridge } from '../bridge'
import { checkpointRole, sessionState } from '../hooks'
import { embeddedCommand, nonInteractiveCommand } from '../host'
import { stateFile } from '../profile'
import { fields, type Packet, textInput } from '../protocol'
import { namespace as shiftNamespace } from '../session'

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
  await writeFile(join(root, '.shift/OWNER.md'), '# Shared decisions')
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
    expect((namespace.tools as unknown[]).map(tool => fields(tool).name).sort()).toEqual(['doc_outline', 'docs_mentioning', 'shift_read'])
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
