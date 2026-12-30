import { afterAll, beforeAll, expect, onTestFinished, setSystemTime, test } from 'bun:test'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SESSION_FILES_VERSION } from '../../../core/src/context/session'
import { observeSources, saveSources } from '../../../core/src/records/sources'
import { BOARD, DECISIONS, EDIT_NOTE, LETTER } from '../../../core/test/data'
import { writeFixture } from '../../../core/test/project-fixture'
import { nodeStore, projectAt } from '../../../storage/node'
import { Compactions } from '../opencode/compactions'
import { sessionLimits } from '../opencode/limits'
import { commitWorkerPatch, workerPatch, type WorkerState, workerUpdate, workerView } from '../opencode/workers'
import plugin from '../server'
import tui from '../tui'
import { historyRuntime } from './native-history'
import { cleanup, isolateClients, scratch } from './scratch'

beforeAll(isolateClients)

test.each(['cancel', 'admit'])('worker source receipts stay independent when a reserved prompt ends with %s', outcome => {
  const watch = { root: 'project', files: {}, sources: { A: 'match', B: 'review', '#1': 'mark', 'route:B': true } }
  const state = {
    version: SESSION_FILES_VERSION,
    root: watch.root,
    watch,
    observation: { role: 'worker', doctrine: '', files: '' },
  } as WorkerState
  const offered = { ...watch, sources: { ...watch.sources, A: 'review' } }
  const offer = {
    messageID: 'first',
    notice: 'A needs review',
    reservation: { expires: Date.now() + 1000 },
    patch: workerPatch(state, watch, offered),
  }
  state.offers = [offer]
  const before = workerView(state)!
  const next: WorkerState = workerUpdate(state, before, {
    ...state,
    watch: { ...before, sources: { A: 'review', B: 'unverified', '#1': 'mark' } },
  })
  expect(next.watch?.sources).toEqual({ A: 'match', B: 'unverified', '#1': 'mark' })
  expect(workerView(next)?.sources?.A).toBe('review')
  if (outcome === 'admit') commitWorkerPatch(next, offer.patch, offer)
  next.offers = []
  expect(workerView(next)?.sources).toEqual({ A: outcome === 'admit' ? 'review' : 'match', B: 'unverified', '#1': 'mark' })
})

test.each(['cancel', 'admit'])('worker keeps the remaining lost route when a reserved prompt ends with %s', async outcome => {
  const root = await scratch('worker-route-receipt')
  await mkdir(join(root, '.shift'))
  await writeFixture(join(root, '.shift/board'), BOARD)
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["manual.md"]')
  await writeFile(join(root, 'manual.md'), '# Check\nAdvice')
  const x = join(root, 'x')
  const y = join(root, 'y')
  for (const path of [x, y, join(root, 'evidence')]) await writeFile(path, 'ok')
  const binding = {
    path: 'manual.md',
    section: 'Check',
    reason: 'Check both routes.',
    sources: [{ path: 'evidence' }, { path: 'x', routeOnly: true }, { path: 'y', routeOnly: true }],
  }
  const preview = await saveSources(await projectAt(root), binding)
  await saveSources(await projectAt(root), binding, preview.revision)
  const observe = async (before?: WorkerState['watch']) => {
    const lines: string[] = []
    const result = await observeSources(await projectAt(root), before?.sources, lines, 'worker')
    return { watch: { root, files: {}, sources: result.watch }, notice: [...lines, result.recovery].filter(Boolean).join('\n') }
  }
  await rm(x)
  const { watch } = await observe()
  const state = { root, watch, observation: { role: 'worker', doctrine: '', files: '' } } as WorkerState
  await rm(y)
  await writeFile(join(root, 'evidence'), 'changed')
  const queued = await observe(watch)
  expect(queued.notice).toContain('sources need review')
  const offer = {
    messageID: 'first',
    notice: queued.notice,
    reservation: { expires: Date.now() + 1000 },
    patch: workerPatch(state, watch, queued.watch),
  }
  state.offers = [offer]
  await writeFile(x, 'ok')
  const before = workerView(state)!
  const partial = await observe(before)
  expect(partial.notice).toBe('')
  const next: WorkerState = workerUpdate(state, before, { ...state, watch: partial.watch })
  if (outcome === 'admit') commitWorkerPatch(next, offer.patch, offer)
  next.offers = []
  await writeFile(y, 'ok')
  const restored = await observe(workerView(next))
  expect(restored.notice).toContain('code routes available again')
  expect(restored.notice.includes('sources need review')).toBe(outcome === 'cancel')
  expect((await observe(restored.watch)).notice).toBe('')
})

function replaceInitialOwner(root: string, text: string) {
  const records = native.query<Record<string, { revision: string }>>(root, { action: 'working-list', session: '' })
  const revision = records['decisions']?.revision
  expect(revision).toBeDefined()
  native.query(root, { action: 'working-write', session: '', changes: { decisions: { revision, text } } })
}

const bundled = nodeStore.archive
let native: Awaited<ReturnType<typeof historyRuntime>>
beforeAll(async () => {
  native = await historyRuntime()
  nodeStore.archive = async (root, input) => native.run(root, input)
}, 60000)
afterAll(async () => {
  nodeStore.archive = bundled
  await cleanup()
})

// `failCommandReloads`: how many times the host fails to reload its commands. `control.gate`: what a tool reload
// waits for before it applies.
type OwnerMessage = { type: 'user'; id: string; text: string }

function ownerMessage(id: string, text: string): OwnerMessage {
  return { type: 'user', id, text }
}

async function setup(
  root: string,
  storage: Map<string, unknown>,
  failCommandReloads = 0,
  control: {
    window?: number
    input?: number
    output?: number
    model?: string
    beforeList?: () => Promise<void>
    beforeSession?: () => Promise<void>
    rpc?: { register(_: unknown, handlers: LimitHandlers): Promise<void> }
    onCompact?: () => void | Promise<void>
    serverArgv?: string[]
    gate?: () => Promise<void>
    history?: Map<string, OwnerMessage[]>
    parentOf?: (id: string) => string | null
    sourceOf?: (id: string) => string | undefined
  } = {},
) {
  const hooks = new Map<string, (event: unknown) => Promise<void>>()
  const hook = (name: string, fn: (event: unknown) => Promise<void>) => hooks.set(name, fn)
  const events = new TransformStream()
  const writer = events.writable.getWriter()
  // A second write waits until the plugin has finished processing the first event.
  const notify = async (name: string, sessionID: string, data: object = {}, id?: string) => {
    await writer.write({ id, type: name, data: { sessionID, reason: 'auto', ...data } })
    await writer.write({ type: 'drain' })
  }
  const enqueue = (sessionID: string, inboxID: string, text: string) =>
    notify('session.inbox.enqueued', sessionID, { inboxID, item: { type: 'user', payload: { text } } })
  type Tool = { name: string; execute: (input: object, call: { sessionID: string }) => Promise<{ content: string }> }
  type Command = { name: string; execute: (input: { sessionID: string; prompt: { text: string } }) => Promise<void> }
  const tools = new Map<string, Tool>()
  const commands = new Map<string, Command>()
  let reloadTools = () => {}
  const collect = (fn: (registry: { add: (tool: Tool) => void }) => void) => {
    reloadTools = () => {
      tools.clear()
      fn({
        add: t => {
          tools.set(t.name, t)
        },
      })
    }
    reloadTools()
  }
  let reloadCommands = () => {}
  const collectCommands = (fn: (registry: { add: (command: Command) => void }) => void) => {
    reloadCommands = () => {
      commands.clear()
      fn({
        add: c => {
          commands.set(c.name, c)
        },
      })
    }
    reloadCommands()
  }
  const transform = async () => {}
  const compacted: string[] = []
  const synthetic: { sessionID: string; description: string; resume?: boolean; delivery?: string }[] = []
  const argv = process.argv
  if (control.serverArgv) process.argv = control.serverArgv
  const initializing = plugin.setup({
    location: { directory: root },
    rpc: control.rpc,
    storage: {
      get: (k: string) => storage.get(k),
      set: (k: string, v: unknown) => storage.set(k, structuredClone(v)),
      remove: (k: string) => storage.delete(k),
    },
    session: {
      hook,
      get: async ({ sessionID }: { sessionID: string }) => {
        const model = control.model
        await control.beforeSession?.()
        return {
          location: { directory: root },
          model: model && { providerID: 'test', id: model },
          parentID: control.parentOf?.(sessionID) ?? null,
          fork: { sessionID: control.sourceOf?.(sessionID) },
        }
      },
      synthetic: async (message: (typeof synthetic)[number]) => {
        synthetic.push(message)
      },
      context: async ({ sessionID }: { sessionID: string }) => control.history?.get(sessionID) ?? [],
      compact: async ({ sessionID }: { sessionID: string }) => {
        compacted.push(sessionID)
        if (!control.onCompact) throw new Error('Unexpected compaction.')
        await control.onCompact()
        return { id: 'manual' }
      },
      wait: async () => {},
    },
    options: {},
    model: {
      default: async () => (control.window ? { data: { id: 'fixture', providerID: 'test' } } : undefined),
      list: async () => {
        const data = [
          {
            id: control.model ?? 'fixture',
            providerID: 'test',
            limit: { context: control.window, input: control.input, output: control.output },
          },
        ]
        await control.beforeList?.()
        return { data }
      },
    },
    event: { subscribe: () => events.readable },
    tool: {
      transform: collect,
      reload: async () => {
        await control.gate?.()
        reloadTools()
      },
      hook,
    },
    agent: { transform },
    command: {
      transform: collectCommands,
      reload: async () => {
        if (failCommandReloads > 0) {
          failCommandReloads--
          throw new Error('Command reload failed.')
        }
        reloadCommands()
      },
    },
  } as never)
  process.argv = argv
  await initializing
  const send = async (name: string, event: object) => {
    const fn = hooks.get(name)
    if (!fn) throw Error(name)
    await fn(event)
  }
  const context = async (sessionID: string) => {
    const system: { text: string }[] = []
    await send('context', { sessionID, system })
    return system.map(entry => entry.text).join('\n')
  }
  const prompt = async (sessionID: string, text = 'go') => {
    const input = { text }
    await send('prompt', { sessionID, prompt: input })
    return input.text
  }
  return { tools, commands, send, context, prompt, notify, enqueue, compacted, synthetic, close: () => writer.close() }
}

test('a native child loses owner tools at the first prompt and cannot claim the parent letter or start Shift', async () => {
  const root = await scratch('opencode-worker')
  const storage = new Map<string, unknown>([['wait:main', { dir: '', context: '', files: [], held: [{ text: 'Main-only letter.' }] }]])
  const host = await setup(root, storage, 0, { parentOf: id => (id === 'child' ? 'main' : null) })
  try {
    const start = host.tools.get('shift_start')
    if (!start) throw new Error('Missing shift_start')
    await expect(start.execute({}, { sessionID: 'child' })).rejects.toThrow('Only the main')
    expect(await readdir(root)).not.toContain('.shift')
    await start.execute({}, { sessionID: 'main' })
    expect(await host.prompt('child')).toBe('go')
    expect(host.tools.has('shift_read')).toBe(true)
    expect(storage.has('context:child')).toBe(false)
    expect(await host.context('main')).toContain('Cases · To Do 0 · Hold 0 · In Progress 0 | Idea groups 0')
    const ownerState = structuredClone(storage)
    await writeFixture(join(root, '.shift/map'), '# Current map')
    replaceInitialOwner(root, '# Owner rule\n- Lead rule\n  Permanent main\n- Helper rule\n  Permanent worker')
    await writeFixture(join(root, '.shift/glossary'), '# Shared term')
    await writeFixture(join(root, '.shift/workspace-id'), '3ae6434e-2939-48f5-bc7d-f64660177371')
    const tools = Object.fromEntries([...host.tools.keys(), 'external'].map(name => [name, {}]))
    const system = [{ type: 'text', text: 'Other plugin' }]
    await host.send('context', { sessionID: 'child', tools, system })
    expect(system).toEqual([
      { type: 'text', text: 'Other plugin' },
      { type: 'text', text: expect.stringContaining('# Current map') },
    ])
    expect(system[1]?.text).not.toContain('Idea groups')
    expect(system[1]?.text).toContain('# Owner rule')
    expect(system[1]?.text).toContain('Helper rule')
    expect(system[1]?.text).not.toContain('Lead rule')
    expect(system[1]?.text).toContain('# Shared term')
    const observed = native.query<{ id: string }[]>(root, { action: 'context-list' })
    expect(observed).toMatchObject([{ session: 'child', host: 'opencode', role: 'worker', source: 'prompt' }])
    const block = native.query<{ doctrine: string; files: string }>(root, { action: 'context-read', id: observed[0]?.id })
    expect(block.doctrine).toContain('worker instructions')
    expect(system[1]?.text).toBe([block.doctrine, block.files].join('\n\n'))
    const read = host.tools.get('shift_read')
    if (!read) throw new Error('Missing shift_read')
    const result = await read.execute({ name: 'map', full: true }, { sessionID: 'child' })
    expect(result.content).toContain('# Current map\n')
    expect(result.content).toContain('## Documents')
    await expect(read.execute({ path: '.shift/board' }, { sessionID: 'child' })).rejects.toThrow('Use shift_read')
    const reads = native.query<{ id: string }[]>(root, { action: 'context-list', kind: 'read' })
    expect(reads).toMatchObject([{ kind: 'read', session: 'child', host: 'opencode', role: 'worker', path: '.shift/map' }])
    expect(native.query(root, { action: 'context-read', id: reads[0]?.id })).toEqual({
      ...reads[0],
      glossaryPath: '.shift/glossary',
      text: result.content,
    })
    expect(Object.keys(tools).sort()).toEqual(['doc_outline', 'docs_mentioning', 'external', 'shift_read'])
    expect(await host.prompt('child')).toBe('go')
    for (const name of ['shift_record', 'shift', 'shift_setup']) {
      const tool = host.tools.get(name)
      if (!tool) throw new Error(`Missing ${name}`)
      await expect(tool.execute({}, { sessionID: 'child' })).rejects.toThrow('Only the main')
    }
    await host.commands.get('shift')?.execute({ sessionID: 'child', prompt: { text: '' } })
    await writeFixture(join(root, '.shift/map'), '# Map after let-go')
    const change = await host.prompt('child')
    expect(change).toContain('~ map')
    expect(change).not.toContain('Map after let-go')
    expect(await host.context('child')).toContain('Current map')
    await host.notify('session.compaction.ended', 'child', { reason: 'auto' })
    const restored = await host.context('child')
    expect(restored).toContain('# Map after let-go')
    expect(restored).not.toContain('Project knowledge updated')
    expect(await host.context('child')).not.toContain('Project knowledge updated')
    expect(storage.delete('worker-block:child')).toBe(true)
    expect((await readdir(join(root, '.shift'))).sort()).not.toContain('map')
    expect(storage).toEqual(ownerState)
    expect(await host.prompt('main')).toContain('Main-only letter.')
  } finally {
    await host.close()
  }
})

