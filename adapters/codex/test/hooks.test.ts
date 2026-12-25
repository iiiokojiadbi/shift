import { Database } from 'bun:sqlite'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFile, chmod, mkdir, readdir, readFile, rm, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { sectionRange } from '../../../core/src/markdown'
import { settingsDocument } from '../../../core/src/project/settings'
import { BOARD, LETTER } from '../../../core/test/data'
import { historyRuntime } from '../../npm/test/native-history'
import { cleanup, isolateClients, outsideTerminalEnv, scratch } from '../../npm/test/scratch'
import { bindRole, checkpointRole, sessionState } from '../checkpoint'
import { prepareHandover, wakeInput, withSessionDb } from '../handover'
import { runHook } from '../hooks/run'
import { stateFile } from '../profile'
import { Session } from '../session'

beforeAll(isolateClients)

let archive: Awaited<ReturnType<typeof historyRuntime>>
beforeAll(async () => {
  archive = await historyRuntime()
}, 60000)
afterAll(cleanup)

async function fixture(fresh = false) {
  const root = await scratch('native-hooks')
  const home = await scratch('native-profile')
  const transcript = join(root, 'transcript')
  await mkdir(join(root, '.shift'))
  await mkdir(join(root, 'docs'))
  await writeFile(transcript, '')
  await writeFile(join(root, '.shift/BOARD.md'), BOARD)
  await writeFile(join(root, '.shift/USER.md'), 'Unrelated decision marker.')
  await writeFile(join(root, '.shift/settings.toml'), '[files]\nalways = ["details.txt"]\n[docs]\ndirs = ["docs", "later"]\ntoc = true\n')
  await writeFile(join(root, 'details.txt'), 'Initial details.')
  const doc = join(root, 'docs/example.md')
  await writeFile(doc, '---\ndescription: A fixture\n---\n# Work\n\n## Setup\n')
  const seeded = new Set<string>()
  async function rawHook(event: string, extra: { session_id?: string; [key: string]: unknown } = {}, preload?: string) {
    const input = { session_id: 'scope', cwd: root, transcript_path: transcript, hook_event_name: event, tool_use_id: 'call', ...extra }
    if (!fresh && !seeded.has(input.session_id)) {
      seeded.add(input.session_id)
      const dir = join(home, 'plugins/data/shift-sessions')
      const file = join(dir, `session-${createHash('sha256').update(input.session_id).digest('hex')}.json`)
      await bindRole(dir, file, root, 'main')
    }
    const child = Bun.spawn(['bun', ...(preload ? ['--preload', preload] : []), join(archive.plugin, 'runtime.js'), 'hook'], {
      cwd: root,
      env: { ...outsideTerminalEnv(), CODEX_HOME: home },
      stdin: new Blob([JSON.stringify(input)]),
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [output, errors, code] = await Promise.all([new Response(child.stdout).json(), new Response(child.stderr).text(), child.exited])
    if (code) throw new Error(errors)
    return output
  }
  const hook = async (event: string, extra = {}) => String((await rawHook(event, extra)).hookSpecificOutput?.additionalContext ?? '')
  return { root, home, transcript, doc, hook, rawHook }
}

test('the Codex hook records only its prepared Shift context', async () => {
  const { root, hook } = await fixture()
  await writeFile(join(root, '.shift/workspace-id'), '3ae6434e-2939-48f5-bc7d-f64660177371')
  const text = await hook('SessionStart', { prompt: 'Owner input' })
  const rows = archive.query<{ id: string }[]>(root, { action: 'context-list' })
  expect(rows).toMatchObject([{ session: 'scope', host: 'codex', role: 'main', source: 'session-start' }])
  const context = archive.query<{ doctrine: string; files: string | null }>(root, { action: 'context-read', id: rows[0]?.id })
  expect(text).toContain([context.doctrine, context.files].filter(Boolean).join('\n\n'))
  expect(context.files).toContain('Unrelated decision marker')
  expect(text).toContain('Cases · To Do 0 · Hold 0 · In Progress 0 | Idea groups 0')
  expect(await hook('UserPromptSubmit')).not.toContain('Idea groups')
  expect(await hook('UserPromptSubmit', { prompt: '/unshift' })).not.toContain('Idea groups')
  expect(JSON.stringify(context)).not.toContain('Owner input')
})

test('a waiting shift joins its fresh block to the actual continuation, without archived knowledge or user input', async () => {
  const { root, hook } = await fixture(true)
  await writeFile(join(root, '.shift/workspace-id'), '3ae6434e-2939-48f5-bc7d-f64660177371')
  const about = '---\nresult: shifted\nafter: wait\n---'
  const id = archive.query<string>(root, {
    action: 'begin',
    key: 'waiting',
    about,
    files: { 'board.md': 'Old board', 'letter.md': LETTER, 'knowledge/traps.md': 'Archive only' },
  })
  archive.query(root, { action: 'finish', id, session: 'scope', about, state: 'complete', wait: true, limit: 10 })
  const initial = archive.query<{ initial: string }>(root, { action: 'read', id }).initial
  const snapshot = () =>
    archive.query<{ doctrine: string; files: string; continuation?: string }>(root, { action: 'context-start', shift: id, initial })
  const prepared = await hook('SessionStart', { source: 'resume' })
  expect(snapshot().continuation).toBeUndefined()
  await writeFile(join(root, '.shift/BOARD.md'), '## Goal\nUpdated while waiting.\n')
  const message = await hook('UserPromptSubmit', { prompt: 'Private owner input', turn_id: 'owner' })
  const start = snapshot()
  expect(prepared).toContain(start.doctrine)
  expect(prepared).toContain(start.files)
  expect(start.continuation).toContain('Updated while waiting.')
  expect(start.continuation).toContain(LETTER.trim())
  expect(message).toContain(start.continuation!)
  expect(JSON.stringify(start)).not.toMatch(/Archive only|Private owner input|Old board/)
})

test('installed shift rejects a missing or invalid review before opening a shift', async () => {
  const { root, home, rawHook } = await fixture()
  await rawHook('SessionStart')
  const args = { letter: 'letter', after: 'wait' }
  const denied = await rawHook('PreToolUse', { tool_name: 'mcp__shift__shift', tool_input: args })
  expect(denied.hookSpecificOutput).toMatchObject({
    permissionDecision: 'deny',
    permissionDecisionReason: expect.stringContaining('Pass review'),
  })
  const inputs = [
    { id: 1, method: 'tools/list' },
    ...[args, { ...args, review: 'later' }].map((arguments_, i) => ({
      id: i + 2,
      method: 'tools/call',
      params: { name: 'shift', arguments: arguments_, _meta: { threadId: 'scope' } },
    })),
  ]
  const child = Bun.spawn(['bun', join(archive.plugin, 'runtime.js'), 'mcp'], {
    env: { ...outsideTerminalEnv(), CODEX_HOME: home },
    stdin: new Blob([`${inputs.map(input => JSON.stringify(input)).join('\n')}\n`]),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [output, errors, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  if (code) throw new Error(errors)
  const [catalog, ...calls] = output
    .trim()
    .split('\n')
    .map(line => JSON.parse(line).result)
  expect(catalog.tools.map((tool: { name: string }) => tool.name)).not.toContain('shift')
  expect(calls).toHaveLength(2)
  for (const call of calls) {
    expect(call).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('Pass review') }] })
  }
  expect(archive.latest(root)).toBeUndefined()
})

test('a project that has not started Shift gets no context, no observation and no write; its commands say so, and its root is kept outside', async () => {
  const root = await scratch('native-cold')
  const home = await scratch('native-profile-cold')
  const transcript = join(root, 'transcript')
  await mkdir(join(root, 'docs'))
  await writeFile(join(root, 'docs/example.md'), '# Work\n\n## Setup\n')
  await writeFile(transcript, '')
  const rawHook = async (event: string, extra = {}) => {
    const input = { session_id: 'scope', cwd: root, transcript_path: transcript, hook_event_name: event, tool_use_id: 'call', ...extra }
    const child = Bun.spawn(['bun', join(archive.plugin, 'runtime.js'), 'hook'], {
      cwd: root,
      env: { ...outsideTerminalEnv(), CODEX_HOME: home },
      stdin: new Blob([JSON.stringify(input)]),
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [output, errors, code] = await Promise.all([new Response(child.stdout).json(), new Response(child.stderr).text(), child.exited])
    if (code) throw new Error(errors)
    return output
  }
  for (const [event, extra] of [
    ['SessionStart', {}],
    ['UserPromptSubmit', { prompt: 'go on' }],
    ['PreToolUse', { tool_name: 'mcp__other__thing' }],
    ['PostToolUse', { tool_name: 'mcp__other__thing' }],
  ] as const)
    expect(await rawHook(event, extra)).toEqual({})
  const said = { continue: false, stopReason: 'Shift is not started in this project. Ask the agent to start it.' }
  for (const prompt of ['/shift', '/unshift', '/shift-tasks']) expect(await rawHook('UserPromptSubmit', { prompt })).toEqual(said)
  // A continuation queued by a shift in another project never reaches the model here.
  expect(await rawHook('UserPromptSubmit', { prompt: wakeInput('s-0000000000000001', '/elsewhere') })).toEqual({
    continue: false,
    stopReason: 'The queued shift belongs to a different project or an earlier shift.',
  })
  expect(await rawHook('PreToolUse', { agent_id: 'child', tool_name: 'mcp__shift__shift_start' })).toEqual({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: 'Only the main session can start Shift.',
    },
  })
  expect((await readdir(root)).sort()).toEqual(['docs', 'transcript'])
  // The root is kept once, in the profile's own store, for the tool that starts Shift.
  const kept = join(home, 'plugins/data/shift-sessions')
  expect(await readdir(kept)).toHaveLength(1)
  const before = await stat(join(kept, (await readdir(kept))[0] ?? ''))
  expect(await rawHook('UserPromptSubmit', { prompt: 'go on' })).toEqual({})
  expect((await stat(join(kept, (await readdir(kept))[0] ?? ''))).mtimeMs).toBe(before.mtimeMs)
  // A settings file that does not parse is the owner's own: the project counts as started, and the problem is told.
  await mkdir(join(root, '.shift'))
  await writeFile(join(root, '.shift/settings.toml'), 'enabled = nope')
  const broken = await rawHook('SessionStart')
  expect(String(broken.hookSpecificOutput?.additionalContext ?? '')).toContain('enabled = nope')
})

test('a session served by the hooks keeps its reading for the shift it settles', async () => {
  const { root, home } = await fixture()
  const file = join(home, 'session')
  await bindRole(home, file, root, 'main')
  const session = new Session(
    'scope',
    root,
    undefined,
    async () => {
      throw new Error('No app server attached.')
    },
    () => {},
    file,
  )
  session.event('thread/tokenUsage/updated', { tokenUsage: { last: { totalTokens: 53_000 }, modelContextWindow: 258_400 } })
  expect(await session.tool('shift_status', {}, '')).toContain('Used: 53K of 258K window')
})

test('display commands preserve pending notes and only match a complete leading command', async () => {
  const { root, hook, rawHook } = await fixture()
  await hook('SessionStart')
  await appendFile(join(root, '.shift/USER.md'), '\nNew decision.')
  const submit = (prompt: string) => rawHook('UserPromptSubmit', { prompt })
  expect(await submit('//shift-tasks extra')).toEqual({ continue: false, stopReason: 'Usage: //shift-tasks' })
  expect((await submit('/shift-tasks')).continue).toBe(false)
  const next = await hook('UserPromptSubmit', { prompt: 'Please explain //unshift.' })
  expect(next).toContain('decisions` changed outside')
  expect(next).not.toContain('No shifts in this project')
  expect(await submit('//shift_sizes/file')).toEqual({})
  expect(await submit('///shift')).toEqual({})
  expect(await submit('$shift:tasks extra')).toEqual({ continue: false, stopReason: 'Usage: $shift:tasks' })
})

test('unshift accepts both command forms and ignores similar prompts', async () => {
  const { root, hook, rawHook } = await fixture()
  await hook('SessionStart')
  const submit = (prompt: string) => rawHook('UserPromptSubmit', { prompt })
  for (const prompt of [
    '$shift:sizes',
    '//shift_sizes',
    '/shift_sizes',
    '$sizes',
    '$other:sizes',
    '$shift:sizes/file',
    'Explain $shift:shift',
  ])
    expect(await submit(prompt)).toEqual({})
  expect((await submit('$shift:unshift Review my work.')).hookSpecificOutput.additionalContext).toContain('No shifts in this project')
  expect((await submit('//unshift Review my work.')).hookSpecificOutput.additionalContext).toContain('No shifts in this project')
  await writeFile(join(root, '.shift/settings.toml'), 'enabled = false\n')
  expect(await submit('//shift')).toEqual({ continue: false, stopReason: 'Shift is disabled in this project.' })
})

test('installed hooks report a new folder and separate document and always changes once', async () => {
  const { root, doc, hook } = await fixture()
  const initial = await hook('SessionStart')
  expect(initial).toContain('Unrelated decision marker')
  expect(initial).toContain('no such folder')
  await mkdir(join(root, 'later'))
  expect(await hook('UserPromptSubmit')).toContain('no documents')
  expect(await hook('UserPromptSubmit')).toBe('')
  await hook('PreToolUse')
  await appendFile(doc, '\nNew paragraph.\n')
  await appendFile(join(root, 'details.txt'), ' Own update.')
  expect(await hook('PostToolUse')).toContain('details.txt` changed')
  expect(await hook('UserPromptSubmit')).toContain('Setup (changed)')
  expect(await hook('UserPromptSubmit')).toBe('')
  await appendFile(join(root, 'details.txt'), ' External update.')
  expect(await hook('PreToolUse')).toContain('details.txt')
  expect(await hook('PostToolUse')).toBe('')
})

test('installed hooks send targeted changes and actionable diagnostics once', async () => {
  const { root, doc, hook } = await fixture()
  await hook('SessionStart')
  await hook('PreToolUse')
  await appendFile(doc, '\n## Verify\nSee [missing](gone.md).\n')
  await writeFile(
    join(root, '.shift/USER.md'),
    '- Unrelated decision marker.\n  Permanent\n- A decision made during the tool.\n  Permanent\n',
  )
  expect(await hook('PostToolUse')).toContain('decisions` changed')
  const update = await hook('UserPromptSubmit')
  expect(update).toContain('Verify')
  expect(update).toContain('gone.md')
  expect(update).not.toContain('Unrelated decision marker')
  expect(await hook('UserPromptSubmit')).toBe('')
})

test('installed hooks report board updates and settings problems once', async () => {
  const { root, hook } = await fixture()
  await hook('SessionStart')
  await appendFile(join(root, '.shift/BOARD.md'), '\nAdditional information.\n')
  expect(await hook('UserPromptSubmit')).toContain('board')
  expect(await hook('UserPromptSubmit')).toBe('')
  await appendFile(join(root, '.shift/settings.toml'), '\nunknown_key = true\n')
  expect((await hook('UserPromptSubmit')).match(/unknown key/g)).toHaveLength(1)
  expect(await hook('UserPromptSubmit')).toBe('')
})

test('resume restores a missing delivery and history replaced while detached', async () => {
  const { transcript, hook } = await fixture()
  const resume = () => hook('SessionStart', { source: 'resume' })
  const marker = 'Unrelated decision marker'
  const first = await hook('SessionStart', { source: 'startup' })
  expect(first).toContain(marker)
  expect(await resume()).toContain(marker)
  const persist = (row: unknown) => appendFile(transcript, `${JSON.stringify(row)}\n`)
  await persist({ type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ text: first }] } })
  expect(await resume()).toBe('')
  await persist({ type: 'compacted', payload: { replacement_history: [] } })
  expect(await resume()).toContain(marker)
  expect(await hook('SessionStart', { source: 'clear' })).toContain(marker)
  expect(await hook('SessionStart', { source: 'resume', session_id: 'new-thread' })).toContain(marker)
})

