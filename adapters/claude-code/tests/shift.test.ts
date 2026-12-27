import type { TestBody } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'
import { growthOf, MOD_HOST, SHIFT_NOW, shiftFill } from '../../../core/src/index'
import { archiveFixture, emptyArchive } from '../../../core/test/archive-fixture'
import { BOARD, DECISIONS, EXPERIENCE_EDITS, LETTER } from '../../../core/test/data'
import { claudeStore, projectOf } from '../hooks/disk'
import { directRefusal } from '../hooks/handover'

const AT = Date.UTC(2026, 9, 23, 14, 5, 9)
const ID = 's-0000000000000001'

type On = Parameters<TestBody>[1]

function stubRoleStore(on: On) {
  const saved = new Map<string, unknown>()
  on('store.get', (_$, { key }) => ({ value: saved.get(key) }))
  on('store.set', (_$, { key, value }) => {
    saved.set(key, value)
    return { value: undefined }
  })
  return saved
}

function stubSession(
  on: On,
  files: Map<string, string>,
  logs: string[] = [],
  tokens = () => 50000,
  ignored = 0,
  history: { role: string; content: unknown }[] = [],
  session = () => 'sess',
  window = 200_000,
  initialRole: 'main' | 'manual' = 'main',
  terminal?: { env: Record<string, string>; root?: string; calls?: object[]; beforeRoot?(): Promise<void> },
  measurement?: {
    model: string
    beforeModel?(): Promise<void>
    summary(): { model: string; isAutoCompactEnabled: boolean; autoCompactThreshold?: number } | undefined
  },
) {
  on('env.get', (_$, { name }) => ({ value: terminal?.env[name] }))
  on('ui.invalidate', () => ({ value: undefined }))
  if (initialRole === 'main') {
    on('store.get', (_$, { key }, next) => (key.startsWith('role:') ? { value: 'main' } : next({ key })))
  }
  on('session.root', async () => {
    await terminal?.beforeRoot?.()
    return { value: terminal?.root ?? '/proj' }
  })
  on('session.messages', () => ({ value: history as never }))
  on('session.id', () => ({ value: session() }))
  on('session.model', async () => {
    await measurement?.beforeModel?.()
    return { value: measurement?.model ?? 'fixture' }
  })
  on('session.usage', (_$, e) => ({
    value: {
      startedAt: 0,
      context: { window, tokens: tokens(), breakdown: e.breakdown === 'summary' ? (measurement?.summary() as never) : undefined },
      rateLimits: [],
    },
  }))
  const seed = () =>
    [...files].filter(([path]) => /^\/proj\/\.shift\/(board|letter|decisions|glossary|map|knowledge\/[^/]+\.md)$/.test(path))

  on('fs.write', (_$: unknown, e: { path: string; text: string }) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('fs.read', (_$: unknown, e: { path: string }) => {
    const text = files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: text }
  })
  on('fs.stat', (_$, { path }) => {
    const text = files.get(path)
    if (path === '/proj/docs/board-link.md')
      return { value: { kind: 'file', size: 0, mtimeMs: 0, isLink: true, realPath: '/proj/.shift/board' } }
    if (text !== undefined) return { value: { kind: 'file', size: text.length, mtimeMs: 0, isLink: false, realPath: path } }
    if ([...files.keys()].some(file => file.startsWith(`${path}/`)))
      return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, realPath: path } }
    return { deny: `ENOENT: ${path}` }
  })
  on('fs.exists', (_$: unknown, e: { path: string }) => ({
    value:
      (e.path === '/proj/.shift/history.db' && !!seed().length) ||
      [...files.keys()].some(path => path === e.path || path.startsWith(`${e.path}/`)),
  }))
  on('fs.list', (_$: unknown, e: { path: string }) => {
    const names = new Set<string>()
    for (const path of files.keys()) {
      if (path.startsWith(`${e.path}/`)) names.add(path.slice(e.path.length + 1).split('/')[0] ?? '')
    }
    return {
      value: [...names].map(name => {
        const text = files.get(`${e.path}/${name}`)
        return { name, kind: text === undefined ? 'dir' : 'file', size: text?.length ?? 0, mtimeMs: 0, isLink: false }
      }),
    }
  })
  const archive = Object.assign(emptyArchive(), {
    contexts: [] as Record<string, unknown>[],
    letterState: 'missing',
    counts: { todo: 3, hold: 1, inProgress: 2, ideas: 4 },
  })
  on('process.spawn', async function* (_$, request) {
    if (!request.argv.some(arg => arg.endsWith('/archive/cli.mjs'))) throw new Error('Unexpected native process.')
    const input = JSON.parse(request.input ?? '{}') as Record<string, unknown>
    if (input.action === 'shadow-list') {
      const entries = Object.fromEntries((input.paths as string[]).map(path => [path, { stamp: '1', text: files.get('/proj/' + path) }]))
      yield { stream: 'stdout', text: JSON.stringify({ entries }) }
      return { value: { code: 0, signal: null } }
    }
    if (input.action === 'letter-state') {
      yield { stream: 'stdout', text: JSON.stringify(archive.letterState) }
      return { value: { code: 0, signal: null } }
    }
    if (input.action === 'task-counts') {
      yield { stream: 'stdout', text: JSON.stringify(archive.counts) }
      return { value: { code: 0, signal: null } }
    }
    if (input.action === 'context-put') {
      archive.contexts.push(input)
      throw new Error('Context observation failed.')
    }
    if (input.action === 'working-list' && seed().length) {
      const fixture = Object.fromEntries(
        seed().map(([path, text]) => [
          path.slice(13).replace(/^knowledge\/([a-z]+)-(.+)\.md$/, '$1:$2'),
          { revision: 'r-' + text.length.toString(16).padStart(16, '0'), text },
        ]),
      )
      yield {
        stream: 'stdout',
        text: JSON.stringify(
          input.key === 'with-links' ? { records: { ...fixture, ...archive.working }, links: [] } : { ...fixture, ...archive.working },
        ),
      }
      return { value: { code: 0, signal: null } }
    }
    const text = archiveFixture(archive, request.input ?? '')
    if (archive.entries.length || archive.working) files.set('/proj/.shift/history.db', '')
    yield { stream: 'stdout', text }
    return { value: { code: 0, signal: null } }
  })
  on('process.run', (_$, e) => {
    const [command] = e.argv
    if (command === 'hc' && terminal?.calls) {
      terminal.calls.push(e)
      return {
        value: { exitCode: 0, stdout: '{"address":"t3","parent":"t1"}', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
      }
    }
    if (command === 'git' && e.argv.includes('rev-parse')) {
      return { value: { exitCode: 0, stdout: '.git/info/exclude\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    if (command === 'git') {
      return {
        value: {
          exitCode: files.get('/proj/.git/info/exclude')?.includes('.shift/') ? 0 : ignored,
          stdout: '',
          stderr: '',
          isStdoutTruncated: false,
          isStderrTruncated: false,
        },
      }
    }
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.log', (_$: unknown, e: { text: string }) => {
    logs.push(e.text)
    return { value: undefined }
  })
  on('ui.status', (_$: unknown, e: { text: string | undefined }) => {
    logs.push(`status: ${e.text ?? ''}`)
    return { value: undefined }
  })
  return archive
}

function project(): Map<string, string> {
  return new Map([
    ['/proj/.shift/settings.toml', 'schema_version = 4'],
    ['/proj/.shift/letter', LETTER],
    ['/proj/.shift/board', BOARD],
    ['/proj/.shift/decisions', DECISIONS],
    ['/proj/.shift/knowledge/experience-edits.md', EXPERIENCE_EDITS],
  ])
}

test('numbered letter edits use the registered tool and return only the saved revision', async ($, on) => {
  const files = project()
  files.delete('/proj/.shift/letter')
  stubSession(on, files)
  const tool = 'mcp__shift__shift_record'
  const name = 'letter'
  const created = await $.tool.call({ tool, name, action: 'replace', lines: 'all', revision: 'new', replacement: LETTER })
  expect(created.result).toBe('letter r-1')
  const read = await $.tool.call({ tool: 'mcp__shift__shift_read', name, numbered: true })
  const revision = String(read.result).split('\n')[0]
  expect(revision).toBe('r-1')
  expect(String(read.result)).toContain('2 | fixing tests')
  const saved = await $.tool.call({ tool, name, action: 'replace', lines: '2', revision, replacement: 'Done.' })
  expect(saved.result).toBe('letter r-2')
  expect(String((await $.tool.call({ tool: 'mcp__shift__shift_read', name })).result)).toContain('## Where I am\nDone.')
})

test('a legacy saved file selector cannot silently return a different record', async ($, on) => {
  stubSession(on, project())
  const response = await $.tool.call({
    tool: 'mcp__shift__shift_history',
    action: 'read',
    id: 's-0000000000000001',
    file: 'board',
  } as never)
  expect(response.deny).toContain('Use name')
})

test('a short address cannot silently turn into a whole document preparation', async ($, on) => {
  stubSession(on, project())
  for (const extra of [{}, { path: 'docs/a.md' }]) {
    const reply = await $.tool.call({ tool: 'mcp__shift__shift_record', action: 'prepare', ids: ['1b'], ...extra } as never)
    expect(reply.deny).toContain('shift_read')
  }
})

test('the hook preserves misplaced hint batches and short addresses for rejection', async ($, on) => {
  stubSession(on, project())
  const request = {
    tool: 'mcp__shift__shift_record',
    action: 'annotate',
    path: 'docs/a.md',
    revision: 'h-old',
    replacement: 'Wrong target.',
  }
  const batch = await $.tool.call({ ...request, hints: [{ section: 'Usage', replacement: 'Find options.' }] } as never)
  expect(batch.deny).toContain('targets')
  const addressed = await $.tool.call({ ...request, ids: ['1b'] } as never)
  expect(addressed.deny).toContain('shift_read')
})

test('batched reads through the host keep event metadata out of tool arguments', async ($, on) => {
  const files = project()
  files.delete('/proj/.shift/letter')
  files.set('/proj/docs/a.md', '# Reference\n## Usage\nFirst\n## Related\nSecond\n')
  stubSession(on, files)
  const tool = 'mcp__shift__shift_record'
  const name = 'letter'
  await $.tool.call({ tool, name, action: 'replace', lines: 'all', revision: 'new', replacement: LETTER })
  const reads = [
    { name, section: 'Next' },
    { name, section: 'Hold', numbered: true },
  ]
  const record = await $.tool.call({ tool: 'mcp__shift__shift_read', reads })
  expect(String(record.result)).toContain('## Next')
  expect(String(record.result)).toContain('8 | HOLD-THIS')
  const docs = await $.tool.call({
    tool: 'mcp__shift__shift_read',
    reads: [
      { path: 'docs/a.md', section: 'Related' },
      { path: 'docs/a.md', section: 'Usage' },
    ],
  })
  expect(String(docs.result)).toContain('## Related')
  expect(String(docs.result)).toContain('## Usage')
  const denied = await $.tool.call({ tool: 'mcp__shift__shift_read', reads, agentId: 'child' } as never)
  expect(denied.deny).toContain('Workers can read')
})

test('the shift tool snapshots the letter and the project records, and accepts once', async ($, on) => {
  const files = project()
  const archive = stubSession(on, files)
  mock.clock(on, { now: AT })

  const plan = await $.tool.call({ tool: 'mcp__shift__shift', action: 'prepare' })
  expect(String(plan.result)).toContain('Shift preparation only')
  expect(archive.entries).toHaveLength(0)
  const invalid = await $.tool.call({ tool: 'mcp__shift__shift', after: 'continue' } as never)
  expect(invalid.deny).toContain('Pass review')
  expect(archive.entries).toHaveLength(0)
  const answer = await $.tool.call({
    tool: 'mcp__shift__shift',
    after: 'continue',
    review: 'no_changes_needed',
  })
  expect(answer.deny).toBeUndefined()
  expect(String(answer.result)).toContain('Shift accepted')
  expect(archive.entries[0]?.files['letter']).toBe(LETTER)
  expect(archive.entries[0]?.files['board']).toBe(BOARD)
  expect(Object.keys(archive.entries[0]?.files ?? {})).not.toContain('tasks/tests/track.md')
  expect(archive.entries[0]?.files['decisions']).toBe(DECISIONS)
  expect(archive.entries[0]?.files['experience:edits']).toBe(EXPERIENCE_EDITS)
  expect(archive.entries[0]?.about).toContain('result: pending')
  expect(archive.entries[0]?.about).toContain('review: no_changes_needed')

  const again = await $.tool.call({
    tool: 'mcp__shift__shift',
    after: 'wait',
    review: 'no_changes_needed',
  })
  expect(again.deny).toContain('already accepted')
})

test('the shift tool refuses without a board or a letter', async ($, on) => {
  const files = new Map([
    ['/proj/.shift/settings.toml', 'schema_version = 4'],
    ['/proj/.shift/letter', LETTER],
  ])
  stubSession(on, files)
  mock.clock(on, { now: AT })

  const noBoard = await $.tool.call({
    tool: 'mcp__shift__shift',
    after: 'wait',
    review: 'no_changes_needed',
  })
  expect(noBoard.deny).toContain('No board')
  const noLetter = await $.tool.call({
    tool: 'mcp__shift__shift',
    action: 'execute',
    letter: 'missing.md',
    after: 'wait',
    review: 'no_changes_needed',
  } as never)
  expect(noLetter.deny).toContain('Use prepare')
})

test('records the project would commit go to its local exclude file, and the shift goes on', async ($, on) => {
  const files = project()
  stubSession(on, files, [], () => 50000, 1)
  mock.clock(on, { now: AT })

  const answer = await $.tool.call({
    tool: 'mcp__shift__shift',
    after: 'wait',
    review: 'no_changes_needed',
  })
  expect(answer.deny).toBeUndefined()
  expect(String(answer.result)).toContain('the mod added ".shift/" to /proj/.git/info/exclude')
  expect(files.get('/proj/.git/info/exclude')).toBe('.shift/\n')
})

test('continue: after the turn the history is let go with the hold, and the letter and the work start a turn', async ($, on) => {
  const files = project()
  const compacted: string[] = []
  const submitted: string[] = []
  const archive = stubSession(on, files)
  const clock = mock.clock(on, { now: AT })
  on('command.run', () => ({ text: undefined }))
  on('session.compact', (_$: unknown, e: { instructions?: string }) => {
    compacted.push(e.instructions ?? '')
    return { messages: [{ role: 'user', text: 'SUMMARY', toolUses: [], toolResults: [] }], tokensBefore: 120000, tokensAfter: 9000 }
  })
  on('prompt.submit', (_$: unknown, e: { text: string }) => {
    submitted.push(e.text)
    return { text: e.text }
  })
  on('turn.complete', () => ({ text: '' }))

  await $.tool.call({
    tool: 'mcp__shift__shift',
    after: 'continue',
    review: 'no_changes_needed',
  })
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer' })
  expect(compacted).toEqual([])
  await clock.advance(500)

  expect(compacted.length).toBe(1)
  expect(compacted[0]).toContain('HOLD-THIS')
  expect(submitted.length).toBe(1)
  expect(submitted[0]).toContain('Shift done')
  expect(submitted[0]).toContain('fixing tests')
  expect(submitted[0]).not.toContain('.shift/tasks/')
  expect(submitted[0]).not.toContain('«тесты зеленые перед коммитом»')
  expect(submitted[0]).not.toContain('knowledge/experience-edits.md')
  expect(archive.entries[0]?.files['map']).toBeUndefined()
  expect(archive.entries[0]?.files['experience:edits']).toBe(EXPERIENCE_EDITS)
  expect(submitted[0]).not.toContain('third replacement')
  expect(archive.entries[0]?.files['summary.md']).toBeUndefined()
  expect(archive.entries[0]?.about).not.toContain('summary_chars:')
  expect(archive.entries[0]?.about).toContain('continuing')
  expect(archive.entries[0]?.about).toContain('tokens: 120K → 50K')
})

test('continue: the message rides in the compaction history, and one line starts the turn', async ($, on) => {
  const files = project()
  const submitted: string[] = []
  const archive = stubSession(on, files)
  const clock = mock.clock(on, { now: AT })
  // The /compact the let-go runs waits here: the compaction itself is raised from the test, as the engine's command
  // raises it, while the let-go stands with the message ready to be appended.
  let release: (() => void) | undefined
  const commands: { command: string; args: string }[] = []
  on('command.run', (_$: unknown, e: { command: string; args: string }) => {
    commands.push({ command: e.command, args: e.args })

    return new Promise(resolve => {
      release = () => resolve({ text: 'Compacted' })
    })
  })
  on('session.compact', () => ({
    messages: [{ role: 'user', text: 'SUMMARY', toolUses: [], toolResults: [] }],
    tokensBefore: 120000,
    tokensAfter: 9000,
  }))
  on('prompt.submit', (_$: unknown, e: { text: string }) => {
    submitted.push(e.text)
    return { text: e.text }
  })
  on('turn.complete', () => ({ text: '' }))

  await $.tool.call({
    tool: 'mcp__shift__shift',
    after: 'continue',
    review: 'no_changes_needed',
  })
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer' })
  await clock.advance(500)
  expect(commands.map(one => one.command)).toEqual(['compact'])
  expect(commands[0]?.args).toContain('HOLD-THIS')
  // The engine's own compaction, with the instructions the command was asked with: the message goes into the history.
  const replaced = await $.session.compact({
    trigger: 'manual',
    instructions: commands[0]?.args,
    messages: [{ role: 'user', text: 'OLD', toolUses: [] }],
  })
  expect(replaced.messages?.at(-1)).toMatchObject({ text: expect.stringContaining('<letter shift=') })
  release?.()
  for (let waited = 0; waited < 20 && submitted.length === 0; waited++) await clock.advance(5)

  // The letter and the board went into the replacement history: the turn starts from one line, never the
  // whole message told twice.
  expect(submitted).toHaveLength(1)
  expect(submitted[0]).not.toContain('<letter shift=')
  expect(submitted[0]).toContain('report the missing letter')
  expect(submitted[0]).toContain(ID)
  expect(replaced.messages?.[0]).toMatchObject({ text: 'SUMMARY' })
  expect(archive.entries[0]?.files['summary.md']).toBeUndefined()
  expect(archive.entries[0]?.about).toContain('continuing')
  expect(archive.entries[0]?.about).toContain('tokens: 120K → 50K')
})

test('continue: an unrelated compaction neither takes the message nor settles the shift', async ($, on) => {
  const files = project()
  const submitted: string[] = []
  const archive = stubSession(on, files)
  const clock = mock.clock(on, { now: AT })
  let release: (() => void) | undefined
  on(
    'command.run',
    () =>
      new Promise(resolve => {
        release = () => resolve({ text: undefined })
      }),
  )
  const triggers: (string | undefined)[] = []
  on('session.compact', (_$: unknown, e: { trigger?: string }) => {
    triggers.push(e.trigger)
    return { messages: [{ role: 'user', text: `T-${e.trigger}`, toolUses: [], toolResults: [] }] }
  })
  on('prompt.submit', (_$: unknown, e: { text: string }) => {
    submitted.push(e.text)
    return { text: e.text }
  })
  on('turn.complete', () => ({ text: '' }))

  await $.tool.call({
    tool: 'mcp__shift__shift',
    after: 'continue',
    review: 'no_changes_needed',
  })
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer' })
  await clock.advance(500)

  // An unasked compaction while the let-go waits for its own: it takes nothing from the shift.
  const auto = await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'OLD', toolUses: [] }] })
  expect(auto.messages).toHaveLength(1)
  expect(auto.messages?.[0]).toMatchObject({ text: 'T-auto' })
  release?.()
  for (let waited = 0; waited < 20 && submitted.length === 0; waited++) await clock.advance(5)

  // Nothing stood for the shift's own compaction: the history is let go the plain way and the letter goes as the prompt.
  expect(submitted).toHaveLength(1)
  expect(submitted[0]).toContain('<letter shift=')
  expect(triggers).toEqual(['auto', undefined])
  expect(archive.entries[0]?.about).toContain('continuing')
})

