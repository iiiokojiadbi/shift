import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BOARD, LETTER } from '../../../core/test/data'
import { describeFixture, writeFixture } from '../../../core/test/project-fixture'
import { nodeStore, toolPath } from '../../../storage/node'
import shift from '../omp'
import type { CompactOptions, Entry, OmpPort } from '../omp/port'
import type { loadTodoSettings } from '../omp/todos'
import { historyRuntime } from './native-history'
import { cleanup, isolateClients, scratch } from './scratch'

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

async function project(title: string) {
  const root = await scratch('omp')
  await mkdir(join(root, '.shift'))
  await mkdir(join(root, 'docs'))
  await writeFixture(join(root, '.shift/board'), BOARD)
  await writeFixture(join(root, '.shift/decisions'), '## Group\n- Main secret\n  Permanent main\n- Worker rule\n  Permanent worker\n')
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\n')
  await writeFixture(join(root, 'docs/example.md'), '---\ndescription: Learn more\n---\n## ' + title + '\n')
  return root
}

function host(
  cwd: string,
  mode = 'tui',
  kind: 'main' | 'sub' = 'main',
  sendUserMessage?: OmpPort['sendUserMessage'],
  settings?: typeof loadTodoSettings,
  markers?: Parameters<typeof shift>[2],
) {
  const entries: Entry[] = []
  const notices: string[] = []
  const ctx = {
    mode,
    compact: undefined as undefined | ((options: CompactOptions) => Promise<void>),
    isIdle: () => true,
    hasPendingMessages: () => false,
    cwd,
    agent: { kind, name: 'main' },
    sessionManager: { getSessionId: () => 'one', getBranch: () => entries, getEntries: () => entries },
    ui: {
      notify(text: string) {
        notices.push(text)
      },
    },
    getContextUsage: () => ({ tokens: 5000, contextWindow: 100000 }),
  }
  let active = ['another_plugin']
  const tools = new Map<string, Parameters<OmpPort['registerTool']>[0]>()
  const handlers = new Map<string, (event: unknown, context: typeof ctx) => Promise<unknown>>()
  const commands = new Map<string, Parameters<OmpPort['registerCommand']>[1]>()
  shift(
    {
      sendUserMessage,
      on(name, fn) {
        handlers.set(name, fn as (event: unknown, context: typeof ctx) => Promise<unknown>)
      },
      registerTool(tool) {
        tools.set(tool.name, tool)
      },
      registerCommand(name, cmd) {
        commands.set(name, cmd)
      },
      getActiveTools: () => active,
      setActiveTools: async names => {
        active = names
      },
      appendEntry: (customType, data) => {
        entries.push({ customType, data })
      },
    },
    settings,
    markers,
  )
  const emit = (name: string, event: unknown = {}) => handlers.get(name)!(event, ctx)
  const prepare = async (prompt = '') =>
    (await emit('before_agent_start', { systemPrompt: ['original'], prompt })) as
      | { systemPrompt: string[]; message?: { customType: string; content: string } }
      | undefined
  const prompt = async () => (await prepare())?.systemPrompt.join('\n') ?? ''
  const note = async () => (await prepare())?.message?.content ?? ''
  const execute = (name: string, args = {}) => tools.get(name)!.execute('id', args, undefined, undefined, ctx)
  return { ctx, entries, notices, prepare, commands, active: () => active, tools, emit, prompt, note, execute }
}

test('OMP exposes memory only, follows the active project and restores the block after host compaction', async () => {
  const h = host(await project('FirstMarker'))
  await describeFixture(h.ctx.cwd, 'docs/example.md', 'First guide.')
  await h.emit('session_start')
  expect(h.active()).toContain('another_plugin')
  expect(h.active()).toContain('shift_record')
  expect(h.active()).not.toContain('shift')
  const first = await h.prompt()
  expect(first).toContain('original')
  expect(first).toContain('Shift Full')
  expect(first).toContain('before the host replaces history')
  expect(first).toContain('Main secret')
  expect(first).not.toContain('Worker rule')
  expect(first).toContain('`example.md` — First guide.')
  expect(first).not.toContain('FirstMarker')
  expect(JSON.stringify(await h.execute('shift_status'))).toContain('Shift Full')
  await writeFixture(join(h.ctx.cwd, 'docs/example.md'), '---\ndescription: Learn more\n---\n## ChangedMarker\n')
  expect(await h.prompt()).toBe(first)
  expect(await h.note()).toContain('ChangedMarker')
  await describeFixture(h.ctx.cwd, 'docs/example.md', 'Revised guide.')
  expect(await h.prompt()).toBe(first)
  await h.emit('session_compact')
  expect(await h.note()).toContain('The host replaced the history')
  expect(await h.note()).toContain('The host replaced the history')
  await h.emit('context', { messages: [] })
  expect(await h.note()).not.toContain('The host replaced the history')
  const restored = await h.prompt()
  expect(restored).toContain('`example.md` — Revised guide.')
  expect(restored).not.toContain('ChangedMarker')
  h.ctx.cwd = await project('OtherProject')
  await describeFixture(h.ctx.cwd, 'docs/example.md', 'Other guide.')
  const moved = await h.prompt()
  expect(moved).toContain('`example.md` — Other guide.')
  expect(moved).not.toContain('Revised guide.')
})

async function unfinishedWait() {
  const root = await project('Old wait')
  const id = JSON.parse(
    await nodeStore.archive!(
      root,
      JSON.stringify({
        action: 'begin',
        key: 'older',
        about: '---\nafter: wait\nresult: pending\n---',
        files: { letter: 'Private letter text', board: BOARD },
      }),
    ),
  )
  expect(id).toBe('s-0000000000000001')
  return { root, id: 's-1' }
}

test('an unfinished wait adds one status note to the first main prompt outside the system prefix', async () => {
  const { root, id } = await unfinishedWait()
  const main = host(root)
  await main.emit('session_start')
  const first = await main.prepare('First')
  expect(first?.systemPrompt.join('')).not.toContain(id)
  expect(first?.message?.content).toContain(`Shift ${id} is pending`)
  expect(first?.message?.content).not.toMatch(/Private letter text|action="take"/)
  await main.emit('context', { messages: [] })
  const retried = (await main.prepare('Retry'))!.message!
  expect(retried.content).toContain(id)
  await main.emit('context', { messages: [retried] })
  expect(await main.note()).not.toContain(id)
  await main.emit('session_start')
  expect(await main.note()).not.toContain(id)
  for (const helper of [host(root, 'print', 'sub'), host(root)]) {
    if (helper.ctx.agent.kind === 'main') helper.entries.push({ customType: 'shift:worker', data: true })
    await helper.emit('session_start')
    const input = JSON.stringify(await helper.prepare('Check'))
    expect(input).toContain('Worker rule')
    expect(input).not.toContain(id)
  }
})

test('a compaction and restart keep the first input checkpoint without restoring the old map', async () => {
  const { root, id } = await unfinishedWait()
  const main = host(root)
  await main.emit('session_start')
  const first = (await main.prepare('First'))!.message!
  expect(first.content).toContain(id)
  await main.emit('context', { messages: [first] })
  const edge = { ...JSON.parse('{"type":"compaction"}'), ...compactEntry }
  main.entries.push(edge)
  await main.emit('session_compact', { compactionEntry: edge })
  await writeFixture(join(root, 'docs/added.md'), '# New')
  const next = host(root)
  next.entries.push(...main.entries)
  await next.emit('session_start')
  const input = await next.prepare('Next input')
  expect(input?.systemPrompt.join('')).toContain('added.md')
  expect(input?.message?.content ?? '').not.toContain(id)
})