test('resume retries only the latest knowledge instructions until they reach surviving history', async () => {
  const { root, transcript, hook } = await fixture()
  const settings = join(root, '.shift/settings.toml')
  const original = await readFile(settings, 'utf8')
  await writeFile(settings, `knowledge = "project"\n${original}`)
  await writeFile(join(root, '.shift/workspace-id'), '3ae6434e-2939-48f5-bc7d-f64660177371')
  const resume = () => hook('SessionStart', { source: 'resume' })
  const persist = (text: string) =>
    appendFile(
      transcript,
      `${JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ text }] } })}\n`,
    )
  const initial = await hook('SessionStart', { source: 'startup' })
  expect(initial).toContain('Knowledge placement: project.')
  await persist(initial)
  await writeFile(settings, original)
  expect(await resume()).toContain('Knowledge placement: local.')
  const retry = await resume()
  expect(retry).toContain('Knowledge placement: local.')
  expect(retry).not.toContain('Unrelated decision marker')
  expect(retry.split('## Working with Shift')).toHaveLength(2)
  expect(retry).not.toContain('<shift-record')
  await persist(retry)
  expect(await resume()).toBe('')
  const rows = archive.query<{ id: string }[]>(root, { action: 'context-list' })
  expect(rows).toHaveLength(2)
  expect(archive.query(root, { action: 'context-read', id: rows[0]?.id })).toMatchObject({
    doctrine: expect.stringContaining('Knowledge placement: local.'),
    files: null,
  })
  await writeFile(settings, `knowledge = "project"\n${original}`)
  const back = await resume()
  expect(back).toContain('Knowledge placement: project.')
  await persist(back)
  expect(await resume()).toBe('')
})

test('a parked letter without a local handover samples counts on delivery and retry', async () => {
  const { root, hook } = await fixture()
  const about = '---\nafter: wait\nresult: shifted\n---'
  const id = archive.query<string>(root, { action: 'begin', key: 'scope', about, files: { 'letter.md': LETTER, 'board.md': BOARD } })
  archive.query(root, { action: 'finish', id, session: 'scope', about, wait: true, state: 'complete', limit: 10 })
  expect(await hook('SessionStart')).toContain('Hold 0')
  execFileSync('bun', [join(archive.plugin, 'workspace/cli.mjs'), 'case', 'create', 'Private', '--status', 'Hold'], { cwd: root })
  for (const turn_id of ['first', 'retry']) {
    const received = await hook('UserPromptSubmit', { prompt: 'Go', turn_id })
    expect(received).toContain(LETTER.trim())
    expect(received.match(/Cases · To Do 0 · Hold 1 · In Progress 0/g)).toHaveLength(1)
  }
})

test('an unrecorded letter survives resume and a display command; its recorded retry is acknowledged once', async () => {
  const { root, home, transcript, hook, rawHook } = await fixture()
  const id = archive.seed(root, LETTER, BOARD)
  await hook('SessionStart')
  const hash = createHash('sha256').update('scope').digest('hex')
  prepareHandover(join(home, 'plugins/data/shift-sessions', `session-${hash}.json`), root, id, 0)
  await appendFile(transcript, `${JSON.stringify({ type: 'compacted' })}\n`)
  await hook('SessionStart', { source: 'resume' })
  execFileSync('bun', [join(archive.plugin, 'workspace/cli.mjs'), 'case', 'create', 'Hidden title', '--status', 'Hold'], { cwd: root })
  const first = await hook('UserPromptSubmit', { prompt: 'First turn', turn_id: 'first' })
  expect(first).toContain('Cases · To Do 0 · Hold 1 · In Progress 0 | Idea groups 0')
  expect(first).not.toContain('Hidden title')
  expect(first).toContain(LETTER.trim())
  // The host never persisted this first hook result.
  await hook('SessionStart', { source: 'resume' })
  expect((await rawHook('UserPromptSubmit', { prompt: '$shift:tasks' })).continue).toBe(false)
  const retried = await hook('UserPromptSubmit', { prompt: 'After restart', turn_id: 'second' })
  expect(retried).toContain(LETTER.trim())
  await appendFile(
    transcript,
    `${JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ text: retried }] } })}\n`,
  )
  await hook('SessionStart', { source: 'resume' })
  expect(await hook('UserPromptSubmit', { prompt: 'Next turn', turn_id: 'third' })).not.toContain(LETTER.trim())
})

test('an obsolete handover receipt cannot block later prompts or open its former folder', async () => {
  const { root, home, hook, rawHook } = await fixture()
  await hook('SessionStart')
  const dir = join(root, '.shift/shifts/20260101-000000')
  const letter = join(dir, 'letter.md')
  await mkdir(dir, { recursive: true })
  await writeFile(letter, 'Obsolete private letter.')
  const hash = createHash('sha256').update('scope').digest('hex')
  const db = new Database(join(home, 'plugins/data/shift-sessions', `session-${hash}.json.sqlite`))
  try {
    db.exec('CREATE TABLE IF NOT EXISTS handover (root TEXT PRIMARY KEY, dir TEXT NOT NULL, offset INTEGER, phase TEXT NOT NULL)')
    db.query("INSERT OR REPLACE INTO handover VALUES (?, ?, 0, 'ready')").run(root, dir)
  } finally {
    db.close()
  }
  // Directory atime also changes when an unrelated process walks the temporary tree.
  const log = join(home, 'reads.json')
  for (const prompt of ['First prompt.', 'Second prompt.']) {
    expect(await rawHook('UserPromptSubmit', { prompt }, join(import.meta.dirname, 'observe-reads.mjs'))).toEqual({})
    const reads = JSON.parse(await readFile(log, 'utf8'))
    await unlink(log)
    expect(reads).toContain(join(root, '.shift'))
    expect(reads).toContain(join(root, '.shift/settings.toml'))
    expect(reads).not.toContain(dir)
    expect(reads).not.toContain(letter)
  }
})

test('parallel installed hooks claim a threshold once', async () => {
  const { transcript, hook } = await fixture()
  async function usage(tokens: number) {
    const info = { model_context_window: 258400, last_token_usage: { total_tokens: tokens } }
    await appendFile(transcript, `${JSON.stringify({ payload: { type: 'token_count', info } })}\n`)
  }
  await usage(60000)
  await hook('SessionStart')
  await usage(205632)
  const outputs = await Promise.all(Array.from({ length: 12 }, () => hook('PostToolUse')))
  expect(outputs.filter(t => t.includes('Shift hint:'))).toHaveLength(1)
})