test('continue: a lost command response never causes a second let-go or an automatic wake', async ($, on) => {
  const archive = stubSession(on, project())
  const clock = mock.clock(on, { now: AT })
  const calls: string[] = []
  // No command handler. The test host rejects the request.
  on('session.compact', () => {
    calls.push('compact')
    return { skip: 'unexpected' }
  })
  on('prompt.submit', () => {
    calls.push('prompt')
    return { text: '' }
  })
  on('turn.complete', () => ({ text: '' }))
  await $.tool.call({ tool: 'mcp__shift__shift', after: 'continue', review: 'updated' })
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer' })
  await clock.advance(500)
  expect(calls).toEqual([])
  expect(archive.entries[0]?.state).toBe('unsettled')
  expect(archive.entries[0]?.about).toContain('history replacement unconfirmed')
})

test('only an explicit headless refusal before any command proves history intact', async () => {
  const refusal = new Error('shift: $.session.compact: not available in a headless (-p / SDK) session yet')
  expect(directRefusal(refusal, undefined)).toBe(true)
  expect(directRefusal(refusal, 'letter')).toBe(false)
  expect(directRefusal(new Error('lost contact'), undefined)).toBe(false)
})

test('a noninteractive launch leaves project records and the prompt alone, including child prompts', async ($, on) => {
  const files = project()
  const before = [...files]
  const registrations: string[] = []
  stubSession(on, files)
  on('session.start', (_$, e) => e)
  on('tool.register', (_$, e) => {
    registrations.push(e.name)
    return { value: undefined as never }
  })
  on('prompt.compose', () => ({ sections: [{ id: 'other', text: 'Other plugin', scope: 'session' }] }))
  await $.session.start({ cwd: '/proj', surface: null, isInteractive: false })
  for (const traits of [[], ['teammate']]) {
    const prompt = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits } as never)
    expect(prompt.sections.map(s => s.id)).toEqual(['other'])
  }
  expect((await $.tool.call({ tool: 'mcp__shift__shift_status' })).deny).toBeTruthy()
  expect(registrations).toEqual([])
  expect([...files]).toEqual(before)
})

test('wait: a host skip leaves history intact', async ($, on) => {
  const archive = stubSession(on, project())
  const clock = mock.clock(on, { now: AT })
  on('session.compact', () => ({ skip: 'unavailable' }))
  on('turn.complete', () => ({ text: '' }))
  await $.tool.call({ tool: 'mcp__shift__shift', after: 'wait', review: 'updated' })
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer' })
  await clock.advance(500)
  expect(archive.entries[0]?.state).toBe('failed')
  expect(archive.entries[0]?.about).toContain('unavailable')
})

test('continue: a /compact that does not compact lets the history go the plain way, the letter as the prompt', async ($, on) => {
  const files = project()
  const submitted: string[] = []
  const archive = stubSession(on, files)
  const clock = mock.clock(on, { now: AT })
  on('command.run', () => ({ text: undefined }))
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'SUMMARY', toolUses: [], toolResults: [] }] }))
  on('prompt.submit', (_$: unknown, e: { text: string }) => {
    submitted.push(e.text)
    return { text: e.text }
  })
  on('turn.complete', () => ({ text: '' }))

  await $.tool.call({
    tool: 'mcp__shift__shift',
    after: 'continue',
    review: 'no_changes_needed',
  })
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer' })
  await clock.advance(500)

  expect(submitted).toHaveLength(1)
  expect(submitted[0]).toContain('Shift done')
  expect(submitted[0]).toContain('<letter shift=')
  expect(archive.entries[0]?.about).toContain('continuing')
})

test("the user's message while a shift is under way is held and goes after the letter", async ($, on) => {
  const files = project()
  const submitted: string[] = []
  stubSession(on, files)
  const clock = mock.clock(on, { now: AT })
  on('command.run', () => ({ text: undefined }))
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'SUMMARY', toolUses: [], toolResults: [] }] }))
  on('prompt.submit', (_$: unknown, e: { text: string }) => {
    submitted.push(e.text)
    return { text: e.text }
  })
  on('turn.complete', () => ({ text: '' }))

  await $.tool.call({
    tool: 'mcp__shift__shift',
    after: 'continue',
    review: 'no_changes_needed',
  })
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer' })
  // Typed after the turn that shifted ended, before the history is let go: the engine would run it first.
  const typed = await $.prompt.submit({ text: 'DECISIONS WORDS', origin: { kind: 'composer' }, wait: false })
  expect(typed).toEqual({ drop: expect.stringContaining('waits for the shift') })
  expect(submitted).toEqual([])
  await clock.advance(1500)

  expect(submitted).toHaveLength(1)
  expect(submitted[0]).toContain('Shift done')
  expect(submitted[0]).toEndWith('DECISIONS WORDS')
  // The shift is over: the next message goes as it is.
  await $.prompt.submit({ text: 'NEXT', origin: { kind: 'composer' }, wait: false })
  expect(submitted.at(-1)).toBe('NEXT')
})

