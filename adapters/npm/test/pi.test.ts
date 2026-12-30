import { afterAll, beforeAll, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readdir, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { formatSkillsForPrompt } from '@earendil-works/pi-coding-agent'
import { BOARD, LETTER } from '../../../core/test/data'
import { writeFixture } from '../../../core/test/project-fixture'
import { nodeStore } from '../../../storage/node'
import shift from '../index'
import { historyRuntime } from './native-history'
import { cleanup, isolateClients, scratch } from './scratch'

beforeAll(isolateClients)

let native: Awaited<ReturnType<typeof historyRuntime>>
const bundled = nodeStore.archive
beforeAll(async () => {
  native = await historyRuntime()
  nodeStore.archive = async (root, input) => native.run(root, input)
}, 60000)
afterAll(async () => {
  nodeStore.archive = bundled
  await cleanup()
})

// The extension over a stand-in of pi's API: what it registers, the handlers it puts on events, the active tools.
type Handler = (event: unknown, ctx: unknown) => unknown
type Registered = { name: string; executionMode?: string; execute: (...args: unknown[]) => Promise<{ content: { text: string }[] }> }

async function project(files: Record<string, string>): Promise<string> {
  const root = await scratch('pi')
  if (Object.keys(files).some(name => name.startsWith('.shift/'))) files = { '.shift/settings.toml': 'schema_version = 4', ...files }
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFixture(join(root, path), text, { session: 's1' })
  }

  return root
}

// A history of two turns, `chars` long, as pi's session keeps it.
function branch(chars: number) {
  const message = (id: string, role: 'user' | 'assistant', text: string) => ({
    type: 'message',
    id,
    parentId: null,
    timestamp: '',
    message: role === 'user' ? { role, content: text, timestamp: 0 } : { role, content: [{ type: 'text', text }], timestamp: 0 },
  })

  return [
    message('a', 'user', 'x'.repeat(chars / 2)),
    message('b', 'assistant', 'y'.repeat(chars / 2)),
    message('c', 'user', 'go on'),
    message('d', 'assistant', 'z'),
  ]
}

function load(root: string, chars = 200_000, entries?: () => unknown[]) {
  const saved: unknown[] = []
  const tools = new Map<string, Registered>()
  const handlers = new Map<string, Handler>()
  const commands = new Map<string, Handler>()
  const notes: string[] = []
  const sent: (string | unknown[])[] = []
  let active = ['read', 'bash']
  const pi = {
    getSettings: () => ({}),
    registerTool: (tool: Registered) => {
      tools.set(tool.name, tool)
      active.push(tool.name)
    },
    registerCommand: (name: string, command: { handler: Handler }) => commands.set(name, command.handler),
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    getActiveTools: () => active,
    setActiveTools: (names: string[]) => {
      active = names
    },
    sendMessage: (message: { content: string | unknown[] }) => sent.push(message.content),
    sendUserMessage: (_content: string) => {},
    appendEntry: (customType: string, data: unknown) => saved.push({ type: 'custom', customType, data }),
  }
  shift(pi as never)
  const ctx = {
    cwd: root,
    isIdle: () => true,
    mode: 'tui',
    hasUI: true,
    ui: { notify: (text: string) => notes.push(text) },
    sessionManager: {
      getBranch: () => entries?.() ?? [...branch(chars), ...saved],
      getEntries: () => entries?.() ?? [...branch(chars), ...saved],
      getSessionId: () => 's1',
      getSessionFile: (): string | undefined => undefined,
      buildSessionProjection: () => ({ messages: [] }),
    },
    getContextUsage: () => ({ tokens: chars / 4, contextWindow: 200_000 }),
    compact: (options: { onComplete: (result: unknown) => void; onError: (error: Error) => void }) =>
      options.onComplete({ summary: 'DIGEST', tokensBefore: 300_000, estimatedTokensAfter: 20_000 }),
    model: undefined as { provider: string; id: string } | undefined,
  }
  // The let-go runs after the settled handler returns, as pi needs: the stand-in gives it time to end.
  const on = async (name: string, event: unknown = {}) => {
    const result = await handlers.get(name)?.(event, ctx)
    if (name === 'agent_settled') await new Promise(done => setTimeout(done, 300))

    return result
  }
  const call = async (name: string, params: Record<string, unknown> = {}) =>
    (await tools.get(name)?.execute('1', params, undefined, undefined, ctx))?.content[0]?.text

  return {
    tools,
    notes,
    sent,
    on,
    call,
    saved,
    setTokens: (tokens: number) => {
      ctx.getContextUsage = () => ({ tokens, contextWindow: 200_000 })
    },
    ctx,
    api: pi,
    command: (name: string, args = '') => commands.get(name)?.(args, ctx),
    active: () => active,
  }
}

test('pi supplies a native snapshot once without sending input or compacting again', async () => {
  const root = await project({ '.shift/board': BOARD, '.shift/letter': LETTER, '.shift/decisions': 'none' })
  const h = load(root)
  const prompt = async () =>
    JSON.stringify(
      (await h.on('before_agent_start', { systemPromptOptions: { sections: {}, contextFiles: [] }, messageType: 'user' })) ?? '',
    )
  await h.on('session_start')
  await prompt()
  h.ctx.compact = () => {
    throw Error('unexpected compact')
  }
  const cut = { id: 'active' }
  h.saved.push({ ...JSON.parse('{"type":"compaction"}'), ...cut })
  await h.on('session_compact', { reason: 'threshold', compactionEntry: cut })
  await h.on('session_compact', { reason: 'threshold', compactionEntry: { id: 'old' } })
  expect(await prompt()).toContain('HOLD-THIS')
  await h.on('context_with_system', { messages: [] })
  const retry = JSON.parse(await prompt())
  expect(retry.message.content).toContain('HOLD-THIS')
  await h.on('context_with_system', { messages: [{ role: 'custom', ...retry.message }] })
  expect(await prompt()).not.toContain('HOLD-THIS')
  expect(h.sent).toEqual([])
})

test.each([true, false])('a pi restore requires the exact admitted snapshot before reload: %s', async accepted => {
  const root = await project({ '.shift/board': BOARD, '.shift/letter': LETTER, '.shift/decisions': 'none' })
  const h = load(root)
  await h.on('session_start')
  await h.on('session_compact', { reason: 'threshold' })
  await h.command('unshift')
  expect(h.sent[0]).toContain('HOLD-THIS')
  if (accepted) h.saved.push({ ...JSON.parse('{"type":"custom_message","customType":"shift"}'), content: h.sent[0] })
  const again = load(root, 100000, () => h.saved)
  await again.on('session_start')
  const first = await again.on('before_agent_start', { systemPromptOptions: { sections: {}, contextFiles: [] }, messageType: 'user' })
  expect(JSON.stringify(first ?? '').includes('HOLD-THIS')).toBe(!accepted)
})

test('pi does not suggest hints for a read and still reports nested writes', async () => {
  const root = await project({
    '.shift/board': BOARD,
    '.shift/settings.toml': 'schema_version = 4\n[docs]\nsources=["docs"]',
    'docs/guide.md': '# First',
  })
  const h = load(root)
  await h.on('session_start')
  await h.on('before_agent_start', { systemPromptOptions: { sections: {}, contextFiles: [] }, messageType: 'user' })
  const event = { toolName: 'read', toolCallId: 'file', input: { path: 'docs/guide.md' }, content: [{ type: 'text', text: 'First' }] }
  const result = async (isError: boolean) => {
    await h.on('tool_call', event)
    return JSON.stringify((await h.on('tool_result', { ...event, isError })) ?? '')
  }
  expect(await result(true)).not.toContain('navigation hints:')
  expect(await result(false)).not.toContain('navigation hints:')
  expect(await result(false)).not.toContain('navigation hints:')
  const blocked = { toolName: 'bash', toolCallId: 'blocked', input: {} }
  for (let i = 0; i < 2; i++) {
    await h.on('tool_call', blocked)
    expect(await result(false)).not.toContain('navigation hints:')
    await h.on('tool_execution_end', blocked)
  }
  expect(await result(false)).not.toContain('navigation hints:')
  expect(JSON.stringify(h.saved)).not.toContain('["docs/guide.md","read"]')
  expect(await h.call('shift', { action: 'prepare' })).toContain('Without description: 1')
  const parent = { toolName: 'parallel', toolCallId: 'batch', input: {}, content: [] }
  await h.on('tool_call', parent)
  for (const file of ['docs/ours.md', 'docs/replaced.md']) {
    const content = '# Ours'
    await writeFixture(join(root, file), content)
    await h.on('tool_result', {
      toolName: 'write',
      input: { path: file, content },
      toolCallId: file,
      parentToolCallId: 'batch',
      isError: false,
    })
  }
  await writeFixture(join(root, 'docs/replaced.md'), '# Another author')
  const combined = JSON.stringify(await h.on('tool_result', { ...parent, isError: false }))
  expect(combined).toContain('New: docs/ours.md')
  expect(combined).not.toContain('`docs/ours.md` (new)')
  expect(combined).toContain('`docs/replaced.md` (new)')
  await h.on('session_compact', { reason: 'manual' })
  await h.on('before_agent_start', { systemPromptOptions: { sections: {}, contextFiles: [] }, messageType: 'user' })
  expect(await result(false)).not.toContain('navigation hints:')
})

test.each(['rpc', 'print', 'json'])('pi %s leaves tools and context to the host', async mode => {
  const root = await project({})
  const pi = load(root)
  pi.ctx.mode = mode
  pi.ctx.hasUI = mode === 'rpc'
  await pi.on('session_start')
  expect(pi.active()).toEqual(['read', 'bash'])
  const run = { systemPromptOptions: { sections: { other: 'keep' }, contextFiles: [] }, messageType: 'user' }
  expect(await pi.on('before_agent_start', run)).toBeUndefined()
  expect(run.systemPromptOptions.sections).toEqual({ other: 'keep' })
  await pi.command('shift')
  expect(pi.sent).toEqual([])
  expect(pi.saved).toEqual([])
  await expect(pi.call('shift_status')).rejects.toThrow('interactive pi terminal')
})