test('a manual restore counts as the first accepted input before a later user prompt', async () => {
  const { root, id } = await unfinishedWait()
  let shown = ''
  const main = host(root, 'tui', 'main', async prompt => {
    const message = (await main.prepare(prompt))!.message!
    shown = message.content
    main.entries.push({ ...JSON.parse('{"type":"custom_message"}'), ...message })
    await main.emit('context', { messages: main.entries })
  })
  main.ctx.compact = async () => {}
  await main.emit('session_start')
  await main.commands.get('unshift')!.handler('resume', main.ctx)
  expect(shown).toContain('Private letter text')
  expect(shown).not.toContain('Letter delivery is unconfirmed.')
  expect(await main.note()).not.toContain(id)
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

test('OMP refreshes an incompatible main block even if its capability number still matches', async () => {
  const root = await project('Upgrade')
  const h = host(root)
  h.entries.push({
    customType: 'shift:main-block',
    data: { root, version: 11, level: 1, doctrine: 'Old instructions', files: 'Stale map' },
  })
  await h.emit('session_start')
  const current = await h.prompt()
  expect(current).toContain('Shift Full.')
  expect(current).not.toMatch(/Old instructions|Stale map/)
  const resumed = host(root)
  resumed.entries.push(...h.entries)
  await resumed.emit('session_start')
  expect(await resumed.prompt()).toBe(current)
  expect(resumed.entries.filter(e => e.customType === 'shift:main-block')).toHaveLength(2)
})

test('OMP keeps the current map and retries a queued notice across reloads', async () => {
  const root = await project('BeforeUpgrade')
  const first = host(root)
  await first.emit('session_start')
  const original = await first.prompt()
  await first.emit('context', { messages: [] })
  await writeFixture(join(root, 'docs/example.md'), '## AfterUpgrade\n')
  const second = host(root)
  second.entries.push(...first.entries)
  await second.emit('session_start')
  const started = await second.prepare()
  expect(started?.systemPrompt.join('\n')).toBe(original)
  expect(started?.message?.content).toContain('AfterUpgrade')
  // An incompatible system block cannot cancel an unaccepted document notice.
  const saved = second.entries.findLast(row => row.customType === 'shift:main-block')!.data as { version: number; doctrine: string }
  saved.version = 11
  saved.doctrine = 'Stale instructions'
  const third = host(root)
  third.entries.push(...second.entries)
  await third.emit('session_start')
  expect(await third.note()).toContain('AfterUpgrade')
  await third.emit('context', { messages: [] })
  expect(await third.note()).not.toContain('AfterUpgrade')
})

test('OMP can start mid-session and closes observations for denied tools', async () => {
  const root = await scratch('omp')
  const h = host(root)
  await h.emit('session_start')
  expect(h.active()).toEqual(['another_plugin', 'shift_start'])
  expect(await h.prompt()).toBe('')
  await writeFixture(join(root, 'quickstart.txt'), 'First steps')
  const started = JSON.stringify(await h.execute('shift_start', { language: 'en', sources: ['quickstart.txt', 'docs'] }))
  expect(started).toContain('Shift Full')
  expect(started).toContain('before the host replaces history')
  expect(started).toContain('quickstart.txt')
  expect(h.active()).toContain('shift_record')
  const write = { toolName: 'write', toolCallId: 'start-write', input: { path: 'docs/new.md', content: '# New' } }
  await h.emit('tool_call', write)
  await mkdir(join(root, 'docs'), { recursive: true })
  await writeFixture(join(root, 'docs/new.md'), write.input.content)
  expect(JSON.stringify(await h.emit('tool_result', { ...write, isError: false }))).toContain('New: docs/new.md')
  const resumed = host(root)
  resumed.entries.push(...h.entries)
  await resumed.emit('session_start')
  await resumed.prompt()
  const read = { toolName: 'read', toolCallId: 'after-start', input: { path: write.input.path } }
  await resumed.emit('tool_call', read)
  expect(JSON.stringify((await resumed.emit('tool_result', { ...read, isError: false })) ?? '')).not.toContain('No navigation hints')
  await h.prompt()
  await h.emit('tool_call', { toolCallId: 'a', toolName: 'bash' })
  await h.emit('tool_execution_end', { toolCallId: 'a' })
  const tool = { toolName: 'read', toolCallId: 'b', input: {} }
  await h.emit('tool_call', tool)
  await h.emit('tool_result', tool)
  expect(await h.prompt()).toContain('Shift Full')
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
    await writeFixture(join(root, '.shift/decisions'), '## Group\n- Changed rule\n  Permanent')
    await h.emit('session_start')
    expect(await h.prompt()).toBe(initial)
    expect(await h.note()).toContain('decisions')
    expect(await h.note()).toContain('decisions')
    await accept()
    await h.emit('session_tree')
    expect(await h.prompt()).toBe(initial)
    expect(await h.note()).not.toContain('decisions')
    await h.emit('session_clear')
    expect(await h.prompt()).toContain('Changed rule')
  }
})

test('revived tasks keep earlier inputs and append worker changes at the original turn', async () => {
  const h = host(await project('Doc'), 'print', 'sub')
  await h.emit('session_start')
  await h.prompt()
  await h.emit('context', { messages: [] })
  await writeFixture(join(h.ctx.cwd, '.shift/decisions'), 'New body')
  await h.emit('session_start')
  await h.emit('before_agent_start', { systemPrompt: [], reason: 'revive' })
  const messages = [{ role: 'user', content: 'go' }]
  const run = async () => (await h.emit('context', { messages })) as { messages: unknown[] }
  const seen = await run()
  expect(JSON.stringify(seen.messages.at(-1))).toContain('decisions')
  expect(JSON.stringify(seen)).not.toContain('New body')
  messages.push({ role: 'assistant', content: 'done' })
  expect((await run()).messages.slice(0, seen.messages.length)).toEqual(seen.messages)
})

async function until(ready: () => boolean) {
  await expect.poll(ready, { interval: 10, timeout: 3000 }).toBe(true)
}

const compactEntry = { id: 'replacement', summary: 'new history', firstKeptEntryId: 'kept' }
const stop = () => ({
  signal: new AbortController().signal,
  session_id: 'fresh-provider-session',
  last_assistant_message: { stopReason: 'stop' },
})

async function terminal(commands = true, hostMethod?: string, settings?: typeof loadTodoSettings) {
  const root = await project('Topic')
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=[]\n')
  await writeFixture(join(root, '.shift/letter'), LETTER, { session: 'omp:one' })
  const sent: string[] = []
  const h = host(
    root,
    'tui',
    'main',
    commands
      ? async text => {
          sent.push(text)
        }
      : undefined,
    settings,
  )
  const calls: CompactOptions[] = []
  const replace = async (method?: string, fromExtension = false) => {
    const entry = { ...compactEntry, ...(method ? { method } : {}), id: 'replacement-' + h.entries.length }
    h.entries.push({ ...JSON.parse('{"type":"compaction"}'), ...entry })
    await h.emit('session_compact', { compactionEntry: entry, fromExtension })
  }
  h.ctx.compact = async options => {
    calls.push(options)
    await replace(hostMethod)
    options.onComplete(compactEntry)
  }
  await h.emit('session_start')
  const request = (after = 'wait') => h.execute('shift', { review: 'no_changes_needed', after })
  const end = async () => {
    await h.emit('session_stop', stop())
    await h.emit('agent_end')
  }
  const parked = () => until(() => h.entries.some(e => e.customType === 'shift:wait'))
  const record = async () => JSON.parse(await nodeStore.archive!(root, JSON.stringify({ action: 'read', id: 's-0000000000000001' })))
  const commit = (message: { customType: string; content: string }) =>
    h.entries.push({ ...JSON.parse('{"type":"custom_message"}'), ...message })
  return { ...h, sent, calls, request, end, parked, record, commit, replace }
}

test.each(['handoff', 'soft', 'remote'])(
  'OMP restores a %s snapshot without starting a turn or asking for another compact',
  async method => {
    const h = await terminal()
    await h.replace(method)
    const saved = await h.record()
    expect(saved.state).toBe('complete')
    expect(saved.about).toContain('after: native')
    expect(saved.files.letter).toBe(LETTER)
    expect(saved.receipt).toBeUndefined()
    expect(h.entries.some(e => e.customType === 'shift:wait')).toBe(false)
    const cue = JSON.stringify(await h.emit('context', { messages: [] }))
    expect(cue).toContain('If no letter accompanies')
    expect(cue).not.toContain('HOLD-THIS')
    await h.emit('session_start')
    const first = (await h.prepare())!.message!
    expect(first.content).toContain('HOLD-THIS')
    expect(first.content).toContain(BOARD.trim())
    await h.emit('context', { messages: [] })
    const retry = (await h.prepare())!.message!
    expect(retry.content).toContain('HOLD-THIS')
    h.commit(retry)
    await h.emit('context', { messages: h.entries })
    expect(await h.note()).not.toContain('HOLD-THIS')
    await h.emit('session_start')
    expect(await h.note()).not.toContain('HOLD-THIS')
    expect(h.notices.join('')).not.toContain('HOLD-THIS')
    expect(h.calls).toEqual([])
    expect(h.sent).toEqual([])
  },
)
test('a late OMP replacement and a dropped tool result cannot consume the new snapshot', async () => {
  const h = await terminal()
  await h.replace('handoff')
  await h.emit('session_compact', { compactionEntry: { ...compactEntry, id: 'old' } })
  const read = { toolName: 'read', toolCallId: 'x', input: { path: 'notes.md' } }
  await h.emit('tool_call', read)
  const tool = JSON.stringify(await h.emit('tool_result', { ...read, isError: false }))
  expect(tool).toContain('If no letter accompanies')
  expect(tool).not.toContain('HOLD-THIS')
  await h.emit('session_start')
  expect(await h.note()).toContain('HOLD-THIS')
})

test('an old compaction after a clear cannot interrupt a new wait', async () => {
  const h = await terminal()
  await h.replace('soft')
  const edge = h.entries.find(e => e.id?.startsWith('replacement-'))!
  h.entries.push(JSON.parse('{"type":"reset_boundary","id":"reset"}'))
  await h.emit('session_clear')
  await h.execute('shift_record', { name: 'letter', action: 'replace', revision: 'new', lines: 'all', replacement: LETTER })
  await h.request()
  await h.emit('session_compact', { compactionEntry: edge })
  await h.end()
  await h.parked()
  expect(h.calls).toHaveLength(1)
})

test('a manual restore wins over passive recovery of the same shift', async () => {
  const h = await terminal()
  await h.replace('soft')
  await h.commands.get('unshift')!.handler('', h.ctx)
  const restored = (await h.prepare(h.sent[0]))!.message!
  expect(restored.content.match(/HOLD-THIS/g)).toHaveLength(1)
  h.commit(restored)
  await h.emit('context', { messages: h.entries })
  expect(await h.note()).not.toContain('HOLD-THIS')
})

test.each(['board', 'letter'])('OMP refuses a stale native snapshot after a %s edit', async name => {
  const h = await terminal()
  await h.replace('soft')
  await writeFixture(join(h.ctx.cwd, '.shift', name), name === 'letter' ? LETTER.replace('HOLD-THIS', 'later') : BOARD + '\n- Change', {
    session: 'omp:one',
  })
  const hint = await h.note()
  expect(hint).toContain('shift_read(name="board")')
  expect(hint).not.toContain('HOLD-THIS')
  expect(h.calls).toEqual([])
  expect(h.sent).toEqual([])
})

test('OMP preparation leaves an explicit wait available without prompt submission', async () => {
  const h = await terminal(false)
  Object.assign(h.ctx, { getContextBreakdown: async () => ({ contextWindow: 100000, thresholdTokens: 25000 }) })
  const text = (result: unknown) => (result as { content: { text: string }[] }).content.map(part => part.text).join('\n')
  const output = text(await h.execute('shift', { action: 'prepare' }))
  expect(output).toContain('~20000 tokens')
  expect(output).not.toContain('after="continue"')
  expect(h.tools.get('shift')?.parameters).toMatchObject({ properties: { after: { enum: ['wait'] } } })
  expect(h.tools.get('shift')?.description).not.toContain('continue')
  expect(text(await h.execute('shift_guide'))).not.toContain('after="continue"')
  expect(await h.prompt()).not.toContain('after="continue"')
  await h.end()
  expect(h.calls).toHaveLength(0)
  await expect(h.request('continue')).rejects.toThrow('wait')
  expect(JSON.stringify(await h.request())).toContain('Shift accepted')
})

test('range reads use slash-separated project keys on drives and shares without accepting other roots', () => {
  const root = 'C:\\project'
  expect(toolPath(root, 'docs\\a.md')).toBe(root + '/docs/a.md')
  expect(toolPath(root, 'c:/project/docs/a.md')).toBe(root + '/docs/a.md')
  expect(toolPath(root, '..\\docs\\a.md')).toBeUndefined()
  expect(toolPath(root, 'D:\\project\\docs\\a.md')).toBeUndefined()
  const unc = '\\\\server\\share\\repo'
  expect(toolPath(unc, unc + '\\docs\\x.md')).toBe(unc + '/docs/x.md')
  expect(toolPath('/p', '/p2/docs/x.md')).toBeUndefined()
  expect(toolPath('/p', 'docs/a\\b.md')).toBe('/p/docs/a\\b.md')
})

test('OMP range reads, nested results and Shift batches are quiet until a document changes', async () => {
  const root = await project('Range')
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\n')
  const h = host(root)
  await h.emit('session_start')
  const prefix = await h.prompt()
  const path = 'docs/example.md'
  const result = async (toolName: string, isError = false) => {
    const event = { toolName, toolCallId: 'id', input: { path: path + ':2-3:raw' } }
    await h.emit('tool_call', event)
    return JSON.stringify((await h.emit('tool_result', { ...event, isError })) ?? '')
  }
  expect(await result('read', true)).not.toContain('navigation hints:')
  expect(await result('bash')).not.toContain('navigation hints:')
  const parent = { toolName: 'parallel', toolCallId: 'batch', input: {} }
  await h.emit('tool_call', parent)
  await h.emit('tool_result', {
    toolName: 'read',
    input: { path: path + ':raw:1-3' },
    toolCallId: 'one',
    parentToolCallId: 'batch',
    isError: false,
  })
  expect(await h.emit('tool_result', { ...parent, isError: false })).toBeUndefined()
  expect(await result('read')).not.toContain('navigation hints:')
  const blocked = { toolCallId: 'blocked', toolName: 'bash', input: {} }
  for (let i = 0; i < 2; i++) {
    await h.emit('tool_call', blocked)
    expect(await result('read')).not.toContain('navigation hints:')
    await h.emit('tool_execution_end', blocked)
  }
  expect(await result('read')).not.toContain('navigation hints:')
  expect(JSON.stringify(h.entries)).not.toContain('["docs/example.md","read"]')
  expect(JSON.stringify(await h.execute('shift_read', { reads: [{ path }, { path }] }))).not.toContain('navigation hints:')
  await h.emit('tool_call', parent)
  for (const file of ['docs/ours.md', 'docs/replaced.md']) {
    const content = '# Ours'
    await writeFixture(join(root, file), content)
    await h.emit('tool_result', {
      toolName: 'write',
      input: { path: file, content },
      toolCallId: file,
      parentToolCallId: 'batch',
      isError: false,
    })
  }
  await writeFixture(join(root, 'docs/replaced.md'), '# Another author')
  const combined = JSON.stringify(await h.emit('tool_result', { ...parent, isError: false }))
  expect(combined).toContain('New: docs/ours.md')
  expect(combined).not.toContain('`docs/ours.md` (new)')
  expect(combined).toContain('`docs/replaced.md` (new)')
  expect(await h.prompt()).toBe(prefix)
  h.ctx.compact = async () => {}
  await h.emit('session_start')
  expect(await h.prompt()).toContain('Shift Full + Exp')
  expect(await result('read')).not.toContain('navigation hints:')
  h.entries.push(JSON.parse('{"type":"compaction"}'))
  await h.emit('session_compact')
  await h.emit('session_start')
  await h.prompt()
  expect(await result('read')).not.toContain('navigation hints:')
})

test('OMP without prompt submission waits after clear, retries an uncommitted offer and confirms only the exact branch message', async () => {
  const h = await terminal(false)
  h.entries.push(JSON.parse('{"type":"reset_boundary"}'))
  await h.emit('session_clear')
  expect(h.active()).toContain('shift')
  await expect(h.request()).rejects.toThrow('No letter found')
  await h.execute('shift_record', { action: 'replace', name: 'letter', revision: 'new', lines: 'all', replacement: LETTER })
  await expect(h.request('continue')).rejects.toThrow('wait')
  await h.request()
  await h.end()
  await h.parked()
  expect(h.calls).toHaveLength(1)
  expect(h.calls[0]?.internalGuidance).toContain('HOLD-THIS')
  expect(h.calls[0]?.suppressContinuation).toBe(true)
  const first = (await h.prepare())!.message!
  expect(first.content).toContain('You shifted and waited')
  await h.emit('context', { messages: [] })
  h.commit({ ...first, content: first.content + 'changed' })
  await h.emit('session_start')
  expect((await h.record()).receipt).toBeUndefined()
  const retry = (await h.prepare())!.message!
  expect(retry.content).toContain('HOLD-THIS')
  h.commit(retry)
  await h.emit('session_start')
  expect((await h.record()).receipt).toBeDefined()
  expect(await h.note()).not.toContain('HOLD-THIS')
})

test('one accepted wait parks a fresh block across the terminal flush', async () => {
  const h = await terminal()
  await writeFixture(join(h.ctx.cwd, '.shift/workspace-id'), '3ae6434e-2939-48f5-bc7d-f64660177371')
  await h.prompt()
  const run = h.ctx.compact!
  let release!: () => void
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  h.ctx.compact = async options => {
    await run(options)
    await gate
  }
  const results = await Promise.allSettled([h.request('wait'), h.request()])
  expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected'])
  expect(h.entries.filter(e => e.customType === 'shift:channel')).toHaveLength(1)
  await h.emit('agent_end', { willContinue: true })
  expect(h.calls).toHaveLength(0)
  await h.end()
  await h.parked()
  expect(h.sent).toHaveLength(0)
  await writeFixture(join(h.ctx.cwd, '.shift/decisions'), '- New owner rule\n  Permanent\n')
  release()
  const seen = (await h.prepare('Owner input'))!
  expect(seen.systemPrompt.join('')).toContain('New owner rule')
  expect(seen.message?.content).toContain('You shifted and waited')
  const entry = await h.record()
  expect(entry.id).toBe('s-0000000000000001')
  expect(seen.message?.content).toContain('<letter shift="s-1">')
  const start = JSON.parse(
    await nodeStore.archive!(h.ctx.cwd, JSON.stringify({ action: 'context-start', shift: entry.id, initial: entry.initial })),
  )
  expect(start.continuation).toContain('You shifted and waited')
  expect(seen.message?.content).toContain(start.continuation)
  expect(start.files).toContain('New owner rule')
  h.commit(seen.message!)
  await h.request()
  expect((await h.record()).receipt).toBeDefined()
  expect(h.sent).toHaveLength(0)
})

test.each([
  ['soft', 'wait'],
  ['handoff', 'wait'],
  ['remote', 'wait'],
  ['other', 'wait'],
])('OMP chooses %s and delivers one letter on %s', async (method, after) => {
  const h = await terminal(true, method)
  await h.request(after)
  await h.end()
  await h.parked()
  expect(h.calls).toHaveLength(1)
  expect(h.calls[0]).not.toHaveProperty('mode')
  expect(h.calls[0]!.suppressContinuation).toBe(true)
  expect(h.calls[0]!.internalGuidance).toContain('HOLD-THIS')
  expect((await h.record()).state).toBe('complete')
  expect(h.sent).toHaveLength(0)
  const { message } = (await h.prepare(h.sent[0]))!
  expect(message!.content.match(/<letter shift=/g)).toHaveLength(1)
  expect(message!.content).toContain('HOLD-THIS')
  h.commit(message!)
  await h.emit('context', { messages: h.entries })
  expect(await h.note()).not.toContain('HOLD-THIS')
})

test.each(['extension', 'different cut', 'two replacements', 'error after replacement'])(
  'an ambiguous replacement stays unconfirmed on %s',
  async scenario => {
    const h = await terminal()
    h.ctx.compact = async options => {
      await h.replace('handoff', scenario === 'extension')
      if (scenario === 'two replacements') await h.replace('soft')
      if (scenario === 'error after replacement') return options.onError(new Error('cancelled'))
      options.onComplete(scenario === 'different cut' ? { ...compactEntry, firstKeptEntryId: 'other' } : compactEntry)
    }
    await h.request('wait')
    await h.end()
    await h.parked()
    expect((await h.record()).state).toBe('unsettled')
    expect(h.sent).toEqual([])
    expect(await h.note()).toContain('unconfirmed shift')
  },
)

test.each(['wait'])('a queued prompt during cleanup gets the recovery notice before %s returns', async after => {
  const h = await terminal()
  let queued: string | undefined
  h.ctx.compact = async options => {
    h.calls.push(options)
    h.ctx.getContextUsage = () => ({ tokens: 1200, contextWindow: 100000 })
    options.onComplete(compactEntry)
    // OMP can wait for a queued command to start a prompt before compact returns.
    queued = await h.note()
  }
  await h.request(after)
  await h.end()
  await until(() => queued !== undefined)
  expect(queued).toContain('unconfirmed shift')
  expect(queued).not.toContain('<letter shift=')
  expect(await h.record()).toMatchObject({ state: 'unsettled', files: { letter: LETTER } })
  expect(h.calls).toHaveLength(1)
  expect(h.sent).toEqual([])
})

test.each(['tool', 'replacement', 'tool then replacement'])(
  'a resumed run releases pending on %s and allows a fresh shift',
  async event => {
    const h = await terminal()
    const mark = { annotation: 'new', replacement: 'Before handoff.' }
    const preview = await h.execute('shift_record', { action: 'prepare', ...mark })
    const revision = JSON.stringify(preview).match(/n-[0-9a-f-]+:[0-9a-f]+/)![0]
    await h.execute('shift_record', { action: 'annotate', ...mark, revision })
    await h.request('wait')
    await h.emit('agent_end', { willContinue: true })
    expect((await h.record()).state).toBe('pending')
    if (event !== 'replacement') {
      await Promise.all(['read', 'bash'].map(toolName => h.emit('tool_call', { toolName, toolCallId: toolName, input: {} })))
    }
    if (event !== 'tool') await h.replace('handoff')
    const saved = await h.record()
    expect(saved.state).toBe('failed')
    expect(saved.files.letter).toBe(LETTER)
    expect(saved.about).toContain(event === 'replacement' ? 'replaced the history' : 'continued working')
    const notice = (await h.prepare())!.message!
    expect(notice.content).toContain('board and working letter')
    expect(notice.content).not.toContain('history is whole')
    h.commit(notice)
    await h.emit('context', { messages: h.entries })
    expect(h.calls).toHaveLength(0)
    expect(h.sent).toHaveLength(0)
    await h.request('wait')
    await h.end()
    expect(h.sent).toHaveLength(0)
    await until(() => h.entries.some(row => row.customType === 'shift:wait' && JSON.stringify(row.data).includes('s-0000000000000002')))
    const history = JSON.parse(await nodeStore.archive!(h.ctx.cwd, JSON.stringify({ action: 'list', key: 'activity' })))
    expect(history.entries.at(-1).stats.created).toBe(event === 'tool' ? 1 : 0)
    expect(h.calls[0]).not.toHaveProperty('mode')
  },
)

const textEnd = { message: { stopReason: 'stop', content: [] } }
const editTodos = (...statuses: string[]) => ({
  customType: 'user_todo_edit',
  data: { phases: [{ tasks: statuses.map(status => ({ status })) }] },
})

async function todoTerminal() {
  const config = { scoped: true, enabled: true, saved: 3, runtime: undefined as number | undefined }
  const writes: (number | undefined)[] = []
  const scope = { getCwd: (): string => h.ctx.cwd, ownOverrideValue: () => config.runtime }
  const settings: NonNullable<Awaited<ReturnType<typeof loadTodoSettings>>> = {
    findScopedSettings: cwd => (config.scoped || cwd ? scope : undefined),
    reminders: { get: () => config.enabled },
    limit: {
      get: () => config.runtime ?? config.saved,
      override(target, value) {
        expect(target).toBe(scope)
        writes.push(value)
        config.runtime = value
      },
      clearOverride(target) {
        expect(target).toBe(scope)
        writes.push(undefined)
        config.runtime = undefined
      },
    },
  }
  const h = await terminal(true, undefined, async () => settings)
  h.active().push('todo')
  return { ...h, config, writes, limit: settings.limit, scope }
}

test.each(['wait'])('an open todo survives %s and accompanies only the delivered letter', async after => {
  const h = await todoTerminal()
  const phases = [{ tasks: [{ content: 'carry work', status: 'in_progress' }] }]
  const result = (op: string, isError = false) => ({
    message: { role: 'toolResult', toolName: 'todo', isError, details: { op, phases: op === 'init' ? phases : [] } },
  })
  h.entries.push(result('init'), result('view'), result('done', true))
  const runtime = 5
  h.config.runtime = runtime
  await h.emit('assistant_message', textEnd)
  expect(JSON.stringify(await h.request(after))).toContain('Shift accepted')
  await h.emit('assistant_message', { message: { stopReason: 'toolUse' } })
  await h.emit('assistant_message', { message: { stopReason: 'stop', content: [JSON.parse('{"type":"toolCall"}')] } })
  expect(h.writes).toEqual([])
  expect(await h.emit('assistant_message', textEnd)).toBeUndefined()
  expect(h.config.runtime).toBe(-0)
  expect(h.active()).toContain('todo')
  await h.emit('session_stop', stop())
  expect(h.writes).toEqual([-0, runtime])
  await h.emit('agent_end')
  await h.parked()
  await h.emit('session_start')
  expect(h.sent.length).toBe(0)
  expect(h.sent.join('')).not.toContain('todo view')
  expect(h.calls).toHaveLength(1)
  expect(h.calls[0]!.internalGuidance).not.toContain('todo view')
  expect((await h.record()).files.letter).toBe(LETTER)
  const first = (await h.prepare(h.sent[0]))!
  expect(first.systemPrompt.join('')).not.toContain('todo view')
  expect(first.message!.content.match(/todo view/g)).toHaveLength(1)
  expect(first.message!.content).toContain('HOLD-THIS')
  expect(first.message!.content).not.toContain('carry work')
  h.commit({ ...first.message!, content: first.message!.content.replace('todo view', '') })
  const retry = (await h.prepare())!.message!
  expect(retry.content.match(/todo view/g)).toHaveLength(1)
  h.commit(retry)
  await h.emit('session_start')
  expect(await h.note()).not.toContain('todo view')
  expect((await h.record()).receipt).toBeDefined()
  expect(phases[0]!.tasks[0]!.status).toBe('in_progress')
  expect(h.writes).toEqual([-0, runtime])
})

test.each(['agent_end', 'session_shutdown', 'session_switch', 'session_clear', 'session_tree', 'session_branch', 'session_compact'])(
  'restore the stop reminder on %s without session_stop',
  async event => {
    const h = await todoTerminal()
    h.entries.push(editTodos('pending'))
    await h.request()
    await h.emit('assistant_message', textEnd)
    expect(h.config.runtime).toBe(-0)
    await h.emit(event, { willContinue: true })
    expect(h.writes).toEqual([-0, undefined])
    expect(h.calls).toHaveLength(0)
    expect(h.sent).toEqual([])
  },
)

test.each([true, false])('preserve a new zero set by another extension (clear first: %s)', async clear => {
  const h = await todoTerminal()
  h.entries.push(editTodos('pending'))
  await h.request()
  await h.emit('assistant_message', textEnd)
  expect(h.config.runtime).toBe(-0)
  if (clear) h.limit.clearOverride(h.scope)
  h.limit.override(h.scope, 0)
  await h.end()
  await h.parked()
  expect(h.config.runtime).toBe(0)
  expect(h.writes).toEqual(clear ? [-0, undefined, 0] : [-0, 0])
})

test('changes to reminders during a stop survive cleanup and a failed shift has no todo prompt', async () => {
  const h = await todoTerminal()
  h.entries.push(editTodos('pending'))
  await h.request()
  await h.emit('assistant_message', textEnd)
  h.limit.override(h.scope, 2)
  await h.emit('agent_end', { willContinue: true })
  expect(h.config.runtime).toBe(2)
  await h.emit('assistant_message', textEnd)
  h.config.enabled = false
  await h.emit('agent_end')
  await h.parked()
  expect(h.writes).toEqual([-0, 2, -0, 2])
  expect(h.config.enabled).toBe(false)
  expect(await h.note()).not.toContain('todo view')
})

test.each(['disabled', 'zero', 'closed', 'inactive', 'edited', 'unscoped'])(
  'consult the current todo list with %s reminders or tasks',
  async scenario => {
    const h = await todoTerminal()
    h.entries.push(editTodos('pending'))
    if (scenario === 'disabled') h.config.enabled = false
    if (scenario === 'unscoped') h.config.scoped = false
    if (scenario === 'zero') h.config.saved = 0
    if (scenario === 'inactive') h.active().splice(h.active().indexOf('todo'), 1)
    await h.request()
    if (scenario === 'closed') h.entries.push(editTodos('completed', 'abandoned'))
    await h.emit('assistant_message', textEnd)
    if (scenario === 'edited') h.config.saved = 4
    await h.end()
    await h.parked()
    if (scenario === 'edited') {
      expect(h.writes).toEqual([-0, undefined])
      expect(h.config.saved).toBe(4)
      h.entries.push(editTodos())
    } else expect(h.writes).toEqual([])
    const note = await h.note()
    expect(note).toContain('HOLD-THIS')
    expect(note.includes('todo view')).toBe(['disabled', 'zero', 'unscoped'].includes(scenario))
  },
)

test('a parallel todo can still be waiting on an earlier call when shift reads a closed list', async () => {
  const h = await terminal()
  h.active().push('todo')
  const toolCalls = [{ name: 'bash' }, { name: 'todo' }, { name: 'shift' }]
  const ctx = { ...h.ctx, toolContext: { toolCall: { toolCalls } } }
  const args = { review: 'updated', after: 'wait' }
  const nested = await h.emit('tool_call', { toolName: 'shift', toolCallId: 'inner', parentToolCallId: 'eval', input: args })
  expect(nested).toMatchObject({ block: true, reason: expect.stringContaining('directly') })
  await expect(h.tools.get('shift')!.execute('shift', args, undefined, undefined, ctx)).rejects.toThrow('todo')
  h.entries.push(editTodos('pending'))
  await h.request('wait')
  await h.emit('assistant_message', textEnd)
  await h.end()
  expect(h.sent).toHaveLength(0)
  await h.parked()
  expect(await h.note()).toContain('<letter shift="s-1">')
})

test.each(['stop', 'escape'])('local input without a prompt does not invent an owner message on %s', async outcome => {
  const h = await terminal()
  await h.request('wait')
  await h.emit('input', { source: 'interactive', text: '/shift-tasks' })
  if (outcome === 'escape') await h.emit('agent_end')
  else {
    await h.end()
    await h.parked()
  }
  const note = await h.note()
  const reason = outcome === 'escape' ? 'the turn was aborted' : 'conversation changed'
  expect((await h.record()).about).toContain(reason)
  expect(note).toContain(reason)
  expect(note).not.toContain('Review the input')
  expect(h.calls).toHaveLength(0)
  expect(h.sent).toEqual([])
})

test('a steer supersedes a pending shift on the incoming prompt and a fresh retry delivers only the updated letter', async () => {
  const h = await terminal()
  await h.prompt()
  await h.request('wait')
  await h.emit('agent_end', { willContinue: true })
  await h.emit('input', { source: 'interactive' })
  const incoming = (await h.prepare('Report from a worker'))!.message!
  expect(incoming.content).toContain('new input')
  expect(incoming.content).not.toContain('HOLD-THIS')
  h.commit(incoming)
  expect((await h.record()).about).toContain('not shifted: new input')
  expect(h.notices.filter(text => text.includes('not made'))).toHaveLength(1)
  expect(h.notices.join(' ')).not.toMatch(/aborted|interrupted|did not start/)
  expect(h.calls).toHaveLength(0)
  expect(h.sent).toEqual([])
  await writeFixture(join(h.ctx.cwd, '.shift/letter'), LETTER.replace('HOLD-THIS', 'Revised after input'), { session: 'omp:one' })
  await h.request('wait')
  await h.end()
  expect(h.sent).toHaveLength(0)
  await until(() => h.entries.some(row => row.customType === 'shift:wait' && JSON.stringify(row.data).includes('s-0000000000000002')))
  const delivered = (await h.prepare(h.sent[0]))!.message!
  expect(delivered.content).toContain('Revised after input')
  expect(delivered.content).not.toContain('HOLD-THIS')
  h.commit(delivered)
  await h.end()
  expect(await h.note()).not.toContain('Revised after input')
  expect(h.calls).toHaveLength(1)
})

test('user input during replacement gets the letter even when the terminal waits for prompt preparation', async () => {
  const h = await terminal()
  const run = h.ctx.compact!
  let message = ''
  h.ctx.compact = async options => {
    await h.emit('input', { source: 'interactive' })
    await run(options)
    message = await h.note()
  }
  await h.request('wait')
  await h.end()
  await until(() => !!message)
  expect(message).toContain('HOLD-THIS')
  expect(h.sent).toHaveLength(0)
})

for (const scenario of ['aborted', 'input', 'cancelled', 'unmatched', 'foreign', 'late'] as const) {
  test('no wake or successful shift on ' + scenario, async () => {
    const h = await terminal()
    if (scenario === 'cancelled') h.ctx.compact = async opts => opts.onError(new Error('cancelled'))
    if (scenario === 'unmatched') h.ctx.compact = async opts => opts.onComplete(compactEntry)
    if (scenario === 'foreign')
      h.ctx.compact = async opts => {
        await h.replace()
        opts.onComplete({ ...compactEntry, summary: 'different' })
      }
    if (scenario === 'late')
      h.ctx.compact = async opts => {
        h.calls.push(opts)
      }
    await h.request('wait')
    if (scenario === 'aborted') await h.emit('agent_end')
    else {
      await h.end()
      if (scenario === 'input') await h.emit('input', { source: 'interactive' })
    }
    await h.parked()
    if (scenario === 'late') h.calls[0]!.onComplete(compactEntry)
    if (scenario === 'input' || scenario === 'aborted') expect(h.calls).toHaveLength(0)
    expect((await h.record()).state).not.toBe('complete')
    expect(h.sent).toHaveLength(0)
    expect(h.notices.join(' ')).not.toContain('the next turn did not start')
    expect(await h.note()).toContain(['foreign', 'unmatched', 'late'].includes(scenario) ? 'unconfirmed shift' : 'was not made')
  })
}

test('a truncated digest keeps the history and gives recovery steps before a single successful retry', async () => {
  const h = await terminal()
  const complete = h.ctx.compact!
  h.ctx.compact = async options => {
    options.onError(new Error('Summarization failed: model output ended incomplete (stopReason: length)'))
  }
  await h.request('wait')
  await h.end()
  await h.parked()
  const saved = await h.record()
  expect(saved.state).toBe('failed')
  expect(saved.files['letter']).toBe(LETTER)
  expect(h.sent).toEqual([])
  expect(h.notices.filter(text => text.includes('stopReason: length'))).toHaveLength(1)
  expect(h.notices.join(' ')).not.toContain('the next turn did not start')
  const failure = (await h.prepare())!.message!
  expect(failure.content).toContain('compaction.summaryMaxTokens')
  expect(failure.content).not.toContain('HOLD-THIS')
  h.commit(failure)
  h.ctx.compact = complete
  await h.request('wait')
  await h.end()
  expect(h.sent).toHaveLength(0)
  await until(() => h.entries.some(row => row.customType === 'shift:wait' && JSON.stringify(row.data).includes('s-0000000000000002')))
  const delivery = (await h.prepare(h.sent[0]))!.message!
  expect(delivery.content).toContain('HOLD-THIS')
  expect(delivery.content).not.toContain('stopReason: length')
  h.commit(delivery)
  await h.end()
  expect(await h.note()).not.toContain('HOLD-THIS')
})

test('failed settlement survives restart as a warning, even with a confirmed replacement', async () => {
  const h = await terminal()
  const archive = nodeStore.archive!
  try {
    nodeStore.archive = async (root, raw) => {
      const data = JSON.parse(raw)
      if (data.action === 'finish' && data.state === 'complete') throw Error('No storage')
      return archive(root, raw)
    }
    await h.request('wait')
    await h.end()
    await h.parked()
  } finally {
    nodeStore.archive = archive
  }
  await h.emit('session_start')
  expect(await h.note()).toContain('could not hand your records back')
  expect(h.sent).toHaveLength(0)
})

test('the next prompt waits for a receipt still being saved by agent_end', async () => {
  const h = await terminal()
  await h.request()
  await h.end()
  await h.parked()
  h.commit((await h.prepare())!.message!)
  const archive = nodeStore.archive!
  let entered = false
  let release!: () => void
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  try {
    nodeStore.archive = async (root, raw) => {
      if (JSON.parse(raw).action === 'received') {
        entered = true
        await gate
      }
      return archive(root, raw)
    }
    await h.emit('agent_end')
    await until(() => entered)
    const next = h.note()
    await Bun.sleep(100)
    release()
    expect(await next).not.toContain('HOLD-THIS')
  } finally {
    release()
    nodeStore.archive = archive
  }
})

test('cancelled writes leave the branch and archive alone while queued', async () => {
  const h = await terminal()
  const controller = new AbortController()
  const first = h.execute('shift_history', { action: 'list' })
  const cancelled = h.tools
    .get('shift')!
    .execute('second', { review: 'no_changes_needed', after: 'wait' }, controller.signal, undefined, h.ctx)
  controller.abort()
  await first
  await expect(cancelled).rejects.toThrow()
  expect(h.entries.some(entry => entry.customType === 'shift:channel')).toBe(false)
})

test('the old branch cannot wake or publish its checkpoint after navigation', async () => {
  const h = await terminal()
  const run = h.ctx.compact!
  let release!: () => void
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  h.ctx.compact = async options => {
    await run(options)
    await gate
  }
  await h.request('wait')
  await h.end()
  await h.parked()
  const prior = h.entries.splice(0)
  await h.emit('session_tree', { oldLeafId: 'previous', newLeafId: 'earlier' })
  release()
  expect(await h.note()).not.toContain('HOLD-THIS')
  expect(h.sent).toHaveLength(0)
  h.entries.splice(0, h.entries.length, ...prior)
  await h.emit('session_tree')
  expect(await h.note()).toContain('HOLD-THIS')
})

test('manual restore clears a rewound copy only after the transcript records its exact message', async () => {
  const h = await terminal()
  await h.request()
  await h.end()
  await h.parked()
  const cut = h.entries.length
  h.commit((await h.prepare())!.message!)
  await h.emit('session_start')
  expect((await h.record()).receipt).toBeDefined()
  h.entries.splice(cut)
  await h.emit('session_tree')
  let text = ''
  expect((await h.record()).id).toBe('s-0000000000000001')
  const second = host(h.ctx.cwd, 'tui', 'main', async prompt => {
    expect(prompt).toContain('matches s-1.')
    expect(prompt).toContain('owner words')
    const message = (await second.prepare(prompt))!.message!
    text = message.content
    second.entries.push({ ...JSON.parse('{"type":"custom_message"}'), ...message })
  })
  second.ctx.compact = async () => {}
  second.entries.push(...h.entries)
  await second.emit('session_start')
  await second.commands.get('unshift')!.handler('owner words', second.ctx)
  expect(text).toContain('HOLD-THIS')
  expect(await second.note()).not.toContain('HOLD-THIS')
})

test('a local profile limits native children too and a branch inherits Sub before its marker', async () => {
  const home = await scratch('client-home')
  const root = await project('Worker')
  const config = join(home, '.shift/clients.toml')
  const key = process.platform === 'win32' ? 'USERPROFILE' : 'HOME'
  const previous = process.env[key]
  try {
    process.env[key] = home
    await mkdir(join(home, '.shift'))
    await writeFixture(config, '[clients]\nomp = "sub"')
    const h = host(root)
    await h.emit('session_start')
    expect(await h.prompt()).toContain('Worker rule')
    expect(await h.prompt()).not.toContain('Main secret')
    await writeFixture(config, '[clients]\nomp = "auto"')
    h.entries.length = 0
    await h.emit('session_branch')
    expect(h.active()).toContain('shift_read')
    await expect(h.execute('shift_record')).rejects.toThrow()
    expect(h.entries).toContainEqual({ customType: 'shift:worker', data: true })
    await writeFixture(config, '[clients]\nomp = "off"')
    for (const blocked of [h, host(root, 'print', 'sub')]) {
      await blocked.emit('session_start')
      expect(blocked.active()).toEqual(['another_plugin'])
      expect(await blocked.prompt()).toBe('')
      await expect(blocked.execute('shift_read')).rejects.toThrow()
    }
    h.entries.length = 0
    await h.emit('session_branch')
    expect(h.active()).toEqual(['another_plugin'])
    await writeFixture(config, '[clients]\nomp = "auto"')
    const resumed = host(root)
    resumed.entries.push(...h.entries)
    await resumed.emit('session_start')
    expect(await resumed.prompt()).toContain('Worker rule')
    await expect(resumed.execute('shift_record')).rejects.toThrow()
  } finally {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  }
})

test('named OMP terminals can edit shared records without a launcher and retain only the restriction on resume', async () => {
  const root = await project('Shared')
  const home = await scratch('named-omp')
  const key = process.platform === 'win32' ? 'USERPROFILE' : 'HOME'
  const previous = process.env[key]
  try {
    process.env[key] = home
    await mkdir(join(home, '.shift'))
    await writeFixture(join(home, '.shift/clients.toml'), '[omp.roles]\nwriter = "worker"\nreviewer = "sub"')
    const main = host(root)
    await main.emit('session_start')
    expect(await main.prompt()).toContain('Main secret')
    const h = host(root)
    h.ctx.agent.name = 'writer'
    await h.emit('session_start')
    expect(h.active()).toContain('shift_record')
    expect(h.active()).not.toContain('shift_status')
    expect(await h.prompt()).toContain('Worker rule')
    expect(await h.prompt()).not.toContain('Main secret')
    const write = { action: 'replace', name: 'glossary', revision: 'new', lines: 'all', replacement: '## Term\nMeans: Test' }
    expect(JSON.stringify(await h.execute('shift_record', write))).toContain('glossary r-')
    await expect(h.execute('shift_read', { name: 'board' })).rejects.toThrow()
    await expect(h.execute('shift')).rejects.toThrow('main session')
    const resumed = host(root)
    resumed.entries.push(...h.entries)
    const reader = host(root)
    reader.ctx.agent.name = 'reviewer'
    const task = host(root, 'print', 'sub')
    task.ctx.agent.name = 'writer'
    for (const restricted of [resumed, reader, task, h]) {
      if (restricted === h) process.env.SHIFT_PROFILE = 'sub'
      await restricted.emit('session_start')
      expect(restricted.active()).toContain('shift_read')
      expect(restricted.active()).not.toContain('shift_record')
      expect(await restricted.prompt()).not.toContain('shift_record')
      await expect(restricted.execute('shift_record', write)).rejects.toThrow('main session')
    }
  } finally {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
    delete process.env.SHIFT_PROFILE
  }
})

test('OMP task commands strip only the host intent and bind to the current project', async () => {
  const h = host(await project('Example'))
  await h.emit('session_start')
  await h.execute('shift_tasks', { i: 'create a case', args: ['case', 'create', 'In this project'] })
  expect(JSON.stringify(await h.execute('shift_tasks', { i: 'read cases', args: ['case', 'list'] }))).toContain('In this project')
  await expect(h.execute('shift_tasks', { i: 'change root', args: ['case', 'list'], project: '../other' })).rejects.toThrow(
    'Pass only args',
  )
})

test('OMP removes intent from record targets but preserves conflicting fields', async () => {
  const root = await project('Example')
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\n')
  const h = host(root)
  await h.emit('session_start')
  const path = 'docs/example.md'
  const batch = { i: 'prepare documents', action: 'prepare', targets: [{ path }] }
  const result = JSON.stringify(await h.execute('shift_record', batch))
  expect(result).toContain('descriptionOnly')
  const revision = result.match(/h-[a-f0-9]+:description/)?.[0]
  expect(revision).toBeDefined()
  await expect(h.execute('shift_record', { ...batch, path })).rejects.toThrow('only action, targets')
  const change = { i: 'describe documents', action: 'annotate', targets: [{ path, revision, hints: [{ replacement: 'Learn more' }] }] }
  expect(JSON.stringify(await h.execute('shift_record', change))).toContain('1 updated')
})

test('OMP accepts empty placeholders or a repeated first read but rejects conflicting requests', async () => {
  const h = host(await project('Example'), 'print', 'sub')
  await h.emit('session_start')
  const first = { path: 'docs/example.md', section: 'Example', numbered: false }
  const reads = [first, { ...first, section: '' }]
  for (const single of [first, { path: '', section: '', numbered: false }]) {
    const result = await h.execute('shift_read', { i: 'read docs', ...single, reads })
    expect(JSON.stringify(result)).toContain('Learn more')
  }
  for (const conflict of [{ path: 'docs/other.md' }, { section: 'Other' }, { numbered: true }])
    await expect(h.execute('shift_read', { ...conflict, reads })).rejects.toThrow('Supply reads alone')
})

test.skipIf(process.platform === 'win32')('OMP grants record edits only to the verified standalone worker in auto', async () => {
  const root = await project('Shared')
  const bin = await scratch('worker-bin')
  await writeFixture(
    join(bin, 'hc'),
    `#!/bin/sh
echo '{"address":"t2","parent":"t1","state":"live"}'
`,
    { mode: 0o755 },
  )
  const path = process.env.PATH
  try {
    process.env.PATH = bin + ':' + path
    process.env.HC_TERMINAL_ID = 't2'
    process.env.HC_PARENT = 't1'
    await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]')
    await writeFixture(join(root, 'docs/other.md'), 'Another topic')
    await writeFixture(join(root, 'docs/retry.md'), '# Retry')
    const h = host(root)
    await h.emit('session_start')
    expect(h.active()).toContain('shift_record')
    expect(h.active()).not.toContain('shift')
    expect(await h.prompt()).toContain('shift_record')
    await h.emit('context', { messages: [] })
    const batch = async () => {
      const parent = { toolName: 'parallel', toolCallId: 'many', input: {} }
      await h.emit('tool_call', parent)
      const children = await Promise.all(
        ['docs/example.md', 'docs/other.md'].map(path =>
          h.emit('tool_result', {
            toolName: 'read',
            toolCallId: path,
            parentToolCallId: 'many',
            input: { path },
            isError: false,
          }),
        ),
      )
      expect(children).toEqual([undefined, undefined])
      return JSON.stringify((await h.emit('tool_result', { ...parent, isError: false })) ?? '')
    }
    const firstBatch = await batch()
    expect(firstBatch).not.toContain('No navigation hints:')
    expect(firstBatch).not.toContain('Project knowledge updated')
    const successful = { toolCallId: 'a', toolName: 'read', input: { path: 'docs/retry.md' } }
    await h.emit('tool_call', successful)
    await h.emit('tool_call', { toolCallId: 'b', toolName: 'bash', input: {} })
    await writeFixture(join(root, 'docs/retry.md'), '# Revised')
    await h.emit('tool_result', { ...successful, isError: false })
    await h.emit('tool_execution_end', { toolCallId: 'b' })
    const expected = 'Edited: docs/retry.md'
    expect(await h.note()).toContain(expected)
    expect(await h.note()).toContain(expected)
    await h.emit('context', { messages: [] })
    expect(await h.note()).not.toContain(expected)
    await h.emit('session_compact')
    await h.prompt()
    await h.emit('context', { messages: [] })
    expect(await batch()).not.toContain('No navigation hints')
    const write = { action: 'replace', name: 'glossary', revision: 'new', lines: 'all', replacement: '## Test\nMeans: Working' }
    expect(JSON.stringify(await h.execute('shift_record', write))).toContain('glossary r-')
    await expect(h.execute('shift_read', { name: 'board' })).rejects.toThrow()
    for (const restricted of [host(root, 'print', 'sub'), h]) {
      if (restricted === h) process.env.SHIFT_PROFILE = 'sub'
      await restricted.emit('session_start')
      expect(restricted.active()).not.toContain('shift_record')
      expect(restricted.active()).toContain('shift_read')
      await expect(restricted.execute('shift_record', write)).rejects.toThrow('main session')
    }
  } finally {
    process.env.PATH = path
    delete process.env.HC_TERMINAL_ID
    delete process.env.HC_PARENT
    delete process.env.SHIFT_PROFILE
  }
})