test('commands cannot compete with an accepted shift and input during replacement survives', async ($, on) => {
  const archive = stubSession(on, project())
  const clock = mock.clock(on, { now: AT })
  const sent: string[] = []
  const compacted: string[] = []
  on('turn.complete', () => ({ text: '' }))
  on('command.run', { command: 'compact' }, () => ({ text: undefined }))
  on('session.compact', async () => {
    compacted.push('compact')
    const input = await $.prompt.submit({ text: 'Owner during replacement', origin: { kind: 'composer' }, wait: false })
    expect(input.drop).toContain('waits for the shift')
    return { messages: [{ role: 'user', text: 'SUMMARY', toolUses: [], toolResults: [] }] }
  })
  on('prompt.submit', (_$, e) => {
    sent.push(e.text)
    return { text: e.text }
  })
  const args = { tool: 'mcp__shift__shift', after: 'continue', review: 'updated' } as const
  await $.tool.call(args)
  expect(archive.entries[0]?.about).toContain('description: fixing tests')
  for (const command of ['shift', 'unshift']) {
    const reply = await $.command.run({
      command,
      args: '',
      origin: { kind: 'composer' },
      presentation: { isFullscreen: false, columns: 80 },
    })
    expect(reply.text).toContain('in progress')
  }
  await $.turn.complete({ turnId: 'first', answer: '', durationMs: 1, isAborted: true, reason: 'aborted' })
  await clock.advance(500)
  expect(archive.entries[0]?.about).toContain('the turn was aborted')
  expect(sent).toEqual([])
  expect(compacted).toEqual([])
  await $.tool.call(args)
  await $.turn.complete({ turnId: 'second', answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer' })
  await clock.advance(1500)
  expect(compacted).toEqual(['compact'])
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatch(/HOLD-THIS[\s\S]+Owner during replacement$/)
})

test('idle recovery cannot compact an aborted turn while the first timer is loading the project', async ($, on) => {
  const terminal: { env: Record<string, string>; beforeRoot?(): Promise<void> } = { env: {} }
  const archive = stubSession(on, project(), [], undefined, undefined, undefined, undefined, undefined, 'main', terminal)
  const clock = mock.clock(on, { now: AT })
  const sent: string[] = []
  const compacted: string[] = []
  on('turn.complete', () => ({ text: '' }))
  on('command.run', { command: 'compact' }, () => ({ text: undefined }))
  on('session.compact', () => {
    compacted.push('compact')
    return { messages: [{ role: 'user', text: 'SUMMARY', toolUses: [], toolResults: [] }] }
  })
  on('prompt.submit', (_$, e) => {
    sent.push(e.text)
    return { text: e.text }
  })
  await $.tool.call({ tool: 'mcp__shift__shift', after: 'continue', review: 'updated' })
  await $.turn.complete({ turnId: 'first', answer: '', durationMs: 1, isAborted: true, reason: 'aborted' })
  const typed = await $.prompt.submit({ text: 'Keep the request', origin: { kind: 'composer' }, wait: false })
  expect(typed.drop).toContain('waits for the shift')
  let release: (() => void) | undefined
  terminal.beforeRoot = () => {
    delete terminal.beforeRoot
    return new Promise<void>(resolve => {
      release = resolve
    })
  }
  await clock.advance(1100)
  release?.()
  expect(release).toBeDefined()
  expect(archive.entries[0]?.about).toContain('the turn was aborted')
  await clock.advance(300)
  expect(compacted).toEqual([])
  expect(sent).toHaveLength(1)
  expect(sent[0]).toEndWith('Keep the request')
})

test("wait: the letter rides along with the user's next prompt, once", async ($, on) => {
  const files = project()
  files.set('/proj/.shift/workspace-id', '3ae6434e-2939-48f5-bc7d-f64660177371')
  on('prompt.compose', () => ({ sections: [] }))
  const contexts: (readonly string[] | undefined)[] = []
  const logs: string[] = []
  const archive = stubSession(on, files, logs)
  const clock = mock.clock(on, { now: AT })
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'summary', toolUses: [], toolResults: [] }] }))
  on('prompt.submit', (_$: unknown, e: { text: string; context?: readonly string[] }) => {
    contexts.push(e.context)
    logs.push(`entered: ${e.text}`)
    return { text: e.text }
  })
  on('turn.complete', () => ({ text: '' }))

  await $.tool.call({ tool: 'mcp__shift__shift', after: 'wait', review: 'no_changes_needed' })
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer' })
  await clock.advance(500)
  await $.prompt.submit({ text: 'a notification', origin: { kind: 'unclassified' }, wait: false })
  await $.prompt.submit({ text: 'owner speaks', origin: { kind: 'composer' }, wait: false })
  await $.prompt.submit({ text: 'owner again', origin: { kind: 'composer' }, wait: false })

  expect(contexts[0] ?? []).toEqual([])
  expect(String(contexts[0])).not.toContain('<letter')
  expect(String(contexts[1])).toContain('fixing tests')
  expect(String(contexts[1])).toContain(`<shift id="${ID}">`)
  expect(String(contexts[1])).toContain('<letter shift=')
  expect(String(contexts[1])).toContain('<shift-record name="board">')
  expect(String(contexts[1]).trimEnd().endsWith('</shift>')).toBe(true)
  expect(String(contexts[1])).not.toContain('tasks/tests')
  const handed = String(contexts[1])
  expect(handed).toContain('No earlier shifts.')
  expect(handed.indexOf('<shift-record name="board">')).toBeLessThan(handed.indexOf('<letter shift='))
  expect(handed.split('fixing tests')).toHaveLength(2)
  expect(contexts[2] ?? []).toEqual([])
  const compose = () => $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as never)
  const prepared = await compose()
  await compose()
  const starts = archive.contexts.filter(row => row.kind === 'start')
  expect(starts).toHaveLength(1)
  expect(starts[0]?.shift).toBe(ID)
  expect(starts[0]?.continuation).toContain('fixing tests')
  expect(starts[0]?.files).toBe(prepared.sections.find(row => row.id === 'shift:files')?.text)
  expect(JSON.stringify(starts)).not.toContain('owner speaks')
  // Rows in the transcript only: the status line under the input was noise.
  expect(logs).toEqual([
    expect.stringContaining('waiting for you, the letter goes with your next message'),
    'entered: a notification',
    'entered: owner speaks',
    expect.stringContaining('went with your message: letter, board — '),
    'entered: owner again',
  ])
  expect(logs.some(line => line.startsWith('status:'))).toBe(false)
  expect(archive.entries[0]?.about).toContain('waiting for the user')
})

test('an SDK-origin prompt in a terminal keeps the full waiting letter and its receipt', async ($, on) => {
  const files = project()
  const large = 'Full line from the waiting letter.\n'.repeat(3500)
  const archive = stubSession(on, files, [], undefined, undefined, undefined, undefined, undefined, 'manual')
  stubRoleStore(on)
  archive.entries.push({
    id: ID,
    about: '---\ndescription: Saved SDK fixture\nresult: shifted\nafter: wait\n---',
    state: 'complete',
    files: { board: BOARD, letter: LETTER.replace('HOLD-THIS', `${large}LAST-LINE-OF-WAITING-LETTER`) },
  })
  archive.waiting.sess = ID
  files.set('/proj/.shift/history.db', '')
  on('tool.register', () => ({ value: undefined as never }))
  on('command.register', () => ({ value: undefined as never }))
  on('prompt.submit', (_$, e) => ({ text: e.text, context: e.context }))
  const prompt = (text: string) => $.prompt.submit({ text, origin: { kind: 'sdk' }, wait: false })
  on('session.start', (_$, e) => e)
  on('prompt.compose', () => ({ sections: [] }))
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  const block = async () => {
    const prepared = await $.prompt.compose({
      model: 'm',
      promptModel: 'm',
      surfaces: [],
      tools: [],
      outputStyle: null,
      traits: [],
    } as never)
    return prepared.sections.find(section => section.id === 'shift:files')?.text
  }
  expect(await block()).toContain('Hold 1')
  archive.counts.hold = 5
  const first = await prompt('Continue working')
  const refreshed = await block()
  expect(refreshed).toContain('Hold 1')
  expect(first.context?.join(' ')).toContain('Hold 5')
  const entries = first.context ?? []
  expect(entries.every(entry => entry.length <= 90_000)).toBe(true)
  expect(entries.join('\n')).toContain(large)
  expect(entries.at(-1)).toContain('LAST-LINE-OF-WAITING-LETTER')
  expect(archive.waiting.sess).toBeUndefined()
  expect((await prompt('Keep working')).context ?? []).toEqual([])
})

test('the guide directs agents to the project CLI without exposing task tools', async ($, on) => {
  const files = project()
  stubSession(on, files)
  const guide = await $.tool.call({ tool: 'mcp__shift__shift_guide', section: 'flow' })
  expect(String(guide.result)).toContain('sft case show')
  expect(String(guide.result)).not.toContain('task_open')
  expect(String(guide.result)).not.toContain('shift_migrate')
  const letter = await $.tool.call({ tool: 'mcp__shift__shift_guide', section: 'letter' } as never)
  expect(letter.deny).toContain('section must be')
})

test('precompute guides only the main summary and leaves the stretch and session block alone', async ($, on) => {
  const files = project()
  let tokens = 20_000
  stubSession(on, files, [], () => tokens, 0, [], undefined, 1_000_000)
  const instructions: (string | undefined)[] = []
  on('session.compact', (_$, e) => {
    instructions.push(e.instructions)
    if (e.trigger === 'auto') return { skip: 'cancelled' }
    return { messages: [{ role: 'user', text: 'summary', toolUses: [] }] }
  })
  on('prompt.submit', (_$, e) => ({ text: e.text, context: e.context }))
  on('prompt.compose', () => ({ sections: [] }))
  const block = async () =>
    (
      await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as never)
    ).sections.find(s => s.id === 'shift:files')?.text
  const prompt = async () => JSON.stringify(await $.prompt.submit({ text: 'go', origin: { kind: 'composer' }, wait: false }))
  const messages = [{ role: 'user' as const, text: 'old', toolUses: [] }]
  on('tool.register', () => ({ value: undefined as never }))
  on('command.register', () => ({ value: undefined as never }))
  await prompt()
  const original = await block()
  expect(original).toContain('decisions')
  files.set('/proj/.shift/settings.toml', 'schema_version = 4')
  files.set('/proj/.shift/decisions', '# Owner decisions\n\n## Scope\n\n- FRESH RULE')
  tokens = 250_000
  await $.session.compact({ trigger: 'precompute', messages, instructions: 'prior' })
  await $.session.compact({ trigger: 'precompute', messages, instructions: 'child', agentId: 'child' })
  await $.session.compact({ trigger: 'auto', messages, instructions: 'prior' })
  expect(instructions[0]).toContain('prior\n\nThe agent did not shift')
  expect(instructions[1]).toBe('child')
  expect(instructions[2]).toBe(instructions[0])
  expect(await block()).toBe(original)
  expect(await prompt()).not.toContain('without your shift')
  expect(String((await $.tool.call({ tool: 'mcp__shift__shift_status' })).result)).toContain('Since the last shift: +230K.')
  await $.session.compact({ trigger: 'manual', messages, instructions: 'my focus' })
  expect(instructions[3]).toBe('my focus')
  expect(await block()).toContain('FRESH RULE')
  expect(await prompt()).not.toContain('without your shift')
})