test('a project without docs shows no docs tools, neither as tools nor in the doctrine; the tools run over the records', async () => {
  const root = await project({
    '.shift/settings.toml': 'schema_version = 4\n[docs]\nsources = []\n',
  })
  const pi = load(root)
  await pi.on('session_start')
  expect(pi.active()).toContain('shift')
  expect(pi.active()).not.toContain('doc_outline')
  expect(await pi.call('shift_record', { action: 'list' })).toContain('No current records')
  const run = { systemPromptOptions: { sections: {} as Record<string, string>, contextFiles: [] }, messageType: 'user' }
  await pi.on('before_agent_start', run)
  expect(run.systemPromptOptions.sections.shift).toContain('sft case list')
  expect(run.systemPromptOptions.sections.shift).not.toContain('doc_outline')
  expect([...pi.tools.keys()].filter(name => name.startsWith('task_'))).toEqual([])
  expect(await pi.call('shift_guide', {})).toContain('sft case show ID --json')
  expect(await pi.call('shift_guide', {})).toContain('Current focus')
  expect(pi.tools.get('shift_guide')?.executionMode).toBeUndefined()
})

test('pi classifies configured records by role, even when their names equal their paths', async () => {
  const root = await project({
    '.shift/settings.toml': 'schema_version = 4\n[files]\nalways=["extra.md"]\n',
    '.shift/decisions': '- Shared rule\n  Permanent',
    '.shift/glossary': '## Term\nMeans: A fixture',
    'extra.md': 'Extra material',
  })
  const pi = load(root)
  await pi.on('session_start')
  const sections: Record<string, string> = {}
  const contextFiles: { path: string; content: string }[] = []
  const systemPromptOptions = { sections, contextFiles }
  await pi.on('before_agent_start', { messageType: 'user', systemPromptOptions })
  expect(sections.shift_map).toContain('<shift-record name="decisions">')
  expect(sections.shift_map).toContain('Shared rule')
  expect(sections.shift_map).toContain('<shift-record name="glossary">\n## Term')
  expect(systemPromptOptions.contextFiles).toEqual([{ path: 'extra.md', content: 'Extra material' }])
})

test('pi saves its prepared sections when the user registers the project', async () => {
  const root = await project({
    '.shift/board': '## Goal\n\nFixture goal\n\n## Current focus\n\nnone\n',
    '.shift/decisions': '# Pi owner fixture',
    '.shift/annotations/1.md': '# File\n\n## Wanted\nExact response.  \n\n## Omitted\nDo not include.\n',
  })
  const pi = load(root)
  await pi.on('session_start')
  const event = () => ({
    systemPromptOptions: { sections: { other: 'Other extension' } as Record<string, string>, contextFiles: [] },
    messageType: 'user',
    text: 'Owner input',
  })
  await pi.on('before_agent_start', event())
  const args = { name: '#1', section: 'Wanted' }
  expect(await pi.call('shift_read', args)).toContain('## Wanted\nExact response.')
  const batch = { ...args, numbered: false, reads: [args, { ...args, section: 'Omitted' }], i: 'read fixture' }
  const selections = await pi.call('shift_read', batch)
  expect(selections).toContain('Exact response.')
  expect(selections).toContain('Do not include.')
  await expect(pi.call('shift_read', { ...batch, section: 'Omitted' })).rejects.toThrow('Supply reads alone')
  expect(native.query(root, { action: 'context-list' })).toEqual([])
  await writeFixture(join(root, '.shift/workspace-id'), '3ae6434e-2939-48f5-bc7d-f64660177371')
  const run = event()
  await pi.on('before_agent_start', run)
  await pi.on('before_agent_start', event())
  const rows = native.query<{ id: string }[]>(root, { action: 'context-list' })
  expect(rows).toMatchObject([{ host: 'pi', role: 'main', session: 's1', source: 'prompt' }])
  const context = native.query<{ doctrine: string; files: string }>(root, { action: 'context-read', id: rows[0]?.id })
  expect(run.systemPromptOptions.sections.shift).toBe(context.doctrine)
  expect(context.files).toContain('Pi owner fixture')
  expect(run.systemPromptOptions.sections.shift_map).toContain('Cases · To Do 0 · Hold 0 · In Progress 0 | Idea groups 0')
  expect(pi.notes.join(' ')).not.toContain('Idea groups')
  expect(JSON.stringify(context)).not.toContain('Other extension')
  expect(JSON.stringify(context)).not.toContain('Owner input')

  const result = await pi.call('shift_read', args)
  await expect(pi.call('shift_read', { ...args, section: 'Missing' })).rejects.toThrow('Section missing')
  const reads = native.query<{ id: string }[]>(root, { action: 'context-list', kind: 'read' })
  expect(reads).toMatchObject([
    {
      kind: 'read',
      host: 'pi',
      role: 'main',
      session: 's1',
      source: 'shift-read',
      path: '.shift/annotations/1.md',
      heading: 'Wanted',
    },
  ])
  expect(native.query(root, { action: 'context-read', id: reads[0]?.id })).toEqual({
    ...reads[0],
    glossaryPath: '.shift/glossary',
    text: result,
  })
})

test('the status counts what the history grew from; settings that turn the mod off take every tool out', async () => {
  const pi = load(await project({ '.shift/decisions': 'none\n' }))
  await pi.on('session_start')
  await pi.on('message_end', { message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(5000) }] } })
  expect(await pi.call('shift_status')).toContain('Grown mostly from: your responses 100%.')

  const off = load(await project({ '.shift/settings.toml': 'schema_version = 4\nenabled = false\n' }))
  await off.on('session_start')
  expect(off.active()).toEqual(['read', 'bash'])
})

test('a shift lets go once the run settles and delivers held input; an aborted run lets nothing go', async () => {
  const records = {
    '.shift/letter': ['## Where I am', 'here', '## Next', 'go', '## Unverified', 'none', '## Hold', 'HOLD'].join('\n'),
    '.shift/board': ['## Goal', 'g', '## Current focus', 'none'].join('\n'),
    '.shift/decisions': 'none\n',
    '.shift/settings.toml': 'schema_version = 4\n',
  }
  const root = await project(records)
  await writeFixture(join(root, '.shift/workspace-id'), '3ae6434e-2939-48f5-bc7d-f64660177371')
  const going = load(root)
  await going.on('session_start')
  await expect(going.call('shift', { after: 'wait' })).rejects.toThrow('Pass review')
  expect(await going.call('shift', { review: 'no_changes_needed', after: 'wait' })).toContain('Shift accepted')
  await expect(going.call('shift', { review: 'no_changes_needed', after: 'wait' })).rejects.toThrow('already accepted')
  // The owner types before the history is let go: pi would send it first, so it is held for after the letter.
  expect(await going.on('input', { text: 'DECISIONS WORDS', source: 'interactive', streamingBehavior: 'steer' })).toEqual({
    action: 'handled',
  })
  expect(await going.on('input', { text: '/tasks', source: 'interactive' })).toBeUndefined()
  await going.on('agent_settled', { aborted: false })
  const saved = native.latest(root)
  expect(saved?.about).toContain('tokens: 300K → 20K')
  expect(saved?.files['summary.md']).toBeUndefined()
  expect(going.sent).toHaveLength(1)
  expect(going.sent[0]).toContain('You shifted and waited')
  expect(going.sent[0]).toEndWith('DECISIONS WORDS')
  // The host recorded the continuation before the extension could acknowledge it.
  recordContinuation(going)
  const restored = load(root, 200_000, () => [...branch(200_000), ...structuredClone(going.saved), ...restored.saved])
  await restored.on('session_start')
  await restored.on('before_agent_start', { messageType: 'custom', systemPromptOptions: { sections: {}, contextFiles: [] } })
  const entry = native.query<{ initial: string }>(root, { action: 'read', id: saved?.id })
  const start = native.query<{ continuation: string; doctrine: string }>(root, {
    action: 'context-start',
    shift: saved?.id,
    initial: entry.initial,
  })
  expect(start.continuation).toContain('You shifted and waited')
  expect(start.continuation).toContain('## Hold')
  expect(going.sent[0]).toStartWith(start.continuation)
  expect(JSON.stringify(start)).not.toContain('DECISIONS WORDS')
  expect(start.doctrine).toContain('Shift')
  expect(going.notes.some(note => note.includes('waiting for you'))).toBe(true)
  // The shift is over: the owner's next input goes as it is.
  expect(await going.on('input', { text: 'next', source: 'interactive' })).toBeUndefined()

  // pi keeps its last keepRecentTokens whole: a history no bigger has nothing to let go, and the shift says so first.
  const small = load(await project(records), 40_000)
  await small.on('session_start')
  await expect(small.call('shift', { review: 'no_changes_needed', after: 'wait' })).rejects.toThrow(
    'Nothing to shift yet: the history since the last let-go is about 10K tokens, and pi keeps its last 20K whole',
  )

  await expect(small.call('shift', { review: 'no_changes_needed', after: 'continue' })).rejects.toThrow(
    'Keep working with the current history.',
  )

  const stopped = load(await project(records))
  await stopped.on('session_start')
  await stopped.call('shift', { review: 'no_changes_needed', after: 'wait' })
  await stopped.on('agent_settled', { aborted: true })
  expect(stopped.sent).toEqual([])
  expect(stopped.notes.some(note => note.includes('not made — the turn was aborted'))).toBe(true)
})

test('a shell interval cannot establish authorship of record changes', async () => {
  const root = await project({
    '.shift/board': '## Goal\ng\n## Current focus\nnone\n',
    '.shift/decisions': 'Owner decision.',
  })
  const pi = load(root)
  await pi.on('session_start')
  let id = 0
  const bash = async (change?: () => Promise<void>) => {
    const call = { toolCallId: String(++id), toolName: 'bash', input: {} }
    await pi.on('tool_call', call)
    await change?.()
    const done = (await pi.on('tool_result', { ...call, content: [], isError: false })) as { content: { text: string }[] } | undefined
    return done?.content.map(each => each.text).join('\n') ?? ''
  }
  const put = (path: string, text: string) => () => writeFixture(join(root, path), text)

  await bash()
  expect(await bash(put('.shift/decisions', '- Keep the preview private.\n  Until the user approves access'))).toContain(
    'decisions` changed — lines 1-2',
  )
  expect(await bash(put('.shift/board', '## Goal\nthe mod, broken\n'))).toContain('`board`: The board lacks sections')
  await put('.shift/decisions', 'Updated outside the chat.')()
  const outside = await bash()
  expect(outside).toContain('`decisions` changed outside your tools')
  expect(outside).not.toContain('board')
})

