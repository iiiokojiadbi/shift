import { afterAll, expect, test } from 'bun:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BOARD } from '../../../core/test/data'
import shift, { type OmpPort } from '../omp'
import { cleanup, scratch } from './scratch'

afterAll(cleanup)

async function project(title: string) {
  const root = await scratch('omp')
  await mkdir(join(root, '.shift'))
  await mkdir(join(root, 'docs'))
  await writeFile(join(root, '.shift/BOARD.md'), BOARD)
  await writeFile(join(root, '.shift/OWNER.md'), '## Group\n- Main secret\n  Permanent main\n- Worker rule\n  Permanent worker\n')
  await writeFile(join(root, '.shift/settings.toml'), '[docs]\ndirs=["docs"]\n')
  await writeFile(join(root, 'docs/example.md'), '---\ndescription: Learn more\n---\n## ' + title + '\n')
  return root
}

function host(cwd: string, mode = 'tui', kind: 'main' | 'sub' = 'main') {
  const entries: { customType: string; data: unknown }[] = []
  const ctx = {
    mode,
    cwd,
    agent: { kind },
    sessionManager: { getSessionId: () => 'one', getBranch: () => entries, getEntries: () => entries },
    ui: { notify() {} },
    getContextUsage: () => ({ tokens: 5000, contextWindow: 100000 }),
  }
  let active = ['another_plugin']
  const tools = new Map<string, Parameters<OmpPort['registerTool']>[0]>()
  const handlers = new Map<string, (event: unknown, context: typeof ctx) => Promise<unknown>>()
  shift({
    on(name, fn) {
      handlers.set(name, fn as (event: unknown, context: typeof ctx) => Promise<unknown>)
    },
    registerTool(tool) {
      tools.set(tool.name, tool)
    },
    registerCommand() {},
    getActiveTools: () => active,
    setActiveTools: async names => {
      active = names
    },
    appendEntry: (customType, data) => {
      entries.push({ customType, data })
    },
  })
  const emit = (name: string, event: unknown = {}) => handlers.get(name)!(event, ctx)
  const prepare = async () =>
    (await emit('before_agent_start', { systemPrompt: ['original'] })) as
      | { systemPrompt: string[]; message?: { content: string } }
      | undefined
  const prompt = async () => (await prepare())?.systemPrompt.join('\n') ?? ''
  const note = async () => (await prepare())?.message?.content ?? ''
  const execute = (name: string, args = {}) => tools.get(name)!.execute('id', args, undefined, undefined, ctx)
  return { ctx, entries, active: () => active, tools, emit, prompt, note, execute }
}

test('OMP exposes memory only, follows the active project and restores the block after host compaction', async () => {
  const h = host(await project('FirstMarker'))
  await h.emit('session_start')
  expect(h.active()).toContain('another_plugin')
  expect(h.active()).toContain('shift_record')
  expect(h.tools.has('shift')).toBeFalse()
  const first = await h.prompt()
  expect(first).toContain('original')
  expect(first).toContain('Shift level 1')
  expect(first).toContain('Main secret')
  expect(first).not.toContain('Worker rule')
  expect(first).toContain('FirstMarker')
  expect(JSON.stringify(await h.execute('shift_status'))).toContain('Shift level 1')
  await writeFile(join(h.ctx.cwd, 'docs/example.md'), '---\ndescription: Learn more\n---\n## ChangedMarker\n')
  expect(await h.prompt()).toBe(first)
  expect(await h.note()).toContain('ChangedMarker')
  await h.emit('session_compact')
  expect(await h.note()).toContain('without your shift')
  expect(await h.note()).toContain('without your shift')
  await h.emit('context', { messages: [] })
  expect(await h.note()).not.toContain('without your shift')
  expect(await h.prompt()).toContain('ChangedMarker')
  h.ctx.cwd = await project('OtherProject')
  const moved = await h.prompt()
  expect(moved).toContain('OtherProject')
  expect(moved).not.toContain('ChangedMarker')
})