test('automatic installation without a new compact call needs both cause and a stored main boundary', async ($, on) => {
  const files = project()
  files.delete('/proj/.shift/letter')
  let tokens = 20_000
  const archive = stubSession(on, files, [], () => tokens, 0, [], undefined, 1_000_000)
  archive.letterState = 'changed'
  on('classic.PostCompact', () => ({}))
  on('prompt.submit', (_$, e) => ({ text: e.text, context: e.context }))
  const prompt = async () => JSON.stringify(await $.prompt.submit({ text: 'go', origin: { kind: 'composer' }, wait: false }))
  const post = (trigger: 'auto' | 'manual', agent_id?: string, session_id = 'sess') =>
    $.classic.PostCompact({ trigger, agent_id, session_id, compact_summary: 'private summary' })
  const boundary = (uuid: string, agentId?: string) =>
    $.session.append({
      door: 'compaction',
      message: { type: 'system', name: 'compact_boundary', content: [] },
      origin: { kind: 'unclassified' },
      agentId,
      uuid,
    })
  await prompt()
  tokens = 250_000
  await post('auto', 'child')
  await post('auto', undefined, 'other')
  await boundary('a')
  expect(await prompt()).not.toContain('without your shift')
  await post('auto')
  await post('manual')
  await boundary('b')
  expect(await prompt()).not.toContain('without your shift')
  await post('auto')
  await boundary('c', 'child')
  tokens = 45_000
  expect(await prompt()).not.toContain('without your shift')
  await boundary('d')
  const first = await prompt()
  expect(first).toContain('without your shift')
  expect(first).toContain('Your working letter differs')
  expect(first).not.toContain('private summary')
  await boundary('e')
  expect(await prompt()).not.toContain('without your shift')
  expect(String((await $.tool.call({ tool: 'mcp__shift__shift_status' })).result)).toContain('Since the last shift: +0.')
})

test('a hint goes with a tool result and with a prompt, and a let-go starts a new stretch', async ($, on) => {
  const files = project()
  let tokens = 20000
  const prompts: (readonly string[] | undefined)[] = []
  const logs: string[] = []
  stubSession(on, files, logs, () => tokens, 0, [], undefined, 500_000)
  on('prompt.submit', (_$: unknown, e: { text: string; context?: readonly string[] }) => {
    prompts.push(e.context)
    return { text: e.text }
  })
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'summary', toolUses: [], toolResults: [] }] }))
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: '', stderr: '', interrupted: false } }) as never)
  const bash = () => $.tool.call({ tool: 'Bash', command: 'x' } as never)
  // The row a result adds to the history is counted by its tool.
  const toolResult = () =>
    $.session.append({
      message: { type: 'user', role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] },
      door: 'tool-result',
      origin: { kind: 'tool', tool: 'Bash' },
      uuid: 'u',
    })

  await bash()
  await toolResult()
  tokens = 300_000
  const hinted = String((await bash()).context)
  expect(hinted).toContain('<shift note="a hint from the mod, not part of what it came with">\nShift hint')
  expect(hinted).toContain('Mostly from: Bash')
  expect(logs.filter(line => line.startsWith('to the agent — Shift hint'))).toHaveLength(1)
  tokens = 310_000
  expect(String((await bash()).context)).not.toContain('Shift hint')
  tokens = 420_000
  await $.prompt.submit({ text: 'owner', origin: { kind: 'composer' }, wait: false })
  expect(String(prompts[0])).toContain('420K of 500K used')

  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'long history', toolUses: [], toolResults: [] }] })
  tokens = 30000
  await $.prompt.submit({ text: 'owner', origin: { kind: 'composer' }, wait: false })
  expect(String(prompts[1])).toContain('without your shift')
  const status = await $.tool.call({ tool: 'mcp__shift__shift_status' })
  expect(String(status.result)).toContain('Since the last shift: +0.')
})

test('a fresh process takes the count back from the last shift and the history', async ($, on) => {
  const files = project()
  const about = (session: string) =>
    `---\ndescription: d\nresult: shifted (95K → 6K), waiting for the user\ntokens: 95K → 6K\nsession: ${session}\n---\n`

  const history = [
    { role: 'user', content: 'summary of the stretch' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(5000) }] },
  ]
  const archive = stubSession(on, files, [], () => 150_000, 0, history)
  archive.entries.push({ id: ID, about: about('sess'), state: 'complete', files: {} })
  files.set('/proj/.shift/history.db', '')

  const status = String((await $.tool.call({ tool: 'mcp__shift__shift_status' })).result)
  expect(status).toContain('Since the last shift: +144K.')
  expect(status).toContain('Grown mostly from: Read 99%.')

  expect(shiftFill(about('other'), 'sess')).toBeNull()
  expect(shiftFill(about('sess').replace('result: shifted', 'result: not shifted'), 'sess')).toBeNull()
  expect(growthOf([{ role: 'user', content: [{ type: 'text', text: '<system-reminder>\nrules\n</system-reminder>' }] }])).toEqual({
    'attachments and reminders': 42,
  })
})

test('the shift tool refuses a bad call', async ($, on) => {
  stubSession(on, project())
  const answer = await $.tool.call({ tool: 'mcp__shift__shift', letter: '', after: 'wait', review: 'no_changes_needed' } as never)
  expect(answer.deny).toContain('letter')
})

test('the history and guide tools answer', async ($, on) => {
  const files = project()
  stubSession(on, files)
  const clock = mock.clock(on, { now: AT })
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'summary', toolUses: [], toolResults: [] }] }))
  on('prompt.submit', (_$: unknown, e: { text: string }) => ({ text: e.text }))
  on('turn.complete', () => ({ text: '' }))

  const guide = await $.tool.call({ tool: 'mcp__shift__shift_guide' })
  expect(String(guide.result)).toContain('Save yourself a second investigation')
  expect(String(guide.result)).not.toContain('four nonempty sections')

  await $.tool.call({ tool: 'mcp__shift__shift', after: 'wait', review: 'no_changes_needed' })
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer' })
  await clock.advance(500)
  const history = await $.tool.call({ tool: 'mcp__shift__shift_history' })
  expect(String(history.result)).toContain('s-0000000000000001')
  expect(String(history.result)).toContain('fixing tests')
})

test('after Edit and Write the live map follows and warnings come with the next prompt; the docs tools answer', async ($, on) => {
  const files = project()
  files.set('/proj/.shift/settings.toml', 'schema_version = 4\n[docs]\ntoc = true\nmax_lines = 1')
  files.set('/proj/docs/a.md', '---\ndescription: A\n---\n\n# A\n\n## One\n')
  stubSession(on, files)
  const contexts: (readonly string[] | undefined)[] = []
  on('prompt.submit', (_$: unknown, e: { text: string; context?: readonly string[] }) => {
    contexts.push(e.context)
    return { text: e.text }
  })
  on('tool.call', { tool: 'Edit' }, () => ({ result: 'edited' }) as never)
  on('tool.call', { tool: 'Write' }, (_$, e) => {
    files.set(e.file_path, e.content)
    return { result: 'written' } as never
  })

  const edited = await $.tool.call({ tool: 'Edit', file_path: '/proj/docs/a.md', old_string: 'x', new_string: 'y' } as never)
  expect(edited.context).toBeUndefined()
  expect(files.get('/proj/docs/a.md')).not.toContain('<!-- toc -->')
  const map = await $.tool.call({ tool: 'mcp__shift__shift_read', name: 'map' })
  expect(String(map.result)).toContain('docs/a.md')
  expect(files.has('/proj/.shift/map')).toBe(false)
  const written = await $.tool.call({ tool: 'Write', file_path: '/proj/src/x.ts', content: '// docs/gone.md', agentId: 'child' } as never)
  expect(written.context).toBeUndefined()
  await $.tool.call({
    tool: 'Write',
    file_path: '/proj/docs/child.md',
    content: '---\ndescription: Child guide\n---\n# Child\n\n## New\n',
    agentId: 'child',
  } as never)

  await $.prompt.submit({ text: 'owner', origin: { kind: 'composer' }, wait: false })
  const settled = (contexts[0] ?? []).join('\n')
  expect(settled).toContain('over max_lines = 1')
  expect(settled).not.toContain('docs/gone.md')
  for (const name of ['a', 'child']) expect(files.get('/proj/docs/' + name + '.md')).not.toContain('<!-- toc -->')
  await $.prompt.submit({ text: 'owner', origin: { kind: 'composer' }, wait: false })
  expect(contexts[1]).toBeUndefined()

  const head = await $.tool.call({ tool: 'mcp__shift__doc_outline', path: 'docs/a.md' })
  expect(String(head.result)).toMatch(/\d+ {2}A → One/)
  const mentions = await $.tool.call({ tool: 'mcp__shift__docs_mentioning', file: 'src/a.md' } as never)
  expect(mentions.deny).toContain('files')
  const batch = await $.tool.call({ tool: 'mcp__shift__docs_mentioning', files: ['src/a.md', 'src/b.md'] })
  expect(String(batch.result)).toContain('No matches.')
})

test('a Write the engine held for review wrote nothing, so no document follows it', async ($, on) => {
  const files = project()
  files.set('/proj/.shift/settings.toml', 'schema_version = 4\n[docs]\ntoc = true\nmax_lines = 1')
  files.set('/proj/docs/a.md', '---\ndescription: A\n---\n\n# A\n')
  stubSession(on, files)
  const contexts: (readonly string[] | undefined)[] = []
  on('prompt.submit', (_$: unknown, e: { text: string; context?: readonly string[] }) => {
    contexts.push(e.context)
    return { text: e.text }
  })
  on('tool.call', { tool: 'Write' }, () => ({ result: { type: 'update', filePath: '/proj/docs/a.md', staged: true } }) as never)

  const held = await $.tool.call({ tool: 'Write', file_path: '/proj/docs/a.md', content: '# A\n\n## One\n' } as never)
  expect(held.context).toBeUndefined()
  await $.prompt.submit({ text: 'owner', origin: { kind: 'composer' }, wait: false })
  expect(contexts[0] ?? []).toEqual([])
  expect(String(contexts[0])).not.toContain('docs/a.md')
  await $.prompt.submit({ text: 'again', origin: { kind: 'composer' }, wait: false })
  expect(contexts[1] ?? []).toEqual([])
  expect(files.get('/proj/docs/a.md')).not.toContain('<!-- toc -->')
})

test('a shell interval cannot establish authorship of record changes', async ($, on) => {
  const files = project()
  stubSession(on, files)
  let edit: (() => void) | null = null
  on('tool.call', { tool: 'Bash' }, () => {
    edit?.()
    return { result: { stdout: '', stderr: '', interrupted: false } } as never
  })
  const bash = () => $.tool.call({ tool: 'Bash', command: 'x' } as never)

  await bash()
  edit = () => files.set('/proj/.shift/decisions', `${DECISIONS}\n- confirmed\n  Permanent`)
  expect(String((await bash()).context)).toContain('decisions` changed')
  edit = () => files.set('/proj/.shift/board', '## Goal\nthe mod')
  expect(String((await bash()).context)).toContain('`board`: The board lacks sections')
  edit = null
  files.set('/proj/.shift/decisions', `${DECISIONS}\n- by the user's hand\n  Permanent`)
  const outside = String((await bash()).context)
  expect(outside).toContain('`decisions` changed outside your tools')
  expect(outside).not.toContain('board')
  expect((await bash()).context).toBeUndefined()
})