test('a completed file read stays quiet across chats, reload and compaction', async () => {
  const root = await scratch('read-advice')
  const storage = new Map<string, unknown>()
  const filePath = join(root, 'docs/guide.md')
  await mkdir(join(root, 'docs'))
  await writeFixture(filePath, 'Guide')
  let host = await setup(root, storage)
  await host.tools.get('shift_start')!.execute({ sources: ['docs'] }, { sessionID: 'reader' })
  const read = async (sessionID: string, firstBlock = true) => {
    if (firstBlock) await host.context(sessionID)
    const call = { sessionID, tool: 'read', id: 'read', input: { filePath } }
    await host.send('execute.before', call)
    const done = { ...call, status: 'completed', result: { content: 'Guide' } }
    await host.send('execute.after', done)
    return JSON.stringify(done.result.content)
  }
  expect(await read('reader', false)).not.toContain('navigation hints:')
  await host.close()
  host = await setup(root, storage)
  expect(await read('reader')).not.toContain('navigation hints:')
  await host.notify('session.compaction.ended', 'reader')
  await host.close()
  host = await setup(root, storage)
  expect(await read('reader')).not.toContain('navigation hints:')
  expect(await read('other')).not.toContain('navigation hints:')
  expect((await host.tools.get('shift')!.execute({ action: 'prepare' }, { sessionID: 'reader' })).content).toContain(
    'Without description: 1',
  )
  await host.close()
})

async function cancelledReview(host: Awaited<ReturnType<typeof setup>>, root: string) {
  const sessionID = 'review-before-admission'
  const path = 'docs/restore.md'
  const original = '# Restore\n## Start\nRun this'
  await writeFixture(join(root, path), original)
  const record = (input: object) => host.tools.get('shift_record')!.execute(input, { sessionID })
  const revision = JSON.parse((await record({ action: 'prepare', path, full: true })).content).revision
  await record({ action: 'annotate', path, revision, lines: '3', section: 'Restore passage → Start', replacement: 'Check the first step.' })
  await host.context(sessionID)
  await writeFixture(join(root, path), '# Restore\n## Start\nStop here')
  const prompt = { text: 'go' }
  await host.send('prompt', { sessionID, messageID: 'held-review', prompt })
  expect(prompt.text).toContain('needs review')
  expect(prompt.text).toContain('not necessarily this conversation')
  await host.enqueue(sessionID, 'held-review', prompt.text)
  await writeFixture(join(root, path), original)
  const call = { sessionID, tool: 'shell', id: 'verify', input: {} }
  await host.send('execute.before', call)
  const done = { ...call, status: 'completed', result: { content: 'ok' } }
  await host.send('execute.after', done)
  expect(JSON.stringify(done.result.content)).toContain('verified')
  expect(JSON.stringify(done.result.content)).not.toContain('not necessarily this conversation')
  await host.notify('session.inbox.cancelled', sessionID, { inboxID: 'held-review' })
  await writeFixture(join(root, 'docs/fresh.md'), '# New')
  const fresh = await host.prompt(sessionID)
  expect(fresh).toContain('New: docs/fresh.md')
  expect(fresh).not.toContain('needs review')
  expect(fresh).toContain('not necessarily this conversation')
  await writeFixture(join(root, path), original + '\n## Extra\nDetails')
  const edited = await host.prompt(sessionID)
  expect(edited).toContain('Edited: docs/restore.md')
  expect(edited).not.toContain('not necessarily this conversation')
}

async function queuedSections(host: Awaited<ReturnType<typeof setup>>, root: string, history: Map<string, OwnerMessage[]>) {
  const sessionID = 'sections'
  const path = 'docs/sections.md'
  const first = 'Check the local service configuration before starting the job or assigning a new port.'
  const second = 'Upload the finished archive only after comparing the installed files with the original package.'
  const third = 'Keep the original snapshot until a second process has verified the restored data in full.'
  const write = (a: string, b: string, c = third) =>
    writeFile(join(root, path), `# Guide\n## Start\n${a}\n## Finish\n${b}\n## Cleanup\n${c}`)
  const annotate = async (section: string) => {
    const record = (input: object) => host.tools.get('shift_record')!.execute(input, { sessionID: 'other-writer' })
    const revision = JSON.parse((await record({ action: 'prepare', path, full: true })).content).revision
    await record({
      action: 'annotate',
      path,
      revision,
      section,
      lines: section.endsWith('Start') ? '3' : section.endsWith('Finish') ? '5' : '7',
      replacement: 'Check this step.',
    })
  }
  const queue = async (messageID: string) => {
    const prompt = { text: 'go' }
    await host.send('prompt', { sessionID, messageID, prompt })
    await host.enqueue(sessionID, messageID, prompt.text)
    return prompt.text
  }
  const read = async () => {
    const call = { sessionID, tool: 'read', id: 'read', input: { filePath: path } }
    await host.send('execute.before', call)
    const done = { ...call, status: 'completed', result: { content: 'ok' } }
    await host.send('execute.after', done)
    return JSON.stringify(done.result.content)
  }
  await write(first, second)
  await annotate('Guide passage → Start')
  await annotate('Guide passage → Finish')
  await annotate('Guide passage → Cleanup')
  await host.context(sessionID)
  await write('Stop here.', second)
  const start = await queue('start')
  expect(start).toContain('Start — needs review')
  expect(start).not.toContain('Finish — needs review')
  await write('Stop here.', 'Do not upload.')
  expect(await read()).toContain('Finish — needs review')
  await host.notify('session.inbox.cancelled', sessionID, { inboxID: 'start' })
  const retry = await host.prompt(sessionID)
  expect(retry).toContain('Guide passage → Start')
  expect(retry).not.toContain('Guide passage → Finish')
  expect(await read()).not.toMatch(/Hints to review|needs review/)
  await annotate('Guide passage → Start')
  expect(await queue('verified')).toContain('verified')
  await write('Start the service.', 'Do not upload.')
  expect(await read()).toContain('Start — needs review')
  await host.notify('session.inbox.cancelled', sessionID, { inboxID: 'verified' })
  expect(await host.prompt(sessionID)).not.toContain('verified')

  // The earlier offer can also be cancelled before the next tool sees
  // the second edit. Both headings must reach that tool, exactly once.
  await write(first, second)
  await host.prompt(sessionID)
  await write('Pause here.', second)
  expect(await queue('earlier')).toContain('Start — needs review')
  await write('Pause here.', 'Store locally.')
  await host.notify('session.inbox.cancelled', sessionID, { inboxID: 'earlier' })
  const both = await read()
  expect(both).toContain('Guide passage → Start')
  expect(both).toContain('Finish — needs review')
  expect(both).not.toContain('sections.md → Guide passage → Finish')
  expect(await read()).not.toMatch(/Hints to review|needs review/)

  await write(first, second)
  await host.prompt(sessionID)
  await write('Review the plan.', second)
  expect(await queue('pending')).toContain('Start — needs review')
  await write('Review the plan.', 'No deployment.')
  expect(await read()).toContain('Finish — needs review')
  await host.notify('session.inbox.cancelled', sessionID, { inboxID: 'pending' })
  await write('Review the plan.', 'No deployment.', 'Wait for a backup.')
  const merged = await read()
  expect(merged.match(/sections\.md → Guide passage → Start/g)).toHaveLength(1)
  expect(merged.match(/Cleanup — needs review/g)).toHaveLength(1)
  expect(merged).not.toMatch(/Finish — needs review|sections\.md → Guide passage → Finish/)
  expect(await read()).not.toMatch(/Hints to review|needs review/)

  await write(first, second)
  await annotate('Guide passage → Start')
  await host.prompt(sessionID)
  await write('Wait for approval.', second)
  expect(await queue('cancel-first')).toContain('Start — needs review')
  await write('Wait for approval.', 'No upload.')
  const accepted = await queue('accept-second')
  expect(accepted).toContain('Finish — needs review')
  await host.notify('session.inbox.cancelled', sessionID, { inboxID: 'cancel-first' })
  history.set(sessionID, [ownerMessage('accept-second', accepted)])
  await host.context(sessionID)
  const recovered = await host.prompt(sessionID)
  expect(recovered).toContain('Guide passage → Start')
  expect(recovered).not.toContain('Guide passage → Finish')
  expect(await read()).not.toMatch(/Hints to review|needs review/)
}

async function firstReminder(host: Awaited<ReturnType<typeof setup>>, root: string, sessionID: string) {
  const send = async (messageID: string) => {
    const prompt = { text: 'go' }
    await host.send('prompt', { sessionID, messageID, prompt })
    await host.enqueue(sessionID, messageID, prompt.text)
    return prompt.text
  }
  const cancel = (inboxID: string) => host.notify('session.inbox.cancelled', sessionID, { inboxID })
  const read = async (filePath: string, blocked = false) => {
    const call = { sessionID, tool: 'read', id: filePath, input: { filePath } }
    const other = { sessionID, tool: 'shell', id: 'other', input: {} }
    await host.send('execute.before', call)
    if (blocked) await host.send('execute.before', other)
    const result = { ...call, status: 'completed', result: { content: 'ok' } }
    await host.send('execute.after', result)
    if (blocked) await host.send('execute.after', { ...other, status: 'failed' })
    return JSON.stringify(result.result.content)
  }
  await writeFixture(join(root, 'docs/new-first.md'), '# New')
  expect(await send('first')).toContain('New: docs/new-first.md')
  expect(await read('docs/first.md')).not.toContain('navigation hints:')
  await writeFixture(join(root, 'docs/first.md'), '# Changed')
  const delivered = await read('docs/first.md')
  expect(delivered).toContain('Edited: docs/first.md')
  expect(delivered).toContain('not necessarily this conversation')
  await cancel('first')
  const retry = await host.prompt(sessionID)
  expect(retry).toContain('New: docs/new-first.md')
  expect(retry).not.toContain('not necessarily this conversation')
  expect(await read('docs/retry-read.md', true)).not.toContain('navigation hints:')
  await writeFixture(join(root, 'docs/retry-read.md'), '# Changed')
  expect(await send('deferred')).toContain('Edited: docs/retry-read.md')
  expect(await read('docs/first.md')).not.toContain('navigation hints:')
  await cancel('deferred')
  expect(await host.prompt(sessionID)).toContain('Edited: docs/retry-read.md')
  expect(await host.prompt(sessionID)).not.toContain('Edited: docs/retry-read.md')
  expect(await read('docs/retry-read.md')).not.toContain('navigation hints:')
  await writeFixture(join(root, 'docs/old-read.md'), '# Old read')
  await host.notify('session.compaction.ended', sessionID)
  await host.context(sessionID)
  await read('docs/old-read.md', true)
  expect(await send('before-compact')).not.toContain('No navigation hints:')
  await cancel('before-compact')
  await host.notify('session.compaction.ended', sessionID)
  await host.context(sessionID)
  expect(await host.prompt(sessionID)).not.toContain('No navigation hints: docs/old-read.md')
  expect(await read('docs/old-read.md')).not.toContain('No navigation hints:')
}

async function queuedDocuments(
  host: Awaited<ReturnType<typeof setup>>,
  root: string,
  sessionID: string,
  history: Map<string, OwnerMessage[]>,
) {
  const send = async (messageID: string) => {
    const prompt = { text: 'go' }
    await host.send('prompt', { sessionID, messageID, prompt })
    return prompt.text
  }
  const path = 'docs/review.md'
  await writeFixture(join(root, path), '# Guide\n## Start\nRun this')
  const record = (input: object) => host.tools.get('shift_record')!.execute(input, { sessionID })
  const revision = JSON.parse((await record({ action: 'prepare', path, full: true })).content).revision
  await record({ action: 'annotate', path, revision, lines: '3', section: 'Guide passage → Start', replacement: 'Check the first step.' })
  await host.prompt(sessionID)
  await host.notify('session.execution.started', sessionID)
  await writeFixture(join(root, 'docs/held.md'), '# Held')
  const held = await send('held')
  expect(held).toContain('New: docs/held.md')
  await host.enqueue(sessionID, 'held', held)
  const read = async (filePath: string) => {
    const call = { sessionID, tool: 'read', id: filePath, input: { filePath } }
    await host.send('execute.before', call)
    const done = { ...call, status: 'completed', result: { content: 'ok' } }
    await host.send('execute.after', done)
    return JSON.stringify(done.result.content)
  }
  expect(await read('docs/held.md')).not.toContain('No navigation hints')
  await writeFixture(join(root, 'docs/held.md'), '# Held\nChanged after enqueue')
  const changed = await read('docs/held.md')
  expect(changed).toContain('held.md')
  expect(changed).not.toMatch(/No navigation hints:|Edited:|New:/)
  await writeFixture(join(root, path), '# Guide\n## Start\nStop here')
  const warning = await read(path)
  expect(warning).toContain('needs review')
  expect(warning).toContain('Compare the flagged hints')
  expect(warning).not.toContain('held.md')
  await writeFixture(join(root, 'docs/next.md'), '# Next')
  const next = await send('next')
  expect(next).toContain('New: docs/next.md')
  expect(next).not.toContain('held.md')
  await host.enqueue(sessionID, 'next', next)
  history.set(sessionID, [ownerMessage('next', next)])
  await host.context(sessionID)
  await host.notify('session.inbox.cancelled', sessionID, { inboxID: 'held' })
  const retry = await host.prompt(sessionID)
  expect(retry).toContain('New: docs/held.md')
  expect(retry).not.toMatch(/next\.md|needs review/)
  expect(await read('docs/held.md')).not.toMatch(/No navigation hints:|Edited:|New:/)
  await host.notify('session.compaction.ended', sessionID)
  await host.context(sessionID)
  expect(await read(path)).not.toMatch(/Hints to review|Compare the flagged hints/)
  expect(await read('docs/next.md')).not.toContain('No navigation hints')

  for (const cancel of [true, false]) {
    const key = cancel ? 'retry' : 'accept'
    const file = `docs/${key}.md`
    await writeFixture(join(root, file), '# New')
    const first = await send(key)
    const second = await send(key + '-second')
    expect(first).toContain('New: ' + file)
    expect(second).not.toContain('New: ')
    expect(second).not.toContain('not necessarily this conversation')
    await host.enqueue(sessionID, key, first)
    await host.enqueue(sessionID, key + '-second', second)
    if (cancel) {
      await host.notify('session.inbox.cancelled', sessionID, { inboxID: key })
      const retry = await send('again')
      expect(retry).toContain('New: ' + file)
      history.set(sessionID, [ownerMessage(key + '-second', second), ownerMessage('again', retry)])
    } else history.set(sessionID, [ownerMessage(key, first), ownerMessage(key + '-second', second)])
    await host.context(sessionID)
    expect(await send(key + '-third')).not.toContain('New: ')
  }
}