test('a call blocked before it ran ends at its execution end; the run after it still tells a change outside', async () => {
  const root = await project({ '.shift/decisions': 'none\n' })
  const pi = load(root)
  await pi.on('session_start')
  await pi.on('tool_call', { toolCallId: '1', toolName: 'bash', input: {} })
  await pi.on('tool_execution_end', { toolCallId: '1', toolName: 'bash', isError: true })
  await writeFixture(join(root, '.shift/decisions'), 'An outside change.')
  await pi.on('tool_call', { toolCallId: '2', toolName: 'bash', input: {} })
  const done = (await pi.on('tool_result', { toolCallId: '2', toolName: 'bash', input: {}, content: [], isError: false })) as
    | { content: { text: string }[] }
    | undefined
  expect(done?.content.map(each => each.text).join('')).toContain('changed outside your tools')
})

test("a waiting letter: pi's own let-go waits for the shift, an extension's message never takes it, a rewind keeps it", async () => {
  const records = {
    '.shift/letter': ['## Where I am', 'here', '## Next', 'go', '## Unverified', 'none', '## Hold', 'HOLD'].join('\n'),
    '.shift/board': ['## Goal', 'g', '## Current focus', 'none'].join('\n'),
    '.shift/decisions': 'none\n',
    '.shift/settings.toml': 'schema_version = 4\n',
  }
  const pi = load(await project(records))
  await pi.on('session_start')
  await pi.call('shift', { review: 'no_changes_needed', after: 'wait' })
  expect(await pi.on('session_before_compact', { reason: 'threshold' })).toEqual({ cancel: true })
  expect(await pi.on('session_before_compact', { reason: 'manual' })).toBeUndefined()
  await pi.on('agent_settled', { aborted: false })
  const run = () => ({ systemPromptOptions: { sections: {}, contextFiles: [] }, messageType: 'user' })
  const letter = async () =>
    ((await pi.on('before_agent_start', run())) as { message?: { content: string } } | undefined)?.message?.content ?? ''
  // The owner's input taken by another extension without a run, then an extension's own message: no letter.
  await pi.on('input', { text: 'hi', source: 'interactive' })
  await pi.on('input', { text: 'x', source: 'extension' })
  expect(await letter()).not.toContain('<letter shift=')
  await pi.on('input', { text: 'hi', source: 'interactive' })
  expect(await letter()).toContain('<letter shift=')

  // The message that took the letter rewound away: the clearing entry stays on the branch, the letter waits again.
  const wait = (note: unknown) => ({ type: 'custom', customType: 'shift:wait', data: { note } })
  const note = { context: 'THE LETTER', dir: 's-0000000000000001', files: [] }
  const withSnapshot = async () => {
    const root = await project(records)
    native.seed(root, 'THE LETTER', BOARD)
    return root
  }
  const rewound = load(await withSnapshot(), 200_000, () => [wait(note), wait(null)])
  await rewound.on('session_start')
  await rewound.on('input', { text: 'hi', source: 'interactive' })
  expect(((await rewound.on('before_agent_start', run())) as { message: { content: string } }).message.content).toContain('THE LETTER')
  const patched = load(await withSnapshot(), 200_000, () => [wait(note), wait(null), { type: 'message', message: { role: 'system' } }])
  await patched.on('session_start')
  await patched.on('input', { text: 'hi', source: 'interactive' })
  expect(((await patched.on('before_agent_start', run())) as { message: { content: string } }).message.content).toContain('THE LETTER')
  const told = load(await withSnapshot(), 200_000, () => [
    wait(note),
    wait(null),
    { type: 'custom_message', customType: 'shift', content: note.context },
  ])
  await told.on('session_start')
  await told.on('input', { text: 'hi', source: 'interactive' })
  expect(await told.on('before_agent_start', run())).toBeUndefined()
  await told.on('context_with_system', { messages: [] })
  await told.on('input', { text: 'again', source: 'interactive' })
  expect(await told.on('before_agent_start', run())).toBeUndefined()
})

test('a reopened pi branch ignores an obsolete folder letter and lets user input through', async () => {
  const root = await project({})
  const dir = join(root, '.shift/shifts/20260101-000000')
  const entries = [
    { type: 'custom', customType: 'shift:delivery', data: dir },
    { type: 'custom', customType: 'shift:wait', data: { note: { dir, context: 'Obsolete letter.', files: ['letter'] } } },
  ]
  const pi = load(root, 200_000, () => entries)
  await pi.on('session_start')
  for (const text of ['First user message.', 'Second user message.']) {
    expect(await pi.on('input', { text, source: 'interactive' })).toBeUndefined()
    const event = { messageType: 'user', systemPromptOptions: { sections: {}, contextFiles: [] } }
    expect(await pi.on('before_agent_start', event)).toBeUndefined()
    expect(pi.sent).toEqual([])
  }
})

test('a working letter keeps its revision across a shift and stays on its pi branch', async () => {
  const root = await project({
    '.shift/board': '## Goal\ng\n## Current focus\nnone',
    '.shift/decisions': 'none',
  })
  const original = '## Where I am\nOriginal branch.\n## Next\nContinue here.\n## Unverified\nnone\n## Hold\noriginal'
  const history = branch(200_000)
  const pi = load(root, 200_000, () => [...history, ...pi.saved])
  await pi.on('session_start')
  const name = 'letter'
  const record = (action: string, params: Record<string, string> = {}) => pi.call('shift_record', { action, name, ...params })
  const draft = JSON.parse((await record('checkout')) ?? '')
  await writeFixture(draft.path, original)
  await record('apply', { revision: draft.revision })
  const before = await pi.call('shift_read', { name })
  expect(before).toContain(original)
  expect(await pi.call('shift', { review: 'no_changes_needed', after: 'wait' })).toContain('Shift accepted')
  await pi.on('agent_settled', { aborted: false })
  expect(await pi.call('shift_read', { name })).toBe(before)
  const oldTip = [...pi.saved]
  pi.saved.length = 0
  await pi.on('session_tree', { oldLeafId: 'd', newLeafId: null })
  expect(await pi.call('shift_read', { name })).toContain('Record missing')
  const sibling = JSON.parse((await record('checkout')) ?? '')
  await writeFixture(sibling.path, original.replace('Original branch.', 'Sibling branch.'))
  await record('apply', { revision: sibling.revision })
  pi.saved.splice(0, pi.saved.length, ...oldTip)
  await pi.on('session_tree', { oldLeafId: 'sibling', newLeafId: 'd' })
  expect(await pi.call('shift_read', { name })).toBe(before)
})

test.each(['wait', 'continue'])('a sibling cannot consume a %s letter; the original branch recovers it after restart', async after => {
  const root = await project({
    '.shift/letter': '## Where I am\nBRANCH A ONLY\n## Next\ngo\n## Unverified\nnone\n## Hold\nhold',
    '.shift/board': '## Goal\ng\n## Current focus\nnone',
    '.shift/decisions': 'none',
    '.shift/settings.toml': 'schema_version = 4',
  })
  const id = 's-0000000000000001'
  let entries: unknown[] = []
  const history = branch(200_000)
  const pi = load(root, 200_000, () => [...history, ...entries])
  entries = pi.saved
  // pi's sendMessage returns void even if its later attempt to start the run fails before message_end.
  await pi.on('session_start')
  expect(await pi.call('shift', { review: 'no_changes_needed', after })).toContain('Shift accepted')
  await pi.on('agent_settled', { aborted: false })
  expect(pi.sent).toHaveLength(after === 'continue' ? 1 : 0)
  const anchor = pi.saved.find(entry => (entry as { customType?: string }).customType === 'shift:delivery') as { data: string }
  const getWait = () => native.query<{ id: string }>(root, { action: 'waiting', session: JSON.stringify(['s1', anchor.data]) }).id
  expect(getWait()).toBe(id)

  // A process can die between settlement and the branch-local wait entry. The earlier shift anchor survives.
  const beforeAdmission = [...entries]
  const original = entries.filter(entry => (entry as { customType?: string }).customType !== 'shift:wait')
  const ownerPrompt = async (session: typeof pi) => {
    await session.on('input', { text: 'hello', source: 'interactive' })
    const result = (await session.on('before_agent_start', {
      systemPromptOptions: { sections: {}, contextFiles: [] },
      messageType: 'user',
    })) as { message: { content: string } } | undefined
    return result?.message.content ?? ''
  }
  entries = []
  await pi.on('session_tree')
  expect(await ownerPrompt(pi)).not.toContain('BRANCH A ONLY')
  expect(getWait()).toBe(id)

  const resumed = load(root, 200_000, () => [...history, ...original, ...resumed.saved])
  await resumed.on('session_start')
  const delivered = await ownerPrompt(resumed)
  expect(delivered).toContain('BRANCH A ONLY')
  expect(delivered).toContain('<letter shift="s-1">')
  expect(delivered).not.toContain(id)
  expect(delivered).toContain(after === 'wait' ? 'You shifted and waited' : 'Resume the unfinished task')
  expect(getWait()).toBe(id)
  resumed.saved.push({ type: 'custom_message', customType: 'shift', content: 'Another message' })
  await resumed.on('agent_settled', { aborted: false })
  expect(getWait()).toBe(id)
  resumed.saved.push({ type: 'custom_message', customType: 'shift', content: delivered })
  await resumed.on('agent_settled', { aborted: false })
  expect(getWait()).toBe('')
  expect(await ownerPrompt(resumed)).not.toContain('BRANCH A ONLY')

  // Rewinding away the admitted message restores this branch's local note even after its archive receipt was cleared.
  const rewound = load(root, 200_000, () => [...history, ...beforeAdmission, ...rewound.saved])
  await rewound.on('session_start')
  expect(await ownerPrompt(rewound)).toContain('BRANCH A ONLY')
})

test('pi sends fresh totals outside the system block when an extension ran before the waiting letter', async () => {
  const root = await project({ '.shift/decisions': 'none' })
  const about = '---\nafter: wait\n---'
  const id = native.query(root, { action: 'begin', key: 'test', about, files: { letter: 'Private letter', board: 'Board' } })
  native.query(root, { action: 'finish', id, state: 'complete', about, limit: 30, session: JSON.stringify(['s1', null]), wait: true })
  const pi = load(root)
  await pi.on('session_start')
  const start = async (source: string) => {
    const sections: Record<string, string> = {}
    await pi.on('input', { text: 'hello', source })
    const result = await pi.on('before_agent_start', { messageType: 'user', systemPromptOptions: { sections, contextFiles: [] } })
    return { result: JSON.stringify(result ?? ''), block: sections.shift_map }
  }
  expect((await start('extension')).block).toContain('Hold 0')
  execFileSync('bun', [join(native.plugin, 'workspace/cli.mjs'), 'case', 'create', 'Private', '--status', 'Hold'], { cwd: root })
  const delivered = await start('interactive')
  expect(delivered.result).toContain('Private letter')
  expect(delivered.result).toContain('Hold 1')
  expect(delivered.block).toContain('Hold 0')
})