test('/unshift hands the last saved letter and current board to a fresh session', async ($, on) => {
  const files = project()
  files.set('/proj/.shift/history.db', '')
  const submitted: string[] = []
  const archive = stubSession(on, files, [], undefined, undefined, undefined, undefined, undefined, 'manual')
  stubRoleStore(on)
  on('tool.register', () => ({ value: undefined as never }))
  on('command.register', () => ({ value: undefined as never }))
  on('session.start', (_$, e) => e)
  archive.entries.push({
    id: ID,
    state: 'complete',
    about: '---\ndescription: Old shift\n---',
    files: { letter: LETTER, board: BOARD },
  })
  archive.waiting.sess = ID
  const clock = mock.clock(on, { now: AT })
  on('prompt.submit', (_$: unknown, e: { text: string }) => {
    submitted.push(e.text)
    return { text: e.text }
  })

  const unshift = (args: string) =>
    $.command.run({ command: 'unshift', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

  await $.session.start({ cwd: '/proj', surface: null } as never)
  expect(archive.waiting.sess).toBe(ID)
  const run = await unshift('')
  expect(archive.waiting.sess).toBeUndefined()
  expect(run.text).toContain('s-0000000000000001')
  expect(run.context?.[0]).toContain('fixing tests')
  expect(run.context?.[0]).toContain('## Goal')
  expect(run.context?.[0]).not.toContain('.shift/tasks/')
  await clock.advance(200)
  expect(submitted).toEqual([expect.stringContaining('report the missing letter')])
  expect(submitted[0]).toContain(ID)
  expect(run.context?.[0]).toContain('Skip completed steps')

  // The owner's words typed with the command go after the letter, as their own.
  const typed = await unshift('  look at the parser first ')
  expect(typed.context?.[0]).toContain('fixing tests')
  await clock.advance(200)
  expect(submitted.at(-1)).toBe('look at the parser first')

  // The owner's message right after a bare command makes the mod's own prompt needless.
  await unshift('')
  await $.prompt.submit({ text: 'and the docs', origin: { kind: 'composer' } } as never)
  await clock.advance(200)
  expect(submitted.slice(-2)).toEqual(['look at the parser first', 'and the docs'])

  // Two restores before either timer fires must wake only the newest letter.
  const before = submitted.length
  await unshift('')
  const newest = 's-0000000000000002'
  archive.entries.push({ ...archive.entries[0]!, id: newest })
  await unshift('')
  await clock.advance(200)
  expect(submitted.slice(before)).toEqual([expect.stringContaining(newest)])
})

test('a shift accepted before the restore timer suppresses the wake but keeps typed arguments', async ($, on) => {
  const files = project()
  files.set('/proj/.shift/history.db', '')
  const archive = stubSession(on, files)
  archive.entries.push({
    id: ID,
    state: 'complete',
    about: '---\ndescription: Old shift\n---',
    files: { letter: LETTER, board: BOARD },
  })
  const clock = mock.clock(on, { now: AT })
  const submitted: string[] = []
  on('turn.complete', () => ({ text: '' }))
  on('command.run', { command: 'compact' }, () => ({ text: undefined }))
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'SUMMARY', toolUses: [], toolResults: [] }] }))
  on('prompt.submit', (_$, e) => {
    submitted.push(e.text)
    return { text: e.text }
  })
  for (const args of ['', 'Keep these words']) {
    const result = await $.command.run({
      command: 'unshift',
      args,
      origin: { kind: 'composer' },
      presentation: { isFullscreen: false, columns: 80 },
    })
    expect(result.context?.[0]).toContain('fixing tests')
  }
  files.set('/proj/.shift/letter', LETTER.replace('fixing tests', 'Current snapshot'))
  await $.tool.call({ tool: 'mcp__shift__shift', after: 'continue', review: 'updated' })
  await clock.advance(200)
  expect(submitted).toEqual([])
  // The argument timer already held input but the accepting turn's end was missed.
  const typed = await $.prompt.submit({ text: 'Next owner request', origin: { kind: 'composer' }, wait: false })
  expect(typed.drop).toContain('waits for the shift')
  await clock.advance(1100)
  expect(submitted).toHaveLength(1)
  expect(submitted[0]).toMatch(/Current snapshot[\s\S]+Keep these words[\s\S]+Next owner request$/)
  expect(submitted[0]?.split('Keep these words')).toHaveLength(2)
})

test('/shift starts a turn of its own with the ask to shift and the words typed after it', async ($, on) => {
  stubSession(on, project(), [], undefined, undefined, undefined, undefined, undefined, 'manual')
  stubRoleStore(on)
  on('tool.register', () => ({ value: undefined as never }))
  on('command.register', () => ({ value: undefined as never }))
  const submitted: string[] = []
  const clock = mock.clock(on, { now: AT })
  on('prompt.submit', (_$: unknown, e: { text: string }) => {
    submitted.push(e.text)
    return { text: e.text }
  })

  const run = await $.command.run({
    command: 'shift',
    args: ' hold the parser ',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 80 },
  })
  expect(run.text).toBeUndefined()
  await clock.advance(200)
  expect(submitted).toEqual([SHIFT_NOW('hold the parser')])
})

test('/shift-tasks is available before the first prompt without starting a model turn', async ($, on) => {
  stubSession(on, project(), [], undefined, undefined, undefined, undefined, undefined, 'manual')
  stubRoleStore(on)
  on('tool.register', () => ({ value: undefined as never }))
  on('command.register', () => ({ value: undefined as never }))
  const run = await $.command.run({
    command: 'shift-tasks',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 80 },
  })
  expect(typeof run.text).toBe('string')
})

test('a path the engine reports as not there is missing, whatever it words the error', async () => {
  const failing = (message: string, code?: string) =>
    claudeStore({
      fs: {
        stat: async () => {
          const error = new Error(message) as Error & { code?: string }
          if (code) error.code = code
          throw error
        },
        exists: async () => false,
      },
    } as never)
  // How the engine words it in a live session: "<plugin>: $.fs.stat(<path>) failed: ENOENT", with no code.
  expect(await failing('shift: $.fs.stat(/proj/.shift/settings.toml) failed: ENOENT').exists('/proj/.shift/settings.toml', 'checked')).toBe(
    false,
  )
  expect(await failing('ENOENT: /proj/.shift/settings.toml').exists('/proj/.shift/settings.toml', 'checked')).toBe(false)
  for (const message of ['shift: $.fs.stat: ENOENT', '$.fs.stat: ENOENT'])
    expect(await failing(message).exists('/proj/.shift/settings.toml', 'checked')).toBe(false)
  expect(
    await failing('shift: $.fs.stat(/proj/.shift/settings.toml) failed: ENOENT', 'ENOENT').exists('/proj/.shift/settings.toml', 'checked'),
  ).toBe(false)
  // Anything else is a failure to read, not an absence — and a path that names ENOENT does not make it one.
  for (const [message, code] of [
    ['shift: $.fs.stat(/proj/.shift/settings.toml) failed: EACCES', undefined],
    ['shift: $.fs.stat(/proj/ENOENT/settings.toml) failed: EACCES', undefined],
    ['shift: $.fs.stat(/proj/ENOENT/settings.toml) failed: ENOTDIR', undefined],
    ['shift: $.fs.stat(/proj/ENOENT/settings.toml) failed: ENOENT', 'EACCES'],
    ['shift: $.fs.stat(/proj/.shift/settings.toml) failed: ENOENT', 'ENOTDIR'],
  ] as const) {
    // The message is checked where no code decides; with a code the error itself is the refusal.
    await expect(failing(message, code).exists('/proj/.shift/settings.toml', 'checked')).rejects.toThrow(
      code === undefined ? message.slice(message.lastIndexOf('failed:')) : Error,
    )
  }
  const found = claudeStore({
    fs: { stat: async () => ({ kind: 'file', size: 1, mtimeMs: 0, isLink: false }), exists: async () => false },
  } as never)
  expect(await found.exists('/proj/.shift/settings.toml', 'checked')).toBe(true)
})

test('an empty project under an EACCES directory stays unstarted', async () => {
  const root = '/proj/EACCES'
  const engine = {
    session: { root: async () => root, id: async () => 'empty' },
    fs: {
      read: async () => null,
      exists: async () => false,
      stat: async (path: string) => {
        throw new Error(`shift: $.fs.stat(${path}) failed: ENOENT`)
      },
      list: async (path: string) => {
        throw new Error(`shift: $.fs.list(${path}) failed: ENOENT`)
      },
    },
  }
  const empty = await projectOf(engine as never, 'start')
  expect(empty.started).toBe(false)
  expect(empty.problem).toBeNull()

  for (const code of ['EACCES', 'EPERM']) {
    const denied = new Error(`shift: $.fs.list(${root}/ENOENT/.shift/knowledge) failed: ${code}`)
    engine.fs.list = async () => {
      throw denied
    }
    expect(await claudeStore(engine as never).listing?.(`${root}/ENOENT/.shift/knowledge`)).toBe('denied')
    expect((await projectOf(engine as never, 'start')).started).toBe(true)
  }
})

test('a terminal worker receives the shared records, including after compaction', async ($, on) => {
  const files = new Map([['/proj/docs/a.md', '---\ndescription: Worker reference\n---\n# A\n']])
  const logs: string[] = []
  stubSession(on, files, logs, undefined, undefined, undefined, undefined, undefined, 'manual', {
    env: { HC_TERMINAL_ID: 't3', HC_PARENT: 't1' },
  })
  const roles = stubRoleStore(on)
  const registered: string[] = []
  on('tool.register', (_$, e) => {
    registered.push(e.name)
    return { value: undefined as never }
  })
  on('session.start', (_$, e) => e)
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'digest', toolUses: [] }] }))
  on('prompt.submit', (_$, e) => ({ text: e.text, context: e.context }))
  on('prompt.compose', () => ({ sections: [{ id: 'other', text: 'Other plugin', scope: 'session' }] }))
  const compose = (child = {}) =>
    $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [], ...child })
  await $.session.start({ cwd: '/proj', surface: null } as never)
  expect(registered).toEqual([])
  expect(roles.get('role:sess')).toBe('worker')
  expect((await $.tool.call({ tool: 'mcp__shift__shift_start' })).deny).toContain('Only the main session')
  expect(files.size).toBe(1)
  expect((await $.prompt.submit({ text: 'Read this.', origin: { kind: 'composer' }, wait: false })).text).toBe('Read this.')

  files.set('/proj/.shift/board', BOARD)
  files.set('/proj/.shift/settings.toml', 'schema_version = 4')
  files.set('/proj/.shift/decisions', '- Shared decisions.\n  Permanent\n- Lead rule\n  Permanent main\n- Helper rule\n  Permanent worker')
  const initial = (await compose()).sections
  expect(initial[1]?.text).toContain('Shared decisions.')
  files.set('/proj/.shift/glossary', 'Shared term.')
  files.set('/proj/.shift/map', '# Current map')
  const before = [...files]
  expect((await compose()).sections).toEqual(initial)
  const ask = async () => (await $.prompt.submit({ text: 'go', origin: { kind: 'composer' }, wait: false })).context?.join(' ') ?? ''
  const update = await ask()
  expect(update).toContain('glossary')
  expect(update).toContain('map')
  expect(update).not.toContain('Shared term.')
  expect(await ask()).not.toContain('Project knowledge updated')
  expect((await compose()).sections).toEqual(initial)
  expect([...new Set(registered)]).toEqual(['shift_read', 'doc_outline', 'docs_mentioning'])
  expect((await $.tool.call({ tool: 'mcp__shift__doc_outline', path: 'docs/a.md' })).result).toContain('docs/a.md')
  expect((await $.tool.call({ tool: 'mcp__shift__shift_setup', section: 'backup' })).deny).toContain('Only the main session')
  expect(
    (
      await $.command.run({
        command: 'shift-tasks',
        args: '',
        origin: { kind: 'composer' },
        presentation: { isFullscreen: false, columns: 80 },
      })
    ).text,
  ).toContain('Only the main session')
  expect([...files]).toEqual(before)

  expect((await $.tool.call({ tool: 'mcp__shift__shift_record', action: 'list', agentId: 'child' })).deny).toContain(
    'Only the main session',
  )
  expect((await $.tool.call({ tool: 'mcp__shift__doc_outline', path: 'docs/a.md', agentId: 'child' })).result).toContain('docs/a.md')
  expect([...files]).toEqual(before)

  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'long history', toolUses: [] }] })
  files.set('/proj/.shift/map', '# Map after compaction')
  const compacted = (await compose()).sections.map(section => section.text).join('\n')
  expect(compacted).toContain('# Map after compaction')
  expect(compacted).not.toContain('Project knowledge updated')
  expect((await compose()).sections[1]?.text).not.toContain('Project knowledge updated')
  expect(compacted).not.toContain('# Current map')
  expect(compacted).toContain('Shared decisions.')
  expect(compacted).toContain('Helper rule')
  expect(compacted).not.toContain('Lead rule')
  expect(compacted).toContain('Shared term.')
  expect(compacted).toContain('worker instructions')
  files.set('/proj/docs/board-link.md', BOARD)
  expect((await $.tool.call({ tool: 'mcp__shift__doc_outline', path: 'docs/board-link.md' })).deny).toBeDefined()
  expect(logs).toEqual([])
})