async function compactQueuedDocuments(root: string, sessionID: string, serverArgv?: string[]) {
  const storage = new Map<string, unknown>()
  const history = new Map<string, OwnerMessage[]>()
  const open = () => setup(root, storage, 0, { history, serverArgv })
  let host = await open()
  try {
    await host.context(sessionID)
    for (const messageID of ['accept', 'cancel', 'offline', 'late']) {
      const cancel = messageID !== 'accept'
      const filePath = `docs/compact-${messageID}.md`
      await writeFixture(join(root, filePath), '# New')
      const prompt = { text: 'go' }
      await host.send('prompt', { sessionID, messageID, prompt })
      expect(prompt.text).toContain('New: ' + filePath)
      await host.enqueue(sessionID, messageID, prompt.text)
      const early = messageID === 'late' || messageID === 'offline'
      if (!early) await host.notify('session.compaction.ended', sessionID)
      await host.close()
      host = await open()
      if (early) {
        onTestFinished(() => setSystemTime())
        setSystemTime(Date.now() + 60_000)
        await host.notify('session.compaction.ended', sessionID)
      }
      if (!cancel) history.set(sessionID, [ownerMessage(messageID, prompt.text)])
      else if (messageID !== 'offline') await host.notify('session.inbox.cancelled', sessionID, { inboxID: messageID })
      await host.context(sessionID)
      const retry = await host.prompt(sessionID)
      expect(retry.includes('New: ' + filePath)).toBe(cancel)
      expect(retry).not.toContain('not necessarily this conversation')
      const call = { sessionID, tool: 'read', id: 'read', input: { filePath } }
      await host.send('execute.before', call)
      const done = { ...call, status: 'completed', result: { content: 'ok' } }
      await host.send('execute.after', done)
      expect(JSON.stringify(done.result.content)).not.toContain('navigation hints:')
      expect(await host.prompt(sessionID)).not.toContain('New: ' + filePath)
    }

    const path = 'docs/compact-review.md'
    await writeFixture(join(root, path), '# Deploy\n## Check\nStart here')
    const record = (input: object) => host.tools.get('shift_record')!.execute(input, { sessionID })
    const revision = JSON.parse((await record({ action: 'prepare', path, full: true })).content).revision
    await record({
      action: 'annotate',
      path,
      revision,
      lines: '3',
      section: 'Deploy passage → Check',
      replacement: 'Verify the deployment.',
    })
    await host.prompt(sessionID)
    await writeFixture(join(root, path), '# Deploy\n## Check\nStop here')
    const prompt = { text: 'go' }
    await host.send('prompt', { sessionID, messageID: 'review', prompt })
    expect(prompt.text).toContain('needs review')
    await host.enqueue(sessionID, 'review', prompt.text)
    await host.close()
    host = await open()
    setSystemTime(Date.now() + 60_000)
    await host.notify('session.compaction.ended', sessionID)
    await host.notify('session.inbox.cancelled', sessionID, { inboxID: 'review' })
    await host.context(sessionID)
    const retry = await host.prompt(sessionID)
    expect(retry).toContain('docs/compact-review.md → Deploy passage → Check')
    expect(retry).toContain('Compare the flagged hints')
    const call = { sessionID, tool: 'read', id: 'recheck', input: { filePath: path } }
    await host.send('execute.before', call)
    const done = { ...call, status: 'completed', result: { content: 'Stop here' } }
    await host.send('execute.after', done)
    expect(JSON.stringify(done.result.content)).not.toMatch(/Hints to review|Compare the flagged hints/)
  } finally {
    await host.close()
  }
}

test.each(['accept', 'cancel', 'missed cancellation'])('a queued document reminder survives reload before admission: %s', async outcome => {
  const root = await scratch('queued-reload')
  await mkdir(join(root, 'docs'))
  const history = new Map<string, OwnerMessage[]>()
  const storage = new Map<string, unknown>()
  let host = await setup(root, storage, 0, { history })
  try {
    const sessionID = 'main'
    await host.tools.get('shift_start')!.execute({ sources: ['docs'] }, { sessionID })
    await host.context(sessionID)
    await writeFixture(join(root, 'docs/new.md'), '# New')
    const prompt = { text: 'go' }
    await host.send('prompt', { sessionID, messageID: 'one', prompt })
    expect(prompt.text).toContain('New: docs/new.md')
    await host.enqueue(sessionID, 'one', prompt.text)
    onTestFinished(() => setSystemTime())
    setSystemTime(Date.now() + 60_000)
    expect(await host.prompt(sessionID)).not.toContain('New: docs/new.md')
    await host.close()
    host = await setup(root, storage, 0, { history })
    if (outcome === 'cancel') await host.notify('session.inbox.cancelled', sessionID, { inboxID: 'one' })
    else if (outcome === 'accept') history.set(sessionID, [ownerMessage('one', prompt.text)])
    await host.context(sessionID)
    const next = await host.prompt(sessionID)
    expect(next.includes('New: docs/new.md')).toBe(outcome !== 'accept')
    expect(next.includes('not necessarily this conversation')).toBe(outcome !== 'accept')
    expect(await host.prompt(sessionID)).not.toContain('New: docs/new.md')
  } finally {
    await host.close()
  }
})

test('a queued document reminder belongs to one main input until acceptance or cancellation', async () => {
  const root = await scratch('queued-docs')
  await mkdir(join(root, 'docs'))
  await writeFixture(join(root, 'docs/first.md'), '# First')
  await writeFixture(join(root, 'docs/retry-read.md'), '# Retry')
  const history = new Map<string, OwnerMessage[]>()
  const host = await setup(root, new Map(), 0, { history })
  try {
    await host.tools.get('shift_start')!.execute({ sources: ['docs'] }, { sessionID: 'main' })
    await host.context('main')
    await firstReminder(host, root, 'main')
    await queuedDocuments(host, root, 'main', history)
    await cancelledReview(host, root)
    await queuedSections(host, root, history)
  } finally {
    await host.close()
  }
  await compactQueuedDocuments(root, 'main')
}, 15000)

test.skipIf(process.platform === 'win32')(
  'editor compaction restores the document baseline before another prompt',
  async () => {
    const root = await scratch('editor-restore')
    const bin = await scratch('editor-bin')
    await mkdir(join(root, 'docs'))
    await writeFixture(join(root, 'docs/first.md'), '# First')
    await writeFixture(join(root, 'docs/retry-read.md'), '# Retry')
    await mkdir(join(root, '.shift'))
    await writeFixture(join(root, '.shift/board'), BOARD)
    await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]')
    await writeFixture(join(root, 'docs/a.md'), '# A')
    await writeFixture(join(bin, 'hc'), `#!/bin/sh\necho '{"address":"t2","parent":"t1","state":"live"}'\n`, { mode: 0o755 })
    const saved = { PATH: process.env.PATH, HC_TERMINAL_ID: process.env.HC_TERMINAL_ID, HC_PARENT: process.env.HC_PARENT }
    onTestFinished(() => {
      for (const [key, value] of Object.entries(saved))
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
    })
    Object.assign(process.env, { PATH: bin + ':' + saved.PATH, HC_TERMINAL_ID: 't2', HC_PARENT: 't1' })
    const history = new Map<string, OwnerMessage[]>()
    const serverArgv = ['bun', 'opencode', 'serve', '--stdio', '--port', '0']
    const host = await setup(root, new Map(), 0, { history, serverArgv })
    try {
      const sessionID = 'editor'
      const tool = async (name: string, filePath: string) => {
        const call = { sessionID, tool: name, id: name, input: { filePath } }
        await host.send('execute.before', call)
        const event = { ...call, status: 'completed', result: { content: 'ok' } }
        await host.send('execute.after', event)
        return JSON.stringify(event.result)
      }
      await host.context(sessionID)
      await firstReminder(host, root, sessionID)
      expect(await tool('read', 'docs/a.md')).not.toContain('No navigation hints:')
      await host.notify('session.compaction.ended', sessionID, { reason: 'auto' })
      await host.context(sessionID)
      await writeFixture(join(root, 'docs/b.md'), '# B')
      expect(await tool('write', 'docs/b.md')).toContain('New: docs/b.md')
      expect(await tool('read', 'docs/a.md')).not.toContain('No navigation hints:')
      await queuedDocuments(host, root, sessionID, history)
      await cancelledReview(host, root)
      await queuedSections(host, root, history)
    } finally {
      await host.close()
    }
    await compactQueuedDocuments(root, 'editor', serverArgv)
  },
  process.env.SHIFT_TEST_TARBALL ? 45000 : 15000,
)

test('session hooks keep per-chat map changes across plugin reload and refresh the block on compaction', async () => {
  const root = await scratch('opencode')
  const storage = new Map<string, unknown>()
  const path = 'docs/guide.md'
  const body = '---\ndescription: API guide\n---\n# API\n## Slots\none\n## Stable\ntwo\n'
  await mkdir(join(root, 'docs'))
  await writeFixture(join(root, path), body)

  await mkdir(join(root, '.shift'), { recursive: true })
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["docs"]\n')
  const original = await setup(root, storage)
  await original.tools.get('shift_start')?.execute({}, { sessionID: 'reader' })
  // The next request publishes the tools the started project shows, and reads its block.
  const first = await original.context('reader')
  const docs = await original.tools.get('shift_guide')?.execute({ section: 'docs' }, { sessionID: 'reader' })
  expect(docs?.content).toContain('Advanced Shadow Docs')
  expect(docs?.content).not.toContain('## What goes where')
  expect(first).toContain('guide.md')
  expect(first).not.toMatch(/Slots\n.*Stable/)
  const map = await original.tools.get('shift_read')?.execute({ name: 'map' }, { sessionID: 'reader' })
  expect(map?.content).toBe('Map is up to date.')
  expect(await original.context('writer')).toBe(first)
  const content = body.replace('one', 'changed body').replace('Stable', 'Revised')
  const call = { id: 'write', tool: 'write', sessionID: 'writer', input: { path, content } }
  await original.send('execute.before', call)
  await writeFixture(join(root, path), content)
  const done = { ...call, status: 'completed', result: { content: 'ok' } }
  await original.send('execute.after', done)
  expect(JSON.stringify(done.result.content)).toContain('ok')
  expect(JSON.stringify(done.result.content)).not.toContain('Slots (changed)')
  expect(await original.prompt('writer')).not.toContain('Slots (changed)')
  await original.close()
  const restarted = await setup(root, storage)
  const delta = await restarted.prompt('reader')
  expect(delta).toContain('Slots (changed)')
  expect(delta).toContain('Revised (new)')
  expect(delta).not.toContain('API guide')
  expect(await restarted.context('reader')).toBe(first)
  const refresh = async () => (await restarted.tools.get('shift_read')?.execute({ name: 'map' }, { sessionID: 'reader' }))?.content
  expect(await refresh()).toContain('Revised')
  expect(await refresh()).toBe('Map is up to date.')
  expect(await restarted.prompt('reader')).not.toContain('Slots (changed)')
  await restarted.notify('session.compaction.ended', 'reader')
  const restoredBlock = await restarted.context('reader')
  expect(restoredBlock).toContain('guide.md')
  expect(restoredBlock).not.toMatch(/Slots\n.*Revised/)
  await restarted.close()

  const cache = storage.get('context:reader') as { version?: number; block: { files: string }; checkpoint: { mapNotes: string[] } }
  cache.version = 11
  Object.assign(cache.block, { doctrine: 'At the final hint shift now. Use after="continue".' })
  cache.block.files += '\n<file path="beads:claimed">stale task card</file>'
  cache.checkpoint.mapNotes = ['Queued before the interrupted upgrade.']
  const offStorage = structuredClone(storage)
  const settings = join(root, '.shift/settings.toml')
  const initial = await readFile(settings, 'utf8')
  await writeFile(settings, 'schema_version = 4\nenabled = false\n')
  const off = await setup(root, offStorage)
  expect(await off.context('reader')).toBe('')
  await off.close()
  await writeFile(settings, initial)
  const enabled = await setup(root, offStorage)
  expect(await enabled.context('reader')).toContain('guide.md')
  expect(await enabled.prompt('reader')).toContain('Queued before the interrupted upgrade.')
  await enabled.close()
  const upgraded = await setup(root, storage)
  const current = await upgraded.context('reader')
  expect(current).not.toMatch(/stale task card|At the final hint shift now/)
  expect(current).toContain('after="continue"')
  expect(current).toContain('Shift Full + Exp.')
  expect(await upgraded.prompt('reader')).toContain('Queued before the interrupted upgrade.')
  expect(await upgraded.prompt('reader')).not.toContain('Queued before')
  expect(storage.get('context:reader')).toHaveProperty('version')
  await upgraded.close()
})