test('OMP reserves time for the letter at background preparation without changing the actual limit', async () => {
  const window = 262144
  const threshold = 222822
  let tokens = 150000
  let hints: number | null = 194970
  let reported = threshold
  let calls = 0
  const h = host(await project('Preparation'), 'tui', 'main', undefined, undefined, async (_ctx, size) => {
    calls++
    if (hints === -1) throw Error('Unavailable')
    return { thresholdPercent: (100 * reported) / size, speculationPercent: hints === null ? null : (100 * hints) / size }
  })
  Object.assign(h.ctx, {
    model: { provider: 'probe', id: 'model', contextWindow: window, maxTokens: 32_768 },
    getContextUsage: () => ({ tokens, contextWindow: window }),
    getContextBreakdown: async () => ({ contextWindow: window, thresholdTokens: threshold }),
  })
  const status = async () => JSON.stringify(await h.execute('shift_status'))
  await h.emit('session_start')
  await h.prompt()
  expect(await status()).toContain('Save reminder at 195K')
  expect(calls).toBeGreaterThan(0)
  h.ctx.compact = async () => {}
  await h.emit('session_start')
  await h.prompt()
  for (hints of [null, 0, -1, threshold, NaN, window + 1]) {
    const text = await status()
    expect(text).toContain('at 223K')
    expect(text).toContain('Save reminder at 205K')
  }
  hints = 194970
  reported = threshold - 50
  expect(await status()).toContain('Save reminder at 205K')
  reported = threshold
  const text = await status()
  expect(text).toContain('at 223K')
  expect(text).toContain('Save reminder at 195K')
  tokens = 194969
  expect(await h.note()).not.toContain('save your working letter now.')
  tokens++
  const reminder = await h.note()
  expect(reminder).toContain('195K of 223K used')
  expect(reminder).toContain('save your working letter now.')
  await h.emit('context', { messages: [] })
  tokens = 195000
  expect(await h.note()).not.toContain('save your working letter now.')
  const resumed = host(h.ctx.cwd)
  resumed.entries.push(...h.entries, { ...JSON.parse('{"type":"message"}'), message: { role: 'developer', content: reminder } })
  resumed.ctx.getContextUsage = h.ctx.getContextUsage
  await resumed.emit('session_start')
  expect(JSON.stringify(await resumed.execute('shift_status'))).toContain('already given at 195K')
  tokens = 220000
  expect(await resumed.note()).not.toContain('save your working letter now')
  resumed.entries.push(JSON.parse('{"type":"reset_boundary"}'))
  await resumed.emit('session_start')
  expect(JSON.stringify(await resumed.execute('shift_status'))).not.toContain('already given')
})