test('a resumed profile migrates the last reading without replaying a claimed reminder', async () => {
  const { hook, root, home, transcript } = await fixture()
  const dir = join(home, 'plugins/data/shift-sessions')
  await mkdir(dir, { recursive: true })
  const binding = join(dir, `session-${createHash('sha256').update('scope').digest('hex')}.json`)
  const record = (tokens: number) =>
    `${JSON.stringify({ payload: { type: 'token_count', info: { model_context_window: 258400, last_token_usage: { total_tokens: tokens } } } })}\n`
  const first = record(60000) + record(184800)
  await writeFile(transcript, first)
  await writeFile(binding, JSON.stringify({ root, hash: 'legacy' }))
  await writeFile(
    `${binding}.usage`,
    JSON.stringify({
      gauge: { base: 60000, hinted: 184800, growth: {}, whole: false, unassisted: false },
      reading: { tokens: 184800, window: 258400 },
      offset: Buffer.byteLength(first),
    }),
  )
  expect(await hook('SessionStart', { source: 'resume' })).not.toContain('Shift hint:')
  await appendFile(transcript, record(210000))
  expect(await hook('PostToolUse')).toBe('')
  expect(await hook('SessionStart', { source: 'compact' })).toContain('Unrelated decision marker')
  await appendFile(transcript, record(50000) + record(205632))
  expect(await hook('PostToolUse')).toContain('Shift hint:')
  expect(await hook('PostToolUse')).toBe('')
})

test('steering while a tool writes leaves its records and unfinished links for that tool', async () => {
  const { hook, doc, root } = await fixture()
  const turn = { turn_id: 'first' }
  await hook('SessionStart')
  await hook('UserPromptSubmit', turn)
  await hook('PreToolUse', turn)
  await appendFile(join(root, '.shift/BOARD.md'), '\nA valid edit.\n')
  await appendFile(doc, '\nSee [related](related.md).\n')
  expect(await hook('UserPromptSubmit', turn)).toBe('')
  await writeFile(join(root, 'docs/related.md'), '---\ndescription: Related material\n---\n# Related\n')
  expect(await hook('PostToolUse', turn)).toContain('board` changed — Current focus')
  const settled = await hook('UserPromptSubmit', { turn_id: 'next' })
  expect(settled).toContain('docs/related.md` (new)')
  expect(settled).not.toContain('that is not there')
  expect(settled).not.toContain('outside your tools')
})

async function recordPatch(transcript: string, path: string, unified_diff: string) {
  await appendFile(
    transcript,
    `${JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        thread_id: 'scope',
        item: {
          type: 'FileChange',
          status: 'completed',
          changes: { [path]: { type: 'update', unified_diff } },
        },
      },
    })}\n`,
  )
}

test('a completed nested patch is recognized while another edit in the same interval is reported', async () => {
  const { root, transcript, hook } = await fixture()
  await hook('SessionStart')
  const path = join(root, '.shift/USER.md')
  await writeFile(path, 'Changed by nested patch.\n')
  await recordPatch(transcript, path, '@@ -1 +1 @@\n-Unrelated decision marker.\n\\ No newline at end of file\n+Changed by nested patch.\n')
  await appendFile(join(root, '.shift/BOARD.md'), '\nExternal decision.\n')
  const note = await hook('PreToolUse')
  expect(note).toContain('board` changed outside')
  expect(note).not.toContain('decisions` changed outside')
  await hook('PostToolUse')
  await appendFile(path, 'External update.\n')
  expect(await hook('UserPromptSubmit')).toContain('decisions` changed outside')
  const guide = { tool_name: 'mcp__shift__shift_guide' }
  await hook('PreToolUse', guide)
  await appendFile(path, 'Another external update.\n')
  expect(await hook('PostToolUse', guide)).toContain('decisions` changed outside')
  expect(await hook('UserPromptSubmit')).toBe('')
})

test('a completed patch cannot claim another writer’s change elsewhere in the same file', async () => {
  const { root, transcript, hook } = await fixture()
  const path = join(root, '.shift/USER.md')
  await writeFile(path, 'Original decision.\nAnother decision.\n')
  await hook('SessionStart')
  await hook('PreToolUse')
  await writeFile(path, 'Patched decision.\nExternal decision.\n')
  await recordPatch(transcript, path, '@@ -1 +1 @@\n-Original decision.\n+Patched decision.\n')
  expect(await hook('PostToolUse')).toContain('decisions` changed outside')
  expect(await hook('UserPromptSubmit')).toBe('')
})

test('edits in a separate task tracker do not add shift context', async () => {
  const { root, hook } = await fixture()
  await hook('SessionStart')
  const path = join(root, '.shift/tasks/example/notes')
  await mkdir(path, { recursive: true })
  await writeFile(join(path, 'old.md'), 'External task data')
  expect(await hook('PreToolUse')).toBe('')
  expect(await hook('PostToolUse')).toBe('')
  expect(await hook('UserPromptSubmit')).toBe('')
})

test('a live map change reports only affected fields, and compact restores a complete current map', async () => {
  const { root, doc, hook } = await fixture()
  const original = '---\ndescription: Procedures\n---\n# Work\n\n## Untouched\n\n## Build\nOld body.\n\n## Remove\n'
  await writeFile(doc, original)
  await hook('SessionStart')
  const updated = original.replace('Old body.', 'Revised body.').replace('## Remove', '## Install')
  await writeFile(doc, updated)
  const extra = join(root, 'docs/more.md')
  await writeFile(extra, '---\ndescription: Reference material\n---\n# More\n\n## Check\n')
  const live = await hook('PreToolUse')
  for (const part of ['Build (changed)', 'Remove (deleted)', 'Install (new)', 'docs/more.md` (new)']) expect(live).toContain(part)
  for (const part of ['Untouched', 'Procedures', 'Reference material', '  - Check', 'Revised body.', 'Unrelated decision marker'])
    expect(live).not.toContain(part)
  await hook('PostToolUse')
  expect(await hook('UserPromptSubmit')).not.toContain('Build (changed)')
  expect(await hook('UserPromptSubmit')).toBe('')
  await unlink(extra)
  await writeFile(doc, updated.replace('Procedures', 'Build manual').replace('Revised body.', '> [!IMPORTANT]\n> Use the lockfile.'))
  const fields = await hook('UserPromptSubmit')
  for (const part of ['description (changed)', 'Build (changed)', 'docs/more.md` (deleted)']) expect(fields).toContain(part)
  for (const part of ['Untouched', 'Reference material', 'Build manual', 'Use the lockfile.', 'Install (new)'])
    expect(fields).not.toContain(part)
  expect(await hook('UserPromptSubmit')).toBe('')
  const complete = await hook('SessionStart', { source: 'compact' })
  expect(complete.split('  - Untouched\n  - Build\n  - Install')).toHaveLength(2)
  expect(complete).toContain('Unrelated decision marker')
  expect(complete).not.toContain('(changed)')
  expect(await hook('UserPromptSubmit')).toBe('')
})

test('only a matching file receipt suppresses a map delta across tool hooks', async () => {
  const { doc, transcript, hook } = await fixture()
  await appendFile(doc, 'Initial.\n\n## Second\nOriginal second.\n')
  await hook('SessionStart')
  await hook('PreToolUse')
  const before = await readFile(doc, 'utf8')
  await writeFile(doc, before.replace('Initial.', 'Mine.'))
  await recordPatch(transcript, doc, '@@ -1 +1 @@\n-Initial.\n+Mine.\n')
  await hook('PostToolUse')
  expect(await hook('PreToolUse')).toBe('')
  await hook('PostToolUse')
  expect(await hook('UserPromptSubmit')).toBe('')
  await writeFile(doc, before.replace('Initial.', 'Mixed.').replace('Original second.', 'Someone else.'))
  await recordPatch(transcript, doc, '@@ -1 +1 @@\n-Mine.\n+Mixed.\n')
  expect(await hook('UserPromptSubmit')).toContain('Second (changed)')
  expect(await hook('UserPromptSubmit')).toBe('')
})

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'a compacted session retries a failed upgrade receipt without asking for another shift',
  async () => {
    const { root, hook } = await fixture()
    await hook('SessionStart')
    const dir = join(root, '.shift')
    const mark = join(dir, 'history.db.upgrade')
    await writeFile(mark, 'review-v1\n')
    const note = 'one-time project upgrade'
    await chmod(dir, 0o500)
    try {
      expect(await hook('SessionStart')).toContain(note)
      expect(await readFile(mark, 'utf8')).toBe('review-v1\n')
      expect(await hook('SessionStart', { source: 'compact' })).not.toContain(note)
    } finally {
      await chmod(dir, 0o700)
    }
    expect(await hook('UserPromptSubmit')).not.toContain(note)
    expect(await readFile(mark, 'utf8')).toBe('offered-v1\n')
    expect(await hook('SessionStart', { source: 'compact' })).not.toContain(note)
  },
)

test('tool activity writes only progress until the map changes and drops old observations on rebind', async () => {
  const { home, root, doc, rawHook, hook } = await fixture()
  const { dir, file } = stateFile('scope', join(home, 'plugins/data/shift-sessions'))
  await appendFile(doc, Array.from({ length: 200 }, (_, i) => `\n## Section ${i}\nBody\n`).join(''))
  await hook('SessionStart')
  await hook('UserPromptSubmit')
  const db = new Database(`${file}.sqlite`)
  try {
    const size = db.query<{ bytes: number }, []>('SELECT length(state) AS bytes FROM checkpoint WHERE id = 1').get()
    expect(size!.bytes).toBeLessThan(4096)
    expect(JSON.stringify((await sessionState(file))?.map).length).toBeGreaterThan(16000)
    db.exec(`CREATE TABLE writes (id INTEGER);
      CREATE TRIGGER changed AFTER UPDATE ON checkpoint BEGIN INSERT INTO writes VALUES (new.id); END;
      CREATE TRIGGER added AFTER INSERT ON checkpoint BEGIN INSERT INTO writes VALUES (new.id); END;
      CREATE TRIGGER removed AFTER DELETE ON checkpoint BEGIN INSERT INTO writes VALUES (old.id); END`)
    const shell = { tool_name: 'Bash' }
    expect(await rawHook('PreToolUse', shell)).toEqual({})
    expect(await sessionState(file)).toMatchObject({ shells: ['call'], looks: { running: 1 } })
    expect(await rawHook('PostToolUse', shell)).toEqual({})
    expect(await sessionState(file)).toMatchObject({ shells: [], looks: { running: 0 } })
    expect(await rawHook('PostToolUse', shell)).toEqual({})
    expect(db.query('SELECT id FROM writes').all()).toEqual([{ id: 1 }, { id: 1 }])
    await appendFile(doc, 'External change.\n')
    expect(await hook('PreToolUse', shell)).toContain('Section 199 (changed)')
    expect(await hook('PostToolUse', shell)).toBe('')
    await bindRole(dir, file, root, 'worker')
    expect((await sessionState(file))?.map).toBeUndefined()
    await hook('SessionStart')
    expect((await sessionState(file))?.watch?.root).toBe(root)
    await bindRole(dir, file, await scratch('replacement-root'), 'main')
    expect((await sessionState(file))?.watch).toBeUndefined()
    expect(db.query('SELECT id FROM checkpoint').all()).toEqual([{ id: 1 }])
  } finally {
    db.close()
  }
})

test('a legacy entry-only checkpoint upgrades without repeating the session map', async () => {
  const { doc, home, hook } = await fixture()
  await hook('SessionStart')
  const { file } = stateFile('scope', join(home, 'plugins/data/shift-sessions'))
  const state = await sessionState(file)
  if (!state?.map) throw new Error('Missing checkpoint')
  delete state.map.documents
  delete state.mapOffset
  const db = new Database(`${file}.sqlite`)
  try {
    db.exec('DELETE FROM checkpoint')
    db.query('INSERT INTO checkpoint VALUES (1, ?)').run(JSON.stringify(state))
  } finally {
    db.close()
  }
  await appendFile(doc, '\nDetached edit.\n')
  const migrated = await hook('UserPromptSubmit')
  expect(migrated).toContain('docs/example.md` (changed)')
  expect(migrated).not.toContain('sections:')
  expect(migrated).not.toContain('Unrelated decision marker')
  await appendFile(doc, '\nSecond edit.\n')
  expect(await hook('UserPromptSubmit')).toContain('Setup (changed)')
  expect(await hook('UserPromptSubmit')).toBe('')
})