test('a queued shift command keeps its waiting letter until pi records the matching user message', async () => {
  const root = await project({ '.shift/decisions': 'none' })
  const session = JSON.stringify(['s1', null])
  const about = '---\ndescription: Command fixture\nafter: wait\n---'
  const id = native.query<string>(root, {
    action: 'begin',
    key: 'command',
    about,
    files: { letter: 'KEEP THIS LETTER', board: 'Current work.' },
  })
  native.query(root, { action: 'finish', id, state: 'complete', about, limit: 30, session, wait: true })
  const waiting = () => native.query<{ id: string }>(root, { action: 'waiting', session }).id
  await writeFixture(join(root, '.shift/workspace-id'), '3ae6434e-2939-48f5-bc7d-f64660177371')
  const { initial } = native.query<{ initial: string }>(root, { action: 'read', id })
  const snapshot = () => native.query<{ continuation: string } | null>(root, { action: 'context-start', shift: id, initial })
  const pi = load(root)
  await pi.on('session_start')
  pi.api.sendUserMessage = () => {
    throw new Error('queue unavailable')
  }
  await expect(Promise.resolve(pi.command('shift'))).rejects.toThrow('queue unavailable')
  expect(waiting()).toBe(id)
  await pi.on('before_agent_start', { messageType: 'custom', systemPromptOptions: { sections: {}, contextFiles: [] } })
  expect(snapshot()).toBeNull()

  let queued = ''
  pi.api.sendUserMessage = text => {
    queued = text
  }
  await pi.command('shift', 'Owner words after the letter.')
  expect(queued.split('KEEP THIS LETTER')).toHaveLength(2)
  expect(queued.split('Owner words after the letter.')).toHaveLength(2)
  expect(waiting()).toBe(id)
  pi.saved.push({ type: 'message', message: { role: 'user', content: 'Unrelated user message.' } })
  await pi.on('agent_settled', { aborted: false })
  expect(waiting()).toBe(id)
  pi.saved.push({ type: 'message', message: { role: 'user', content: queued } })
  await pi.on('agent_settled', { aborted: false })
  expect(waiting()).toBe('')
  expect(snapshot()?.continuation).toContain('KEEP THIS LETTER')
  expect(snapshot()?.continuation).not.toContain('Owner words after the letter.')
})

test('branch checkpoints preserve the map and changes across resume', async () => {
  const path = 'docs/api.md'
  const body = '---\ndescription: API guide\n---\n# API\n## Slots\none\n## Stable\ntwo\n'
  const root = await project({ [path]: body, '.shift/settings.toml': 'schema_version = 4\n[docs]\nsources = ["docs"]\n' })
  const writer = load(root)
  const reader = load(root)
  await writer.on('session_start')
  await writer.call('shift_start')
  const run = async (session: ReturnType<typeof load>) => {
    const event = { systemPromptOptions: { sections: {} as Record<string, string>, contextFiles: [] }, messageType: 'user' }
    const message = await session.on('before_agent_start', event)
    await session.on('context_with_system', { messages: [] })
    expect(JSON.stringify(event.systemPromptOptions.contextFiles)).not.toContain('API guide')
    return {
      block: event.systemPromptOptions.sections.shift_map,
      doctrine: event.systemPromptOptions.sections.shift,
      message: JSON.stringify(message ?? ''),
    }
  }
  await reader.on('session_start')
  const first = await run(reader)
  expect(first.block).toContain('api.md')
  expect(first.block).not.toMatch(/Slots\n.*Stable/)
  expect((await run(writer)).block).toBe(first.block)
  const content = body.replace('one', 'new body').replace('## Stable', '## Revised')
  const call = { toolCallId: 'write1', toolName: 'write', input: { path, content } }
  await writer.on('tool_call', call)
  await writeFixture(join(root, path), content)
  expect(JSON.stringify((await writer.on('tool_result', { ...call, content: [] })) ?? '')).not.toContain('(changed)')
  expect((await run(writer)).message).not.toContain('Slots (changed)')
  const resumed = load(root, 200_000, () => [...reader.saved, ...resumed.saved])
  await resumed.on('session_start')
  const after = await run(resumed)
  expect(after.doctrine).toBe(first.doctrine)
  expect(after.block).toBe(first.block)
  expect(after.message).toContain('Slots (changed)')
  expect(after.message).toContain('Stable (deleted)')
  expect(after.message).not.toContain('API guide')
  expect((await run(resumed)).message).not.toContain('(changed)')
  await resumed.on('session_compact', { reason: 'manual' })
  const restoredBlock = (await run(resumed)).block
  expect(restoredBlock).toContain('api.md')
  expect(restoredBlock).not.toMatch(/Slots\n.*Revised/)
})

test('a project that has not started Shift shows one tool, no doctrine and no note, and writes nothing; the start tool starts it', async () => {
  const root = await project({ 'docs/a.md': '# A' })
  const pi = load(root)
  await pi.on('session_start')
  expect(pi.active()).toEqual(['read', 'bash', 'shift_start'])
  await expect(pi.call('shift_record', { action: 'list' })).rejects.toThrow('not started')
  const run = { systemPromptOptions: { sections: {} as Record<string, string>, contextFiles: [] }, messageType: 'user' }
  expect(await pi.on('before_agent_start', run)).toBeUndefined()
  expect(run.systemPromptOptions.sections.shift).toBeUndefined()
  await pi.command('shift-tasks')
  expect(pi.notes).toEqual(['Shift is not started in this project. Ask the agent to start it.'])
  expect(await readdir(root)).toEqual(['docs'])
  expect(await pi.call('shift_start')).toContain('# Shift')
  expect(pi.active()).toContain('shift')
  await pi.on('before_agent_start', run)
  expect(run.systemPromptOptions.sections.shift).toContain('# Shift')
  expect(await pi.call('shift_read', { name: 'board' })).toContain('none')
})

test('every open chat follows the project: a start in one activates the others, and removing the records silences them', async () => {
  const root = await project({ 'docs/a.md': '---\ndescription: The first guide\n---\n# A\n' })
  const second = load(root)
  await second.on('session_start')
  expect(second.active()).toEqual(['read', 'bash', 'shift_start'])
  // A chat that never saw the project started still brings itself up to date when it asks.
  const first = load(root)
  await first.on('session_start')
  expect(await first.call('shift_start')).toContain('Shift is started')
  expect(await second.call('shift_start')).toContain('already running')
  expect(second.active()).toContain('shift')
  const run = { systemPromptOptions: { sections: {} as Record<string, string>, contextFiles: [] }, messageType: 'user' }
  await second.on('before_agent_start', run)
  expect(run.systemPromptOptions.sections.shift_map).toContain('### docs/\n- 1 `a.md`')
  expect(run.systemPromptOptions.sections.shift_map).not.toContain('The first guide')
  // The owner takes Shift's records away: nothing is told, nothing is written, and nothing is installed.
  await rename(join(root, '.shift'), join(root, '.shift.away'))
  second.notes.length = 0
  await second.command('shift-tasks')
  expect(second.notes).toEqual(['Shift is not started in this project. Ask the agent to start it.'])
  run.systemPromptOptions.sections = {}
  expect(await second.on('before_agent_start', run)).toBeUndefined()
  expect(run.systemPromptOptions.sections.shift).toBeUndefined()
  expect(existsSync(join(root, '.shift'))).toBe(false)
  // Started again, the chat reads the project anew: the map it kept from before is gone.
  await rm(join(root, 'docs/a.md'))
  await writeFixture(join(root, 'docs/b.md'), '---\ndescription: The second guide\n---\n# B\n')
  expect(await second.call('shift_start')).toContain('Shift is started')
  run.systemPromptOptions.sections = {}
  await second.on('before_agent_start', run)
  expect(run.systemPromptOptions.sections.shift_map).toContain('### docs/\n- 1 `b.md`')
  expect(run.systemPromptOptions.sections.shift_map).not.toContain('`a.md`')
})

test('a task command from an earlier project is not offered once the project has changed under the chat', async () => {
  const root = await project({})
  const first = load(root)
  await first.on('session_start')
  await first.call('shift_start')
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4')
  const chat = load(root)
  await chat.on('session_start')
  const run = { systemPromptOptions: { sections: {} as Record<string, string>, contextFiles: [] }, messageType: 'user' }
  await chat.on('before_agent_start', run)
  expect(run.systemPromptOptions.sections.shift).toContain('sft case list')
  expect(existsSync(join(root, '.shift/bin/shift-task'))).toBe(false)
  // The records go, and a new project is started in the same root: the launcher of the old one is not there.
  await rename(join(root, '.shift'), join(root, '.shift.away'))
  await chat.on('before_agent_start', run)
  expect(await chat.call('shift_start')).toContain('Shift is started')
  run.systemPromptOptions.sections = {}
  await chat.on('before_agent_start', run)
  expect(run.systemPromptOptions.sections.shift).toContain('sft case list')
  expect(run.systemPromptOptions.sections.shift).not.toContain('.shift/bin/shift-task')
})

test('a pi child process receives the map while keeping its own tools and system sections', async () => {
  const saved = process.env.SHIFT_PI_MAIN
  try {
    process.env.SHIFT_PI_MAIN = `parent:${process.cwd()}`
    const root = await project({
      '.shift/map': '# Original map',
      '.shift/decisions': '# Owner rule\n- Lead rule\n  Permanent main\n- Helper rule\n  Permanent worker',
      '.shift/glossary': '# Shared term',
    })
    const child = load(root)
    child.ctx.mode = 'json'
    expect(child.tools.size).toBe(0)
    expect(child.active()).toEqual(['read', 'bash'])
    const messages = [{ role: 'system', content: 'Original prompt', sections: { external: 'Other plugin' }, timestamp: 0 }]
    expect(await child.on('context_with_system', { messages })).toEqual({
      messages: [{ ...messages[0], sections: { external: 'Other plugin', shift_map: expect.stringContaining('# Original map') } }],
    })
    await writeFixture(join(root, '.shift/map'), '# Updated map')
    expect(JSON.stringify(await child.on('tool_result', { content: [] }))).toContain('~ map')
    expect(JSON.stringify(await child.on('context_with_system', { messages }))).toContain('Original map')
    await child.on('session_compact', { reason: 'threshold' })
    const context = JSON.stringify(await child.on('context_with_system', { messages }))
    expect(context).toContain('# Updated map')
    expect(context).not.toContain('# Original map')
    expect(context).toContain('# Owner rule')
    expect(context).toContain('Helper rule')
    expect(context).not.toContain('Lead rule')
    expect(context).toContain('# Shared term')
    expect(context).toContain('worker instructions')
    expect(child.saved).toEqual([])
    expect((await readdir(join(root, '.shift'))).sort()).toEqual(['history.db', 'settings.toml'])
    expect(await load(await scratch('pi-child-cold')).on('context_with_system', { messages })).toBeUndefined()
  } finally {
    if (saved === undefined) delete process.env.SHIFT_PI_MAIN
    else process.env.SHIFT_PI_MAIN = saved
  }
})