test('a context observation failure leaves the prepared Claude sections in place', async ($, on) => {
  const files = project()
  files.set('/proj/.shift/workspace-id', '3ae6434e-2939-48f5-bc7d-f64660177371')
  const archive = stubSession(on, files)
  on('tool.register', () => ({ value: undefined as never }))
  on('command.register', () => ({ value: undefined as never }))
  on('session.start', (_$, e) => e)
  on('prompt.compose', () => ({ sections: [{ id: 'other', text: 'Other plugin', scope: 'session' }] }))
  await $.session.start({ cwd: '/proj', surface: null } as never)
  const prepared = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as never)
  expect(prepared.sections.find(section => section.id === 'shift:files')?.text).toContain(
    'Cases · To Do 3 · Hold 1 · In Progress 2 | Idea groups 4',
  )
  expect(archive.contexts).toEqual([
    {
      action: 'context-put',
      glossaryPath: '.shift/glossary',
      host: 'claude-code',
      session: 'sess',
      role: 'main',
      source: 'prompt',
      doctrine: prepared.sections.find(section => section.id === 'shift:doctrine')?.text,
      files: prepared.sections.find(section => section.id === 'shift:files')?.text,
    },
  ])
  expect(JSON.stringify(archive.contexts)).not.toContain('Other plugin')
})

test('an interactive native child retains worker access when terminal lookup is inconclusive', async ($, on) => {
  const files = project()
  files.set('/proj/.shift/map', '# Child map')
  stubSession(on, files, [], undefined, undefined, undefined, undefined, undefined, 'manual', {
    env: { HC_TERMINAL_ID: 'invalid terminal' },
  })
  stubRoleStore(on)
  on('session.start', (_$, e) => e)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  const read = { tool: 'mcp__shift__shift_read', name: 'map' }
  expect((await $.tool.call(read as never)).deny).toBeTruthy()
  expect((await $.tool.call({ ...read, agentId: 'child' } as never)).result).toContain('# Child map')
})

test('native startup adds a filtered snapshot without requiring composition', async ($, on) => {
  const files = project()
  files.set('/proj/.shift/map', '# Child map')
  files.set('/proj/.shift/decisions', '- Main secret\n  Permanent main\n- Child rule\n  Permanent worker')
  stubSession(on, files, [], undefined, undefined, undefined, undefined, undefined, 'manual')
  stubRoleStore(on)
  on('classic.SubagentStart', () => ({ additionalContext: ['Other plugin'] }))
  on('prompt.compose', () => ({ sections: [] }))
  const start = await $.classic.SubagentStart({ agent_id: 'child', agent_type: 'Explore' })
  expect(start.additionalContext?.[0]).toBe('Other plugin')
  expect(start.additionalContext?.[1]).toContain('# Child map')
  expect(start.additionalContext?.[1]).toContain('Child rule')
  expect(start.additionalContext?.[1]).not.toContain('Main secret')
  const composed = await $.prompt.compose({
    model: 'm',
    promptModel: 'm',
    surfaces: [],
    tools: [],
    outputStyle: null,
    traits: [],
    agentId: 'child',
  } as never)
  expect(composed.sections).toEqual([])
  files.set('/proj/.shift/decisions', 'New worker rule')
  const read = { tool: 'mcp__shift__shift_read', name: 'map', agentId: 'child' }
  expect(JSON.stringify((await $.tool.call(read as never)).context)).toContain('Project knowledge updated')
  expect((await $.tool.call(read as never)).context).toBeUndefined()
})

test('a native child in a main session gets its own current map', async ($, on) => {
  const files = project()
  files.set('/proj/.shift/settings.toml', 'schema_version = 4\n')
  const archive = stubSession(on, files, [], undefined, undefined, undefined, undefined, undefined, 'manual')
  const roles = stubRoleStore(on)
  on('tool.register', () => ({ value: undefined as never }))
  on('command.register', () => ({ value: undefined as never }))
  on('session.start', (_$, e) => e)
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'digest', toolUses: [] }] }))
  on('prompt.compose', () => ({ sections: [{ id: 'other', text: 'Other plugin', scope: 'session' }] }))
  const compose = (child = {}) =>
    $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [], ...child })
  await $.session.start({ cwd: '/proj', surface: null } as never)
  expect((await compose()).sections.map(section => section.id)).toContain('shift:doctrine')
  const child = { agentId: 'child' }
  files.set('/proj/.shift/map', '# Child map')
  files.set('/proj/.shift/workspace-id', '3ae6434e-2939-48f5-bc7d-f64660177371')
  files.set('/proj/.shift/decisions', 'Child rule.')
  await compose({ traits: ['teammate'] })
  expect(archive.contexts).toEqual([])
  const initial = (await compose(child)).sections
  expect(initial.map(section => section.id)).toEqual(['other', 'shift:map'])
  expect(initial[1]?.text).toContain('# Child map')
  expect(initial[1]?.text).toContain('Child rule.')
  expect(archive.contexts.map(row => row.session)).toEqual(['child'])
  const read = { tool: 'mcp__shift__shift_read', name: 'map', ...child }
  const reply = await $.tool.call(read as never)
  expect(reply.result).toBe('Map is up to date.')
  expect((await $.tool.call({ ...read, section: 'Missing' } as never)).deny).toContain('Section missing')
  expect(archive.contexts.filter(row => row.kind === 'read')).toEqual([
    {
      action: 'context-put',
      glossaryPath: '.shift/glossary',
      kind: 'read',
      host: 'claude-code',
      session: 'child',
      role: 'worker',
      source: 'shift-read',
      path: '.shift/map',
      text: reply.result,
    },
  ])
  expect((await $.tool.call({ ...read, full: true } as never)).result).toContain('# Child map')
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'long history', toolUses: [] }], ...child })
  files.set('/proj/.shift/map', '# Child map after compaction')
  expect((await compose(child)).sections[1]?.text).toContain('# Child map after compaction')
  expect(roles.get('role:sess')).toBeUndefined()
  expect((await compose()).sections.map(section => section.id)).toContain('shift:doctrine')
})

test('a raw Windows terminal uses a bounded host lookup before loading the project', async ($, on) => {
  const files = project()
  const calls: object[] = []
  stubSession(on, files, [], undefined, undefined, undefined, undefined, undefined, 'manual', {
    env: { HC_TERMINAL_ID: 't3', OS: 'Windows_NT', PATH: 'C:/PROJ/bin;C:/tools;.', USERPROFILE: 'C:/Users/Worker' },
    root: 'c:/proj',
    calls,
  })
  const roles = stubRoleStore(on)
  on('tool.register', () => ({ value: undefined as never }))
  on('session.start', (_$, e) => e)
  const start = () => $.session.start({ cwd: 'c:/proj', surface: null } as never)
  await start()
  await start()
  expect(roles.get('role:sess')).toBe('worker')
  expect(calls).toMatchObject([
    { argv: ['hc', 'get', 't3', '--json'], init: { cwd: 'C:/Users/Worker', timeoutMs: 1500, env: { PATH: 'C:/tools' } } },
  ])
  expect((await $.tool.call({ tool: 'mcp__shift__shift_status' })).deny).toContain('Only the main')
})

test('a project that has not started Shift registers the start tool alone — no command, no doctrine, no write — until the agent starts it', async ($, on) => {
  const files = new Map<string, string>([['/proj/docs/a.md', '# Guide\n']])
  const logs: string[] = []
  stubSession(on, files, logs)
  const registered: string[] = []
  const commands: string[] = []
  on('tool.register', (_$: unknown, e: { name: string }) => {
    registered.push(e.name)
    return { value: undefined as never }
  })
  on('command.register', (_$: unknown, e: { name: string }) => {
    commands.push(e.name)
    return { value: undefined as never }
  })
  on('session.start', (_$: unknown, e: unknown) => e as never)
  on('prompt.compose', () => ({ sections: [] }))
  const compose = () => $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as never)

  await $.session.start({ cwd: '/proj', surface: null } as never)
  expect(registered).toEqual(['shift_start'])
  expect(commands).toEqual([])
  expect((await compose()).sections).toEqual([])
  expect(logs).toEqual([])
  expect(files.size).toBe(1)
  // A command typed before any prompt is answered by the project, not by what the session read at its start.
  const tasks = () =>
    $.command.run({ command: 'shift-tasks', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  expect(await tasks()).toEqual({ text: 'Shift is not started in this project. Ask the agent to start it.' })
  expect(files.size).toBe(1)

  const begun = await $.tool.call({ tool: 'mcp__shift__shift_start', language: 'en' })
  expect(String(begun.result)).toContain('# Shift')
  expect(String(begun.result)).toContain("Write decisions in the user's language")
  expect(registered).toContain('shift')
  expect(commands).toEqual(['unshift', 'shift-tasks', 'shift'])
  expect((await compose()).sections.map(section => section.id)).toContain('shift:doctrine')
  // A project this call started is settled as at a session's start: its documentation map is there at the next prompt.
  expect((await compose()).sections.find(section => section.id === 'shift:files')?.text).toContain('docs/a.md')
  // The board is an internal record: the settings are the only file the start wrote.
  expect(files.get('/proj/.shift/settings.toml')).toContain('schema_version = 4')
  expect(files.has('/proj/.shift/history.db')).toBe(true)
  expect(files.has('/proj/.shift/board')).toBe(false)
})

test('a project of its own without a board is left as it is, and a tool of a project turned off is refused', async ($, on) => {
  const files = new Map<string, string>([
    ['/proj/.shift/settings.toml', 'schema_version = 4'],
    ['/proj/.shift/decisions', DECISIONS],
  ])
  stubSession(on, files)
  on('tool.register', () => ({ value: undefined as never }))
  on('command.register', () => ({ value: undefined as never }))
  on('session.start', (_$: unknown, e: unknown) => e as never)
  on('prompt.compose', () => ({ sections: [] }))
  const compose = () => $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as never)

  await $.session.start({ cwd: '/proj', surface: null } as never)
  const before = [...files.keys()]
  const begun = await $.tool.call({ tool: 'mcp__shift__shift_start' })
  expect(String(begun.result)).toContain('it has no board')
  // The start wrote nothing: no board, no settings.
  expect([...files.keys()]).toEqual(before)
  expect(files.has('/proj/.shift/board')).toBe(false)

  for (const [path, text] of project()) files.set(path, text)
  await $.session.start({ cwd: '/proj', surface: null } as never)
  expect((await compose()).sections.map(section => section.id)).toContain('shift:doctrine')
  files.set('/proj/.shift/settings.toml', 'schema_version = 4\nenabled = false\n')
  await compose()
  expect(await $.tool.call({ tool: 'mcp__shift__shift_setup', section: 'backup' })).toEqual({
    deny: expect.stringContaining('enabled = false'),
  })
})

test('a project started again in a session that left it is read anew, not restored from what the session kept', async ($, on) => {
  const files = project()
  // A session with history keeps its block for a resume.
  stubSession(on, files, [], () => 50000, 0, [{ role: 'user', content: 'earlier' }])
  on('tool.register', () => ({ value: undefined as never }))
  on('command.register', () => ({ value: undefined as never }))
  on('session.start', (_$: unknown, e: unknown) => e as never)
  on('prompt.compose', () => ({ sections: [] }))
  const compose = () => $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as never)
  const block = async () => (await compose()).sections.find(section => section.id === 'shift:files')?.text ?? ''

  await $.session.start({ cwd: '/proj', surface: null } as never)
  expect(await block()).toContain('тесты зеленые')
  files.clear()
  expect(await block()).toBe('')
  files.set('/proj/.shift/settings.toml', 'schema_version = 4')
  files.set('/proj/.shift/decisions', '# Owner decisions\n\n## Scope\n\n- a fresh rule\n  Permanent')
  expect(String((await $.tool.call({ tool: 'mcp__shift__shift_start' })).result)).toContain('it has no board')
  expect(await block()).toContain('a fresh rule')
  expect(await block()).not.toContain('тесты зеленые')
  // Nothing was written for the answer: no settings, no board.
  expect([...files.keys()]).toEqual(['/proj/.shift/settings.toml', '/proj/.shift/decisions'])
})