test('reload keeps a saved introduction paired with its decisions until history replacement', async () => {
  const root = await scratch('opencode-intro')
  const storage = new Map<string, unknown>()
  const host = await setup(root, storage)
  await host.tools.get('shift_start')!.execute({}, { sessionID: 'reader' })
  await host.context('reader')
  await host.close()
  const saved = storage.get('context:reader') as { block: { doctrine: string; files: string } }
  saved.block.doctrine = 'Earlier introduction'
  saved.block.files = '<shift-record name="decisions">\n## Working with Shift\nPrevious rules\n</shift-record>'
  const reopened = await setup(root, storage)
  try {
    const restored = await reopened.context('reader')
    expect(restored).toContain('Earlier introduction')
    expect(restored).toContain('Previous rules')
    expect(restored.split('## Working with Shift')).toHaveLength(2)
    const guide = await reopened.tools.get('shift_guide')!.execute({}, { sessionID: 'reader' })
    expect(guide.content).toContain('Save yourself a second investigation')
    expect(await reopened.context('reader')).toBe(restored)
    await reopened.notify('session.compaction.ended', 'reader')
    const fresh = await reopened.context('reader')
    expect(fresh).toContain('Save yourself a second investigation')
    expect(fresh).not.toContain('Previous rules')
  } finally {
    await reopened.close()
  }
})

test('the shift tool refuses an invalid review before creating a pending archive entry', async () => {
  const root = await scratch('opencode-review')
  await mkdir(join(root, '.shift'))
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4')
  await writeFixture(join(root, '.shift/board'), BOARD)
  await writeFixture(join(root, '.shift/letter'), LETTER, { session: 'main' })
  await writeFixture(join(root, '.shift/decisions'), DECISIONS)
  const host = await setup(root, new Map())
  try {
    const tool = host.tools.get('shift')
    if (!tool) throw new Error('Missing shift tool')
    const args = { after: 'wait' }
    const call = { sessionID: 'main' }
    await expect(tool.execute(args, call)).rejects.toThrow('Pass review')
    await expect(tool.execute({ ...args, review: true }, call)).rejects.toThrow('Pass review')
    expect(native.latest(root)).toBeUndefined()
    expect((await tool.execute({ ...args, review: 'updated' }, call)).content).toContain('Shift accepted')
    expect(native.latest(root)?.about).toContain('review: updated')
  } finally {
    await host.close()
  }
})

test.each(['loading', 'saving'])('an interruption while %s a shift cannot queue a status turn', async stage => {
  const root = await scratch('opencode-interrupt')
  await mkdir(join(root, '.shift'))
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4')
  await writeFixture(join(root, '.shift/board'), BOARD)
  await writeFixture(join(root, '.shift/letter'), LETTER, { session: 'main' })
  await writeFixture(join(root, '.shift/decisions'), DECISIONS)
  const host = await setup(root, new Map())
  const archive = nodeStore.archive
  const read = nodeStore.read
  try {
    await host.notify('session.execution.started', 'main')
    if (stage === 'loading') {
      nodeStore.read = async path => {
        if (path === join(root, '.shift/settings.toml')) {
          nodeStore.read = read
          await host.notify('session.execution.interrupted', 'main')
        }
        return read(path)
      }
    } else {
      nodeStore.archive = async (path, input) => {
        if (JSON.parse(input).action === 'begin') await host.notify('session.execution.interrupted', 'main')
        return native.run(path, input)
      }
    }
    await host.tools.get('shift')?.execute({ after: 'wait', review: 'updated' }, { sessionID: 'main' })
    for (let i = 0; i < 40 && !host.synthetic.length; i++) await Bun.sleep(10)
    expect(native.latest(root)?.state).toBe('failed')
    expect(host.synthetic).toMatchObject([{ sessionID: 'main', resume: false, delivery: 'steer' }])
    expect(host.compacted).toEqual([])
  } finally {
    nodeStore.read = read
    nodeStore.archive = archive
    await host.close()
  }
})

test.each(['before', 'during'])(
  'disabling a project %s the prompt wait releases input and retires the shift on re-enable',
  async timing => {
    const root = await scratch('opencode-disabled-shift')
    const records = join(root, '.shift')
    await mkdir(records)
    await writeFixture(join(records, 'settings.toml'), 'schema_version = 4')
    await writeFixture(join(records, 'board'), BOARD)
    await writeFixture(join(records, 'letter'), LETTER, { session: 'main' })
    await writeFixture(join(records, 'decisions'), DECISIONS)
    const host = await setup(root, new Map())
    const read = nodeStore.read
    try {
      await host.notify('session.execution.started', 'main')
      await host.tools.get('shift')!.execute({ after: 'wait', review: 'updated' }, { sessionID: 'main' })
      const settings = join(records, 'settings.toml')
      if (timing === 'before') {
        await writeFixture(settings, 'schema_version = 4\nenabled = false')
        expect(await host.prompt('main', 'Unmodified input')).toBe('Unmodified input')
        await host.notify('session.execution.succeeded', 'main')
      } else {
        const loaded = Promise.withResolvers<void>()
        nodeStore.read = async path => {
          const value = await read(path)
          if (path === settings) {
            nodeStore.read = read
            loaded.resolve()
          }
          return value
        }
        const waiting = host.prompt('main', 'Unmodified input')
        await loaded.promise
        await writeFixture(settings, 'schema_version = 4\nenabled = false')
        await host.notify('session.execution.succeeded', 'main')
        expect(await waiting).toBe('Unmodified input')
      }
      expect(host.compacted).toEqual([])
      expect(host.synthetic).toEqual([])
      await writeFixture(join(records, 'settings.toml'), 'schema_version = 4\nenabled = true')
      const resumed = await host.prompt('main', 'New input')
      expect(resumed).toContain('New input')
      expect(resumed).toContain('the turn was aborted')
      expect(native.latest(root)?.state).toBe('failed')
      expect(host.compacted).toEqual([])
    } finally {
      nodeStore.read = read
      await host.close()
    }
  },
)

test('an owner prompt cannot turn an interrupted run into an idle compaction while project loading is stalled', async () => {
  const root = await scratch('opencode-racing-interrupt')
  await mkdir(join(root, '.shift'))
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4')
  await writeFixture(join(root, '.shift/board'), BOARD)
  await writeFixture(join(root, '.shift/letter'), LETTER, { session: 'main' })
  await writeFixture(join(root, '.shift/decisions'), DECISIONS)
  const host = await setup(root, new Map())
  const read = nodeStore.read
  const loading = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  try {
    await host.notify('session.execution.started', 'main')
    const args = { after: 'wait', review: 'updated' }
    await host.tools.get('shift')!.execute(args, { sessionID: 'main' })
    expect(native.latest(root)?.about).toContain('description: fixing tests')
    nodeStore.read = async path => {
      if (path === join(root, '.shift/settings.toml')) {
        nodeStore.read = read
        loading.resolve()
        await resume.promise
      }
      return read(path)
    }
    const ending = host.notify('session.execution.interrupted', 'main')
    await loading.promise
    const text = await host.prompt('main', 'Keep this request')
    resume.resolve()
    await ending
    expect(host.compacted).toEqual([])
    expect(native.latest(root)?.state).toBe('failed')
    expect(text).toContain('the turn was aborted')
    expect(text).toContain('Keep this request')
    expect(host.synthetic.every(row => row.resume === false)).toBe(true)
  } finally {
    nodeStore.read = read
    resume.resolve()
    await host.close()
  }
})

test.each(['early', 'late'])('a prompt during the end handler takes the letter without a second wake (%s start)', async timing => {
  const root = await scratch('opencode-late-start')
  await mkdir(join(root, '.shift'))
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4')
  await writeFixture(join(root, '.shift/board'), BOARD)
  await writeFixture(join(root, '.shift/letter'), LETTER, { session: 'main' })
  await writeFixture(join(root, '.shift/decisions'), DECISIONS)
  const storage = new Map<string, unknown>()
  const compacting = Promise.withResolvers<void>()
  const host = await setup(root, storage, 0, { onCompact: compacting.resolve })
  const read = nodeStore.read
  const finishEnd = Promise.withResolvers<void>()
  const finishPrompt = Promise.withResolvers<void>()
  const stallRead = (until: Promise<void>) => {
    const entered = Promise.withResolvers<void>()
    nodeStore.read = async path => {
      if (path === join(root, '.shift/settings.toml')) {
        nodeStore.read = read
        entered.resolve()
        await until
      }
      return read(path)
    }
    return entered.promise
  }
  try {
    await host.context('main')
    const start = Promise.withResolvers<void>()
    if (timing === 'early') await host.notify('session.execution.started', 'main')
    const loading = stallRead(start.promise)
    const accepting = host.tools.get('shift')!.execute({ after: 'wait', review: 'updated' }, { sessionID: 'main' })
    await loading
    if (timing === 'late') await host.notify('session.execution.started', 'main')
    start.resolve()
    await accepting
    const endingRead = stallRead(finishEnd.promise)
    const ending = host.notify('session.execution.succeeded', 'main')
    await endingRead
    const promptRead = stallRead(finishPrompt.promise)
    const prompt = host.prompt('main', 'Racing owner')
    await promptRead
    finishEnd.resolve()
    await ending
    await compacting.promise
    await host.notify('session.compaction.ended', 'main', { reason: 'manual', inputID: 'manual' })
    await expect.poll(() => storage.has('wait:main') || host.synthetic.some(row => row.resume !== false)).toBe(true)
    finishPrompt.resolve()
    expect(await prompt).toMatch(/HOLD-THIS[\s\S]+Racing owner/)
    expect(host.synthetic.every(row => row.resume === false)).toBe(true)
    expect(host.compacted).toEqual(['main'])
    expect(native.latest(root)?.state).toBe('complete')
  } finally {
    nodeStore.read = read
    finishEnd.resolve()
    finishPrompt.resolve()
    await host.close()
  }
})

test('a replay finishing after the event deadline leaves no orphaned context', async () => {
  const changes = new Compactions(5)
  changes.begin('owner')
  const first = changes.before('owner', 'context')
  const slow = Promise.withResolvers<'replayed'>()
  const work = changes.event({ kind: 'session.compaction.ended', sessionID: 'owner' }, () => slow.promise)
  await Bun.sleep(20)
  slow.resolve('replayed')
  await work
  await first
}, 1000)

test('revert retains sequence and releases only attempts already present on entry', async () => {
  const changes = new Compactions()
  const id = 'main'
  const event = (name: string, seq: number) => ({ kind: 'session.' + name, sequence: seq, sessionID: id })
  await changes.event(event('compaction.ended', 5), async () => {})
  changes.begin(id)
  const reset = Promise.withResolvers<void>()
  const work = changes.event(event('revert.committed', 6), () => reset.promise)
  changes.begin(id)
  let ready = false
  const first = changes.before(id, 'context').then(() => {
    ready = true
  })
  reset.resolve()
  await work
  let replayed = false
  await changes.event(event('compaction.ended', 4), async () => {
    replayed = true
  })
  await new Promise(resolve => setImmediate(resolve))
  expect(ready).toBe(false)
  expect(replayed).toBe(false)
  await changes.event(event('compaction.ended', 7), async () => {})
  await first
  expect(ready).toBe(true)
})

test('a replay or an earlier installation cannot release a second replacement', async () => {
  const changes = new Compactions()
  const id = 'owner'
  const handle = async () => {}
  const event = (name: string, seq: number) => ({
    kind: 'session.compaction.' + name,
    id: String(seq),
    sequence: seq,
    sessionID: id,
  })
  await changes.event(event('started', 1), handle)
  changes.begin(id)
  changes.begin(id)
  let ready = false
  const context = changes.before(id, 'context').then(() => {
    ready = true
  })
  await changes.event(event('ended', 2), handle)
  expect(ready).toBe(false)
  await changes.event(event('started', 3), handle)
  await changes.event(event('failed', 1), handle)
  await changes.event(event('ended', 2), handle)
  await changes.event({ kind: 'session.compaction.ended', id: 'persisted', sessionID: id }, async () => 'replayed')
  expect(ready).toBe(false)
  const writing = Promise.withResolvers<void>()
  const second = changes.event(event('ended', 4), () => writing.promise)
  await new Promise(resolve => setImmediate(resolve))
  expect(ready).toBe(false)
  writing.resolve()
  await second
  await context
  expect(ready).toBe(true)
})

test.each(['main', 'child'])(
  'the first context joins a delayed replacement before loading the %s block',
  async sessionID => {
    const root = await scratch('opencode-install')
    const storage = new Map<string, unknown>()
    const open = () => setup(root, storage, 0, { parentOf: id => (id === 'child' ? 'main' : null) })
    let host = await open()
    try {
      await mkdir(join(root, 'docs'))
      await host.tools.get('shift_start')!.execute({ sources: ['docs'] }, { sessionID: 'main' })
      await writeFixture(join(root, '.shift/letter'), LETTER, { session: 'main' })
      const initial = await host.context(sessionID)
      await writeFixture(join(root, 'docs/second.md'), '# New')
      expect(await host.context(sessionID)).toBe(initial)
      await host.notify('session.compaction.started', sessionID)
      await host.send('compaction', { sessionID, system: [] })
      // The first primary hook runs before the event stream reaches the end.
      const first = host.context(sessionID)
      expect(await host.context('unrelated')).toContain('second.md')
      const end = host.notify('session.compaction.ended', sessionID, {}, 'boundary')
      const block = await first
      expect(block).toContain('second.md')
      expect(block).not.toContain('HOLD-THIS')
      if (sessionID === 'main') expect(storage.get('context:main')).toHaveProperty('native')
      else expect(native.latest(root)).toBeUndefined()
      await end
      await host.close()
      host = await open()
      expect(await host.context(sessionID)).toBe(block)
      const next = await host.prompt(sessionID)
      expect(next.includes('HOLD-THIS')).toBe(sessionID === 'main')
      expect(await host.prompt(sessionID)).not.toContain('HOLD-THIS')
      expect(host.synthetic).toEqual([])
    } finally {
      await host.close()
    }
  },
  15000,
)