test('without background preparation OMP saves at 92% of its measured trigger', async () => {
  let tokens = 150_000
  const h = host(await project('Foreground'), 'tui', 'main', undefined, undefined, async () => ({
    thresholdPercent: 85,
    speculationPercent: null,
  }))
  Object.assign(h.ctx, {
    model: { provider: 'probe', id: 'model', contextWindow: 262_144, maxTokens: 32_768 },
    getContextUsage: () => ({ tokens, contextWindow: 262_144 }),
    getContextBreakdown: async () => ({ contextWindow: 262_144, thresholdTokens: 222_822 }),
  })
  await h.emit('session_start')
  await h.prompt()
  expect(JSON.stringify(await h.execute('shift_status'))).toContain('Save reminder at 205K')
  for (tokens of [178_258, 194_970, 204_995]) expect(await h.note()).not.toContain('Shift hint')
  tokens = 204_996
  expect(await h.note()).toContain('205K of 223K used')
  await h.emit('context', { messages: [] })
  tokens = 222_821
  expect(await h.note()).not.toContain('Shift hint')
})

test('OMP takes the active boundary once per turn and refreshes for status and model changes', async () => {
  const h = host(await project('Limits'))
  let tokens = 10_000
  let thresholdTokens: number | undefined = 690_000
  let calls = 0
  const model = { provider: 'probe', id: 'one' }
  Object.assign(h.ctx, {
    model,
    getContextUsage: () => ({ tokens, contextWindow: 1_000_000 }),
    getContextBreakdown: async () => {
      calls++
      return { contextWindow: 1_000_000, thresholdTokens }
    },
  })
  const status = async () => JSON.stringify(await h.execute('shift_status'))
  const tool = async () => {
    const event = { toolCallId: 'read', toolName: 'read', input: {}, isError: false }
    await h.emit('tool_call', event)
    return JSON.stringify((await h.emit('tool_result', event)) ?? '')
  }
  await h.emit('session_start')
  await h.prompt()
  expect(await status()).toContain('Save reminder at 635K.')
  const before = calls
  tokens = 413_999
  expect(await tool()).not.toContain('Shift hint')
  tokens++
  expect(await tool()).not.toContain('Shift hint')
  expect(await tool()).not.toContain('Shift hint')
  expect(calls).toBe(before)
  model.id = 'two'
  thresholdTokens = 800_000
  tokens = 634_800
  expect(await tool()).not.toContain('Shift hint')
  expect(calls).toBe(before + 1)
  thresholdTokens = 690_000
  expect(await h.note()).toContain('save your working letter now')
  await h.emit('context', { messages: [] })
  expect(await h.note()).not.toContain('Shift hint')
  thresholdTokens = undefined
  expect(await status()).toContain('automatic threshold is unknown')
  tokens = 840_000
  expect(await tool()).not.toContain('Shift hint')
  await h.emit('session_compact')
  tokens = 520_000
  expect(await h.note()).toContain('The host replaced the history')
  await h.emit('context', { messages: [] })
  thresholdTokens = 690_000
  expect(await status()).toContain('Save reminder at 635K.')
  tokens = 634_800
  expect(await tool()).toContain('save your working letter now')
})