test('archived body changes stay compact and removing a pin leaves its sibling out', async () => {
  const { doc, hook } = await fixture()
  const header = '---\ndescription: Old design\narchived: true\n---\n# Design\n\n## Original proposal\n'
  const first = '\n> [!IMPORTANT]\n> First caveat.\n'
  const second = '\n> [!IMPORTANT]\n> Second caveat.\n'
  await writeFile(doc, header + first + second)
  await hook('SessionStart')
  await writeFile(doc, header + second)
  const change = await hook('PreToolUse')
  expect(change).toContain('Text (changed)')
  expect(change).not.toContain('Second caveat.')
  expect(change).not.toContain('sections:')
  await hook('PostToolUse')
  await appendFile(doc, '\nExtra detail.\n')
  const body = await hook('UserPromptSubmit')
  expect(body).toContain('Text (changed)')
  expect(body).not.toContain('Original proposal')
  expect(await hook('UserPromptSubmit')).toBe('')
})

test('a shell write reports the affected section and later external edits in that file survive resume', async () => {
  const { doc, hook, transcript } = await fixture()
  const shell = { tool_name: 'Bash', tool_use_id: 'shell-1', turn_id: 't' }
  const initial = await hook('SessionStart')
  await appendFile(
    transcript,
    `${JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ text: initial }] } })}\n`,
  )
  await appendFile(doc, 'Edited before the command.\n')
  expect(await hook('PreToolUse', shell)).toContain('Setup (changed)')
  await appendFile(doc, '\n## From script\nOwn text.\n')
  expect(await hook('PostToolUse', shell)).toContain('From script (new)')
  const prompt = await hook('UserPromptSubmit')
  expect(prompt).not.toContain('From script')
  expect(await hook('SessionStart', { source: 'resume' })).toBe('')
  await appendFile(doc, '\nExternal text.\n')
  const resumed = await hook('SessionStart', { source: 'resume' })
  expect(resumed).toContain('From script (changed)')
  expect(resumed).not.toContain('Setup')
  expect(await hook('UserPromptSubmit')).toBe('')
})

test('edits during a read-only command or a completion without a matching start stay visible', async () => {
  const { hook, doc, transcript } = await fixture()
  const shell = { tool_name: 'Bash', tool_use_id: 'read' }
  await hook('SessionStart')
  await hook('PreToolUse', shell)
  await appendFile(doc, 'External text.\n')
  const item = { type: 'CommandExecution', id: 'read', parsed_cmd: [{ type: 'read' }] }
  await appendFile(transcript, `${JSON.stringify({ type: 'event_msg', payload: { thread_id: 'scope', type: 'item_completed', item } })}\n`)
  expect(await hook('PostToolUse', shell)).toContain('Setup (changed)')
  expect(await hook('UserPromptSubmit')).toBe('')
  await appendFile(doc, 'More external text.\n')
  await hook('PostToolUse', shell)
  expect(await hook('UserPromptSubmit')).toContain('Setup (changed)')
})

test('two threads sharing a document each observe changes during shell commands', async () => {
  const { doc, hook } = await fixture()
  const first = (event: string, extra = {}) => hook(event, { session_id: 'editor-a', ...extra })
  const other = (event: string, extra = {}) => hook(event, { session_id: 'editor-b', ...extra })
  const shell = { tool_name: 'Bash', tool_use_id: 'edit' }
  expect(await first('SessionStart')).toContain('  - Setup')
  expect(await other('SessionStart')).toContain('  - Setup')
  await first('PreToolUse', shell)
  await appendFile(doc, 'Added by the first thread.\n')
  expect(await first('PostToolUse', shell)).toContain('Setup (changed)')
  expect(await first('UserPromptSubmit')).toBe('')
  expect(await other('PreToolUse', shell)).toContain('Setup (changed)')
  await appendFile(doc, 'Added by the other thread.\n')
  expect(await other('PostToolUse', shell)).toContain('Setup (changed)')
  expect(await other('UserPromptSubmit')).toBe('')
  expect(await first('UserPromptSubmit')).toContain('Setup (changed)')
  expect(await first('UserPromptSubmit')).toBe('')
  expect(await other('SessionStart', { source: 'compact' })).toContain('  - Setup')
  expect(await first('UserPromptSubmit')).toBe('')
})

for (const prompt of ['Continue working', '$shift:unshift', '$shift:shift', '$shift:tasks']) {
  test(`archive-only wait survives a lost hook result and another chat's rotation: ${prompt}`, async () => {
    const { root, hook, rawHook, transcript } = await fixture(true)
    await writeFile(join(root, '.shift/settings.toml'), 'history_limit = 1\n')
    const save = (session: string) => {
      const about = '---\ndescription: Saved fixture\nresult: shifted\nafter: wait\n---'
      const id = archive.query<string>(root, {
        action: 'begin',
        key: session,
        about,
        files: { 'board.md': BOARD, 'letter.md': LETTER + session },
      })
      archive.query(root, { action: 'finish', session, id, about, state: 'complete', wait: session === 'scope', limit: 1 })
      return id
    }
    const id = save('scope')
    const waiting = () => archive.query(root, { action: 'waiting', session: 'scope' })
    expect(await hook('SessionStart', { source: 'resume' })).not.toContain(LETTER.trim())
    const first = await rawHook('UserPromptSubmit', { prompt, turn_id: 'one' })
    if (prompt === '$shift:tasks' || prompt === '$shift:shift')
      expect(first).toMatchObject({ continue: false, stopReason: expect.any(String) })
    else expect(first.hookSpecificOutput.additionalContext).toContain(LETTER.trim())
    expect(waiting()).toBe(id)
    save('other')
    const retried = await hook('UserPromptSubmit', { prompt: 'Retry', turn_id: 'two' })
    expect(retried).toContain(LETTER.trim())
    await appendFile(
      transcript,
      `${JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ text: retried }] } })}\n`,
    )
    expect(await hook('UserPromptSubmit', { prompt: 'Again', turn_id: 'three' })).not.toContain(LETTER.trim())
    expect(waiting()).toBe('')
  })
}