test('a failed compaction keeps the delivered block and releases the first context', async () => {
  const root = await scratch('opencode-no-replacement')
  const host = await setup(root, new Map())
  try {
    await mkdir(join(root, 'docs'))
    await host.tools.get('shift_start')!.execute({ sources: ['docs'] }, { sessionID: 'main' })
    const initial = await host.context('main')
    await writeFixture(join(root, 'docs/second.md'), '# Later')
    await host.notify('session.compaction.started', 'main')
    const same = host.context('main')
    await host.notify('session.compaction.failed', 'main')
    expect(await same).toBe(initial)
    expect(host.synthetic).toEqual([])
    expect(native.latest(root)).toBeUndefined()
  } finally {
    await host.close()
  }
})

test('a native replacement waits for real input and keeps a separate letter per session', async () => {
  const root = await scratch('opencode-native')
  await mkdir(join(root, '.shift'))
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4')
  await writeFixture(join(root, '.shift/board'), BOARD)
  await writeFixture(join(root, '.shift/letter'), LETTER, { session: 'main' })
  await writeFixture(join(root, '.shift/decisions'), DECISIONS)
  const host = await setup(root, new Map())
  try {
    await host.context('main')
    await host.notify('session.compaction.ended', 'main', {}, 'boundary')
    await host.notify('session.compaction.ended', 'main', {}, 'boundary')
    expect(await host.prompt('other')).not.toContain('HOLD-THIS')
    const first = await host.prompt('main')
    expect(first).toContain('HOLD-THIS')
    await host.enqueue('main', 'input', first)
    expect(await host.prompt('main')).not.toContain('HOLD-THIS')
    expect(host.compacted).toEqual([])
    expect(host.synthetic).toEqual([])
  } finally {
    await host.close()
  }
})

test.each(['promoted', 'stripped', 'cancelled', 'missed cancellation'])('native prompt after server reload: %s', async outcome => {
  const root = await scratch('native-queue')
  await mkdir(join(root, '.shift'))
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4')
  await writeFixture(join(root, '.shift/board'), BOARD)
  await writeFixture(join(root, '.shift/letter'), LETTER, { session: 'main' })
  const storage = new Map()
  const history = new Map<string, OwnerMessage[]>()
  const host = await setup(root, storage, 0, { history })
  const prompt = { text: 'First' }
  try {
    await host.context('main')
    await host.notify('session.compaction.ended', 'main', {}, 'boundary')
    await host.send('prompt', { sessionID: 'main', messageID: 'first', prompt })
    expect(prompt.text).toContain('HOLD-THIS')
    await host.enqueue('main', 'first', prompt.text)
    expect(JSON.stringify(storage.get('context:main'))).not.toContain('HOLD-THIS')
  } finally {
    await host.close()
  }
  if (outcome === 'missed cancellation') storage.get('context:main').nativeOffer.expires = 0
  const again = await setup(root, storage, 0, { history })
  try {
    if (outcome !== 'missed cancellation') {
      expect(await again.prompt('main', 'Other')).not.toContain('HOLD-THIS')
      if (outcome === 'cancelled') await again.notify('session.inbox.cancelled', 'main', { inboxID: 'first' })
      else history.set('main', [ownerMessage('first', outcome === 'stripped' ? 'First' : prompt.text)])
    }
    await again.context('main')
    const next = await again.prompt('main', 'Next')
    expect(next.includes('HOLD-THIS')).toBe(outcome === 'stripped' || outcome === 'cancelled')
    if (outcome === 'missed cancellation') {
      expect(next).toContain('shift_read(name="letter")')
      expect(next).toContain('shift_read(name="board")')
      history.set('main', [ownerMessage('first', prompt.text)])
      await again.context('main')
      expect(await again.prompt('main', 'Delayed promotion')).not.toContain('HOLD-THIS')
    }
    expect(again.synthetic).toEqual([])
  } finally {
    await again.close()
  }
})

test.each(['wait', 'continue'])(
  'an OpenCode prompt arriving during %s carries the letter once without a competing command or wake',
  async after => {
    const root = await scratch('opencode-racing-prompt')
    await mkdir(join(root, '.shift'))
    await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4')
    await writeFixture(join(root, '.shift/board'), BOARD)
    await writeFixture(join(root, '.shift/letter'), LETTER, { session: 'main' })
    await writeFixture(join(root, '.shift/decisions'), DECISIONS)
    const started = Promise.withResolvers<void>()
    const host = await setup(root, new Map(), 0, { onCompact: started.resolve })
    const sessionID = 'main'
    try {
      await host.notify('session.execution.started', sessionID)
      native.seed(root, 'OLDER LETTER', BOARD)
      const args = { after, review: 'updated' }
      await host.tools.get('shift')!.execute(args, { sessionID })
      await host.commands.get('shift')!.execute({ sessionID, prompt: { text: '' } })
      await host.notify('session.execution.succeeded', sessionID)
      await started.promise
      await host.commands.get('unshift')!.execute({ sessionID, prompt: { text: '' } })
      const prompt = { text: 'New owner input', files: [{ uri: 'file:///original.png' }] }
      const incoming = host.send('prompt', { sessionID, prompt, messageID: 'first' })
      await host.notify('session.compaction.ended', sessionID, { reason: 'manual', inputID: 'manual' })
      await incoming
      expect(prompt.text).toMatch(/HOLD-THIS[\s\S]+New owner input/)
      expect(prompt.files).toEqual([{ uri: 'file:///original.png' }])
      expect(host.compacted).toEqual([sessionID])
      expect(host.synthetic.every(row => row.resume === false)).toBe(true)
      expect(native.latest(root)?.about).toContain('description: fixing tests')
      await host.enqueue(sessionID, 'first', prompt.text)
      expect(await host.prompt(sessionID)).not.toContain('HOLD-THIS')
    } finally {
      await host.close()
    }
  },
)

test('a prompt waiting for its role keeps its files and takes priority over automatic continuation', async () => {
  const root = await scratch('opencode-continue-input')
  await mkdir(join(root, '.shift'))
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4')
  await writeFixture(join(root, '.shift/board'), BOARD)
  await writeFixture(join(root, '.shift/letter'), LETTER, { session: 'main' })
  await writeFixture(join(root, '.shift/decisions'), DECISIONS)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let block = false
  const storage = new (class extends Map<string, unknown> {
    override get(key: string) {
      if (block && key === 'role:main') {
        block = false
        entered.resolve()
        return release.promise
      }
      return super.get(key)
    }
  })()
  const host = await setup(root, storage, 0, { onCompact: async () => {} })
  try {
    await host.notify('session.execution.started', 'main')
    await host.tools.get('shift')!.execute({ after: 'continue', review: 'updated' }, { sessionID: 'main' })
    await host.notify('session.execution.succeeded', 'main')
    await expect.poll(() => host.compacted.length).toBe(1)
    block = true
    const input = { text: 'New direction', files: [{ url: 'file:///diagram.png' }] }
    const prompt = host.send('prompt', { sessionID: 'main', messageID: 'first', prompt: input })
    await entered.promise
    await host.notify('session.compaction.ended', 'main', { reason: 'manual', inputID: 'manual' })
    const launches = () => host.synthetic.filter(row => row.resume !== false)
    await expect.poll(() => storage.has('wait:main') || launches().length > 0).toBe(true)
    release.resolve()
    await prompt
    expect(input.text).toContain('New direction')
    expect(input.text.match(/HOLD-THIS/g)).toHaveLength(1)
    expect(input.files).toEqual([{ url: 'file:///diagram.png' }])
    await host.enqueue('main', 'first', input.text)
    expect(await host.prompt('main', 'Next')).not.toContain('HOLD-THIS')
    expect(launches()).toHaveLength(0)
  } finally {
    release.resolve()
    await host.close()
  }
})

test.each(['succeeded', 'interrupted', 'failed', 'unmatched'])(
  'OpenCode only schedules continue after a successful run and matching replacement (%s)',
  async outcome => {
    const root = await scratch('opencode-continue')
    await mkdir(join(root, '.shift'))
    await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4')
    await writeFixture(join(root, '.shift/board'), BOARD)
    await writeFixture(join(root, '.shift/letter'), LETTER, { session: 'main' })
    await writeFixture(join(root, '.shift/decisions'), DECISIONS)
    const host = await setup(root, new Map(), 0, { onCompact: async () => {} })
    try {
      await host.notify('session.execution.started', 'main')
      await host.tools.get('shift')!.execute({ after: 'continue', review: 'updated' }, { sessionID: 'main' })
      await host.notify('session.execution.' + (outcome === 'unmatched' ? 'succeeded' : outcome), 'main')
      const launches = () => host.synthetic.filter(row => row.resume !== false)
      if (outcome === 'unmatched') {
        await expect.poll(() => host.compacted.length).toBe(1)
        await host.notify('session.compaction.ended', 'main', { reason: 'manual' })
        await host.notify('session.inbox.cancelled', 'main', { inboxID: 'manual' })
        await expect.poll(() => native.latest(root)?.state).toBe('unsettled')
        expect(launches()).toHaveLength(0)
      } else if (outcome === 'succeeded') {
        await expect.poll(() => host.compacted.length).toBe(1)
        await host.notify('session.compaction.ended', 'main', { reason: 'manual', inputID: 'unrelated' })
        expect(launches()).toHaveLength(0)
        await host.notify('session.compaction.started', 'main', { reason: 'manual', inputID: 'manual' })
        await host.notify('session.compaction.ended', 'main', { reason: 'manual' })
        await expect.poll(() => launches().length).toBe(1)
        expect(JSON.stringify(launches()[0])).toContain('HOLD-THIS')
        await host.notify('session.execution.succeeded', 'main')
        expect(launches()).toHaveLength(1)
        expect(await host.prompt('main', 'Later input')).not.toContain('HOLD-THIS')
      } else {
        await expect.poll(() => native.latest(root)?.state).toBe('failed')
        expect(host.compacted).toEqual([])
        expect(launches()).toHaveLength(0)
      }
    } finally {
      await host.close()
    }
  },
)

test.each(['manual', 'foreign first', 'closed'])('the active shift needs its own manual result (%s)', async scenario => {
  const root = await scratch('opencode-fill')
  await mkdir(join(root, '.shift'))
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4')
  await writeFixture(join(root, '.shift/board'), BOARD)
  await writeFixture(join(root, '.shift/letter'), LETTER, { session: 'main' })
  await writeFixture(join(root, '.shift/decisions'), DECISIONS)
  const started = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<void>()
  const host = await setup(root, new Map(), 0, {
    onCompact: () => {
      started.resolve()
      return reply.promise
    },
  })
  try {
    await host.notify('session.execution.started', 'main')
    await host.notify('session.step.ended', 'main', { tokens: { input: 80000 } })
    await host.tools.get('shift')?.execute({ after: 'wait', review: 'updated' }, { sessionID: 'main' })
    await host.notify('session.execution.succeeded', 'main')
    if (scenario === 'closed') {
      await host.close()
      for (let i = 0; i < 20 && native.latest(root)?.state === 'pending'; i++) await Bun.sleep(10)
      expect(native.latest(root)?.state).toBe('unsettled')
      return
    }
    await started.promise
    if (scenario === 'foreign first') {
      await host.notify('session.compaction.failed', 'main', { reason: 'manual', inputID: 'other' })
      await host.notify('session.compaction.started', 'main', { reason: 'manual', inputID: 'another' })
      for (let i = 0; i < 2; i++) await host.notify('session.compaction.ended', 'main', { reason: 'manual', text: 'foreign' }, 'other-end')
    }
    await host.notify('session.compaction.started', 'main', { reason: 'manual', inputID: 'manual' })
    await host.notify('session.compaction.ended', 'main', { reason: 'manual', text: 'host'.repeat(2000) })
    reply.resolve()
    for (let i = 0; i < 20 && native.latest(root)?.state === 'pending'; i++) await Bun.sleep(10)
    const saved = native.latest(root)
    expect(saved?.state).toBe('complete')
    expect(saved?.about).toContain('tokens: 80K → 17K')
    expect(host.synthetic).toMatchObject([{ sessionID: 'main', resume: false, delivery: 'steer' }])
    expect(saved?.files['summary.md']).toBeUndefined()
  } finally {
    reply.resolve()
    if (scenario !== 'closed') await host.close()
  }
})

test('a restarted plugin ignores former folder receipts and passes each user message through', async () => {
  const root = await scratch('opencode-restart')
  const begun = await setup(root, new Map())
  await begun.tools.get('shift_start')?.execute({}, { sessionID: 'writer' })
  await begun.close()
  const dir = join(root, '.shift/shifts/20260101-000000')
  const storage = new Map<string, unknown>([
    [
      'wait:reader',
      {
        dir,
        context: 'Obsolete folder letter.',
        held: [{ text: 'Owner words from before restart.', attachments: [{ uri: 'file:///first.png' }] }],
        files: ['letter'],
      },
    ],
    ['pending:writer', { dir, after: 'wait', hold: 'Obsolete Hold.', sessionId: 'writer', at: 1 }],
  ])
  for (const words of ['Owner after upgrade.', 'Owner after restart.']) {
    const restarted = await setup(root, storage)
    try {
      await restarted.context('writer')
      const system: { text: string }[] = []
      await restarted.send('compaction', { sessionID: 'writer', system })
      expect(system.map(part => part.text).join(' ')).not.toContain('Obsolete Hold.')
      expect(await restarted.prompt('writer', words)).toBe(words)
      expect(restarted.compacted).toEqual([])
      const input = { text: words, files: [{ uri: 'file:///current.png' }] }
      await restarted.send('prompt', { sessionID: 'reader', messageID: words, prompt: input })
      const received = input.text
      const expected = words === 'Owner after upgrade.' ? ['file:///first.png', 'file:///current.png'] : ['file:///current.png']
      expect(input.files.map(file => file.uri)).toEqual(expected)
      expect(received.split(words)).toHaveLength(2)
      expect(received).not.toContain('Obsolete folder letter.')
      if (words === 'Owner after upgrade.') expect(received.split('Owner words from before restart.')).toHaveLength(2)
      else expect(received).toBe(words)
      await restarted.enqueue('reader', words, received)
    } finally {
      await restarted.close()
    }
  }
})