test('a persisted pi child restores the delivered block until the branch replaces history', async () => {
  const saved = process.env.SHIFT_PI_MAIN
  try {
    process.env.SHIFT_PI_MAIN = `parent:${process.cwd()}`
    const root = await project({
      '.shift/map': '# First map',
      '.shift/settings.toml': 'schema_version = 4\n[docs]\nsources=[]',
      'docs/a.md': '# Topic',
    })
    const messages = [{ role: 'system', content: 'Original prompt', timestamp: 0 }]
    const context = async (child: ReturnType<typeof load>) => JSON.stringify(await child.on('context_with_system', { messages }))
    const first = load(root)
    first.ctx.sessionManager.getSessionFile = () => join(root, 'session.jsonl')
    const original = await context(first)
    expect(original).toContain('First map')
    expect(first.saved).toMatchObject([{ customType: 'shift:child-watch' }])
    await writeFixture(join(root, '.shift/map'), '# Changed map')
    await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]')
    const branchEntries = [...first.saved]
    const resumed = load(root, 0, () => branchEntries)
    resumed.ctx.sessionManager.getSessionFile = first.ctx.sessionManager.getSessionFile
    expect(resumed.tools.size).toBe(0)
    const notice = JSON.stringify(await resumed.on('before_agent_start'))
    expect(notice).toContain('~ map')
    expect(notice).toContain('Documentation switched to Shadow Docs')
    expect(notice).not.toMatch(/shift_read|doc_outline/)
    expect(await context(resumed)).toBe(original)
    expect(await resumed.on('before_agent_start')).toBeUndefined()
    branchEntries.length = 0
    await resumed.on('session_tree')
    expect(await context(resumed)).toContain('Changed map')
    branchEntries.push(...first.saved)
    await resumed.on('session_tree')
    expect(await context(resumed)).toBe(original)
    await resumed.on('session_compact')
    expect(await context(resumed)).toContain('Changed map')
  } finally {
    if (saved === undefined) delete process.env.SHIFT_PI_MAIN
    else process.env.SHIFT_PI_MAIN = saved
  }
})

test.skipIf(process.platform === 'win32')('a blocked sibling leaves a real edit for delivery, not system composition', async () => {
  const root = await project({
    '.shift/board': BOARD,
    '.shift/settings.toml': 'schema_version = 4\n[docs]\nsources=["docs"]',
    'docs/a.md': '# A',
  })
  const bin = await scratch('pi-worker')
  await writeFixture(join(bin, 'hc'), `#!/bin/sh\necho '{"address":"t2","parent":"t1","state":"live"}'\n`, { mode: 0o755 })
  const saved = {
    PATH: process.env.PATH,
    HC_TERMINAL_ID: process.env.HC_TERMINAL_ID,
    HC_PARENT: process.env.HC_PARENT,
    SHIFT_PI_MAIN: process.env.SHIFT_PI_MAIN,
  }
  try {
    Object.assign(process.env, { PATH: bin + ':' + saved.PATH, HC_TERMINAL_ID: 't2', HC_PARENT: 't1' })
    const h = load(root)
    await h.on('session_start')
    const messages = [{ role: 'system', content: 'Original prompt', timestamp: 0 }]
    await h.on('before_agent_start', { systemPromptOptions: { sections: {}, contextFiles: [] }, messageType: 'user' })
    await h.on('context_with_system', { messages })
    const read = { toolName: 'read', toolCallId: 'file', input: { path: 'docs/a.md' }, content: [] }
    const other = { toolName: 'bash', toolCallId: 'blocked', input: {}, content: [] }
    await h.on('tool_call', read)
    await h.on('tool_call', other)
    await writeFixture(join(root, 'docs/a.md'), '# Revised')
    expect(await h.on('tool_result', read)).toBeUndefined()
    await h.on('tool_execution_end', other)
    await h.on('context_with_system', { messages })
    const next = { ...other, toolCallId: 'next' }
    await h.on('tool_call', next)
    expect(JSON.stringify(await h.on('tool_result', next))).toContain('Edited: docs/a.md')
    await h.on('session_shutdown')
  } finally {
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
  }
})