test('one MCP connection follows the hook project for import, edit and knowledge repair', async () => {
  const { root, home, hook } = await fixture()
  const other = await scratch('rebound-project')
  const name = 'knowledge/glossary.md'
  const loose = join(other, '.shift', name)
  await mkdir(join(other, '.shift/knowledge'), { recursive: true })
  await writeFile(join(other, '.shift/BOARD.md'), BOARD)
  await writeFile(join(other, '.shift/USER.md'), '- Existing owner rule.')
  await writeFile(loose, '---\nkind: glossary\n---')
  await hook('SessionStart')
  const child = spawn('bun', [join(archive.plugin, 'runtime.js'), 'mcp'], {
    env: { ...outsideTerminalEnv(), CODEX_HOME: home },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let id = 0
  const call = async (args: Record<string, string>, tool = 'shift_record') => {
    const params = { name: tool, arguments: args, _meta: { threadId: 'scope' } }
    child.stdin.write(`${JSON.stringify({ id: ++id, method: 'tools/call', params })}\n`)
    const line = await replies.next()
    if (line.done) throw new Error('MCP closed before replying')
    const reply = JSON.parse(line.value)
    return String(reply.result.content[0].text)
  }
  try {
    const records = await readFile(new URL('../../../docs/records.md', import.meta.url), 'utf8')
    const migration = sectionRange(records, 'Upgrading an existing project')
    const chapter = records.split('\n').slice(migration.first, migration.after).join('\n').trimEnd()
    expect(await call({ section: 'migration' }, 'shift_guide')).toBe(chapter)
    const owner = await call({ section: 'owner' }, 'shift_guide')
    expect(owner).toContain('Permanent worker')
    expect(owner).not.toContain('## What goes where')
    expect(await call({ action: 'import' })).toContain('Imported')
    await hook('SessionStart', { cwd: other })
    expect(await call({ action: 'import' })).toContain('is a glossary')
    const list = () => archive.query<Record<string, { revision: string; text: string }>>(other, { action: 'working-list' })
    expect(list()['board.md']).toBeUndefined()
    archive.query(other, { action: 'working-write', changes: { [name]: { revision: '', text: 'obsolete' } } })
    const revision = list()[name]?.revision
    if (!revision) throw new Error('Missing imported revision')
    expect(await call({ action: 'delete', name: 'knowledge:glossary', revision })).toContain('loose source')
    await unlink(loose)
    expect(await call({ action: 'delete', name: 'knowledge:glossary', revision: 'outdated' })).toContain('changed')
    expect(await call({ action: 'delete', name: 'knowledge:glossary', revision })).toContain('Deleted')
    expect(await call({ action: 'import' })).toContain('Imported')
    expect(list()[name]).toBeUndefined()
    const board = list()['board.md']
    if (!board) throw new Error('Missing imported board')
    expect(
      await call({ action: 'replace', name: 'board', revision: board.revision, find: BOARD, replacement: `${BOARD}\nProject B focus.` }),
    ).toMatch(/^board r-[\da-f]+$/)
    expect(list()['board.md']?.text).toContain('Project B focus')
    const changed = list()['board.md']
    if (!changed) throw new Error('Missing edited board')
    expect(await call({ action: 'replace', name: 'board', revision: changed.revision, lines: '4-5', replacement: 'Final focus.' })).toMatch(
      /^board r-[\da-f]+$/,
    )
    expect(list()['board.md']?.text).toBe(BOARD.replace('none', 'Final focus.'))
    await hook('SessionStart', { cwd: root })
    expect(await call({ name: 'board' }, 'shift_read')).not.toContain('Final focus.')
  } finally {
    child.stdin.end()
    child.kill()
  }
})

function previousWake(id: string, root?: string) {
  const scope = root ? `\n${createHash('sha256').update(root).digest('hex')}` : ''
  return `<external_shift>\nThe shift is done and your letter is above. Continue from "Next".\n${id}${scope}\n</external_shift>`
}

test('a late wake keeps the accepted letter and flags edits to the working letter until delivery', async () => {
  const { root, home, hook, rawHook, transcript } = await fixture()
  const session = 'scope'
  const file = 'letter.md'
  const save = (text: string, revision = '') =>
    archive.query<Record<string, { revision: string }>>(root, {
      action: 'working-write',
      session,
      changes: { [file]: { text, revision } },
    })[file]!.revision
  const revision = save(LETTER)
  const about = '---\nafter: continue\nresult: shifted\n---'
  const id = archive.query<string>(root, {
    action: 'begin',
    key: 'late',
    session,
    file,
    about,
    files: { [file]: LETTER, 'board.md': BOARD },
    expected: { [file]: revision },
  })
  archive.query(root, { action: 'finish', id, session, about, wait: true, state: 'complete', limit: 10 })
  save('New private letter', revision)
  await hook('SessionStart')
  const hash = createHash('sha256').update(session).digest('hex')
  prepareHandover(join(home, 'plugins/data/shift-sessions', `session-${hash}.json`), root, id, 0)
  const prompt = wakeInput(id, root)
  expect(prompt).toContain('report the missing letter')
  expect(prompt).not.toContain('Continue from "Next"')
  expect((await rawHook('UserPromptSubmit', { prompt })).continue).toBe(false)
  await hook('SessionStart', { source: 'compact' })
  const received = await hook('UserPromptSubmit', { prompt, turn_id: 'first' })
  expect(received).toContain(LETTER.trim())
  expect(received).toContain('working letter changed after this snapshot')
  expect(received).toContain('shift_read(name="letter")')
  expect(received).not.toContain('New private letter')
  const saved = () => archive.query<{ receipt?: unknown; files: Record<string, string> }>(root, { action: 'read', id })
  expect(saved().files[file]).toBe(LETTER)
  expect(saved().receipt).toBeUndefined()
  await appendFile(
    transcript,
    `{"type":"response_item","payload":{"type":"message","role":"developer","content":[{"text":${JSON.stringify(received)}}]}}\n`,
  )
  for (const wake of [prompt, previousWake(id, root), previousWake(id), wakeInput(id)])
    expect((await rawHook('UserPromptSubmit', { prompt: wake })).continue).toBe(false)
  expect(saved().receipt).toMatchObject({ session })
  expect(await hook('UserPromptSubmit', { prompt: 'Next turn' })).not.toContain(LETTER.trim())
  const manual = await hook('UserPromptSubmit', { prompt: '/unshift' })
  expect(manual).toContain('working letter changed after this snapshot')
  expect(manual).toContain(LETTER.trim())
  expect(manual).not.toContain('New private letter')
}, 15000)

test('a queued transition belongs to its project across a root switch with matching archive IDs', async () => {
  const { root, home, hook, rawHook } = await fixture()
  const other = await fixture()
  const id = archive.seed(root, LETTER, BOARD)
  expect(archive.seed(other.root, `${LETTER}second project`, BOARD)).toBe(id)
  await hook('SessionStart')
  const file = join(home, 'plugins/data/shift-sessions', `session-${createHash('sha256').update('scope').digest('hex')}.json`)
  for (const cwd of [root, other.root]) {
    prepareHandover(file, cwd, id, 0)
    await hook('SessionStart', { cwd, source: 'compact' })
  }
  const prompt = wakeInput(id, root)
  const legacy = previousWake(id, root)
  for (const queued of [prompt, legacy])
    expect((await rawHook('UserPromptSubmit', { cwd: other.root, prompt: queued })).continue).toBe(false)
  expect(await hook('UserPromptSubmit', { cwd: root, prompt: legacy })).toContain(LETTER.trim())
  expect(await hook('UserPromptSubmit', { cwd: other.root, prompt: 'Resume here' })).toContain('second project')
})

test.each([
  [1, 9],
  [2, 18],
  [3, 0],
])(
  'restore %i full letters and %i descriptions after rotation',
  async (full, brief) => {
    const { root, hook } = await fixture()
    const window = full + brief
    await writeFile(join(root, '.shift/settings.toml'), `[history]\nfull = ${full}\nbrief = ${brief}\n`)
    const ids: string[] = []
    for (let i = 1; i <= window + 1; i++) {
      const about = `---\ndescription: Result ${i}.\nresult: shifted\nafter: wait\n---`
      const files = { 'board.md': BOARD, 'letter.md': `${LETTER}\nFull detail ${i}.` }
      const id = archive.query<string>(root, { action: 'begin', key: String(i), about, files })
      archive.query(root, {
        action: 'finish',
        session: 'scope',
        id,
        state: 'complete',
        wait: true,
        about,
        limit: window,
      })
      ids.push(id)
    }
    const restored = await hook('UserPromptSubmit', { prompt: '$shift:unshift' })
    const rows = [...(restored.match(/^- s-[a-f0-9]+ · .*$/gm) ?? [])]
    expect(rows).toEqual(ids.slice(1, brief + 1).map((id, i) => `- ${id} · Result ${i + 2}.`))
    expect([...(restored.match(/Full detail \d+\./g) ?? [])]).toEqual(
      Array.from({ length: full }, (_, i) => `Full detail ${brief + 2 + i}.`),
    )
    expect(archive.query<{ id: string }[]>(root, { action: 'list' }).map(e => e.id)).toEqual(ids.slice(1))
    for (const [i, id] of ids.slice(1).entries()) {
      expect(
        archive.query<{ files: Record<string, string> }>(root, { action: 'read', id, file: 'letter.md' }).files['letter.md'],
      ).toContain(`Full detail ${i + 2}.`)
    }
  },
  15_000,
)

test('subagent hooks cannot restore the main letter or initiate a shift', async () => {
  const { rawHook, root } = await fixture()
  archive.seed(root, LETTER, BOARD)
  expect(await rawHook('UserPromptSubmit', { agent_id: 'child', prompt: '$shift:unshift' })).toEqual({})
  for (const actor of [{}, { agent_id: 'child' }]) {
    for (const event of ['PreToolUse', 'PostToolUse']) {
      const output = await rawHook(event, { ...actor, tool_name: 'mcp__other__shift' })
      expect(output.continue).not.toBe(false)
      expect(output.hookSpecificOutput?.permissionDecision).toBeUndefined()
    }
  }
  expect((await rawHook('PreToolUse', { agent_id: 'child', tool_name: 'mcp__shift__shift' })).hookSpecificOutput.permissionDecision).toBe(
    'deny',
  )
})

async function workerFixture() {
  const { rawHook, home, root } = await fixture(true)
  await writeFile(join(root, '.shift/workspace-id'), '3ae6434e-2939-48f5-bc7d-f64660177371')
  await writeFile(
    join(root, '.shift/USER.md'),
    '- Unrelated decision\n  Permanent\n- Lead rule\n  Permanent main\n- Helper rule\n  Permanent worker',
  )
  const mainBlock = (await rawHook('SessionStart')).hookSpecificOutput?.additionalContext
  expect(mainBlock).toContain('Unrelated decision')
  expect(mainBlock).toContain('Lead rule')
  expect(mainBlock).not.toContain('Helper rule')
  const saved = join(home, 'plugins/data/shift-sessions', `session-${createHash('sha256').update('scope').digest('hex')}.json.sqlite`)
  const original = await readFile(saved)
  const dir = join(home, 'plugins/data/shift-sessions')
  const worker = join(dir, `session-${createHash('sha256').update('worker').digest('hex')}.json`)
  const writeMap = (text: string) => {
    const current = archive.query<Record<string, { revision: string }>>(root, { action: 'working-list' })
    archive.query(root, { action: 'working-write', changes: { 'SHIFT.md': { revision: current['SHIFT.md']?.revision ?? '', text } } })
  }
  await writeFile(join(root, '.shift/GLOSSARY.md'), 'Shared term.')
  await bindRole(dir, worker, root, 'worker')
  return { rawHook, home, root, saved, original, worker, writeMap }
}

test('a worker launch survives hook restart without changing the neighbouring main receipt', async () => {
  const { rawHook, root, saved, original, worker, writeMap } = await workerFixture()
  writeMap('# Map\n\n## Documents\nOriginal map.\n')
  const settings = await readFile(join(root, '.shift/settings.toml'))
  expect(await rawHook('SessionStart', { session_id: 'worker' })).toMatchObject({
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: expect.stringContaining('Original map.') },
  })
  expect(checkpointRole(await sessionState(worker))).toBe('worker')
  expect(await rawHook('PreToolUse', { session_id: 'worker', tool_name: 'mcp__shift__shift_start' })).toMatchObject({
    hookSpecificOutput: { permissionDecision: 'deny' },
  })
  expect(await rawHook('UserPromptSubmit', { session_id: 'worker', prompt: 'Read this.' })).toEqual({})
  const resume = await rawHook('SessionStart', { session_id: 'worker', source: 'resume' })
  expect(resume.hookSpecificOutput?.additionalContext).toContain('Unrelated decision')
  expect(resume.hookSpecificOutput?.additionalContext).toContain('Helper rule')
  expect(resume.hookSpecificOutput?.additionalContext).not.toContain('Lead rule')
  expect(resume.hookSpecificOutput?.additionalContext).toContain('Shared term.')
  expect(resume.hookSpecificOutput?.additionalContext).toContain('worker instructions')
  const beforeMap = (await sessionState(worker))?.watch?.cursor
  expect(beforeMap).toBeDefined()
  writeMap('# Map\n\n## Documents\nReplacement map.\n')
  expect((await rawHook('SessionStart', { session_id: 'worker', source: 'compact' })).hookSpecificOutput?.additionalContext).toContain(
    'Replacement map.',
  )
  expect((await sessionState(worker))?.watch?.cursor).not.toEqual(beforeMap)
  expect(await rawHook('SubagentStart', { agent_id: 'child' })).toMatchObject({
    hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: expect.stringContaining('Replacement map.') },
  })
  expect(await readFile(join(root, '.shift/settings.toml'))).toEqual(settings)
  expect(await rawHook('UserPromptSubmit', { session_id: 'worker', prompt: '$shift:tasks' })).toMatchObject({ continue: false })
  expect(await rawHook('PreToolUse', { session_id: 'worker', tool_name: 'mcp__other__tool' })).toEqual({})
  expect(await rawHook('PreToolUse', { agent_id: 'child', tool_name: 'mcp__shift__shift_record' })).toMatchObject({
    hookSpecificOutput: { permissionDecision: 'deny' },
  })
  await appendFile(join(root, 'docs/example.md'), '\n## Shared edit\nNo full body in notifications.\n')
  for (const actor of [{ agent_id: 'child' }, { session_id: 'worker' }]) {
    const observe = () => rawHook('PreToolUse', { ...actor, tool_name: 'mcp__other__tool' })
    const note = (await observe()).hookSpecificOutput?.additionalContext
    expect(note).toContain('~ docs/example.md — Shared edit')
    expect(note).not.toContain('No full body')
    expect(await observe()).toEqual({})
  }
  expect(await readFile(saved)).toEqual(original)
})