test.each(['event', 'history', 'restart', 'receipt retry', 'restart after enqueue', 'restart before context'])(
  'a waiting letter survives lost preparation and is confirmed once by %s',
  async confirmation => {
    const root = await scratch('opencode-wait')
    const sessionID = 'owner'
    const storage = new Map<string, unknown>()
    const history = new Map<string, OwnerMessage[]>()
    let server = await setup(root, storage, 0, { history })
    const reopen = async () => {
      await server.close()
      server = await setup(root, storage, 0, { history })
    }
    const about = '---\ndescription: Admission fixture\nafter: wait\n---'
    const seed = (body: string) => {
      const id = native.query<string>(root, {
        action: 'begin',
        key: body,
        about,
        files: { letter: body, board: 'Current work.' },
      })
      native.query(root, { action: 'finish', id, state: 'complete', about, limit: 30, session: sessionID, wait: true })
      return id
    }
    const waiting = () => native.query<{ id: string }>(root, { action: 'waiting', session: sessionID }).id
    const submit = async (messageID: string, text: string) => {
      const input = { text, files: [{ uri: 'file:///current.png' }], skills: [{ id: 'skill' }], agents: [{ id: 'agent' }] }
      await server.send('prompt', { sessionID, messageID, prompt: input })
      expect(input.skills).toEqual([{ id: 'skill' }])
      expect(input.agents).toEqual([{ id: 'agent' }])
      return input
    }
    try {
      await server.tools.get('shift_start')?.execute({}, { sessionID: 'setup' })
      await writeFixture(join(root, '.shift/workspace-id'), '3ae6434e-2939-48f5-bc7d-f64660177371')
      const letter = 'WAITING PRIVATE LETTER'
      const id = seed(letter)
      storage.set(`wait:${sessionID}`, {
        dir: id,
        context: letter,
        held: [{ text: 'Owner words previously held.', attachments: [{ uri: 'file:///held.png' }] }],
        files: ['letter'],
      })
      const lost = await submit('lost', 'First owner prompt.')
      expect(lost.text).toContain(letter)
      expect(waiting()).toBe(id)
      if (confirmation === 'restart') await reopen()

      const accepted = await submit('accepted', 'Second owner prompt.')
      expect(accepted.text.split(letter)).toHaveLength(2)
      expect(accepted.text.split('Second owner prompt.')).toHaveLength(2)
      expect(accepted.text).toContain('Owner words previously held.')
      expect(accepted.files.map(file => file.uri)).toEqual(['file:///held.png', 'file:///current.png'])
      const enriched = `Plugin prefix\n\n${accepted.text}\n\nPlugin suffix`
      await server.enqueue('other', 'accepted', enriched)
      await server.enqueue(sessionID, 'other', enriched)
      await server.enqueue(sessionID, 'accepted', enriched.replace(letter, ''))
      expect(waiting()).toBe(id)

      if (confirmation === 'receipt retry') {
        const archive = nodeStore.archive
        nodeStore.archive = async (path, input) => {
          if (JSON.parse(input).action === 'received') throw Error('offline')
          return native.run(path, input)
        }
        try {
          await server.enqueue(sessionID, 'accepted', enriched)
          expect(waiting()).toBe(id)
          expect(server.synthetic).toContainEqual(expect.objectContaining({ sessionID, resume: false, delivery: 'steer' }))
        } finally {
          nodeStore.archive = archive
        }
        await reopen()
      } else if (confirmation === 'event' || confirmation === 'restart after enqueue') {
        await server.enqueue(sessionID, 'accepted', enriched)
        expect(waiting()).toBe('')
        if (confirmation === 'restart after enqueue') await reopen()
      } else {
        history.set(sessionID, [ownerMessage('accepted', enriched)])
        if (confirmation === 'restart' || confirmation === 'restart before context') await reopen()
        expect(waiting()).toBe(id)
      }
      const checkStart = async () => {
        const system = await server.context(sessionID)
        const { initial } = native.query<{ initial: string }>(root, { action: 'read', id })
        const start = native.query<{ doctrine: string; continuation: string }>(root, { action: 'context-start', shift: id, initial })
        expect(system).toContain(start.doctrine)
        expect(start.continuation).toContain(letter)
        expect(JSON.stringify(start)).not.toMatch(/owner prompt|Owner words|held.png|Plugin suffix/)
      }
      const contextFirst = ['history', 'restart before context', 'restart after enqueue'].includes(confirmation)
      if (contextFirst) await checkStart()
      const next = await submit('next', 'Third owner prompt.')
      expect(next.text).toBe('Third owner prompt.')
      if (!contextFirst) await checkStart()
      expect(next.files).toEqual([{ uri: 'file:///current.png' }])
      expect(waiting()).toBe('')
      expect(storage.has(`wait:${sessionID}`)).toBe(false)
      expect(server.synthetic.some(message => message.description.includes('went with your message'))).toBe(false)

      const newer = seed('NEWER LETTER')
      const offered = await submit('newer', 'Fourth owner prompt.')
      expect(offered.text).toContain('NEWER LETTER')
      await server.enqueue(sessionID, 'accepted', accepted.text)
      expect(waiting()).toBe(newer)
    } finally {
      await server.close()
    }
  },
)

test('a delayed admission clears only the held input that went with its prompt', async () => {
  const root = await scratch('opencode-held-receipt')
  const sessionID = 'owner'
  const key = `wait:${sessionID}`
  const held = (text: string) => ({ dir: '', context: '', files: [], held: [{ text }] })
  const storage = new Map<string, unknown>([[key, held('Original held input.')]])
  const original = await setup(root, storage)
  const admitted = { text: 'First prompt.' }
  try {
    await original.tools.get('shift_start')?.execute({}, { sessionID: 'setup' })
    await original.send('prompt', { sessionID, messageID: 'first', prompt: admitted })
    expect(admitted.text).toContain('Original held input.')
  } finally {
    await original.close()
  }

  storage.set(key, held('New held input.'))
  const restarted = await setup(root, storage)
  try {
    await restarted.enqueue(sessionID, 'first', admitted.text)
    const next = { text: 'Next prompt.' }
    await restarted.send('prompt', { sessionID, messageID: 'next', prompt: next })
    expect(next.text).toContain('New held input.')
    expect(next.text).not.toContain('Original held input.')
    await restarted.enqueue(sessionID, 'next', next.text)
    expect(storage.has(key)).toBe(false)
  } finally {
    await restarted.close()
  }
})