test('a terminal worker starts scoped, survives reopening, and leaves the main branch alone', async () => {
  const root = await project({ 'docs/a.md': '---\ndescription: Worker reference\n---\n# A\n' })
  const parent = process.env.SHIFT_PI_MAIN
  const terminal = { HC_TERMINAL_ID: process.env.HC_TERMINAL_ID, HC_PARENT: process.env.HC_PARENT }
  let worker: ReturnType<typeof load> | undefined
  try {
    Object.assign(process.env, { HC_TERMINAL_ID: 't3', HC_PARENT: 't1' })
    worker = load(root, 0, () => [])
    await worker.on('session_start')
    expect(worker.active()).toEqual(['read', 'bash'])
    await expect(worker.call('shift_start')).rejects.toThrow('Only the main')
    expect(await worker.on('input', { source: 'interactive', text: 'Ordinary task.' })).toBeUndefined()
    expect(existsSync(join(root, '.shift'))).toBe(false)
    delete process.env.HC_TERMINAL_ID
    delete process.env.HC_PARENT
    const main = load(root)
    await main.on('session_start')
    expect(await main.call('shift_start')).toContain('Shift is started')
    await writeFixture(join(root, '.shift/map'), '# Worker reference map')
    const run = { systemPromptOptions: { sections: {}, contextFiles: [] }, messageType: 'user' }
    const files = (await readdir(join(root, '.shift'))).sort()
    expect(await worker.on('before_agent_start', run)).toBeUndefined()
    expect(run.systemPromptOptions).toEqual({ sections: {}, contextFiles: [] })
    const messages = [{ role: 'system', content: 'Original prompt', timestamp: 0 }]
    expect(JSON.stringify(await worker.on('context_with_system', { messages }))).toContain('# Worker reference map')
    await utimes(join(root, 'docs/a.md'), 1700000000, 1700000000)
    expect(JSON.stringify(await worker.on('context_with_system', { messages }))).not.toContain('Project knowledge updated')
    expect(worker.active()).toEqual(['read', 'bash', 'shift_read', 'doc_outline', 'docs_mentioning'])
    expect(await worker.call('shift_read', { path: 'docs/a.md' })).toContain('# A')
    await expect(worker.call('shift_status')).rejects.toThrow('Only the main')
    await worker.command('shift-tasks')
    await worker.command('unshift')
    expect(worker.sent).toEqual([])
    expect(worker.saved).toMatchObject([{ type: 'custom', customType: 'shift:role', data: 'worker' }, { customType: 'shift:worker-watch' }])
    expect((await readdir(join(root, '.shift'))).sort()).toEqual(files)
    expect(await main.call('shift_status')).toContain('Shift Full + Exp.')
    expect(await main.call('shift_status')).toContain('Used:')
    const entries = [...branch(400), ...worker.saved]
    const reopened = load(root, 0, () => entries)
    await reopened.on('session_start')
    await writeFixture(join(root, 'docs/a.md'), '---\ndescription: Worker reference\n---\n# A\n## Updated\nNew content.')
    const observe = async () => JSON.stringify(await reopened.on('context_with_system', { messages }))
    const prepare = async () => JSON.stringify((await reopened.on('before_agent_start', run)) ?? '')
    expect(await prepare()).toContain('~ docs/a.md — A → Updated')
    expect(await prepare()).toContain('~ docs/a.md — A → Updated')
    expect(await observe()).not.toContain('Project knowledge updated')
    expect(await prepare()).not.toContain('Project knowledge updated')
    await expect(reopened.call('shift_status')).rejects.toThrow('Only the main')
    expect(await reopened.call('doc_outline', { path: 'docs/a.md' })).toContain('A → Updated')
    await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4\nenabled = false\n')
    await worker.on('before_agent_start', run)
    expect(await worker.on('context_with_system', { messages })).toBeUndefined()
    expect(worker.active()).toEqual(['read', 'bash'])
    await expect(worker.call('shift_read', { path: 'docs/a.md' })).rejects.toThrow('enabled = false')
  } finally {
    await worker?.on('session_shutdown')
    for (const [name, value] of Object.entries(terminal)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    if (parent === undefined) delete process.env.SHIFT_PI_MAIN
    else process.env.SHIFT_PI_MAIN = parent
  }
})

test('Shift commands are available before the first prompt of a main chat', async () => {
  const root = await project({ '.shift/board': '## Goal\n- Work.' })
  for (const command of ['shift-tasks', 'shift', 'unshift']) {
    const host = load(root, 0, () => [])
    await host.on('session_start')
    expect(await host.call('shift_status')).toContain('Used:')
    await host.command(command)
    expect(host.saved).not.toContainEqual({ type: 'custom', customType: 'shift:role', data: 'worker' })
  }
})

test('pi resumes from a saved base using the delivered reminder on this branch, not the new target', async () => {
  const root = await project({ '.shift/board': BOARD })
  const about = '---\nafter: wait\nresult: shifted\ntokens: 300K → 20K\nsession: s1\n---'
  const id = native.query(root, { action: 'begin', key: 'fixture', about, files: { board: BOARD, letter: LETTER } })
  native.query(root, { action: 'finish', id, state: 'complete', about, limit: 30 })
  const prompt = async (pi: ReturnType<typeof load>) => {
    const result = await pi.on('before_agent_start', { systemPromptOptions: { sections: {}, contextFiles: [] }, messageType: 'user' })
    return (result as { message?: { content: string } })?.message?.content ?? ''
  }
  const early = load(root)
  early.setTokens(150_000)
  await early.on('session_start')
  expect(await early.call('shift_status')).toContain('Save reminder at 160K')
  expect(await prompt(early)).not.toContain('save your working letter now')
  early.setTokens(160_000)
  expect(await early.call('shift_status')).toContain('Save reminder due at 160K')
  const note = await prompt(early)
  expect(note).toContain('save your working letter now')
  const earlier = note.replace('160K of 184K used.', '840K of 1000K used.')
  const delivered = { ...branch(0)[0], message: { role: 'toolResult', content: [{ ...JSON.parse('{"type":"text"}'), text: earlier }] } }
  const entries: unknown[] = [delivered]
  const late = load(root, 0, () => entries)
  let tokens = 850_000
  late.ctx.getContextUsage = () => ({ tokens, contextWindow: 1_016_000 })
  await late.on('session_start')
  expect(await late.call('shift_status')).toContain('already given at 840K')
  tokens = 920_000
  expect(await prompt(late)).not.toContain('save your working letter now')
  entries.push(JSON.parse('{"type":"compaction","id":"new"}'), { ...branch(0)[0], message: { role: 'user', content: earlier } })
  await late.on('session_tree', {})
  expect(await prompt(late)).toContain('save your working letter now')
})

test('context progress reaches the next prompt once when enabled', async () => {
  const pi = load(await project({ '.shift/settings.toml': 'schema_version = 4\n[hints]\nprogress = true\n' }))
  await pi.on('session_start')
  const prompt = async () =>
    JSON.stringify(
      (await pi.on('before_agent_start', {
        systemPromptOptions: { sections: {}, contextFiles: [] },
        messageType: 'user',
        text: 'Continue',
      })) ?? '',
    )
  await prompt()
  pi.setTokens(100_000)
  expect(await prompt()).toContain('Context estimate:')
  await pi.on('context_with_system', { messages: [] })
  expect(await prompt()).not.toContain('Context estimate:')
})

test('manual restore after expiry keeps queued text and images until their branch records the notice', async () => {
  const root = await project({ '.shift/decisions': 'none' })
  const session = JSON.stringify(['s1', null])
  const save = (key: string) => {
    const about = '---\nafter: wait\nresult: shifted\n---'
    const id = native.query<string>(root, { action: 'begin', key, about, files: { board: 'board', letter: key } })
    native.query(root, {
      action: 'finish',
      id,
      about,
      state: 'complete',
      wait: true,
      session: key === 'OLD BODY' ? session : 'other',
      limit: 1,
      expireWait: true,
    })
    return id
  }
  const old = save('OLD BODY')
  save('CURRENT BODY')
  const status = () => native.query<{ notice?: { id: string } }>(root, { action: 'waiting', session, id: old })
  const image = { type: 'image', data: 'AA==', mimeType: 'image/png' }
  const entries: unknown[] = [
    ...branch(200_000),
    {
      type: 'custom',
      customType: 'shift:wait',
      data: { note: { dir: old, context: 'OLD BODY', files: [], held: [{ text: 'Queued input', attachments: [image] }] } },
    },
  ]
  for (const admitted of [false, true]) {
    const pi = load(root, 200_000, () => [...entries, ...pi.saved])
    await pi.on('session_start')
    await pi.command('unshift')
    const content = pi.sent.at(-1)
    expect(content).toEqual([{ type: 'text', text: expect.stringContaining('Queued input') }, image])
    expect(JSON.stringify(content)).toContain('aged out')
    expect(JSON.stringify(content)).toContain('CURRENT BODY')
    expect(JSON.stringify(content)).not.toContain('OLD BODY')
    expect(status().notice?.id).toBe(old)
    if (admitted) {
      pi.saved.push({ type: 'custom_message', customType: 'shift', content })
      await pi.on('agent_settled', { aborted: false })
      expect(status().notice).toBeUndefined()
    }
    entries.push(...pi.saved)
  }
})

test('a queued warning with held input never acknowledges a letter that was not in the message', async () => {
  const root = await project({
    '.shift/letter': '## Where I am\nRETRY LETTER\n## Next\ngo\n## Unverified\nnone\n## Hold\nhold',
    '.shift/board': '## Goal\ng\n## Current focus\nnow',
    '.shift/decisions': 'none',
    '.shift/settings.toml': 'schema_version = 4',
  })
  const pi = load(root)
  await pi.on('session_start')
  expect(await pi.call('shift', { after: 'wait', review: 'updated' })).toContain('Shift accepted')
  await pi.on('input', { text: 'Held words', source: 'interactive' })
  const original = nodeStore.archive
  let fail = true
  nodeStore.archive = async (path, input) => {
    const request = JSON.parse(input)
    if (fail && request.action === 'waiting' && !request.key) {
      fail = false
      throw Error('transient')
    }
    return native.run(path, input)
  }
  try {
    await pi.on('agent_settled', { aborted: false })
  } finally {
    nodeStore.archive = original
  }
  const content = pi.sent[0]
  expect(content).toContain('Held words')
  expect(content).not.toContain('RETRY LETTER')
  pi.saved.push({ type: 'custom_message', customType: 'shift', content })
  await pi.on('agent_settled', { aborted: false })
  const id = native.latest(root)!.id
  expect(native.query<{ id: string }>(root, { action: 'waiting', session: JSON.stringify(['s1', id]) }).id).toBe(id)
  await pi.on('input', { text: 'Retry', source: 'interactive' })
  const retry = await pi.on('before_agent_start', { messageType: 'user', systemPromptOptions: { sections: {}, contextFiles: [] } })
  expect(JSON.stringify(retry)).toContain('RETRY LETTER')
  expect(JSON.stringify(retry)).not.toContain('Held words')
})

test('a rewound branch with a removed snapshot keeps just the queued user input until admission', async () => {
  const root = await project({ '.shift/decisions': 'none' })
  const old = native.seed(root, 'EXPIRED TEXT', 'Board')
  native.query(root, { action: 'delete', id: old })
  const image = { type: 'image', mimeType: 'image/png', data: 'AA==' }
  const entries: unknown[] = [
    ...branch(200_000),
    {
      type: 'custom',
      customType: 'shift:wait',
      data: { note: { dir: old, files: [], context: 'EXPIRED TEXT', held: [{ text: 'Surviving input', attachments: [image] }] } },
    },
  ]
  const about = '---\nafter: wait\n---'
  const id = native.query<string>(root, { action: 'begin', key: 'next', about, files: { board: 'Board', letter: 'NEXT CHAT' } })
  native.query(root, { action: 'finish', id, session: 'next', state: 'complete', about, limit: 2, wait: true })
  for (const attempt of [1, 2, 3]) {
    const pi = load(root, 200_000, () => [...entries, ...pi.saved])
    await pi.on('session_start')
    await pi.on('input', { text: 'hello', source: 'interactive' })
    const result = (await pi.on('before_agent_start', { messageType: 'user', systemPromptOptions: { sections: {}, contextFiles: [] } })) as
      | { message?: { content: unknown } }
      | undefined
    const content = result?.message?.content
    const text = JSON.stringify(content ?? '')
    expect(text).not.toContain('EXPIRED TEXT')
    expect(text).not.toContain('action=')
    if (attempt === 3) expect(text).not.toContain('Surviving input')
    else {
      expect(text).toContain('Surviving input')
      expect(text).toContain('AA==')
    }
    if (attempt === 2) {
      pi.saved.push({ type: 'custom_message', customType: 'shift', content })
      await pi.on('agent_settled', { aborted: false })
    }
    entries.push(...pi.saved)
  }
})

function recordContinuation(pi: ReturnType<typeof load>) {
  pi.saved.push({ type: 'custom_message', customType: 'shift', content: pi.sent[0] })
}

test.each(['receipt', 'held', 'late error', 'command'])('pi restores branch evidence after interruption (%s)', async scenario => {
  const root = await project({
    '.shift/letter': '## Where I am\nBRANCH LETTER\n## Next\ngo\n## Unverified\nnone\n## Hold\nhold',
    '.shift/board': '## Goal\ng\n## Current focus\nnow',
    '.shift/decisions': 'none',
    '.shift/settings.toml': 'schema_version = 4',
  })
  if (scenario === 'command') await writeFixture(join(root, '.shift/workspace-id'), '3ae6434e-2939-48f5-bc7d-f64660177371')
  const pi = load(root)
  await pi.on('session_start')
  expect(await pi.call('shift', { after: 'wait', review: 'updated' })).toContain('Shift accepted')
  if (scenario === 'late error') {
    pi.ctx.compact = options => {
      pi.saved.push({ type: 'compaction', id: 'changed' })
      options.onError(new Error('projection failed'))
    }
    await pi.on('agent_settled', { aborted: false })
    expect(pi.sent).toEqual([])
    expect(native.latest(root)?.state).toBe('unsettled')
    return
  }
  const id = native.latest(root)!.id
  const waiting = () => native.query<{ id: string }>(root, { action: 'waiting', session: JSON.stringify(['s1', id]) }).id
  if (scenario === 'held') {
    const image = { type: 'image', mimeType: 'image/png', data: 'AA==' }
    expect(await pi.on('input', { text: 'Captured words', source: 'interactive', images: [image] })).toEqual({ action: 'handled' })
  } else {
    expect(await pi.on('input', { text: 'New input', source: 'interactive' })).toEqual({ action: 'handled' })
    await pi.on('agent_settled', { aborted: false })
    expect(pi.sent[0]).toContain('BRANCH LETTER')
    recordContinuation(pi)
    if (scenario === 'command') {
      const restored = load(root, 200_000, () => [...branch(200_000), ...structuredClone(pi.saved), ...restored.saved])
      await restored.on('session_start')
      let request = ''
      restored.api.sendUserMessage = text => {
        request = text
      }
      await restored.command('shift', 'New owner request')
      expect(request).not.toContain('BRANCH LETTER')
      await restored.on('before_agent_start', { messageType: 'user', systemPromptOptions: { sections: {}, contextFiles: [] } })
      const { initial } = native.query<{ initial: string }>(root, { action: 'read', id })
      const start = native.query<{ continuation: string }>(root, { action: 'context-start', shift: id, initial })
      expect(start.continuation).toContain('BRANCH LETTER')
      expect(JSON.stringify(start)).not.toContain('New owner request')
      return
    }
    const archive = nodeStore.archive
    nodeStore.archive = async (path, input) => {
      if (JSON.parse(input).action === 'received') throw Error('offline')
      return native.run(path, input)
    }
    try {
      await pi.on('agent_settled', { aborted: false })
      expect(waiting()).toBe(id)
    } finally {
      nodeStore.archive = archive
    }
  }
  const resumed = load(root, 200_000, () => [...branch(200_000), ...pi.saved, ...resumed.saved])
  await resumed.on('session_start')
  await resumed.on('input', { text: 'hello', source: 'interactive' })
  const result = await resumed.on('before_agent_start', { messageType: 'user', systemPromptOptions: { sections: {}, contextFiles: [] } })
  const text = JSON.stringify(result ?? {})
  expect(text).not.toContain('BRANCH LETTER')
  if (scenario === 'held') {
    expect(text).toContain('Captured words')
    expect(text).toContain('AA==')
  } else expect(waiting()).toBe('')
})

test('pi holds input through compaction and does not queue a competing shift or restore', async () => {
  const root = await project({
    '.shift/board': BOARD,
    '.shift/decisions': 'none',
    '.shift/letter': LETTER,
    '.shift/settings.toml': 'schema_version = 4',
  })
  const pi = load(root)
  const commands: string[] = []
  pi.api.sendUserMessage = text => commands.push(text)
  const callback = Promise.withResolvers<Parameters<typeof pi.ctx.compact>[0]>()
  pi.ctx.compact = callback.resolve
  await pi.on('session_start')
  native.seed(root, 'OLDER LETTER', BOARD)
  const args = { after: 'wait', review: 'updated' }
  expect(await pi.call('shift', args)).toContain('Shift accepted')
  expect(native.latest(root)?.about).toContain('description: fixing tests')
  await pi.command('shift', 'competing shift')
  const settling = pi.on('agent_settled', { aborted: false })
  const request = await callback.promise
  await pi.command('unshift')
  const image = { mimeType: 'image/png', data: 'AA==' }
  expect(await pi.on('input', { text: 'During replacement', source: 'interactive', images: [image] })).toEqual({ action: 'handled' })
  request.onComplete({ tokensBefore: 96000, estimatedTokensAfter: 22000 })
  await settling
  expect(commands).toEqual([])
  expect(pi.sent).toHaveLength(1)
  expect(pi.sent[0]).toEqual([{ type: 'text', text: expect.stringMatching(/HOLD-THIS[\s\S]+During replacement$/) }, image])
  expect(pi.notes.filter(row => row.includes('in progress'))).toHaveLength(2)
  recordContinuation(pi)
  await pi.on('agent_settled', { aborted: false })
  expect(pi.sent).toHaveLength(1)
})

test.each(['wait', 'continue'])('a late %s result cannot change the new pi branch', async after => {
  const root = await project({
    '.shift/letter': '## Where I am\nBRANCH LETTER\n## Next\ngo\n## Unverified\nnone\n## Hold\nhold',
    '.shift/board': '## Goal\ng\n## Current focus\nnow',
    '.shift/decisions': 'none',
    '.shift/settings.toml': 'schema_version = 4',
  })
  const pi = load(root)
  await pi.on('session_start')
  expect(await pi.call('shift', { after, review: 'updated' })).toContain('Shift accepted')
  const callback = Promise.withResolvers<Parameters<typeof pi.ctx.compact>[0]>()
  pi.ctx.compact = callback.resolve
  const settling = pi.on('agent_settled', { aborted: false })
  const request = await callback.promise
  request.onComplete({ tokensBefore: 200000, estimatedTokensAfter: 20000 })
  pi.saved.splice(0)
  pi.saved.push({
    type: 'custom',
    customType: 'shift:wait',
    data: { note: { dir: '', context: '', files: [], held: [{ text: 'Branch B input' }] } },
  })
  await pi.on('session_tree', { newLeafId: 'different', oldLeafId: 'original' })
  await settling
  expect(pi.sent).toEqual([])
  await pi.on('input', { text: 'hello', source: 'interactive' })
  const delivered = await pi.on('before_agent_start', { messageType: 'user', systemPromptOptions: { sections: {}, contextFiles: [] } })
  expect(JSON.stringify(delivered)).not.toContain('BRANCH LETTER')
  expect(JSON.stringify(delivered)).toContain('Branch B input')
})

test('the whole main block survives edits, a dropped prompt and branch reload', async () => {
  const root = await project({
    '.shift/decisions': 'Original rule',
    '.shift/glossary': 'First term',
    '.shift/map': '# First map',
    'details.md': 'Initial file',
    '.shift/settings.toml': 'schema_version = 4\n[files]\nalways=["details.md"]\n',
  })
  const pi = load(root)
  const prepare = async (h: ReturnType<typeof load>) => {
    const systemPromptOptions = { sections: {}, contextFiles: [] as { path: string; content: string }[] }
    const note = JSON.stringify((await h.on('before_agent_start', { messageType: 'user', systemPromptOptions })) ?? '')
    return { systemPromptOptions, note }
  }
  await pi.on('session_start')
  const first = await prepare(pi)
  await pi.on('context_with_system', { messages: [] })
  expect(first.systemPromptOptions.sections).toMatchObject({ shift_map: expect.stringContaining('<shift-record name="decisions">') })
  expect(first.systemPromptOptions.sections).toMatchObject({ shift_map: expect.stringContaining('<shift-record name="glossary">') })
  expect(JSON.stringify(first.systemPromptOptions.sections)).toContain('Original rule')
  const order = JSON.stringify(first.systemPromptOptions.sections)
  expect(order.indexOf('## Working with Shift')).toBeLessThan(order.indexOf('Original rule'))
  expect(order.indexOf('Original rule')).toBeLessThan(order.indexOf('First term'))
  expect(order.indexOf('First term')).toBeLessThan(order.indexOf('<shift-record name=\\"map'))
  expect(await pi.call('shift_guide')).toBe((first.systemPromptOptions.sections as { shift: string }).shift)
  expect(first.systemPromptOptions.contextFiles).toEqual([{ path: 'details.md', content: 'Initial file' }])
  const previous = structuredClone(pi.saved)
  const entry = previous.find(row => (row as { customType: string }).customType === 'shift:map-file') as {
    data: { version?: number; doctrine: string }
  }
  entry.data.version = 11
  const checkpoint = previous.findLast(row => (row as { customType: string }).customType === 'shift:map') as {
    data: { mapNotes: string[] }
  }
  checkpoint.data.mapNotes = ['Queued document change.']
  entry.data.doctrine = 'At the final hint shift now. Use after="continue".'
  const upgrade = load(root, 0, () => previous)
  await upgrade.on('session_start')
  const upgraded = await prepare(upgrade)
  const nextBlock = upgraded.systemPromptOptions.sections
  expect(upgraded.note).toContain('Queued document change.')
  await upgrade.on('context_with_system', { messages: [] })
  expect((await prepare(upgrade)).note).not.toContain('Queued document change.')
  expect(nextBlock).toMatchObject({ shift: expect.stringContaining('Shift Full + Exp.') })
  expect(JSON.stringify(nextBlock)).not.toContain('At the final hint shift now')
  expect(nextBlock).toMatchObject({ shift: expect.stringContaining('after="continue"') })
  for (const path of ['.shift/decisions', '.shift/glossary', 'details.md']) await writeFixture(join(root, path), 'Updated text')
  const resumed = load(root, 0, () => pi.saved)
  await resumed.on('session_start')
  for (const attempt of [1, 2]) {
    const next = await prepare(resumed)
    expect(next.systemPromptOptions).toEqual(first.systemPromptOptions)
    expect(next.note).toContain('decisions')
    expect(next.note).toContain('glossary')
    expect(next.note).toContain('details.md')
    expect(next.note).not.toContain('Updated text')
    if (attempt === 2) await resumed.on('context_with_system', { messages: [] })
  }
  expect((await prepare(resumed)).note).not.toContain('decisions')
  await writeFixture(join(root, '.shift/decisions'), 'Another rule')
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4\n')
  expect((await prepare(resumed)).systemPromptOptions).toEqual(first.systemPromptOptions)
  await resumed.on('session_compact', { reason: 'manual' })
  expect(JSON.stringify((await prepare(resumed)).systemPromptOptions)).toContain('Another rule')
})

test('a fork from before the Sub marker keeps the source restriction in a new runtime', async () => {
  const root = await scratch('fork-source')
  const before = { SHIFT_PI_MAIN: process.env.SHIFT_PI_MAIN, SHIFT_PROFILE: process.env.SHIFT_PROFILE }
  try {
    delete process.env.SHIFT_PI_MAIN
    process.env.SHIFT_PROFILE = 'sub'
    const sub = load(root)
    await sub.on('session_start')
    const previousSessionFile = join(root, 'previous.jsonl')
    await writeFixture(previousSessionFile, sub.saved.map(entry => JSON.stringify(entry)).join('\n'))
    delete process.env.SHIFT_PROFILE
    process.env.SHIFT_PROFILE = 'off'
    const fork = load(root, 0, () => [])
    await fork.on('session_start', { reason: 'fork', previousSessionFile })
    delete process.env.SHIFT_PROFILE
    const resumed = load(root, 0, () => fork.saved)
    await resumed.on('session_start')
    await expect(resumed.call('shift_start')).rejects.toThrow('Only the main')
    expect(fork.active()).toEqual(['read', 'bash'])
    await expect(fork.call('shift_start')).rejects.toThrow('Only the main')
    expect(fork.saved).toContainEqual(expect.objectContaining({ customType: 'shift:role', data: 'worker' }))
  } finally {
    for (const [key, value] of Object.entries(before))
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
  }
})

test('pi uses the active session settings for model overrides, disabling and the retained tail', async () => {
  const pi = load(
    await project({
      '.shift/board': BOARD,
      '.shift/letter': LETTER,
      '.shift/settings.toml': 'schema_version = 4',
      '.pi/settings.json': '{"compaction":{"reserveTokens":80000}}',
    }),
    40_000,
  )
  await pi.on('session_start')
  expect(await pi.call('shift_status')).toContain('by itself at 184K')
  expect(await pi.call('shift_status')).toContain('Save reminder at 160K')
  pi.api.getSettings = () => ({
    compaction: { reserveTokens: 80_000, keepRecentTokens: 30_000, modelOverrides: { 'probe/special': { reserveTokens: 60_000 } } },
  })
  expect(await pi.call('shift_status')).toContain('by itself at 120K')
  pi.ctx.model = { provider: 'probe', id: 'special' }
  Object.assign(pi.ctx.model, { contextWindow: 200_000, maxTokens: 128_000 })
  expect(await pi.call('shift_status')).toContain('Save reminder at 129K')
  expect(await pi.call('shift_status')).toContain('by itself at 140K')
  await expect(pi.call('shift', { review: 'no_changes_needed', after: 'wait' })).rejects.toThrow('keeps its last 30K')
  pi.api.getSettings = () => ({ compaction: { enabled: false } })
  expect(await pi.call('shift_status')).toContain('replacement is off')
})

test('pi anchors skill notes to the accepted continuation across replay and restart', async () => {
  const root = await project({ '.shift/letter': LETTER, '.shift/board': BOARD, '.shift/decisions': 'none' })
  const file = join(root, 'skills/demo/SKILL.md')
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, '# A procedure')
  const skill = { name: 'demo', filePath: file, description: 'Demo skill', sourceInfo: { scope: 'user' } }
  const fields = { action: 'global-note', file, input: { text: 'One continuation hint.' } }
  const preview = native.query<{ revision: string }>(root, fields)
  native.query(root, { ...fields, revision: preview.revision })
  const h = load(root)
  let sent: Record<string, unknown> | undefined
  h.api.sendMessage = message => {
    sent = { ...message }
    return h.sent.push(message.content)
  }
  await h.on('session_start')
  expect(await h.call('shift', { review: 'no_changes_needed', after: 'continue' })).toContain('Shift accepted')
  await h.on('agent_settled', { aborted: false })
  expect(h.sent).toHaveLength(1)
  const resumed = { role: 'custom', timestamp: 10, ...sent }
  const system = { role: 'system', sections: { skills: formatSkillsForPrompt([skill as never]) } }
  const before = (host: ReturnType<typeof load>) =>
    host.on('before_agent_start', {
      messageType: 'custom',
      systemPromptOptions: { sections: {}, contextFiles: [], skills: [skill], selectedTools: ['read'] },
    })
  const context = async (host: ReturnType<typeof load>, messages: unknown[]) =>
    JSON.stringify((await host.on('context_with_system', { messages })) ?? '')
  await before(h)
  expect(await context(h, [system, { ...resumed, details: undefined }])).not.toContain('One continuation hint.')
  expect(await context(h, [system, { ...resumed, customType: 'other' }])).not.toContain('One continuation hint.')
  expect(await context(h, [{ role: 'system', sections: {} }, resumed])).not.toContain('One continuation hint.')
  const admitted = await context(h, [system, resumed])
  expect(admitted.match(/One continuation hint/g)).toHaveLength(1)
  expect(await context(h, [system, resumed])).toBe(admitted)
  const next = load(root)
  next.saved.push(...h.saved)
  await next.on('session_start')
  await before(next)
  const replay = await context(next, [
    system,
    { ...resumed, timestamp: 11 },
    { role: 'assistant', timestamp: 12, content: 'Working' },
    { role: 'user', timestamp: 13, content: 'Status' },
  ])
  expect(replay.match(/One continuation hint/g)).toHaveLength(1)
  expect(JSON.parse(replay).messages[2].content).toContain('One continuation hint.')
  expect(next.sent).toHaveLength(0)
})