async function directWorkerCalls() {
  const { rawHook, home, root, saved, original, writeMap } = await workerFixture()
  writeMap('# Map\n\n## Documents\nReplacement map.\n')
  await rawHook('SessionStart', { session_id: 'worker' })
  await rawHook('SubagentStart', { agent_id: 'child' })
  const call = (name: string, args: object = {}, threadId = 'scope', sessionId?: string) => ({
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args, _meta: { threadId, sessionId } },
  })
  async function mcp(packet: object) {
    const child = Bun.spawn(['bun', join(archive.plugin, 'runtime.js'), 'mcp'], {
      env: { ...outsideTerminalEnv(), CODEX_HOME: home },
      stdin: new Blob([`${JSON.stringify(packet)}\n`]),
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [output, errors, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    if (code) throw new Error(errors)
    return JSON.parse(output).result
  }
  return { call, mcp, rawHook, home, root, saved, original }
}

test('direct worker calls leave the main receipt intact and count native status once', async () => {
  const { call, mcp, root, saved, original } = await directWorkerCalls()
  for (const after of ['wait', 'continue']) {
    const refused = await mcp(call('shift', { letter: 'letter', after, review: 'updated' }))
    expect(refused.isError).toBe(true)
    expect(refused.content[0].text).toContain('level 1')
  }
  expect((await mcp(call('shift_status'))).content[0].text).toContain('App Server')
  const counts = execFileSync('bun', [join(archive.plugin, 'workspace/cli.mjs'), 'usage', '--project', '.', '--json'], {
    cwd: root,
    encoding: 'utf8',
  })
  expect(JSON.parse(counts)).toContainEqual({ name: 'shift_status', calls: 1, items: 1 })
  const listing = await mcp({ id: 1, method: 'tools/list' })
  expect(listing.tools.map((tool: { name: string }) => tool.name)).toContain('shift_start')
  expect(await mcp(call('shift_setup', { section: 'tasks' }, 'worker'))).toMatchObject({ isError: true })
  expect((await mcp(call('doc_outline', { path: 'docs/example.md' }, 'worker'))).content[0].text).toContain('A fixture')
  const reply = await mcp(call('shift_read', { name: 'map', section: 'Documents' }, 'child', 'scope'))
  expect(reply.content[0].text).toBe('## Documents\nReplacement map.\n')
  expect(await mcp(call('shift_read', { path: '.shift/USER.md' }, 'child', 'scope'))).toMatchObject({ isError: true })
  expect(await mcp(call('shift_read', { name: 'map' }, 'child', 'different-session'))).toMatchObject({ isError: true })
  expect(await mcp(call('shift_record', { action: 'import' }, 'child', 'scope'))).toMatchObject({ isError: true })
  const [snapshot] = archive.query<{ id: string }[]>(root, { action: 'context-list', kind: 'prepared', session: 'child' })
  expect(archive.query(root, { action: 'context-read', id: snapshot?.id })).toMatchObject({
    role: 'worker',
    doctrine: expect.stringContaining('worker instructions'),
    files: expect.stringContaining('Shared term.'),
  })
  const reads = archive.query<{ id: string }[]>(root, { action: 'context-list', kind: 'read' })
  expect(reads).toMatchObject([
    { kind: 'read', host: 'codex', role: 'worker', session: 'child', path: '.shift/SHIFT.md', heading: 'Documents' },
  ])
  expect(archive.query(root, { action: 'context-read', id: reads[0]?.id })).toEqual({
    ...reads[0],
    glossaryPath: '.shift/GLOSSARY.md',
    text: reply.content[0].text,
  })

  expect((await mcp(call('shift_read', { case: 'list' }, 'child', 'scope'))).content[0].text).toBe('[]')
  expect(await mcp(call('shift_read', { case: 'list' }, 'child', 'different-session'))).toMatchObject({ isError: true })
  expect(await mcp(call('shift_read', { case: 'list', name: 'letter' }, 'child', 'scope'))).toMatchObject({ isError: true })
  const [cards] = archive.query<{ id: string }[]>(root, { action: 'context-list', kind: 'read', session: 'child' })
  expect(cards).toMatchObject({ role: 'worker', path: 'case:list' })

  expect(await readFile(saved)).toEqual(original)
})

test('direct calls with a daemon preserve worker restrictions and independent notices', async () => {
  const { call, mcp, rawHook, home, root, saved, original } = await directWorkerCalls()
  await mkdir(join(home, 'app-server-control'))
  let daemonReply: 'absent' | 'unloaded' | 'denied' = 'absent'
  const server = Bun.serve({
    unix: join(home, 'app-server-control/app-server-control.sock'),
    fetch(request, server) {
      if (server.upgrade(request)) return
      return new Response(null, { status: 400 })
    },
    websocket: {
      message(ws, input) {
        const request = JSON.parse(String(input))
        if (request.id === undefined) return
        if (request.method !== 'thread/read') return void ws.send(JSON.stringify({ id: request.id, result: {} }))
        const threadId = request.params.threadId
        const identity = { id: threadId, sessionId: 'scope', cwd: root }
        const response =
          threadId === 'child'
            ? { result: { thread: { ...identity, parentThreadId: 'scope' } } }
            : daemonReply === 'unloaded'
              ? { result: { thread: { ...identity, status: { type: 'notLoaded' } } } }
              : { error: { code: -32600, message: daemonReply === 'denied' ? 'Access denied.' : `thread not loaded: ${threadId}` } }
        ws.send(JSON.stringify({ id: request.id, ...response }))
      },
    },
  })
  try {
    const shared = await mcp({ id: 1, method: 'tools/list' })
    const schema = (name: string) => shared.tools.find((tool: { name: string }) => tool.name === name).inputSchema.properties
    expect(schema('shift_read')).toHaveProperty('case')
    expect((await mcp(call('shift_read', { case: 'list' }, 'child', 'scope'))).content[0].text).toContain('[]')
    expect(schema('shift').action.enum).toEqual(['prepare'])
    expect(schema('shift').review.enum).toEqual(['updated', 'no_changes_needed'])
    expect(schema('shift')).not.toHaveProperty('letter')
    expect(schema('shift_setup').section.enum).toEqual(['backup', 'migration'])
    expect(schema('shift_guide').section.enum).toEqual(['docs', 'editing', 'flow', 'migration'])
    expect((await mcp(call('shift_status'))).isError).toBeUndefined()
    expect(await mcp(call('shift_record', { action: 'import' }, 'child', 'scope'))).toMatchObject({ isError: true })
    expect((await mcp(call('doc_outline', { path: 'docs/example.md' }, 'child', 'scope'))).content[0].text).toContain('A fixture')
    daemonReply = 'unloaded'
    expect((await mcp(call('shift_status'))).isError).toBeUndefined()
    const unbound = await mcp(call('shift_record', { action: 'import' }, 'unbound'))
    expect(unbound.isError).toBe(true)
    expect(unbound.content[0].text).toContain('Only the main')
    daemonReply = 'denied'
    const denied = await mcp(call('shift_record', { action: 'import' }))
    expect(denied.isError).toBe(true)
    expect(denied.content[0].text).toContain('Access denied')
  } finally {
    await server.stop(true)
  }
  await appendFile(join(root, 'docs/example.md'), '\n## Shared edit\nNo full body in notifications.\n')
  for (const actor of [{ agent_id: 'child' }, { session_id: 'worker' }]) {
    const observe = () => rawHook('PreToolUse', { ...actor, tool_name: 'mcp__other__tool' })
    const note = (await observe()).hookSpecificOutput?.additionalContext
    expect(note).toContain('~ docs/example.md — Shared edit')
    expect(note).not.toContain('No full body')
    expect(await observe()).toEqual({})
  }
  expect(await readFile(saved)).toEqual(original)
  expect((await readdir(join(root, '.shift'))).includes('bin')).toBe(false)
})

test('a former public map seeds internal rules once and receives no further writes', async () => {
  const { root, hook } = await fixture()
  const path = join(root, 'docs', 'old-map.md')
  const source = '# Rules\nKeep private knowledge local.\n'
  await writeFile(path, source)
  await writeFile(join(root, '.shift/settings.toml'), '[files]\nshift = "docs/old-map.md"\n[docs]\ndirs = ["docs"]\ntoc = true\n')
  const first = await hook('SessionStart')
  expect(first).toContain('<shift-record name="map">')
  const current = () => archive.query<Record<string, { text: string }>>(root, { action: 'working-list' })['SHIFT.md']?.text
  expect(current()).toContain('Keep private knowledge local.')
  expect(current()).toContain('A fixture')
  expect(await readFile(path, 'utf8')).toBe(source)
  await writeFile(path, 'Stale external rule.')
  await hook('SessionStart')
  expect(current()).toContain('Keep private knowledge local.')
  expect(await Bun.file(join(root, '.shift/SHIFT.md')).exists()).toBe(false)
})

test('disabled startup reports a failed migration and subsequent hooks keep the project off', async () => {
  const { root, rawHook } = await fixture()
  const settings = 'enabled = false\nretired = true\n[files]\nshift = "docs"'
  await writeFile(join(root, '.shift/settings.toml'), settings)
  const start = await rawHook('SessionStart')
  expect(start.systemMessage).toContain('Cannot read the former map')
  expect(start.hookSpecificOutput).toBeUndefined()
  expect(await rawHook('UserPromptSubmit', { prompt: '$shift:unshift' })).toEqual({
    continue: false,
    stopReason: 'Shift is disabled in this project.',
  })
  expect(await rawHook('PreToolUse', { tool_name: 'mcp__other__lookup' })).toEqual({})
})

test.each(['current', 'unversioned'])('private writes wait for a working Git exclusion with %s settings', async schema => {
  const { root, hook, rawHook } = await fixture()
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' })
  git('init', '-q', '--template=')
  git('config', 'core.excludesFile', join(root, '.git/empty-excludes'))
  const input = '[tasks]\nprepare = "on_start"\n[docs]\ndirs = ["docs", "later"]\n'
  const canonical = settingsDocument(input, true)
  if (typeof canonical === 'string') throw new Error(canonical)
  const source = schema === 'current' ? canonical.next : input
  const settings = join(root, '.shift/settings.toml')
  const db = join(root, '.shift/history.db')
  const launcher = join(root, '.shift/bin', process.platform === 'win32' ? 'shift-task.exe' : 'shift-task')
  await writeFile(settings, source)
  await writeFile(join(root, '.gitignore'), '!.shift/\n')
  expect(await hook('SessionStart')).toContain('overriding rules')
  expect(await Bun.file(db).exists()).toBe(false)
  expect(await Bun.file(launcher).exists()).toBe(false)
  await mkdir(join(root, 'later'))
  await hook('UserPromptSubmit', { prompt: 'Continue.' })
  expect((await rawHook('UserPromptSubmit', { prompt: '$shift:tasks' })).stopReason).toContain('sft case list')
  expect(await Bun.file(db).exists()).toBe(false)
  expect(await Bun.file(launcher).exists()).toBe(false)
  expect(await readFile(settings, 'utf8')).toBe(source)
  await unlink(join(root, '.gitignore'))
  expect(await hook('SessionStart')).toContain('docs/example.md')
  expect(await Bun.file(db).exists()).toBe(true)
  expect(await Bun.file(launcher).exists()).toBe(false)
  expect(git('check-ignore', '.shift/history.db').trim()).toBe('.shift/history.db')
})

test('an unreadable Git configuration defers private migration until Git can verify its exclusion', async () => {
  const { root, hook } = await fixture()
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' })
  git('init', '-q', '--template=')
  git('config', 'core.excludesFile', join(root, '.git/empty-excludes'))
  const config = join(root, '.git/config')
  const original = await readFile(config, 'utf8')
  const settings = join(root, '.shift/settings.toml')
  const source = '[files]\nshift = "docs/example.md"'
  await writeFile(settings, source)
  await writeFile(config, '[core\n')
  expect(await hook('SessionStart')).toContain('could not be excluded')
  expect(await readFile(settings, 'utf8')).toBe(source)
  expect(await Bun.file(join(root, '.shift/history.db')).exists()).toBe(false)
  await writeFile(config, original)
  expect(await hook('SessionStart')).toContain('A fixture')
  expect(await Bun.file(join(root, '.shift/history.db')).exists()).toBe(true)
  expect(git('check-ignore', '.shift/history.db').trim()).toBe('.shift/history.db')
})

test('a disabled private migration protects the database before writing and repairs an old missing exclusion', async () => {
  const { root, rawHook } = await fixture()
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' })
  git('init', '-q', '--template=')
  git('config', 'core.excludesFile', join(root, '.git/empty-excludes'))
  const settingsPath = join(root, '.shift/settings.toml')
  const source = 'enabled = false\n[files]\nshift = "docs/example.md"'
  await writeFile(settingsPath, source)
  const exclude = join(root, '.git/info/exclude')
  await mkdir(exclude, { recursive: true })
  expect((await rawHook('SessionStart')).systemMessage).toBeTruthy()
  expect(await readFile(settingsPath, 'utf8')).toBe(source)
  expect(await Bun.file(join(root, '.shift/history.db')).exists()).toBe(false)
  await rmdir(exclude)
  await writeFile(join(root, '.gitignore'), '!.shift/\n')
  for (let attempt = 0; attempt < 2; attempt++) {
    expect((await rawHook('SessionStart')).systemMessage).toContain('overriding rules')
    expect(await readFile(settingsPath, 'utf8')).toBe(source)
    expect(await Bun.file(join(root, '.shift/history.db')).exists()).toBe(false)
    expect(await readFile(exclude, 'utf8')).toBe('.shift/\n')
  }
  await unlink(join(root, '.gitignore'))
  expect(await rawHook('SessionStart')).toEqual({})
  expect(await Bun.file(join(root, '.shift/history.db')).exists()).toBe(true)
  expect(git('check-ignore', '.shift/history.db').trim()).toBe('.shift/history.db')
  await unlink(exclude)
  expect(await rawHook('SessionStart')).toEqual({})
  expect(git('check-ignore', '.shift/history.db').trim()).toBe('.shift/history.db')
})

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'startup retries an inaccessible map source after access returns',
  async () => {
    const { root, rawHook } = await fixture()
    const settings = join(root, '.shift/settings.toml')
    const source = 'enabled = false\n[files]\nshift = "docs/example.md"'
    await writeFile(settings, source)
    await chmod(join(root, 'docs'), 0)
    try {
      expect((await rawHook('SessionStart')).systemMessage).toContain('EACCES')
      expect(await readFile(settings, 'utf8')).toBe(source)
    } finally {
      await chmod(join(root, 'docs'), 0o700)
    }
    expect(await rawHook('SessionStart')).toEqual({})
    expect(await readFile(settings, 'utf8')).toContain('schema_version = 3')
    const records = archive.query<Record<string, { text: string }>>(root, { action: 'working-list', session: '' })
    expect(records['SHIFT.md']?.text).toBe(await readFile(join(root, 'docs/example.md'), 'utf8'))
  },
)

test('a broken Shift checkpoint leaves another plugin in control of its tool', async () => {
  const { home, rawHook } = await fixture(true)
  const dir = join(home, 'plugins/data/shift-sessions')
  const file = join(dir, `session-${createHash('sha256').update('scope').digest('hex')}.json.sqlite`)
  await mkdir(dir, { recursive: true })
  await writeFile(file, 'not a database')
  for (const event of ['PreToolUse', 'PostToolUse']) {
    const result = await rawHook(event, { tool_name: 'mcp__other__shift' })
    expect(result).toEqual({ systemMessage: expect.stringContaining('Shift could not check its records') })
  }
})

test('an unverified terminal never opens main and can recover at the next startup', async () => {
  const root = await scratch('unverified-terminal')
  const home = await scratch('unverified-profile')
  const dir = join(home, 'plugins/data/shift-sessions')
  const file = join(dir, 'unverified.json')
  const start = (reply: string) =>
    runHook({ cwd: root, session_id: 'scope', hook_event_name: 'SessionStart' }, dir, file, {
      env: name => (name === 'HC_TERMINAL_ID' ? 't3' : undefined),
      run: async () => reply,
    })
  expect(await start('{"address":"t3"}')).toEqual({})
  expect(checkpointRole(await sessionState(file))).toBe('unverified')
  expect(await start('{"address":"t3","parent":null}')).toEqual({})
  expect(checkpointRole(await sessionState(file))).toBe('main')
})

for (const rotate of [false, true]) {
  test(`an interrupted hint returns once before any model output (new transcript: ${rotate})`, async () => {
    const { root, transcript, hook } = await fixture()
    const event = (payload: unknown) => `${JSON.stringify({ type: 'event_msg', payload })}\n`
    const usage = (tokens: number) =>
      event({ type: 'token_count', info: { model_context_window: 258400, last_token_usage: { total_tokens: tokens } } })
    await writeFile(transcript, usage(60000))
    await hook('SessionStart')
    await appendFile(transcript, usage(206137) + event({ type: 'task_started', turn_id: 'a' }))
    expect(await hook('UserPromptSubmit', { turn_id: 'a', prompt: 'Work' })).toContain('History is nearly full')
    await appendFile(transcript, event({ type: 'turn_aborted', turn_id: 'a', reason: 'interrupted' }))
    const path = rotate ? join(root, 'resumed') : transcript
    await appendFile(path, event({ type: 'task_started', turn_id: 'b' }))
    const input = { transcript_path: path, turn_id: 'b' }
    const output = await hook(rotate ? 'SessionStart' : 'UserPromptSubmit', { ...input, source: 'resume' })
    expect(output).toContain('History is nearly full')
    expect(await hook('UserPromptSubmit', input)).not.toContain('History is nearly full')
    await appendFile(
      path,
      JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant' } }) +
        '\n' +
        event({ type: 'turn_aborted', turn_id: 'b' }) +
        usage(211530),
    )
    expect(await hook('UserPromptSubmit', { transcript_path: path, turn_id: 'c' })).not.toContain('History is nearly full')
  })
}

test('an unexpected compact points only the author to a private working letter without printing it', async () => {
  const { root, home, hook } = await fixture()
  await hook('SessionStart')
  const hash = createHash('sha256').update('scope').digest('hex')
  const file = join(home, 'plugins/data/shift-sessions', `session-${hash}.json`)
  prepareHandover(file, root, 's-0000000000000001', 0)
  withSessionDb(file, db => db.query("UPDATE handover SET phase = 'delivered' WHERE root = ?").run(root))
  archive.query(root, { action: 'working-write', session: 'scope', changes: { 'letter.md': { text: LETTER, revision: '' } } })
  const compact = { source: 'compact' }
  const message = await hook('SessionStart', compact)
  expect(message).toContain('working letter may be out of date')
  expect(message).not.toContain('HOLD-THIS')
  expect(await hook('SessionStart', compact)).not.toContain('working letter may be out of date')
  expect(await hook('SessionStart', { ...compact, session_id: 'other' })).not.toContain('working letter may be out of date')
  expect(await hook('SessionStart', { source: 'resume' })).not.toContain('working letter may be out of date')
})

test('context progress in installed hooks is off until the project enables it', async () => {
  const { root, transcript, hook } = await fixture()
  const report = async (total_tokens: number, prompt?: string) => {
    const info = { model_context_window: 258400, last_token_usage: { total_tokens } }
    await appendFile(transcript, `${JSON.stringify({ payload: { type: 'token_count', info } })}\n`)
    return prompt ? hook('UserPromptSubmit', { prompt }) : hook('PostToolUse')
  }
  await hook('SessionStart')
  await report(20_000)
  expect(await report(70_000)).not.toContain('Context estimate:')
  const file = join(root, '.shift/settings.toml')
  const defaults = await readFile(file, 'utf8')
  expect(defaults).toContain('progress = false')
  await writeFile(file, defaults.replace('progress = false', 'progress = true'))
  expect(await report(120_000)).toContain('~138K tokens left')
  expect(await report(120_000)).not.toContain('Context estimate:')
  expect(await report(170_000)).toContain('Context estimate:')
  expect(await report(170_000)).not.toContain('Context estimate:')
})

test('a new main gets one missed-letter hint, can take it once and leaves the original wait intact', async () => {
  const { root, home, hook } = await fixture()
  const about = '---\nafter: wait\nresult: shifted\n---'
  const id = archive.query<string>(root, {
    action: 'begin',
    key: 'other',
    about,
    files: { 'letter.md': 'LETTER FOR RECOVERY', 'board.md': 'stale board' },
  })
  archive.query(root, { action: 'finish', id, session: 'other', about, wait: true, state: 'complete', limit: 10 })
  expect(await hook('SessionStart')).not.toContain('LETTER FOR RECOVERY')
  const hint = await hook('UserPromptSubmit', { prompt: 'Resume' })
  expect(hint).toContain(`shift_history(action="take", id="${id}")`)
  expect(hint).not.toContain('LETTER FOR RECOVERY')
  await hook('SessionStart', { source: 'resume' })
  expect(await hook('UserPromptSubmit', { prompt: 'Continue' })).not.toContain('action="take"')
  const input = [1, 2]
    .map(n =>
      JSON.stringify({
        id: n,
        method: 'tools/call',
        params: { name: 'shift_history', arguments: { action: 'take', id }, _meta: { threadId: 'scope' } },
      }),
    )
    .join('\n')
  const child = Bun.spawn(['bun', join(archive.plugin, 'runtime.js'), 'mcp'], {
    env: { ...outsideTerminalEnv(), CODEX_HOME: home },
    stdin: new Blob([`${input}\n`]),
    stdout: 'pipe',
    stderr: 'inherit',
  })
  const responses = (await new Response(child.stdout).text())
    .trim()
    .split('\n')
    .map(line => JSON.parse(line).result.content[0].text)
  expect(await child.exited).toBe(0)
  expect(responses.filter(text => text.includes('LETTER FOR RECOVERY'))).toHaveLength(1)
  expect(responses.join('')).toContain(BOARD.trim())
  expect(responses.join('')).not.toContain('stale board')
  expect(responses.join('')).toContain('no longer available')
  expect(archive.query(root, { action: 'waiting', session: 'other' })).toBe(id)
}, 20000)

test('without a shared server, memory persists through compact with no shift instructions', async () => {
  const { rawHook, hook, root } = await fixture()
  const start = await rawHook('SessionStart')
  expect(start.systemMessage).toContain('codex app-server daemon start')
  expect(start.hookSpecificOutput.additionalContext).toContain('Shift level 1')
  expect(start.hookSpecificOutput.additionalContext).toContain('before the host replaces history')
  expect(start.hookSpecificOutput.additionalContext).not.toContain('final hint shift now')
  expect(await rawHook('UserPromptSubmit', { prompt: '$shift:shift' })).toMatchObject({
    continue: false,
    stopReason: expect.stringContaining('App Server'),
  })
  expect((await rawHook('UserPromptSubmit', { prompt: 'Read the board' })).systemMessage).toBeUndefined()
  expect(await hook('SessionStart', { source: 'compact' })).toContain('Unrelated decision marker')
  expect(await rawHook('PreToolUse', { tool_name: 'mcp__shift__shift', tool_input: { review: 'updated' } })).toMatchObject({
    hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: expect.stringContaining('level 1') },
  })
  expect(archive.latest(root)).toBeUndefined()
})