test('a project that lost its records goes quiet at the next prompt, and its command says so', async ($, on) => {
  const files = project()
  const logs: string[] = []
  stubSession(on, files, logs)
  on('tool.register', () => ({ value: undefined as never }))
  on('command.register', () => ({ value: undefined as never }))
  on('session.start', (_$: unknown, e: unknown) => e as never)
  on('prompt.compose', () => ({ sections: [] }))
  const compose = () => $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as never)
  const command = (name: string) =>
    $.command.run({ command: name, args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

  await $.session.start({ cwd: '/proj', surface: null } as never)
  expect((await compose()).sections.map(section => section.id)).toContain('shift:doctrine')
  files.clear()
  expect((await compose()).sections).toEqual([])
  expect(await command('shift-tasks')).toEqual({ text: 'Shift is not started in this project. Ask the agent to start it.' })
  expect(await command('unshift')).toEqual({ text: 'Shift is not started in this project. Ask the agent to start it.' })
  expect(files.size).toBe(0)
  expect(logs).toEqual([])
})

test('a project the user turned off and then emptied shows the start tool at the next prompt', async ($, on) => {
  const files = project()
  files.set('/proj/.shift/settings.toml', 'schema_version = 4\nenabled = false\n')
  stubSession(on, files)
  const registered: string[] = []
  on('tool.register', (_$: unknown, e: { name: string }) => {
    registered.push(e.name)
    return { value: undefined as never }
  })
  on('command.register', () => ({ value: undefined as never }))
  on('session.start', (_$: unknown, e: unknown) => e as never)
  on('prompt.compose', () => ({ sections: [] }))
  const compose = () => $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as never)

  await $.session.start({ cwd: '/proj', surface: null } as never)
  expect(registered).toEqual([])
  files.clear()
  expect((await compose()).sections).toEqual([])
  expect(registered).toEqual(['shift_start'])
})

test('settings turn the mod off in a project: no tools, no doctrine; without docs no docs tools', async ($, on) => {
  const files = project()
  stubSession(on, files)
  const registered: string[] = []
  on('tool.register', (_$: unknown, e: { name: string }) => {
    registered.push(e.name)
    return { value: undefined as never }
  })
  on('command.register', () => ({ value: undefined as never }))
  on('session.start', (_$: unknown, e: unknown) => e as never)
  on('prompt.compose', () => ({ sections: [] }))
  const compose = () => $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as never)

  await $.session.start({ cwd: '/proj', surface: null } as never)
  expect(registered).toContain('shift')
  expect((await compose()).sections.map(section => section.id)).toContain('shift:doctrine')
  const loaded = (await compose()).sections.find(section => section.id === 'shift:files')?.text
  expect(loaded).toContain('<shift-record name="decisions">')
  expect(loaded).not.toContain('TASKS.md')

  expect(registered).toContain('doc_outline')

  registered.length = 0
  files.set('/proj/.shift/settings.toml', 'schema_version = 4\n[docs]\nsources = []\n')
  await $.session.start({ cwd: '/proj', surface: null } as never)
  expect(registered).toContain('shift')
  expect(registered).not.toContain('doc_outline')
  const doctrineText = (await compose()).sections.find(section => section.id === 'shift:doctrine')?.text
  expect(doctrineText).toContain('Where I am')
  expect(doctrineText).not.toContain('shift_guide(section="letter")')
  expect(doctrineText).not.toContain('## Tools')
  expect(doctrineText).not.toContain('docs_mentioning')

  registered.length = 0
  files.set('/proj/.shift/settings.toml', 'schema_version = 4\n# not here\nenabled = false\n')
  await $.session.start({ cwd: '/proj', surface: null } as never)
  expect(registered).toEqual([])
  expect((await compose()).sections).toEqual([])
})

test("a resumed or cleared session reads the session's files again; shift_setup answers", async ($, on) => {
  const files = project()
  let session = 'one'
  stubSession(
    on,
    files,
    [],
    () => 50000,
    0,
    [],
    () => session,
  )
  on('tool.register', () => ({ value: undefined as never }))
  on('command.register', () => ({ value: undefined as never }))
  on('session.start', (_$: unknown, e: unknown) => e as never)
  on('prompt.compose', () => ({ sections: [] }))
  const compose = async () =>
    (
      await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as never)
    ).sections.find(section => section.id === 'shift:files')?.text

  await $.session.start({ cwd: '/proj', surface: null } as never)
  expect(await compose()).not.toContain('NEW RULE')
  files.set('/proj/.shift/settings.toml', 'schema_version = 4')
  files.set('/proj/.shift/decisions', '# Owner decisions\n\n## Scope\n\n- NEW RULE')
  expect(await compose()).not.toContain('NEW RULE')
  expect(String((await $.tool.call({ tool: 'mcp__shift__shift_setup' })).result)).toContain(
    "Changed or removed since this session's block was read: `decisions`.",
  )
  session = 'two'
  expect(await compose()).toContain('NEW RULE')
})

test('a restored chat gets one section delta, the writer stays quiet, and replacement refreshes the system block', async ($, on) => {
  const files = project()
  const path = '/proj/docs/api.md'
  const body = '---\ndescription: API guide\n---\n# API\n## Slots\none\n## Stable\ntwo\n'
  files.set(path, body)
  let id = 'reader'
  stubSession(
    on,
    files,
    [],
    () => 50000,
    0,
    [{ role: 'user', content: 'previous turn' }],
    () => id,
    undefined,
    'manual',
  )
  const saved = stubRoleStore(on)
  on('tool.register', () => ({ value: undefined as never }))
  on('command.register', () => ({ value: undefined as never }))
  on('session.start', (_$, e) => e as never)
  on('prompt.compose', () => ({ sections: [] }))
  on('prompt.submit', (_$, e) => ({ text: e.text, context: e.context }))
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'digest', toolUses: [] }] }))
  on('tool.call', { tool: 'Write' }, (_$, e) => {
    files.set(e.file_path, e.content)
    return { result: 'written' } as never
  })
  const start = () => $.session.start({ cwd: '/proj', surface: null } as never)
  const full = async () =>
    (
      await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as never)
    ).sections.find(s => s.id === 'shift:files')?.text
  const prompt = async () => JSON.stringify(await $.prompt.submit({ text: 'go', origin: { kind: 'composer' }, wait: false }))
  await start()
  const first = await full()
  expect(first).toContain('docs/api.md')
  expect(first).not.toMatch(/Slots\n.*Stable/)
  id = 'writer'
  await start()
  const written = body.replace('one', 'different body').replace('## Stable', '## Changed')
  const own = await $.tool.call({ tool: 'Write', file_path: path, content: written } as never)
  expect(String(own.context)).not.toContain('Slots (changed)')
  expect(await prompt()).not.toContain('Slots (changed)')
  id = 'reader'
  await start()
  expect(await full()).toBe(first)
  const result = await prompt()
  expect(result).toContain('Slots (changed)')
  expect(result).toContain('Changed (new)')
  expect(result).toContain('Stable (deleted)')
  expect(await prompt()).not.toContain('Slots (changed)')
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'old', toolUses: [] }] })
  const refreshed = await full()
  expect(refreshed).toContain('docs/api.md')
  expect(refreshed).not.toMatch(/Slots\n.*Changed/)

  const key = 'context:reader /proj'
  const cached = saved.get(key) as { version?: number; files: string; checkpoint: { mapNotes: string[] } }
  const oldFiles = '<shift-record name="decisions">\n## Working with Shift\nPrior rules\n</shift-record>'
  saved.set(key, { version: 8, files: oldFiles, checkpoint: cached.checkpoint })
  await start()
  const resumed = await $.prompt.compose({ model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [] } as never)
  const instruction = resumed.sections.find(s => s.id === 'shift:doctrine')?.text
  expect(instruction).toContain('This copy includes built-in rules')
  expect(instruction).not.toContain('## Working with Shift')
  expect(await full()).toBe(oldFiles)
  const guide = await $.tool.call({ tool: 'mcp__shift__shift_guide' })
  expect(String(guide.result)).toContain('Save yourself a second investigation')
  expect(await full()).toBe(oldFiles)
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'old', toolUses: [] }] })
  expect(await full()).not.toContain('Prior rules')
  expect((saved.get(key) as { doctrine: string }).doctrine).toContain('Save yourself a second investigation')
  saved.set(key, {
    files: `${cached.files}\n<file path="beads:claimed">stale task card</file>`,
    checkpoint: { ...cached.checkpoint, mapNotes: ['Queued before the interrupted upgrade.'] },
  })
  await start()
  expect(await full()).not.toContain('stale task card')
  expect(await prompt()).toContain('Queued before the interrupted upgrade.')
  expect(await prompt()).not.toContain('Queued before')
  expect(typeof (saved.get(key) as { version?: number }).version).toBe('number')
})

test('visibility decisions of other plugins survive Shift demotion', async ($, on) => {
  const files = project()
  stubSession(on, files, [], undefined, undefined, undefined, undefined, undefined, 'manual')
  stubRoleStore(on).set('role:sess', 'worker')
  on('tool.register', () => ({ value: undefined as never }))
  on('command.register', () => ({ value: undefined as never }))
  on('session.start', (_$, e) => e)
  on('tool.offer' as never, (() => ({ isOffered: false })) as never)
  const offer = (tool: string) =>
    ($.tool as unknown as { offer(input: object): Promise<{ isOffered: boolean; breakPromptCache?: boolean }> }).offer({
      tool,
      provider: { kind: 'builtin' },
      for: 'list',
    })
  await $.session.start({ cwd: '/proj', surface: null } as never)
  expect(await offer('mcp__another__doc_outline')).toEqual({ isOffered: false })
  expect((await offer('mcp__shift__doc_outline')).isOffered).toBe(false)
  expect(await offer('mcp__shift__shift_status')).toEqual({ isOffered: false, breakPromptCache: true })
})

test('context progress on a tool result leaves the final shift reminder intact', async ($, on) => {
  const files = project()
  files.set('/proj/.shift/settings.toml', 'schema_version = 4\n[hints]\nprogress = true\nsoft = false\n')
  let tokens = 20_000
  stubSession(on, files, [], () => tokens, 0, [], undefined, 500_000)
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: '', stderr: '', interrupted: false } }) as never)
  const output = async () => String((await $.tool.call({ tool: 'Bash', command: 'x' } as never)).context)
  await output()
  tokens = 70_000
  expect(await output()).toContain('<shift note="context usage">\nContext estimate: ~430K tokens left')
  expect(await output()).not.toContain('Context estimate:')
  tokens = 420_000
  expect(await output()).toContain('Shift now')
})

for (const profile of ['sub', 'off'])
  test('the local profile limits the parent and native child: ' + profile, async ($, on) => {
    const files = project()
    files.set('/user/.shift/clients.toml', '[clients]\nclaude-code = "' + profile + '"')
    files.set('/proj/.shift/map', '# Shared marker')
    stubSession(on, files, [], undefined, undefined, undefined, undefined, undefined, 'manual', {
      env: { HOME: '/user', SHIFT_PROFILE: 'sub' },
    })
    stubRoleStore(on)
    on('session.start', (_$, e) => e)
    on('tool.register', () => ({ value: undefined as never }))
    on('prompt.compose', () => ({ sections: [] }))
    await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
    for (const child of [{}, { agentId: 'child' }]) {
      const prompt = await $.prompt.compose({
        model: 'm',
        promptModel: 'm',
        surfaces: [],
        tools: [],
        outputStyle: null,
        traits: [],
        ...child,
      })
      expect(JSON.stringify(prompt).includes('Shared marker')).toBe(profile === 'sub')
      const direct = await $.tool.call({ tool: 'mcp__shift__shift_read', name: 'map', ...child } as never)
      expect(Boolean(direct.deny)).toBe(profile === 'off')
      expect((await $.tool.call({ tool: 'mcp__shift__shift_start', ...child } as never)).deny).toBeTruthy()
    }
  })

test('a dropped child prompt leaves one restore for the next parallel tool results', async ($, on) => {
  const files = project()
  files.set('/proj/.shift/map', '# Restored map')
  stubSession(on, files, [], undefined, undefined, undefined, undefined, undefined, 'manual')
  stubRoleStore(on)
  on('classic.PostCompact', () => ({}))
  on('prompt.submit', () => ({ drop: 'Cancelled' }))
  await $.classic.PostCompact({ trigger: 'auto', agent_id: 'child', session_id: 'sess', compact_summary: 'summary' })
  const dropped = await $.prompt.submit({ text: 'check', origin: { kind: 'composer' }, agentId: 'child', wait: false } as never)
  expect(dropped.drop).toBe('Cancelled')
  const read = async () => (await $.tool.call({ tool: 'mcp__shift__shift_read', name: 'map', agentId: 'child' } as never)).context
  const results = await Promise.all([read(), read()])
  expect(results.filter(Boolean)).toHaveLength(1)
  expect(JSON.stringify(results)).toContain('# Restored map')
  expect(await read()).toBeUndefined()
})