test.each([false, true])('pi checks the final skill list and restores only branch-local notices, project=%s', async started => {
  const root = await project(started ? { '.shift/board': BOARD } : {})
  const file = join(root, 'skills/demo/SKILL.md')
  await mkdir(join(dirname(file), 'references'), { recursive: true })
  await writeFile(file, '# A procedure')
  await writeFile(join(dirname(file), 'references/private.md'), 'Changing details')
  const skill = { name: 'demo', filePath: file, description: 'Demo skill', sourceInfo: { scope: 'user' } }
  const fields = { action: 'global-note', file, input: { text: 'First skill hint.', places: [{ file: 'references/private.md' }] } }
  const preview = native.query<{ revision: string }>(root, fields)
  const note = native.query<{ id: string; revision: string }>(root, { ...fields, revision: preview.revision })
  const h = load(root)
  await h.on('session_start')
  const before = (host: ReturnType<typeof load>) =>
    host.on('before_agent_start', {
      messageType: 'user',
      systemPromptOptions: { sections: {}, contextFiles: [], skills: [skill], selectedTools: ['read'] },
    })
  const system = { role: 'system', sections: { skills: formatSkillsForPrompt([skill as never]) } }
  const user = { role: 'user', content: 'Check', timestamp: 1 }
  const request = async (host: ReturnType<typeof load>, messages: unknown[]) =>
    JSON.stringify((await host.on('context_with_system', { messages })) ?? '')
  expect(JSON.stringify((await before(h)) ?? '')).not.toContain('First skill hint.')
  expect(await request(h, [{ role: 'system', sections: {} }, user])).not.toContain('First skill hint.')
  expect(await request(h, [system, { role: 'system', sections: { skills: null } }, user])).not.toContain('First skill hint.')
  if (started) await expect(h.call('shift_read', { annotation: note.id })).rejects.toThrow('unavailable')
  const force = {
    sections: {},
    contextFiles: [],
    skills: [skill],
    selectedTools: ['read'],
    forceSystemPrompt: undefined as string | undefined,
  }
  await h.on('before_agent_start', { systemPromptOptions: force, messageType: 'user' })
  force.forceSystemPrompt = 'Replacement'
  expect(await request(h, [system, user])).not.toContain('First skill hint.')
  await before(h)
  if (!started) {
    for (const event of ['session_tree', 'session_compact']) {
      const read = nodeStore.realPath!
      let crossed = false
      const original = nodeStore.archive!
      let replay = false
      nodeStore.archive = async (dir, input) => {
        const result = await original(dir, input)
        if (JSON.parse(input).action === 'skill-report') replay = true
        return result
      }
      nodeStore.realPath = async path => {
        if (replay && !crossed && path === join(dirname(file), 'references/private.md')) {
          crossed = true
          await h.on(event)
        }
        return read(path)
      }
      try {
        expect(await request(h, [system, user])).not.toContain('First skill hint.')
        expect(crossed).toBe(true)
        expect(JSON.stringify(h.saved)).not.toContain('First skill hint.')
      } finally {
        nodeStore.realPath = read
        nodeStore.archive = original
      }
      await before(h)
    }
  }
  const first = await request(h, [system, user])
  expect(first).toContain('First skill hint.')
  expect(await request(h, [system, user])).toBe(first)
  const other = { ...skill, filePath: join(dirname(file), 'references/private.md'), name: 'different' }
  const both = { sections: {}, contextFiles: [], skills: [skill, other], selectedTools: ['read'] }
  await h.on('before_agent_start', { systemPromptOptions: both, messageType: 'user' })
  const hidden = { role: 'system', sections: { skills: formatSkillsForPrompt([other as never]) } }
  const restored = { role: 'system', sections: { skills: formatSkillsForPrompt([skill, other] as never[]) } }
  expect(await request(h, [system, user, hidden, { ...user, timestamp: 11 }])).not.toContain('First skill hint.')
  await h.on('before_agent_start', { systemPromptOptions: both, messageType: 'user' })
  expect(
    (await request(h, [system, user, hidden, { ...user, timestamp: 11 }, restored, { ...user, timestamp: 12 }])).match(/First skill hint/g),
  ).toHaveLength(1)
  if (started) {
    expect(await h.call('shift_read', { annotation: note.id })).toContain('First skill hint.')
    const settings = join(root, '.shift/settings.toml')
    await writeFile(settings, 'schema_version = 4\n[docs]\nexclude=["skills/demo/references/private.md"]')
    await expect(h.call('shift_read', { annotation: note.id })).rejects.toThrow('unavailable')
    expect(await h.call('shift_read', { annotation: 'graph' })).not.toContain(note.id)
    await writeFile(settings, 'schema_version = 4')
  } else {
    expect(existsSync(join(root, '.shift'))).toBe(false)
    const old = h.saved.splice(0)
    await h.on('session_tree')
    await before(h)
    expect(await request(h, [system, { ...user, timestamp: 2 }])).toContain('First skill hint.')
    h.saved.splice(0, h.saved.length, ...old)
  }
  const update = { action: 'global-note', file, input: { id: note.id, previous: note.revision, text: 'Updated skill hint.' } }
  const draft = native.query<{ revision: string }>(root, update)
  native.query(root, { ...update, revision: draft.revision })
  const resumed = load(root)
  resumed.saved.push(...h.saved)
  await resumed.on('session_start')
  await before(resumed)
  const turns = [system, user, { ...user, timestamp: 3 }]
  const accepted = await request(resumed, turns)
  expect(accepted).toContain('First skill hint.')
  expect(accepted.match(/Updated skill hint/g)).toHaveLength(1)
  await before(resumed)
  const next = await request(resumed, [...turns, { ...user, timestamp: 4 }])
  expect(JSON.parse(next).messages.slice(0, -1)).toEqual(JSON.parse(accepted).messages)
})