test('a cold start observes creations but not reads before the first session block', async () => {
  const { root, home, hook } = await fixture()
  await rm(join(root, '.shift'), { recursive: true })
  await hook('SessionStart')
  const { file } = stateFile('scope', join(home, 'plugins/data/shift-sessions'))
  const session = new Session(
    'scope',
    root,
    undefined,
    async () => {
      throw Error('No server')
    },
    () => {},
    file,
  )
  await session.tool('shift_start', { sources: ['docs'] }, '', 'main', 1)
  const read = () => session.tool('shift_read', { path: 'docs/example.md' }, '', 'main', 1)
  expect(await read()).not.toContain('No navigation hints:')
  expect(await hook('PreToolUse', { tool_name: 'Bash' })).not.toContain('docs/example.md')
  await writeFile(join(root, 'docs/new.md'), '# New')
  expect(await hook('PostToolUse', { tool_name: 'Bash' })).toContain('New: docs/new.md')
  const first = await hook('UserPromptSubmit', { prompt: 'Next' })
  expect(first).toContain('## Working with Shift')
  expect(first).not.toContain('New: docs/new.md')
  expect(await read()).not.toContain('No navigation hints:')
  expect(await hook('UserPromptSubmit', { prompt: 'Again' })).not.toContain('## Working with Shift')
})