test('one editor notification covers all waves of a tool batch', async ($, on) => {
  const files = project()
  files.set('/user/.shift/clients.toml', `[${MOD_HOST}.roles]\nwriter="worker"`)
  files.set('/proj/.shift/settings.toml', 'schema_version = 4\n[docs]\nsources=["docs"]')
  for (const name of ['one', 'two', 'failed']) files.set(`/proj/docs/${name}.md`, '# Guide')
  stubSession(on, files, [], undefined, undefined, undefined, undefined, undefined, 'manual', { env: { HOME: '/user' } })
  stubRoleStore(on)
  on('session.start', (_$, e) => e)
  on('classic.SessionStart', () => ({}))
  on('classic.PostToolBatch', () => ({}))
  on('tool.register', () => ({ value: undefined as never }))
  on('tool.call', { tool: 'Read' }, (_$, e) => (e.file_path.endsWith('failed.md') ? { deny: 'Denied' } : ({ result: 'Guide' } as never)))
  on('tool.call', { tool: 'Write' }, (_$, e) => {
    files.set(e.file_path, e.content)
    return { result: 'Saved' } as never
  })
  on('prompt.submit', (_$, e) => ({ text: e.text, context: e.context }))
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.classic.SessionStart({ source: 'startup', agent_type: 'writer', session_id: 'sess' })
  await $.prompt.submit({ text: 'work', origin: { kind: 'composer' }, wait: false })
  const batch = async () => {
    const tool_calls = []
    for (const name of ['one', 'two', 'failed']) {
      const tool_input = { file_path: `/proj/docs/${name}.md` }
      const reply = await $.tool.call({ tool: 'Read', ...tool_input })
      expect(String(reply.context)).not.toContain('No navigation hints')
      tool_calls.push({ tool_name: 'Read', tool_use_id: name, tool_input })
    }
    const written = { file_path: '/proj/docs/new.md', content: '# New' }
    const write = await $.tool.call({ tool: 'Write', ...written })
    expect(String(write.context)).not.toContain('New: docs/new.md')
    tool_calls.push({ tool_name: 'Write', tool_use_id: 'write', tool_input: written })
    return String((await $.classic.PostToolBatch({ session_id: 'sess', tool_calls })).additionalContext)
  }
  const first = await batch()
  expect(first).toContain('New: docs/new.md')
  expect(first).not.toMatch(/No navigation hints|one\.md|two\.md|failed\.md/)
  expect(await batch()).not.toMatch(/No navigation hints|New: docs\/new.md/)
})

for (const first of ['name', 'terminal'])
  test('a named worker waits for both startup events, first ' + first, async ($, on) => {
    const files = project()
    files.set('/user/.shift/clients.toml', `[${MOD_HOST}.roles]\nwriter="worker"`)
    files.set('/proj/.shift/map', '# Named map')
    files.set('/proj/.shift/decisions', '## Test\n- Hidden marker\n  Permanent main\n- Shared marker\n  Permanent worker')
    files.set('/proj/.shift/workspace-id', '3ae6434e-2939-48f5-bc7d-f64660177371')
    const archive = stubSession(on, files, [], undefined, undefined, undefined, undefined, undefined, 'manual', { env: { HOME: '/user' } })
    const store = stubRoleStore(on)
    const registered: string[] = []
    on('tool.register', (_$, e) => {
      registered.push(e.name)
      return { value: undefined as never }
    })
    on('session.start', (_$, e) => e)
    on('classic.SessionStart', () => ({}))
    on('classic.PostCompact', () => ({}))
    on('classic.PostToolBatch', () => ({}))
    let drop = true
    on('prompt.submit', (_$, e) => {
      if (drop) return first === 'name' ? { drop: 'Cancelled' } : { text: e.text }
      return { text: e.text, context: e.context }
    })
    const start = () => $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
    const name = () => $.classic.SessionStart({ source: 'startup', agent_type: 'WRITER', session_id: 'sess' })
    if (first === 'name') await name()
    else await start()
    expect(registered).toEqual([])
    if (first === 'name') await start()
    else await name()
    expect(store.get('role:sess')).toBe('worker')
    expect(registered).toContain('shift_record')
    expect(registered).not.toContain('shift')
    const submit = async () => String((await $.prompt.submit({ text: 'read', origin: { kind: 'composer' }, wait: false })).context)
    await submit()
    expect(archive.contexts).toEqual([])
    drop = false
    const text = await submit()
    expect(archive.contexts.map(row => row.session)).toEqual(['sess'])
    expect(text).toContain('shift_record')
    expect(text).toContain('# Named map')
    expect(text).toContain('Shared marker')
    expect(text).not.toContain('Hidden marker')
    expect(await submit()).not.toContain('# Named map')
    const edit = {
      tool: 'mcp__shift__shift_record',
      action: 'replace',
      name: 'glossary',
      revision: 'new',
      lines: 'all',
      replacement: '## Trial\nMeans: Test',
    }
    expect((await $.tool.call({ ...edit, agentId: 'child' } as never)).deny).toBeTruthy()
    expect((await $.tool.call(edit as never)).deny).toBeUndefined()
    await $.classic.PostCompact({ trigger: 'auto', session_id: 'sess', compact_summary: 'summary' })
    await $.classic.SessionStart({ source: 'compact', session_id: 'sess' })
    drop = true
    await submit()
    drop = false
    const read = async () => (await $.tool.call({ tool: 'mcp__shift__shift_read', name: 'map' } as never)).context
    const results = await Promise.all([read(), read()])
    const tool_calls = ['one', 'two'].map(tool_use_id => ({
      tool_use_id,
      tool_name: 'mcp__shift__shift_read',
      tool_input: { name: 'map' },
    }))
    const batch = await $.classic.PostToolBatch({ session_id: 'sess', tool_calls })
    const delivered = JSON.stringify([...results, batch.additionalContext])
    expect(delivered.split('# Named map')).toHaveLength(2)
    expect(delivered).toContain('shift_record')
    expect(archive.contexts.filter(row => row.kind !== 'read')).toHaveLength(2)
    const resume = async (access: string) => {
      files.set('/user/.shift/clients.toml', `[${MOD_HOST}.roles]\nwriter="${access}"`)
      await $.classic.SessionStart({ source: 'resume', session_id: 'sess', agent_type: 'writer' })
    }
    await resume('sub')
    drop = true
    await submit()
    drop = false
    const changed = await submit()
    expect(changed).toContain('Your Shift access is read-only.')
    expect(changed).toContain('Tell the main agent what you found')
    expect(changed).not.toContain('Update only shared material')
    expect(changed).not.toContain('shift_record')
    expect(changed).not.toContain('# Named map')
    expect((await $.tool.call(edit as never)).deny).toBeTruthy()
    expect(await submit()).not.toContain('Your Shift access is read-only.')
    await resume('worker')
    const restored = await submit()
    expect(restored).toContain('shift_record')
    expect(restored).not.toContain('Your Shift access is read-only.')
    expect(restored).toContain('Update only shared material')
    expect(restored).not.toContain('# Named map')
    const contexts = archive.contexts.filter(row => row.kind !== 'read')
    expect(contexts).toHaveLength(4)
    expect(contexts[2]?.doctrine).toContain('Tell the main agent what you found')
    expect(contexts[3]?.doctrine).toContain('Update only shared material')
    expect(contexts[2]?.files).toBeNull()
    expect(contexts[3]?.files).toBeNull()
  })

test('a cached threshold cannot outlive invalidation during the last model lookup', async ($, on) => {
  let tokens = 10_000
  let threshold = 160_000
  let remaining = 0
  let ready!: () => void
  let release!: () => void
  const lookup = new Promise<void>(resolve => {
    ready = resolve
  })
  const pause = new Promise<void>(resolve => {
    release = resolve
  })
  const measurement = {
    model: 'first',
    beforeModel: async () => {
      if (--remaining === 0) {
        ready()
        await pause
      }
    },
    summary: () => ({ model: 'first', isAutoCompactEnabled: true, autoCompactThreshold: threshold }),
  }
  stubSession(on, project(), [], () => tokens, 0, [], undefined, 200_000, 'main', undefined, measurement)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: '', stderr: '', interrupted: false } }) as never)
  const run = async () => String((await $.tool.call({ tool: 'Bash', command: 'x' } as never)).context)
  await run()
  tokens = 140_000
  remaining = 2
  const delayed = run()
  await lookup
  threshold = 190_000
  await $.session.measure({ context: { tokens, window: 200_000 }, rateLimits: [], changed: ['context'] })
  release()
  expect(await delayed).not.toContain('Shift now')
  tokens = 159_600
  expect(await run()).toContain('Shift now')
})

for (const outcome of ['dropped', 'stripped']) {
  test('tools can deliver the final reminder after a prompt is ' + outcome, async ($, on) => {
    let tokens = 10_000
    stubSession(on, project(), [], () => tokens)
    on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: '', stderr: '', interrupted: false } }) as never)
    const run = async () => String((await $.tool.call({ tool: 'Bash', command: 'x' } as never)).context)
    let offered = ''
    on('prompt.submit', (_$, e) => {
      offered = String(e.context)
      return outcome === 'dropped' ? { drop: 'Cancelled' } : { text: e.text, context: [] }
    })
    await run()
    tokens = 170_000
    await $.prompt.submit({ text: 'go', origin: { kind: 'composer' }, wait: false })
    expect(offered).toContain('Shift now')
    expect(await run()).toContain('Shift now')
    expect(await run()).not.toContain('Shift now')
  })
}

test('keeping only the final reminder leaves the record notice for the next tool', async ($, on) => {
  const files = project()
  let tokens = 10_000
  stubSession(on, files, [], () => tokens)
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: '', stderr: '', interrupted: false } }) as never)
  const run = async () => String((await $.tool.call({ tool: 'Bash', command: 'x' } as never)).context)
  let offered: readonly string[] = []
  on('prompt.submit', (_$, e) => {
    offered = e.context ?? []
    return { text: e.text, context: offered.filter(entry => entry.includes('Shift now')) }
  })
  await run()
  files.set('/proj/.shift/decisions', DECISIONS + '\n- Changed\n  Permanent')
  tokens = 170_000
  await $.prompt.submit({ text: 'go', origin: { kind: 'composer' }, wait: false })
  expect(offered.some(entry => entry.includes('decisions') && !entry.includes('Shift now'))).toBe(true)
  expect(offered.some(entry => entry.includes('Shift now'))).toBe(true)
  const result = await run()
  expect(result).not.toContain('Shift now')
  expect(result).toContain('decisions')
  expect(await run()).not.toContain('decisions')
})
test('summary readings refresh on demand and across models without a breakdown on every tool', async ($, on) => {
  let summary: { isAutoCompactEnabled: boolean; autoCompactThreshold?: number } | undefined
  let calls = 0
  let tokens = 20_000
  let switchTo: string | undefined
  let reported: string | undefined
  const measurement = {
    model: 'first',
    summary: () => {
      calls++
      const model = reported ?? measurement.model
      if (switchTo) measurement.model = switchTo
      return summary && { model, ...summary }
    },
  }
  stubSession(on, project(), [], () => tokens, 0, [], undefined, 200_000, 'main', undefined, measurement)
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: '', stderr: '', interrupted: false } }) as never)
  const bash = () => $.tool.call({ tool: 'Bash', command: 'x' } as never)
  const status = async () => String((await $.tool.call({ tool: 'mcp__shift__shift_status' })).result)
  expect(await status()).toContain('automatic threshold is unknown')
  summary = { isAutoCompactEnabled: true, autoCompactThreshold: 160_000 }
  expect(await status()).toContain('by itself at 160K')
  const before = calls
  await bash()
  await bash()
  expect(calls).toBe(before)
  summary.autoCompactThreshold = 100_000
  expect(await status()).toContain('by itself at 100K')
  summary = { isAutoCompactEnabled: false, autoCompactThreshold: 100_000 }
  expect(await status()).toContain('replacement is off')
  summary = { isAutoCompactEnabled: true }
  expect(await status()).toContain('automatic threshold is unknown')
  summary.autoCompactThreshold = 100_000
  reported = 'second'
  expect(await status()).not.toContain('by itself at 100K')
  reported = undefined
  switchTo = 'second'
  expect(await status()).not.toContain('by itself at 100K')
  switchTo = undefined
  tokens = 84_000
  expect(String((await bash()).context)).toContain('Shift now')
  expect(String((await bash()).context)).not.toContain('Shift hint')
})