test('OMP ignores a delayed breakdown after a model change, even at the same window', async () => {
  const h = host(await project('Delayed limits'))
  const model = { provider: 'probe', id: 'first' }
  let tokens = 10_000
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  Object.assign(h.ctx, {
    model,
    getContextUsage: () => ({ tokens, contextWindow: 1_000_000 }),
    getContextBreakdown: async () => {
      const delayed = model.id === 'slow'
      if (delayed) {
        started.resolve()
        await release.promise
      }
      return { contextWindow: 1_000_000, thresholdTokens: delayed ? 690_000 : 900_000 }
    },
  })
  const tool = async (toolCallId: string) => {
    const event = { toolCallId, toolName: 'read', input: {}, isError: false }
    await h.emit('tool_call', event)
    return JSON.stringify((await h.emit('tool_result', event)) ?? '')
  }
  await h.emit('session_start')
  await h.prompt()
  tokens = 600_000
  model.id = 'slow'
  const old = tool('old')
  await started.promise
  model.id = 'current'
  expect(await tool('current')).not.toContain('Shift hint')
  release.resolve()
  expect(await old).not.toContain('Shift hint')
  tokens = 828_000
  expect(await tool('final')).toContain('save your working letter now')
})

test('OMP tolerates a retired setting and waits for a matching breakdown', async () => {
  const root = await project('Limits')
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4\n[hints]\nsoft = false\n')
  const h = host(root)
  let tokens = 10_000
  h.ctx.getContextUsage = () => ({ tokens, contextWindow: 1_000_000 })
  await h.emit('session_start')
  await h.prompt()
  const status = async () => JSON.stringify(await h.execute('shift_status'))
  expect(await status()).toContain('automatic threshold is unknown')
  for (const usage of [
    undefined,
    { contextWindow: 200_000, thresholdTokens: 180_000 },
    ...[0, -1, Number.NaN, 1_000_001].map(thresholdTokens => ({ contextWindow: 1_000_000, thresholdTokens })),
  ]) {
    Object.assign(h.ctx, { getContextBreakdown: async () => usage })
    expect(await status()).toContain('automatic threshold is unknown')
  }
  Object.assign(h.ctx, {
    getContextBreakdown: async () => {
      throw Error('unavailable')
    },
  })
  expect(await status()).toContain('Save reminder at 920K')
  const model = { provider: 'probe', id: 'small', contextWindow: 1_000_000, maxTokens: 100_000 }
  Object.assign(h.ctx, { model })
  expect(await status()).toContain('Save reminder at 828K')
  model.contextWindow = 500_000
  expect(await status()).toContain('Save reminder at 920K')
  model.contextWindow = 1_000_000
  Object.assign(h.ctx, { getContextBreakdown: async () => ({ contextWindow: 1_000_000, thresholdTokens: 690_000 }) })
  tokens = 414_000
  expect(await h.note()).not.toContain('Shift hint')
  expect(await status()).toContain('Save reminder at 635K.')
  tokens = 634_800
  expect(await h.note()).toContain('save your working letter now')
})