test('a cold start retires cleared review receipts on replacement without another read', async () => {
  const { root, home, hook, doc } = await fixture()
  await rm(join(root, '.shift'), { recursive: true })
  await hook('SessionStart')
  const { file } = stateFile('scope', join(home, 'plugins/data/shift-sessions'))
  const session = new Session(
    'scope',
    root,
    undefined,
    async () => {
      throw Error('No server')
    },
    () => {},
    file,
  )
  const call = (name: string, args: Record<string, unknown>) => session.tool(name, args, '', 'main', 1)
  const path = 'docs/example.md'
  await writeFile(doc, '# Guide\n## Start\nOriginal')
  await call('shift_start', { sources: ['docs'] })
  const revision = JSON.parse(await call('shift_record', { action: 'prepare', path, full: true })).revision
  await call('shift_record', { action: 'annotate', path, section: 'Guide → Start', revision, replacement: 'Check the startup procedure.' })
  const compact = () => hook('SessionStart', { source: 'compact' })
  await hook('UserPromptSubmit', { prompt: 'Read the guide.' })
  for (const text of ['Changed', 'Changed again']) {
    await writeFile(doc, '# Guide\n## Start\n' + text)
    expect(await call('shift_read', { path })).not.toContain('Hints to review')
    const changed = await hook('UserPromptSubmit', { prompt: 'Check changes.' })
    expect(changed).toContain('Start — needs review')
    expect(changed).toContain('Compare the flagged hints')
    expect(await hook('UserPromptSubmit', { prompt: 'Again.' })).not.toContain('needs review')
    await writeFile(doc, '# Guide\n## Start\nOriginal')
    await compact()
  }
  await unlink(doc)
  expect(await hook('UserPromptSubmit', { prompt: 'Check deletion.' })).toContain('`docs/example.md` (deleted)')
  await writeFile(doc, '# Guide\n## Start\nOriginal')
  const restored = await call('shift_read', { name: 'map' })
  expect(restored).toContain('example.md')
  expect(restored).not.toContain('Check the startup procedure.')
}, 15000)

test('a project started mid-turn discovers memory-only support before the first usage sample', async () => {
  const { root, transcript, hook } = await fixture()
  await rm(join(root, '.shift'), { recursive: true })
  await hook('SessionStart')
  await hook('UserPromptSubmit', { prompt: 'Start' })
  await mkdir(join(root, '.shift'), { recursive: true })
  await writeFile(join(root, '.shift/BOARD.md'), BOARD)
  await writeFile(join(root, '.shift/USER.md'), 'none')
  for (const total_tokens of [60000, 206137]) {
    const info = { model_context_window: 258400, last_token_usage: { total_tokens } }
    await appendFile(transcript, JSON.stringify({ payload: { type: 'token_count', info } }) + '\n')
    const output = await hook('PostToolUse')
    if (total_tokens > 200000) expect(output).toContain('Update the board and working letter')
  }
})

test('child hooks restore shared records once per completed replacement without touching the parent', async () => {
  const { root, hook, transcript } = await fixture(true)
  await hook('SessionStart')
  const child = { agent_id: 'child' }
  expect(await hook('SubagentStart', child)).toContain('worker instructions')
  expect(await hook('SubagentStart', child)).toBe('')
  await appendFile(transcript, '{"kind":"compacted"}\n{"type":"compac')
  expect(await hook('UserPromptSubmit', child)).toBe('')
  await appendFile(transcript, 'ted"}\n')
  await writeFile(join(root, '.shift/USER.md'), '- New worker rule\n  Permanent worker\n- Private rule\n  Permanent main')
  expect(await hook('UserPromptSubmit', { ...child, session_id: 'other' })).toBe('')
  const results = await Promise.all(['UserPromptSubmit', 'PreToolUse'].map(event => hook(event, child)))
  expect(results.filter(Boolean)).toHaveLength(1)
  expect(results.join('')).toContain('New worker rule')
  expect(results.join('')).not.toContain('Private rule')
  expect(await hook('UserPromptSubmit', child)).toBe('')
  await appendFile(transcript, '{"type":"compacted"}\n')
  expect(await hook('PreToolUse', child)).toContain('worker instructions')
  expect(await hook('PreToolUse', child)).toBe('')
  const other = join(root, 'new-rollout')
  await writeFile(other, '{"type":"compacted"}\n' + ' '.repeat(200))
  expect(await hook('UserPromptSubmit', { ...child, transcript_path: other })).toContain('worker instructions')
  expect(await hook('UserPromptSubmit', { ...child, transcript_path: other })).toBe('')
  expect(await hook('UserPromptSubmit')).not.toContain('worker instructions')
})

test.each(['restricted', 'editable'])('%s worker observes new mapped documents on ordinary hooks', async access => {
  const restricted = access === 'restricted'
  const { root, home, transcript } = await fixture(true)
  await writeFile(join(root, '.shift/settings.toml'), '[docs]\ndirs=[]\nshadow=["docs"]')
  const dir = join(home, 'roles')
  const observe = async (event: string) => {
    const result = await runHook(
      { hook_event_name: event, session_id: 'profile', cwd: root, transcript_path: transcript, tool_name: 'Bash' },
      dir,
      join(dir, 'profile.json'),
      {
        env: name => (name === 'HC_TERMINAL_ID' ? 't3' : undefined),
        run: async () => JSON.stringify({ address: 't3', state: 'live', parent: 't1' }),
        clients: async () => (restricted ? '[clients]\ncodex = "sub"' : undefined),
      },
    )
    return String(result.hookSpecificOutput?.additionalContext ?? '')
  }
  await observe('SessionStart')
  await writeFile(join(root, 'docs/new.md'), '# New')
  const update = await observe('PreToolUse')
  expect(update).toContain('docs/new.md')
  expect(update.includes('New: docs/new.md')).toBe(!restricted)
  expect(await observe('UserPromptSubmit')).not.toContain('New: docs/new.md')
})

test('resume retries a changed permission or support level until the new instructions reach history', async () => {
  for (const worker of [true, false]) {
    const { root, home, transcript } = await fixture(true)
    const dir = join(home, 'roles')
    const file = join(dir, 'profile.json')
    const start = async (restricted: boolean, source = 'resume') => {
      const result = await runHook(
        { hook_event_name: 'SessionStart', session_id: 'profile', cwd: root, transcript_path: transcript, source },
        dir,
        file,
        {
          env: name => (worker && name === 'HC_TERMINAL_ID' ? 't3' : undefined),
          run: async () => JSON.stringify({ address: 't3', state: 'live', parent: 't1' }),
          clients: async () => (worker && restricted ? '[clients]\ncodex = "sub"' : undefined),
        },
        async () => (restricted ? 1 : 3),
      )
      return String(result.hookSpecificOutput?.additionalContext ?? '')
    }
    const persist = async (text: string) =>
      appendFile(
        transcript,
        JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ text }] } }) + '\n',
      )
    const full = await start(false, 'startup')
    const grant = worker ? 'Update only shared material' : 'latest request and actual results'
    const limit = worker ? 'Tell the main agent what you found' : 'before the host replaces history'
    expect(full).toContain(grant)
    await persist(full)
    expect(await start(true)).toContain(limit)
    const retry = await start(true)
    expect(retry).toContain(limit)
    expect(retry).not.toContain('Unrelated decision marker')
    await persist(retry)
    expect(await start(true)).toBe('')
    const restored = await start(false)
    expect(restored).toContain(grant)
    await persist(restored)
    expect(await start(false)).toBe('')
  }
})

test('worker resume appends a notice only when the transcript retained the original block', async () => {
  const { home, root, hook, transcript } = await fixture(true)
  const dir = join(home, 'plugins/data/shift-sessions')
  const session = 'helper'
  const target = join(dir, `session-${createHash('sha256').update(session).digest('hex')}.json`)
  await bindRole(dir, target, root, 'worker')
  const start = (source: string) => hook('SessionStart', { session_id: session, source })
  const first = await start('startup')
  expect(first).toContain('Unrelated decision marker.')
  const row = JSON.parse('{"type":"response_item","payload":{"type":"message","role":"developer","content":[]}}')
  row.payload.content.push({ text: first })
  await appendFile(transcript, JSON.stringify(row) + '\n')
  await writeFile(join(root, '.shift/USER.md'), 'Updated decision marker.')
  const change = await start('resume')
  expect(change).toContain('~ decisions')
  expect(change).not.toContain('Updated decision marker.')
  expect(change).not.toContain('worker instructions')
  expect(await hook('UserPromptSubmit', { session_id: session, prompt: 'next' })).toBe('')
  await appendFile(transcript, '{"type":"compacted"}\n')
  expect(await start('resume')).toContain('Updated decision marker.')
})

test('client ceilings and fork evidence apply before giving a thread its first block', async () => {
  const { root, home, transcript } = await fixture(true)
  const dir = join(home, 'roles')
  const fileFor = (id: string) => join(dir, 'session-' + createHash('sha256').update(id).digest('hex') + '.json')
  await writeFile(join(root, '.shift/USER.md'), '- Private marker\n  Permanent main\n- Shared marker\n  Permanent worker')
  const start = (id: string, profile = 'auto', source = 'startup', event = 'SessionStart') =>
    runHook({ hook_event_name: event, session_id: id, cwd: root, transcript_path: transcript, source }, dir, fileFor(id), {
      clients: async () => '[clients]\ncodex = "' + profile + '"',
      env: () => undefined,
      run: async () => '',
    })
  expect(await start('off', 'off')).toEqual({})
  expect(await sessionState(fileFor('off'))).toBeUndefined()
  const worker = async (result: Promise<unknown>) => {
    const block = JSON.stringify(await result)
    expect(block).toContain('Shared marker')
    expect(block).not.toContain('Private marker')
  }
  await worker(start('parent', 'sub'))
  await worker(start('parent', 'auto', 'resume'))
  await worker(start('early', 'auto', 'fork'))
  await start('late')
  await writeFile(transcript, '{"type":"session_meta","payload":{"header":"' + 'x'.repeat(1048576) + '","forked_from_id":"parent"}}\n')
  await worker(start('late', 'auto', 'startup', 'UserPromptSubmit'))
  await worker(start('known', 'auto', 'fork'))
  const same = fileFor('parallel')
  await Promise.all([bindRole(dir, same, root, 'worker'), bindRole(dir, same, root, 'main')])
  expect(checkpointRole(await sessionState(same))).toBe('worker')
})

test('a mode switch upgrades an entry-only checkpoint without announcing untouched documents', async () => {
  const { root, doc, home, hook } = await fixture()
  await writeFile(join(root, 'docs/unchanged.md'), '# Example\n\n## Intro\nBody')
  await hook('SessionStart')
  const { file } = stateFile('scope', join(home, 'plugins/data/shift-sessions'))
  const state = await sessionState(file)
  if (!state?.map) throw new Error('Missing checkpoint')
  delete state.map.documents
  delete state.map.mode
  const db = new Database(`${file}.sqlite`)
  try {
    db.exec('DELETE FROM checkpoint')
    db.query('INSERT INTO checkpoint VALUES (1, ?)').run(JSON.stringify(state))
  } finally {
    db.close()
  }
  await writeFile(join(root, '.shift/settings.toml'), '[files]\nalways = ["details.txt"]\n[docs]\ndirs = []\nshadow = ["docs"]\n')
  await appendFile(doc, 'Changed text.\n')
  const notice = await hook('UserPromptSubmit')
  expect(notice).toContain('Documentation switched to Shadow Docs')
  expect(notice).toContain('docs/example.md` (changed)')
  expect(notice).not.toContain('docs/unchanged.md` (changed)')
  expect(await hook('UserPromptSubmit')).toBe('')
})