test('a project that has not started Shift shows one tool, no block and no command, and writes nothing until a chat starts it', async () => {
  const root = await scratch('opencode-cold')
  const server = await setup(root, new Map())
  try {
    expect([...server.tools.keys()]).toEqual(['shift_start'])
    expect(server.commands.size).toBe(0)
    expect(await server.context('reader')).toBe('')
    expect(await server.prompt('reader', 'go')).toBe('go')
    expect(await readdir(root)).toEqual([])
    const started = await server.tools.get('shift_start')?.execute({}, { sessionID: 'reader' })
    expect(started?.content).toContain('the board is empty')
    expect(started?.content).not.toContain('## Working with Shift')
    const first = await server.context('reader')
    expect(first.match(/## Working with Shift/g)).toHaveLength(1)
    expect(await server.context('reader')).toBe(first)
    expect(server.tools.has('shift_record')).toBe(true)
    expect([...server.commands.keys()].sort()).toEqual(['shift', 'shift-tasks', 'unshift'])
  } finally {
    await server.close()
  }
})

test('every open chat follows the project: a start in one activates the others, and removing the records silences them', async () => {
  const root = await scratch('opencode-phase')
  const server = await setup(root, new Map())
  try {
    expect(await server.context('reader')).toBe('')
    await server.tools.get('shift_start')?.execute({}, { sessionID: 'reader' })
    // A chat that opened before the start gets the block and the tools with its next request.
    expect(await server.context('other')).toContain('<shift')
    expect(server.tools.has('shift_record')).toBe(true)
    await rm(join(root, '.shift'), { recursive: true, force: true })
    expect(await server.context('reader')).toBe('')
    expect(await server.context('other')).toBe('')
    expect(server.commands.size).toBe(0)
    // A compaction the project no longer has Shift for gets no instructions, and a prompt no note.
    const system: { text: string }[] = []
    await server.send('compaction', { sessionID: 'reader', system })
    expect(system).toEqual([])
    expect(await server.prompt('reader', 'go')).toBe('go')
    expect(await readdir(root)).toEqual([])
  } finally {
    await server.close()
  }
})

test('a publication that failed is retried whole: both registries are reloaded again while one is out of step', async () => {
  const root = await scratch('opencode-publish')
  // The first two command reloads fail: the one that adds the commands, and the one that puts the tools back.
  const server = await setup(root, new Map(), 2)
  try {
    await server.tools.get('shift_start')?.execute({}, { sessionID: 'reader' })
    expect(await server.context('reader')).toContain('<shift')
    expect([...server.tools.keys()]).toEqual(['shift_start'])
    expect(server.commands.size).toBe(0)
    expect(await server.context('reader')).toContain('<shift')
    expect(server.tools.has('shift_record')).toBe(true)
    expect([...server.commands.keys()].sort()).toEqual(['shift', 'shift-tasks', 'unshift'])
  } finally {
    await server.close()
  }
})

test('a chat that follows a publication another chat has under way waits for it', async () => {
  const root = await scratch('opencode-inflight')
  const control: { fresh?: boolean; gate?: () => Promise<void> } = {}
  const server = await setup(root, new Map(), 0, control)
  try {
    await server.tools.get('shift_start')?.execute({}, { sessionID: 'reader' })
    expect(await server.context('reader')).toContain('<shift')
    await rm(join(root, '.shift'), { recursive: true, force: true })
    let release: (() => void) | undefined
    control.gate = () =>
      new Promise<void>(done => {
        release = done
      })
    const first = server.context('reader')
    for (let turn = 0; turn < 200 && release === undefined; turn++) await new Promise(done => setTimeout(done, 1))
    expect(release).toBeDefined()
    let settled = false
    const second = server.context('other').then(text => {
      settled = true
      return text
    })
    await new Promise(done => setTimeout(done, 20))
    // The second chat's request does not go out while the host still shows the tools of the project before.
    expect(settled).toBe(false)
    release?.()
    expect(await first).toBe('')
    expect(await second).toBe('')
    expect([...server.tools.keys()]).toEqual(['shift_start'])
  } finally {
    await server.close()
  }
})

test('each main chat validates settings and refreshes the shared catalog in a running server', async () => {
  const root = await scratch('new-chat-settings')
  const path = join(root, '.shift/settings.toml')
  const server = await setup(root, new Map())
  try {
    expect(await server.context('first')).toBe('')
    expect([...server.tools.keys()]).toEqual(['shift_start'])
    expect((await server.tools.get('shift_start')?.execute({}, { sessionID: 'first' }))?.content).toContain('the board is empty')
    expect(await server.context('first')).toContain('<shift')
    await writeFixture(path, 'schema_version = 1\nenabled = false\nretired = true\n')
    expect(await server.context('second')).toBe('')
    expect(await server.context('second')).toBe('')
    expect(server.synthetic.filter(row => row.sessionID === 'second' && row.description.includes('explicit upgrade'))).toHaveLength(1)
    const migrated = await readFile(path, 'utf8')
    expect(migrated).toBe('schema_version = 1\nenabled = false\nretired = true\n')
    expect(server.tools.size).toBe(0)
    await writeFixture(path, 'schema_version = 4\nenabled = true\n[docs]\nsources = []')
    expect(await server.context('third')).toContain('<shift')
    expect(server.tools.has('shift')).toBe(true)
    expect(server.tools.has('doc_outline')).toBe(false)
  } finally {
    await server.close()
  }
})

test('a dedicated worker server scopes its first chat and a shared server ignores inherited terminal evidence', async () => {
  const root = await scratch('opencode-terminal')
  const storage = new Map<string, unknown>()
  const terminal = { HC_TERMINAL_ID: process.env.HC_TERMINAL_ID, HC_PARENT: process.env.HC_PARENT }
  Object.assign(process.env, { HC_TERMINAL_ID: 't3', HC_PARENT: 't1' })
  const standalone = ['bun', 'opencode', 'serve', '--stdio', '--port', '0']
  const service = ['bun', 'opencode', 'serve', '--service']
  const worker = await setup(root, storage, 0, { serverArgv: standalone })
  const main = await setup(root, storage, 0, { serverArgv: service })
  try {
    expect(worker.tools.has('shift_start')).toBe(false)
    expect(await worker.prompt('worker', 'Read this.')).toBe('Read this.')
    expect(await worker.context('worker')).toBe('')
    expect(storage.get('role:worker')).toBe('worker')
    expect(await readdir(root)).not.toContain('.shift')
    const start = main.tools.get('shift_start')
    if (!start) throw new Error('Missing shift_start on the shared server')
    await expect(start.execute({}, { sessionID: 'worker' })).rejects.toThrow('Only the main')
    await start.execute({}, { sessionID: 'main' })
    await mkdir(join(root, 'docs'))
    await writeFixture(join(root, 'docs', 'a.md'), '---\ndescription: Reference\n---\n# A\n')
    await writeFixture(join(root, '.shift', 'settings.toml'), 'schema_version = 4\n[docs]\nsources = ["docs"]\n')
    await writeFixture(join(root, '.shift', 'map'), '# Existing terminal map')
    replaceInitialOwner(root, '# Terminal rule\n- Terminal policy\n  Permanent')
    expect(await worker.prompt('worker', 'Read it again.')).toBe('Read it again.')
    const restarted = await setup(root, storage, 0, { serverArgv: service })
    try {
      const tools = Object.fromEntries([...restarted.tools.keys(), 'external'].map(name => [name, {}]))
      const system: unknown[] = []
      await restarted.send('context', { sessionID: 'worker', tools, system })
      expect(system).toEqual([{ type: 'text', text: expect.stringContaining('# Existing terminal map') }])
      expect(JSON.stringify(system)).toContain('# Terminal rule')
      expect(Object.keys(tools).sort()).toEqual(['doc_outline', 'docs_mentioning', 'external', 'shift_read'])
      await expect(restarted.tools.get('shift_record')?.execute({ action: 'list' }, { sessionID: 'worker' })).rejects.toThrow(
        'Only the main',
      )
      expect((await restarted.tools.get('doc_outline')?.execute({ path: 'docs/a.md' }, { sessionID: 'worker' }))?.content).toContain(
        'docs/a.md',
      )
      expect(await restarted.context('main')).toContain('<shift')
      const tasks = restarted.commands.get('shift-tasks')
      if (!tasks) throw new Error('Missing shift-tasks before the first prompt')
      await tasks.execute({ sessionID: 'fresh', prompt: { text: '' } })
    } finally {
      await restarted.close()
    }
  } finally {
    await worker.close()
    await main.close()
    for (const [name, value] of Object.entries(terminal)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
})

test('without a terminal, context progress uses the smaller reported window', async () => {
  const root = await scratch('opencode-progress')
  await mkdir(join(root, '.shift'))
  await writeFixture(join(root, '.shift/board'), BOARD)
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4\n[hints]\nprogress = true\n')
  const host = await setup(root, new Map(), 0, { window: 200_000, input: 300_000 })
  try {
    const prompt = async (input: number) => {
      await host.notify('session.step.ended', 'main', { tokens: { input } })
      return host.prompt('main')
    }
    expect(await prompt(20_000)).not.toContain('Context estimate:')
    expect(await prompt(70_000)).toContain('~130K tokens left in the reported window')
    expect(await prompt(70_000)).not.toContain('Context estimate:')
    // An unconfirmed default buffer is only a scheduling estimate.
    expect(await prompt(135_999)).not.toContain('save your working letter now')
    const reminder = await prompt(136_000)
    expect(reminder).toContain('automatic threshold is unknown')
    expect(reminder).toContain('save your working letter now')
  } finally {
    await host.close()
  }
})

test.each(['cancel', 'stripped', 'accepted', 'reload', 'lost cancellation', 'delayed admission'])(
  'only one queued input carries the unfinished wait notice (%s)',
  async outcome => {
    const root = await scratch('startup-wait')
    const sessionID = 'reader'
    const storage = new Map<string, unknown>()
    const history = new Map<string, OwnerMessage[]>()
    let host = await setup(root, storage, 0, { history })
    const submit = async (messageID: string) => {
      const prompt = { text: 'Check' }
      await host.send('prompt', { sessionID, messageID, prompt })
      return prompt.text
    }
    try {
      await host.tools.get('shift_start')!.execute({}, { sessionID: 'other' })
      const saved = native.query<string>(root, {
        action: 'begin',
        key: 'old',
        about: '---\nafter: wait\nresult: pending\n---',
        files: { board: BOARD, letter: 'Hidden body' },
      })
      expect(saved).toBe('s-0000000000000001')
      const id = 's-1'
      const first = await submit('one')
      expect(first).toContain(id)
      expect(first).not.toContain('Hidden body')
      expect(await submit('two')).not.toContain(id)
      await host.enqueue(sessionID, 'one', outcome === 'stripped' ? 'Check' : first)
      if (outcome === 'reload' || outcome === 'lost cancellation') {
        await host.close()
        host = await setup(root, storage, 0, { history })
        expect(await submit('three')).not.toContain(id)
      }
      if (outcome === 'lost cancellation' || outcome === 'delayed admission' || outcome === 'reload') {
        onTestFinished(() => setSystemTime())
        setSystemTime(Date.now() + 15_000)
      }
      if (outcome === 'cancel') await host.notify('session.inbox.cancelled', sessionID, { inboxID: 'one' })
      if (outcome === 'accepted' || outcome === 'reload') history.set(sessionID, [ownerMessage('one', first)])
      await host.context(sessionID)
      expect((await submit('last')).includes(id)).toBe(['cancel', 'stripped', 'lost cancellation'].includes(outcome))
    } finally {
      await host.close()
    }
  },
)

test('only the first user input can offer another chat’s letter, even across a context reset and reload', async () => {
  const root = await scratch('missed-restore')
  const storage = new Map<string, unknown>()
  let host = await setup(root, storage)
  try {
    await host.tools.get('shift_start')?.execute({}, { sessionID: 'original' })
    expect(await host.prompt('already-here')).not.toContain('action="take"')
    const about = '---\nafter: wait\nresult: shifted\n---'
    const id = native.query<string>(root, {
      action: 'begin',
      key: 'old',
      about,
      files: { board: BOARD, letter: 'No automatic text' },
    })
    native.query(root, { action: 'finish', id, session: 'original', state: 'complete', about, limit: 10, wait: true })
    expect(await host.prompt('already-here')).not.toContain('action="take"')
    const hint = await host.prompt('fresh')
    expect(hint).toContain(`action="take", id="s-1"`)
    expect(hint).not.toContain('No automatic text')
    await host.notify('session.compaction.ended', 'fresh')
    await host.close()
    host = await setup(root, storage)
    expect(await host.prompt('fresh')).not.toContain('action="take"')
    const history = host.tools.get('shift_history')
    const result = await history?.execute({ action: 'take', id: 's-1' }, { sessionID: 'fresh' })
    expect(result?.content).toContain('<letter shift="s-1">')
    expect(result?.content).toContain('No automatic text')
    expect(await host.prompt('original')).toContain('No automatic text')
  } finally {
    await host.close()
  }
}, 20000)

async function reminderSession() {
  const root = await scratch('main-admit')
  await mkdir(join(root, '.shift'))
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4')
  await writeFixture(join(root, '.shift/board'), BOARD)
  await writeFixture(join(root, '.shift/decisions'), DECISIONS)
  const sessionID = 'main'
  const history = new Map<string, OwnerMessage[]>()
  const storage = new Map<string, unknown>()
  const host = await setup(root, storage, 0, { window: 200_000, history })
  onTestFinished(() => {
    setSystemTime()
    return host.close()
  })
  const submit = async (messageID: string, prompt = { text: 'go' }) => {
    await host.send('prompt', { sessionID, messageID, prompt })
    return prompt.text
  }
  const result = async () => {
    const call = {
      sessionID,
      id: 'reading',
      tool: 'read',
      input: {},
      status: 'completed',
      result: { content: 'ok', metadata: { path: 'a' } },
    }
    await host.send('execute.before', call)
    await host.send('execute.after', call)
    return call.result
  }
  const tool = async () => JSON.stringify((await result()).content)
  const measure = (input: number) => host.notify('session.step.ended', sessionID, { tokens: { input } })
  await measure(10_000)
  await host.prompt(sessionID)
  await measure(170_000)
  return {
    root,
    sessionID,
    history,
    storage,
    submit,
    tool,
    result,
    synthetic: host.synthetic,
    measure,
    enqueue: (id: string, text: string) => host.enqueue(sessionID, id, text),
    cancel: (inboxID: string) => host.notify('session.inbox.cancelled', sessionID, { inboxID }),
    promote: (text: string) => history.set(sessionID, [ownerMessage('one', text)]),
    context: () => host.context(sessionID),
  }
}

test('a visible prompt carries its own reminder without asking the runner for another response', async () => {
  const h = await reminderSession()
  const first = await h.submit('one')
  await h.enqueue('one', first)
  h.promote(first)
  await h.context()
  expect(first.match(/save your working letter now/g)).toHaveLength(1)
  expect(h.synthetic).toEqual([])
  expect(await h.tool()).not.toContain('save your working letter now')
})

test('a restart recognizes the save reminder on an admitted prompt', async () => {
  const h = await reminderSession()
  const text = await h.submit('one')
  await h.enqueue('one', text)
  h.promote(text)
  await h.context()
  const resumed = await setup(h.root, h.storage, 0, { window: 200_000, history: h.history })
  try {
    await resumed.notify('session.step.ended', h.sessionID, { tokens: { input: 172_000 } })
    expect((await resumed.tools.get('shift_status')!.execute({}, { sessionID: h.sessionID })).content).toContain('already given at 170K')
    await resumed.notify('session.step.ended', h.sessionID, { tokens: { input: 195_000 } })
    expect(await resumed.prompt(h.sessionID)).not.toContain('save your working letter now')
  } finally {
    await resumed.close()
  }
})

test('a record change observed before a tool precedes its reminder in the same result', async () => {
  const h = await reminderSession()
  await writeFixture(join(h.root, '.shift/decisions'), DECISIONS + '\n- Changed\n  Permanent')
  const content = await h.tool()
  expect(content).toMatch(/decisions.*save your working letter now/)
  expect(h.synthetic).toEqual([])
})
test('a tool reminder stays in the result and notifies only the active terminal without an inbox item', async () => {
  const h = await reminderSession()
  const result = await h.result()
  expect(JSON.stringify(result.content).match(/save your working letter now/g)).toHaveLength(1)
  expect(result.metadata.path).toBe('a')
  expect(h.synthetic).toEqual([])
  const notices: string[] = []
  let notify!: (event: unknown) => void
  await tui.setup({
    client: {},
    data: { listen: (listener: typeof notify) => (notify = listener) },
    ui: {
      router: { current: () => ({ type: 'session', sessionID: h.sessionID }) },
      toast: { show: ({ message }: { message: string }) => notices.push(message) },
    },
  } as never)
  const complete = (sessionID: string, metadata: object) =>
    notify({ details: { type: 'session.tool.success', data: { sessionID, metadata } } })
  complete('other', result.metadata)
  complete(h.sessionID, {})
  expect(notices).toEqual([])
  complete(h.sessionID, result.metadata)
  expect(notices).toEqual([expect.stringContaining('to the agent — Shift hint:')])
  expect(await h.tool()).not.toContain('save your working letter now')
  expect(await h.submit('one')).not.toContain('save your working letter now')
})

test.each(['cancel', 'accept', 'delayed enqueue', 'cancel after delayed enqueue'])(
  'a queued main reminder belongs to one message (%s)',
  async outcome => {
    const h = await reminderSession()
    const first = await h.submit('one')
    expect(first).toContain('save your working letter now')
    const delayed = outcome.includes('delayed')
    if (!delayed) await h.enqueue('one', first)
    const second = await h.submit('two')
    expect(second).not.toContain('save your working letter now')
    if (delayed) await h.enqueue('one', first)
    await h.enqueue('two', second)
    await h.cancel('two')
    setSystemTime(Date.now() + 15_000)
    expect(await h.tool()).not.toContain('save your working letter now')
    await h.measure(175_000)
    const cancelled = outcome.startsWith('cancel')
    if (!cancelled) {
      h.promote(first)
      await h.context()
    }
    await h.cancel('one')
    expect((await h.tool()).includes('save your working letter now')).toBe(cancelled)
    expect(await h.tool()).not.toContain('save your working letter now')
    expect(await h.submit('three')).not.toContain('save your working letter now')
  },
)

test.each(['abandoned', 'missed enqueue', 'stripped'])('a tool rechecks an unconfirmed main reminder (%s)', async outcome => {
  const h = await reminderSession()
  const first = await h.submit('one')
  expect(first).toContain('save your working letter now')
  expect(await h.tool()).not.toContain('save your working letter now')
  if (outcome === 'stripped') await h.enqueue('one', 'go')
  else {
    if (outcome === 'missed enqueue') h.promote(first)
    setSystemTime(Date.now() + 15_000)
  }
  expect((await h.tool()).includes('save your working letter now')).toBe(outcome !== 'missed enqueue')
  await h.cancel('one')
  expect(await h.tool()).not.toContain('save your working letter now')
})

test('a failed history check cannot release a reminder that reached the session without an enqueue event', async () => {
  const h = await reminderSession()
  const first = await h.submit('one')
  expect(first).toContain('save your working letter now')
  h.promote(first)
  setSystemTime(Date.now() + 15_000)
  const get = h.history.get.bind(h.history)
  let reads = 0
  h.history.get = key => {
    if (++reads === 1) throw Error('History unavailable')
    return get(key)
  }
  expect(await h.tool()).not.toContain('save your working letter now')
  expect(reads).toBe(1)
  expect(await h.tool()).not.toContain('save your working letter now')
  expect(reads).toBe(2)
  await h.cancel('one')
  expect(await h.tool()).not.toContain('save your working letter now')
})

test('a failed wait offer releases the reminder for a tool and preserves the letter', async () => {
  const h = await reminderSession()
  const about = '---\ndescription: Admission fixture\nafter: wait\n---'
  const id = native.query<string>(h.root, {
    action: 'begin',
    key: 'wait',
    about,
    files: { letter: LETTER, board: BOARD },
  })
  native.query(h.root, { action: 'finish', id, state: 'complete', about, limit: 30, session: h.sessionID, wait: true })
  const set = h.storage.set.bind(h.storage)
  h.storage.set = (key, value) => {
    if (key === 'wait-offers:' + h.sessionID) {
      h.storage.set = set
      throw Error('Cannot save offer')
    }
    return set(key, value)
  }
  const prompt = { text: 'go' }
  await expect(h.submit('one', prompt)).rejects.toThrow('Cannot save offer')
  expect(prompt).toEqual({ text: 'go' })
  await h.measure(175_000)
  expect(await h.tool()).toContain('save your working letter now')
  expect(await h.tool()).not.toContain('save your working letter now')
  const next = await h.submit('two')
  expect(next).toContain(LETTER.trim())
  expect(next).not.toContain('save your working letter now')
})

test('a main reminder can enter history without its neighboring record notice', async () => {
  const h = await reminderSession()
  await writeFixture(join(h.root, '.shift/decisions'), DECISIONS + '\n- Changed\n  Permanent')
  const first = await h.submit('one')
  expect(first).toContain('`decisions` changed')
  const hint = first.slice(first.lastIndexOf('<shift note='))
  expect(hint).toContain('save your working letter now')
  expect(hint).not.toContain('`decisions` changed')
  await h.enqueue('one', hint)
  h.promote(hint)
  await h.context()
  expect(h.synthetic).toEqual([])
  const result = await h.tool()
  expect(result).not.toContain('save your working letter now')
  expect(result).toContain('`decisions` changed')
  expect(await h.tool()).not.toContain('`decisions` changed')
})
test.each(['cancel', 'missed cancellation', 'promoted'])(
  'a worker retries lost notices and remembers accepted changes: %s',
  async outcome => {
    const root = await scratch('worker-link')
    const history = new Map<string, OwnerMessage[]>()
    const storage = new Map<string, unknown>()
    const open = () => setup(root, storage, 0, { parentOf: id => (id === 'child' ? 'main' : null), history })
    let host = await open()
    try {
      await host.tools.get('shift_start')!.execute({}, { sessionID: 'main' })
      const document = 'docs/guide.md'
      await mkdir(join(root, 'docs'), { recursive: true })
      await writeFixture(join(root, document), '# Guide')
      const fields = {
        id: 'new',
        places: [{ path: document }],
        detach: [],
        replacement: EDIT_NOTE,
        settings: await readFile(join(root, '.shift/settings.toml'), 'utf8'),
      }
      const { revision } = native.query<{ revision: string }>(root, { ...fields, action: 'annotation-preview' })
      const { id } = native.query<{ id: string }>(root, { ...fields, action: 'annotation-save', revision })
      await host.context('child')
      const run = async (messageID: string) => {
        const prompt = { text: 'go' }
        await host.send('prompt', { sessionID: 'child', messageID, prompt })
        return prompt.text
      }
      await rm(join(root, document))
      const duringAdmission = async () => {
        const call = { sessionID: 'child', tool: 'read', input: {}, status: 'completed', result: { content: 'ok' } }
        await host.send('execute.after', call)
        expect(JSON.stringify(call.result)).not.toContain('sources need review')
      }
      const first = await run('one')
      expect(first).toContain(id + ' — sources need review')
      await host.enqueue('child', 'one', first)
      onTestFinished(() => setSystemTime())
      setSystemTime(Date.now() + 60_000)
      await duringAdmission()
      if (outcome === 'cancel') await host.notify('session.inbox.cancelled', 'child', { inboxID: 'one' })
      else {
        await host.close()
        if (outcome === 'promoted') history.set('child', [ownerMessage('one', first)])
        host = await open()
        await host.context('child')
        if (outcome === 'promoted') {
          expect(await run('two')).toBe('go')
          return
        }
      }
      const retry = await run('two')
      expect(retry).toContain(id + ' — sources need review')
      await host.enqueue('child', 'two', retry)
      await duringAdmission()
      history.set('child', [ownerMessage('two', retry)])
      expect(await run('three')).toBe('go')
      await writeFixture(join(root, document), '# Guide')
      const restored = await run('four')
      expect(restored).toContain('sources match again')
      history.set('child', [ownerMessage('four', restored)])
      expect(await run('five')).toBe('go')
    } finally {
      await host.close()
    }
  },
)

test('a cancelled worker prompt leaves the notice for a retry or the active tool', async () => {
  const root = await scratch('worker-admit')
  const storage = new Map<string, unknown>()
  const history = new Map<string, OwnerMessage[]>()
  const host = await setup(root, storage, 0, { parentOf: id => (id === 'child' ? 'main' : null), history })
  try {
    await host.tools.get('shift_start')!.execute({}, { sessionID: 'main' })
    replaceInitialOwner(root, 'First')
    const before = await host.context('child')
    const run = async (messageID: string) => {
      const prompt = { text: 'go' }
      await host.send('prompt', { sessionID: 'child', messageID, prompt })
      return prompt.text
    }
    replaceInitialOwner(root, 'Second')
    const change = await run('one')
    expect(change).toContain('decisions')
    expect(change).not.toContain('Second')
    await host.enqueue('child', 'one', change)
    await host.notify('session.inbox.cancelled', 'child', { inboxID: 'one' })
    const call = { sessionID: 'child', tool: 'read', input: {}, status: 'completed', result: { content: 'ok' } }
    await host.send('execute.after', call)
    expect(JSON.stringify(call.result)).toContain('decisions')
    expect(await run('two')).toBe('go')
    replaceInitialOwner(root, 'Third')
    expect(await run('three')).toContain('decisions')
    history.set('child', [ownerMessage('four', await run('four'))])
    expect(await run('five')).toBe('go')
    expect(await host.context('child')).toBe(before)
  } finally {
    await host.close()
  }
})

test('a shared service ignores launch overrides and checks role changes and fork origins before each direct call', async () => {
  const root = await scratch('profile-service')
  const storage = new Map<string, unknown>()
  const previous = process.env.SHIFT_PROFILE
  process.env.SHIFT_PROFILE = 'sub'
  try {
    const host = await setup(root, storage, 0, {
      serverArgv: ['opencode', 'serve', '--service'],
      sourceOf: id => (id === 'fork' ? 'original' : undefined),
    })
    try {
      expect(host.tools.has('shift_start')).toBe(true)
      await host.prompt('original')
      storage.set('role:original', 'worker')
      for (const sessionID of ['original', 'fork']) {
        await expect(host.tools.get('shift_start')!.execute({}, { sessionID })).rejects.toThrow('Only the main')
      }
      expect(storage.get('role:fork')).toBe('worker')
      expect(await readdir(root)).not.toContain('.shift')
    } finally {
      await host.close()
    }
  } finally {
    if (previous === undefined) delete process.env.SHIFT_PROFILE
    else process.env.SHIFT_PROFILE = previous
  }
})

test('a session restricted while opening cannot return a main block or run a main tool', async () => {
  const root = await scratch('role-change')
  const storage = new Map<string, unknown>()
  const host = await setup(root, storage)
  try {
    await host.tools.get('shift_start')!.execute({}, { sessionID: 'initial' })
    await host.context('initial')
    replaceInitialOwner(root, '- Private marker\n  Permanent main\n- Shared marker\n  Permanent worker')
    const get = storage.get.bind(storage)
    storage.get = key => {
      if (key.startsWith('context:')) storage.set('role:' + key.slice('context:'.length), 'worker')
      return get(key)
    }
    const system: { text: string }[] = []
    const tools = Object.fromEntries([...host.tools.keys()].map(name => [name, {}]))
    await host.send('context', { sessionID: 'opening', system, tools })
    expect(tools).not.toHaveProperty('shift_record')
    expect(JSON.stringify(system)).toContain('Shared marker')
    expect(JSON.stringify(system)).not.toContain('Private marker')
    await expect(host.tools.get('shift_guide')!.execute({}, { sessionID: 'calling' })).rejects.toThrow('Only the main')
    await host.commands.get('shift')!.execute({ sessionID: 'command', prompt: { text: 'now' } })
    expect(host.synthetic).toEqual([])
    const summary: unknown[] = []
    await host.send('compaction', { sessionID: 'compacting', system: summary })
    expect(summary).toEqual([])
  } finally {
    await host.close()
  }
})

type LimitHandlers = {
  begin(input: unknown): Promise<unknown>
  report(input: unknown): Promise<unknown>
}

test('only a current ticket for this session, model and window can supply a threshold', () => {
  let now = 0
  const limits = sessionLimits(() => now)
  const begin = () => limits.begin('main', 'model')
  const report = (ticket: unknown, threshold = 140_000) =>
    limits.report({ sessionID: 'main', ticket, model: 'model', window: 200_000, threshold })
  const read = () => limits.read('main', 'model', 200_000)
  const first = begin()
  expect(begin()).toBeNull()
  now += 10_000
  expect(report(first)).toBe(false)
  const current = begin()
  expect(report(first)).toBe(false)
  expect(report(current)).toBe(true)
  expect(report(current, 120_000)).toBe(false)
  expect(limits.read('another', 'model', 200_000)).toBeUndefined()
  expect(read()).toBe(140_000)
  now += 300_000
  expect(read()).toBeUndefined()
  expect(report(begin(), 200_001)).toBe(false)
  expect(report(begin())).toBe(true)
  expect(limits.read('main', 'model', 150_000)).toBeUndefined()
  expect(limits.read('main', 'old', 200_000)).toBeUndefined()
  expect(read()).toBe(140_000)
})

test('slow model lookups cannot use an old window or displace a newer terminal report', async () => {
  const root = await scratch('opencode-late-limits')
  await mkdir(join(root, '.shift'))
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4')
  await writeFixture(join(root, '.shift/board'), BOARD)
  let handlers!: LimitHandlers
  const control = {
    model: 'first',
    window: 1_000_000,
    beforeList: undefined as (() => Promise<void>) | undefined,
    beforeSession: undefined as (() => Promise<void>) | undefined,
    rpc: {
      register: async (_: unknown, methods: LimitHandlers) => {
        handlers = methods
      },
    },
  }
  const host = await setup(root, new Map(), 0, control)
  const sessionID = 'main'
  const status = async () => (await host.tools.get('shift_status')?.execute({}, { sessionID }))?.content
  try {
    await host.notify('session.step.ended', sessionID, { tokens: { input: 10_000 } })
    await host.prompt(sessionID)
    control.model = 'old'
    control.window = 200_000
    await host.notify('session.model.selected', sessionID)
    const listing = Promise.withResolvers<void>()
    const getting = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    control.beforeList = () => {
      listing.resolve()
      return release.promise
    }
    const pending = status()
    await listing.promise
    control.beforeList = undefined
    control.beforeSession = () => {
      getting.resolve()
      return release.promise
    }
    const delayed = handlers.begin({ sessionID })
    await getting.promise
    control.beforeSession = undefined
    control.model = 'new'
    control.window = 300_000
    await host.notify('session.model.selected', sessionID)
    const ticket = await handlers.begin({ sessionID })
    const model = JSON.stringify(['test', 'new'])
    expect(await handlers.report({ sessionID, ticket, model, window: 300_000, threshold: 210_000 })).toBe(true)
    release.resolve()
    expect(await delayed).toBeNull()
    expect(await pending).not.toContain('200K window')
    expect(await status()).toContain('by itself at 210K')
    expect(await status()).toContain('Shift Full + Exp.')
    expect(await handlers.begin({ sessionID })).toBeNull()
  } finally {
    await host.close()
  }
})

test('terminals share a session report and refresh after settings or model changes in either event order', async () => {
  const root = await scratch('opencode-limits')
  await mkdir(join(root, '.shift'))
  await writeFixture(join(root, '.shift/settings.toml'), 'schema_version = 4')
  await writeFixture(join(root, '.shift/board'), BOARD)
  let handlers!: LimitHandlers
  const control = {
    window: 300_000,
    input: 200_000,
    output: 150_000,
    model: 'one',
    rpc: {
      register: async (_: unknown, methods: LimitHandlers) => {
        handlers = methods
      },
    },
    parentOf: (id: string) => (id === 'child' ? 'main' : null),
  }
  const host = await setup(root, new Map(), 0, control)
  const sessionID = 'main'
  const location = { directory: root }
  let model = 'one'
  let enabled = true
  let trigger = 160_000
  let queries = 0
  let pause: Promise<void> | undefined
  let released!: () => void
  const status = async () => (await host.tools.get('shift_status')?.execute({}, { sessionID }))?.content
  const listen = new Set<(event: unknown) => void>()
  const client = {
    rpc: () => handlers,
    config: {
      get: async (request: unknown) => {
        expect(request).toEqual({ location })
        return [true, enabled].map(auto => ({ type: 'document', info: { compaction: { auto } } }))
      },
    },
    experimental: {
      session: {
        contextUsage: async (request: unknown) => {
          expect(request).toEqual({ sessionID, includeText: false })
          queries++
          const window = { model: { providerID: 'test', id: model }, limit: control.input, compactionTrigger: trigger }
          await pause
          return { sessionID, window }
        },
      },
    },
  }
  const terminal = () =>
    tui.setup({
      client,
      data: {
        session: { get: () => ({ location }) },
        listen: (fn: (event: unknown) => void) => {
          listen.add(fn)
          return () => listen.delete(fn)
        },
      },
      ui: { router: { current: () => ({ type: 'session', sessionID }) } },
    } as never)
  const update = async (name: string) => {
    for (const fn of listen) fn({ details: { type: name, data: { sessionID } } })
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  try {
    await host.notify('session.step.ended', sessionID, { tokens: { input: 10_000 } })
    await host.prompt(sessionID)
    expect(await status()).toContain('automatic threshold is unknown')
    expect(await status()).toContain('Estimated input budget for reminders: 150K')
    expect(await status()).toContain('Save reminder at 120K')
    expect(await handlers.begin({ sessionID: 'child' })).toBeNull()
    const first = await terminal()
    const second = await terminal()
    await update('session.step.ended')
    expect(await status()).toContain('by itself at 160K')
    expect(await status()).toContain('Save reminder at 147K')
    expect(await status()).not.toContain('Estimated input budget')
    expect(queries).toBe(1)
    await host.notify('config.updated', sessionID)
    expect(await status()).toContain('automatic threshold is unknown')
    enabled = false
    await update('config.updated')
    expect(await status()).toContain('replacement is off')
    expect(await status()).toContain('Save reminder at 160K')
    enabled = true
    await update('config.updated')
    await host.notify('config.updated', sessionID)
    trigger = 140_000
    await update('session.step.ended')
    expect(await status()).toContain('by itself at 140K')
    control.model = 'two'
    await host.notify('session.model.selected', sessionID)
    await update('session.model.selected')
    expect(await status()).toContain('automatic threshold is unknown')
    model = 'two'
    await update('session.step.ended')
    expect(await status()).toContain('by itself at 140K')
    await host.notify('config.updated', sessionID)
    pause = new Promise<void>(resolve => {
      released = resolve
    })
    await update('config.updated')
    await host.notify('config.updated', sessionID)
    pause = undefined
    trigger = 120_000
    await update('config.updated')
    released()
    expect(await status()).toContain('by itself at 120K')
    const tokens = { input: 94_400, cache: { read: 9_000, write: 1_000 }, output: 4_000, reasoning: 1_999 }
    await host.notify('session.step.ended', sessionID, { tokens })
    expect(await host.prompt(sessionID)).not.toContain('save your working letter now')
    await host.notify('session.step.ended', sessionID, { tokens: { ...tokens, reasoning: 2_000 } })
    expect(await host.prompt(sessionID)).toContain('save your working letter now')
    if (typeof first === 'function') await first()
    if (typeof second === 'function') await second()
    expect(listen.size).toBe(0)
  } finally {
    await host.close()
  }
})