test('OMP admits a skill notice once and remembers deletion after reopening a branch', async () => {
  const root = await project('SkillTest')
  const file = join(await scratch('omp-skill'), 'SKILL.md')
  await writeFile(file, 'Read this')
  const write = async (input: object) => {
    const call = async (revision?: string) =>
      JSON.parse(await nodeStore.archive!(root, JSON.stringify({ action: 'global-note', file, input, revision })))
    return call((await call()).revision)
  }
  const note = await write({ text: 'OMP skill suggestion.' })
  const before = async (h: ReturnType<typeof host>) => {
    Object.assign(h.ctx, { skills: [{ name: 'demo', description: 'Example', filePath: file, _source: { level: 'user' } }] })
    const result = (await h.emit('before_agent_start', { systemPrompt: ['<skills>\n- demo: Example\n</skills>'] })) as {
      message?: { content: string }
    }
    return result?.message?.content ?? ''
  }
  const h = host(root)
  await h.emit('session_start')
  const prepared = await before(h)
  expect(prepared).toContain('OMP skill suggestion.')
  await h.emit('context', { messages: [] })
  const again = await before(h)
  expect(again).toContain('OMP skill suggestion.')
  await h.emit('context', { messages: [{ content: again }] })
  expect(await before(h)).not.toContain('OMP skill suggestion.')
  await write({ id: note.id, previous: note.revision, remove: true })
  const reopened = host(root)
  reopened.entries.push(...h.entries)
  await reopened.emit('session_start')
  const removed = await before(reopened)
  expect(removed).toContain(note.id + ' · skill annotation no longer available.')
  await reopened.emit('context', { messages: [{ content: removed }] })
  expect(await before(reopened)).not.toContain('no longer available')
})