test('pi keeps a sent prefix intact and checks the original places of an older caption after detachment', async () => {
  const root = await project({ '.shift/board': BOARD, 'docs/private.md': 'Private details', 'skills/demo/SKILL.md': '# Demo' })
  const h = load(root)
  await h.on('session_start')
  const skill = { name: 'demo', filePath: join(root, 'skills/demo/SKILL.md'), description: 'Demo skill', sourceInfo: { scope: 'project' } }
  const options = { sections: {}, contextFiles: [], skills: [skill], selectedTools: ['read'] }
  const before = () => h.on('before_agent_start', { systemPromptOptions: options, messageType: 'user' })
  const system = { role: 'system', sections: { skills: formatSkillsForPrompt([skill as never]) } }
  const user = { role: 'user', content: 'Example', timestamp: 1 }
  const request = async (...rest: unknown[]) =>
    JSON.stringify((await h.on('context_with_system', { messages: [system, user, ...rest] })) ?? '')
  await before()
  expect(await request()).not.toContain('Only inside this project.')
  const save = async (args: object) => {
    const preview = JSON.parse((await h.call('shift_record', { action: 'prepare', ...args }))!)
    return JSON.parse((await h.call('shift_record', { action: 'annotate', ...args, revision: preview.revision }))!)
  }
  const note = await save({
    annotation: 'new',
    replacement: 'Only inside this project.',
    places: [{ skill: 'demo' }, { path: 'docs/private.md' }],
  })
  const prior = [
    { role: 'assistant', timestamp: 2 },
    { role: 'toolResult', timestamp: 3 },
  ]
  expect(await request(...prior)).not.toContain('Only inside this project.')
  await before()
  const next = { ...user, timestamp: 4 }
  expect(await request(...prior, next)).toContain('Only inside this project.')
  await save({ annotation: note.id, revision: note.revision, detach: [1] })
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nexclude=["docs/private.md"]')
  await before()
  expect(await request(...prior, next, { ...user, timestamp: 5 })).not.toMatch(/Only inside this project|no longer available/)
})