test('OMP keeps native tasks and rewound worker sessions restricted', async () => {
  for (const h of [host(await project('Child'), 'print', 'sub'), host(await project('Worker'))]) {
    if (h.ctx.agent.kind === 'main') h.entries.push({ customType: 'shift:worker', data: true })
    await h.emit('session_start')
    await h.emit('session_tree')
    expect(h.active()).toContain('shift_read')
    expect(h.active()).not.toContain('shift_record')
    const block = await h.prompt()
    expect(block).toContain('Worker rule')
    expect(block).not.toContain('Main secret')
    await expect(h.execute('shift_record', { action: 'list' })).rejects.toThrow('main session')
  }
})

test('OMP stays inactive in noninteractive main sessions and preserves unrelated tools', async () => {
  const root = await project('Hidden')
  for (const mode of ['print', 'rpc', 'json', 'acp']) {
    const h = host(root, mode)
    await h.emit('session_start')
    expect(h.active()).toEqual(['another_plugin'])
    expect(await h.prompt()).toBe('')
    await expect(h.execute('shift_start')).rejects.toThrow()
  }
})

test('OMP can start mid-session and closes observations for denied tools', async () => {
  const root = await scratch('omp')
  const h = host(root)
  await h.emit('session_start')
  expect(h.active()).toEqual(['another_plugin', 'shift_start'])
  expect(await h.prompt()).toBe('')
  expect(JSON.stringify(await h.execute('shift_start', { language: 'en' }))).toContain('Shift level 1')
  expect(h.active()).toContain('shift_record')
  await h.prompt()
  await h.emit('tool_call', { toolCallId: 'a', toolName: 'bash' })
  await h.emit('tool_execution_end', { toolCallId: 'a' })
  const tool = { toolName: 'read', toolCallId: 'b', input: {} }
  await h.emit('tool_call', tool)
  await h.emit('tool_result', tool)
  expect(await h.prompt()).toContain('Shift level 1')
})

test('OMP restores filtered context on each revived task request without altering the transcript', async () => {
  const h = host(await project('Revived'), 'print', 'sub')
  await h.emit('session_start')
  expect(await h.emit('before_agent_start', { systemPrompt: [], reason: 'revive' })).toBeUndefined()
  const messages = [{ role: 'user', content: 'Work' }]
  for (const attempt of [1, 2]) {
    const result = JSON.stringify(await h.emit('context', { messages }))
    expect(result).toContain('Worker rule')
    expect(result).not.toContain('Main secret')
    expect(messages).toHaveLength(1)
    if (attempt === 1) await h.emit('session_compact')
  }
})

test('both roles keep the session block across retries and resume, then refresh on clear', async () => {
  for (const worker of [false, true]) {
    const root = await project('Marker')
    const h = host(root)
    if (worker) h.entries.push({ customType: 'shift:worker', data: true })
    const accept = () => h.emit('context', { messages: [] })
    await h.emit('session_start')
    const initial = await h.prompt()
    await accept()
    await writeFile(join(root, '.shift/OWNER.md'), '## Group\n- Changed rule\n  Permanent')
    await h.emit('session_start')
    expect(await h.prompt()).toBe(initial)
    expect(await h.note()).toContain('OWNER.md')
    expect(await h.note()).toContain('OWNER.md')
    await accept()
    await h.emit('session_tree')
    expect(await h.prompt()).toBe(initial)
    expect(await h.note()).not.toContain('OWNER.md')
    await h.emit('session_clear')
    expect(await h.prompt()).toContain('Changed rule')
  }
})

test('revived tasks keep earlier inputs and append worker changes at the original turn', async () => {
  const h = host(await project('Doc'), 'print', 'sub')
  await h.emit('session_start')
  await h.prompt()
  await h.emit('context', { messages: [] })
  await writeFile(join(h.ctx.cwd, '.shift/OWNER.md'), 'New body')
  await h.emit('session_start')
  await h.emit('before_agent_start', { systemPrompt: [], reason: 'revive' })
  const messages = [{ role: 'user', content: 'go' }]
  const run = async () => (await h.emit('context', { messages })) as { messages: unknown[] }
  const seen = await run()
  expect(JSON.stringify(seen.messages.at(-1))).toContain('OWNER.md')
  expect(JSON.stringify(seen)).not.toContain('New body')
  messages.push({ role: 'assistant', content: 'done' })
  expect((await run()).messages.slice(0, seen.messages.length)).toEqual(seen.messages)
})
