// OMP rebinds the extension to each native agent. Keep the host contract small
// so the shared package needs neither pi runtime to load the other one's entry.
import {
  acknowledgeWorkerWrite,
  acknowledgeWrite,
  afterTool,
  atPrompt,
  beforeTool,
  checkpointChanged,
  type Courier,
  documentRead,
  FRESH_GAUGE,
  FRESH_LOOKS,
  fromRoot,
  type Gauge,
  gaugeStatus,
  hintOptions,
  initialMap,
  isSaved,
  letGoGauge,
  type Level,
  type Looks,
  MAIN_SHIFT_TOOLS,
  mapCheckpoint,
  mayUseShiftTool,
  measuredThreshold,
  MEMORY_ONLY,
  type MemoryPorts,
  nestedResult,
  normalizeReadInput,
  type Note,
  observeContext,
  observeStart,
  OMP_SEPARATE_SHIFT,
  ompAccess,
  type Project,
  readSuggestions,
  type Receipt,
  registerShift,
  renderSessionFiles,
  replacedWatch,
  RESUME_COMMAND,
  RESUME_DESCRIPTION,
  resumeGo,
  resumeWithInput,
  sessionDoctrine,
  sessionFiles,
  SHIFT_COMMAND,
  SHIFT_NOW,
  SHIFT_NOW_DESCRIPTION,
  type ShiftRole,
  startSession,
  startWithCounts,
  type Suggestions,
  type SupportLevel,
  taskCounts,
  TASKS_COMMAND,
  TASKS_DESCRIPTION,
  tasksView,
  TOOL,
  TOOLS,
  WAIT_ONLY,
  WorkerBatch,
  type WorkerMemory,
  type WorkerWatch,
} from '../../core/src/index'
import { type CompactEvent, type CompactOptions, type Entry, OmpTurn, type Stop } from './omp-turn'
import { projectAt, startupPort, toolPath } from './store'

type Block = { level?: SupportLevel; root: string; doctrine: string; files: string | null }
const blockEntry = 'shift:main-block'
const checkpointEntry = 'shift:checkpoint'
const workerEntry = 'shift:worker-memory'
const suggestionEntry = 'shift:document-receipts'
const note = (content: string) => (content ? { message: { customType: 'shift', content, display: false } } : {})

export type Context = {
  toolContext?: { toolCall?: { toolCalls: readonly { name: string }[] } }
  compact?(options: CompactOptions): Promise<void>
  isIdle(): boolean
  hasPendingMessages(): boolean
  cwd: string
  mode: string
  agent: { kind: 'main' | 'sub'; name?: string }
  sessionManager: { getCwd?(): string; getSessionId(): string; getEntries(): readonly Entry[]; getBranch(): readonly Entry[] }
  model?: { provider: string; id: string }
  getContextBreakdown?(): Promise<{ contextWindow: number; thresholdTokens?: number } | undefined>
  getContextUsage(): { tokens: number; contextWindow: number } | undefined
  ui: { notify(text: string, level: Level): void }
}
type Call = { toolName: string; toolCallId: string; input: Record<string, unknown>; parentToolCallId?: string }
type Events = {
  session_clear: unknown
  session_start: unknown
  session_switch: { reason?: string }
  session_tree: { newLeafId?: string; oldLeafId?: string; summaryEntry?: unknown }
  session_branch: unknown
  session_compact: CompactEvent
  session_stop: Stop
  session_shutdown: unknown
  agent_end: { willContinue?: boolean }
  input: { source: string }
  before_agent_start: { prompt?: string; systemPrompt: string[]; reason?: string }
  context: { messages: readonly unknown[] }
  tool_call: Call
  tool_result: Call & { isError: boolean }
  tool_execution_end: { toolCallId: string }
}
export interface OmpPort {
  sendUserMessage?(text: string, options: { attribution: 'agent'; deliverAs: 'aside' | 'followUp' }): Promise<void>
  on<K extends keyof Events>(event: K, handler: (event: Events[K], ctx: Context) => Promise<unknown>): void
  registerTool(tool: {
    name: string
    label: string
    description: string
    parameters: object
    strict: false
    defaultInactive: boolean
    loadMode: 'essential'
    execute(id: string, args: Record<string, unknown>, signal: AbortSignal | undefined, update: unknown, ctx: Context): Promise<unknown>
  }): void
  registerCommand(name: string, command: { description: string; handler: (args: string, ctx: Context) => Promise<void> }): void
  getActiveTools(): string[]
  setActiveTools(names: string[]): Promise<void>
  appendEntry(name: string, data: unknown): void
}

const ours = new Set(TOOLS.map(tool => tool.name))
const marker = 'shift:worker'
const identity = (ctx: Context) => 'omp:' + ctx.sessionManager.getSessionId()
const child = (ctx: Context) => ctx.agent.kind === 'sub'
// The host initializes native task agents in print mode, even in a TUI.
const supported = (ctx: Context) => ctx.mode === 'tui' || child(ctx)

export default function shift(omp: OmpPort) {
  let role: ShiftRole = 'unverified'
  let session = ''
  let root = ''
  let enabled = false
  let block: Block | undefined
  let looks: Looks = FRESH_LOOKS
  let gauge: Gauge = FRESH_GAUGE
  let turn: OmpTurn | undefined
  let generation = 0
  let restricted = false
  let editShared = false
  let level: SupportLevel = 1
  let resume: { text: string; saved: Awaited<ReturnType<typeof resumeWithInput>> } | undefined
  let delivered: (() => Promise<void>) | undefined
  let revived = false
  let wakeNotes: { at: number; text: string }[] = []
  let memory: WorkerMemory | undefined
  let carried: Suggestions | undefined
  let carriedWorker: WorkerWatch | undefined
  let workerBatch = new WorkerBatch()
  const calls = new Map<string, Note[]>()
  const current = (ctx: Context, expected = generation) =>
    expected === generation &&
    supported(ctx) &&
    session === identity(ctx) &&
    root === ctx.cwd &&
    root === (ctx.sessionManager.getCwd?.() ?? ctx.cwd)
  const roleFor = (ctx: Context) => (role === 'main' && child(ctx) ? 'worker' : role)
  // The breakdown can traverse the whole history. Share one request inside a turn, even for parallel tools.
  let boundary: { model: string; window: number; value: Promise<number | undefined> } | undefined
  const modelKey = (ctx: Context) => JSON.stringify([ctx.model?.provider, ctx.model?.id])
  function requestBoundary(ctx: Context, window: number) {
    if (!ctx.getContextBreakdown || !(window > 0)) return undefined
    const model = modelKey(ctx)
    if (boundary?.model === model && boundary.window === window) return boundary
    const value = (async () => {
      try {
        const usage = await ctx.getContextBreakdown?.()
        if (usage?.contextWindow === window) return measuredThreshold(window, usage.thresholdTokens)
      } catch {
        // The breakdown is optional. The usage window still supports reminders.
      }
      return undefined
    })()
    boundary = { model, window, value }
    return boundary
  }

  function modules(ctx: Context, project: Project) {
    const token = generation
    const workerReceipt: Receipt = async (...args) => {
      if (!current(ctx, token) || !memory) return
      memory = { ...memory, watch: acknowledgeWorkerWrite(memory.watch, ...args) }
      omp.appendEntry(workerEntry, memory)
    }
    const knowledge = {
      workerReceipt,
      documentRead: (p: Project, paths: string[]) =>
        roleFor(ctx) === 'main'
          ? documentRead(courier(ctx, p), p, paths)
          : workerBatch.defer(paths)
            ? Promise.resolve('')
            : readSuggestions(p, paths, async change => {
                if (!current(ctx, token) || !memory?.watch) return
                const watch = change(memory.watch)
                if (watch === memory.watch) return
                memory = { ...memory, watch }
                omp.appendEntry(workerEntry, memory)
              }),
      host: 'omp' as const,
      role: roleFor(ctx),
      editShared,
      project: async () => project,
      subagent: child(ctx),
      tools: true,
      notifyChanges: true,
    }
    const branch = turn
    if (knowledge.role !== 'main' || !branch) return registerShift({ knowledge })
    const mainMemory = (): MemoryPorts => {
      const port = courier(ctx, project)
      return {
        receipt: async (p, path, before, after, budget, navigation) =>
          port.updateLooks(old => acknowledgeWrite(old, p, path, before, after, undefined, budget, navigation)),
        loaded: async () => block?.files ?? null,
        reading: async () => {
          boundary = undefined
          return port.gauge.reading()
        },
        status: async () => {
          boundary = undefined
          return (level === 1 ? MEMORY_ONLY : level === 2 ? WAIT_ONLY : 'Shift level 3.') + '\n' + (await gaugeStatus(port.gauge))
        },
      }
    }
    if (!ctx.compact) return registerShift({ knowledge, memory: mainMemory })
    return registerShift({
      knowledge,
      memory: mainMemory,
      shift: () => ({ sessionId: async () => identity(ctx), now: async () => Date.now(), loop: branch }),
      continue: omp.sendUserMessage ? branch.resume : undefined,
    })
  }
  const load = (ctx: Context) => (roleFor(ctx) === 'main' && turn ? turn.project() : projectAt(ctx.cwd, identity(ctx)))
  function reset(replaced = false) {
    carried = replaced ? (looks.map?.suggested ?? carried) : undefined
    carriedWorker = replaced ? replacedWatch(memory?.watch ?? carriedWorker) : undefined
    workerBatch = new WorkerBatch()
    boundary = undefined
    block = undefined
    delivered = undefined
    looks = { ...FRESH_LOOKS, ownerStarted: replaced && looks.ownerStarted }
    gauge = replaced ? letGoGauge(true) : FRESH_GAUGE
    resume = undefined
    memory = undefined
    revived = false
    wakeNotes = []
    calls.clear()
  }
  async function show(ctx: Context, project?: Project) {
    const token = generation
    const active = omp.getActiveTools()
    const tools = project ? await modules(ctx, project).tools() : []
    if (token !== generation) return
    const names = tools.map(t => t.name)
    const next = [...active.filter(name => !ours.has(name)), ...names]
    if (next.length !== active.length || next.some(name => !active.includes(name))) await omp.setActiveTools(next)
    if (token !== generation) return
    const activeProject = !!project?.started && project.settings.enabled
    if (enabled && !activeProject) reset()
    enabled = activeProject
  }
  async function start(_: unknown, ctx: Context, fork = false, cleared = false, inherit = false) {
    const token = ++generation
    const inherited = inherit && restricted
    restricted = false
    turn?.close()
    turn = undefined
    session = ''
    role = 'unverified'
    reset()
    if (!supported(ctx)) return show(ctx)
    root = ctx.cwd
    session = identity(ctx)
    const saved = ctx.sessionManager.getEntries().some(row => row.customType === marker && row.data === true)
    restricted = saved || inherited || child(ctx)
    const access = await ompAccess(startupPort(ctx.cwd), ctx.agent.name, child(ctx), restricted)
    if (!current(ctx, token)) return
    role = access.role
    editShared = access.editShared
    // The restriction belongs to the chat even if this launch cannot use Shift.
    restricted ||= role === 'worker'
    if (restricted && !saved && !child(ctx)) omp.appendEntry(marker, true)
    if (role === 'unverified') return show(ctx)
    if (role === 'main') turn = new OmpTurn(omp, ctx, session)
    const project = turn ? await turn.restore(fork) : await projectAt(ctx.cwd, session)
    if (!current(ctx, token)) return
    level = modules(ctx, project).level ?? 1
    for (const entry of cleared ? [] : ctx.sessionManager.getBranch().toReversed()) {
      if ('type' in entry && (entry.type === 'compaction' || entry.type === 'reset_boundary')) break
      if (entry.customType === suggestionEntry) {
        const saved = entry.data as { root: string; session: string; role: ShiftRole; suggested: Suggestions }
        if (saved.root === root && saved.session === session && saved.role === role) {
          if (role === 'main') carried = saved.suggested
          else carriedWorker = { root, files: {}, suggested: saved.suggested, replaced: true }
        }
        break
      }
      if (role === 'worker' && entry.customType === workerEntry) {
        memory = entry.data as WorkerMemory
        break
      }
      if (role !== 'main') continue
      if (entry.customType === checkpointEntry && !looks.map) {
        const saved = entry.data as { root: string; checkpoint: ReturnType<typeof mapCheckpoint> }
        if (saved.root !== root) break
        looks = { ...FRESH_LOOKS, ...saved.checkpoint }
      }
      if (entry.customType === blockEntry) {
        const saved = entry.data as Block
        if (saved.root === root && (saved.level ?? 1) === level) block = saved
        else {
          if (saved.root === root) carried = looks.map?.suggested
          looks = FRESH_LOOKS
        }
        break
      }
    }
    if (role === 'main') {
      const state = await startSession(project, true, true, level)
      if (!current(ctx, token)) return
      for (const row of state.rows) ctx.ui.notify(row.text, row.level)
    }
    await show(ctx, project)
  }
  omp.on('session_start', start)
  // Branching before the first worker entry can leave the new path with no marker at all.
  omp.on('session_branch', (event, ctx) => start(event, ctx, false, false, true))
  omp.on('session_switch', (event, ctx) => start(event, ctx, false, false, event.reason === 'fork'))
  omp.on('session_tree', async (event, ctx) =>
    start(
      event,
      ctx,
      event.newLeafId !== event.oldLeafId &&
        (!!event.summaryEntry || ctx.sessionManager.getEntries().some(e => e.parentId === event.newLeafId)),
    ),
  )
  omp.on('session_clear', async (_, ctx) => {
    if (current(ctx)) await start(undefined, ctx, true, true, true)
  })
  omp.on('session_shutdown', async () => {
    generation++
    turn?.close()
    turn = undefined
    session = ''
  })
  omp.on('input', async (event, ctx) => {
    if (current(ctx) && role === 'main' && event.source === 'interactive') turn?.input()
  })
  omp.on('session_stop', async (event, ctx) => {
    if (current(ctx) && roleFor(ctx) === 'main') turn?.stopped(event)
  })
  omp.on('agent_end', async (event, ctx) => {
    if (!current(ctx) || roleFor(ctx) !== 'main') return
    const branch = turn
    if (!branch) return
    void branch.end(!!event.willContinue).catch((error: unknown) => branch.tell(String(error), 'error'))
  })
  omp.on('session_compact', async (event, ctx) => {
    if (current(ctx)) {
      const wake = revived
      const own = role === 'main' && turn?.compacted(event)
      reset(true)
      const suggested = carried ?? carriedWorker?.suggested
      if (suggested) omp.appendEntry(suggestionEntry, { root, session, role, suggested })
      if (own) gauge = letGoGauge(false)
      revived = wake
    }
  })

  function courier(ctx: Context, project: Project): Courier {
    const branch = turn
    if (!branch) throw Error(MAIN_SHIFT_TOOLS)
    return {
      level,
      project: async () => project,
      looks: async () => looks,
      updateLooks: async change => {
        if (!branch.current) return
        const prior = looks
        looks = change(looks)
        if (block && checkpointChanged(prior, looks)) omp.appendEntry(checkpointEntry, { root, checkpoint: mapCheckpoint(looks) })
        else if (!block && looks.map?.suggested && looks.map.suggested !== prior.map?.suggested)
          omp.appendEntry(suggestionEntry, { root, session, role, suggested: looks.map.suggested })
      },
      loop: branch,
      gauge: {
        read: async () => gauge,
        update: async change => {
          if (branch.current) gauge = change(gauge)
        },
        history: async () => ({}),
        base: async () => null,
        reading: async () => {
          let usage = ctx.getContextUsage()
          const request = requestBoundary(ctx, usage?.contextWindow ?? 0)
          const threshold = request && (await request.value)
          if (request) {
            usage = ctx.getContextUsage()
            if (request !== boundary || request.model !== modelKey(ctx) || request.window !== usage?.contextWindow)
              return { tokens: undefined, window: 0, threshold: undefined }
          }
          return {
            ...hintOptions(project.settings.hints),
            level,
            tokens: usage?.tokens,
            window: usage?.contextWindow ?? 0,
            threshold,
          }
        },
      },
    }
  }

  for (const tool of TOOLS) {
    omp.registerTool({
      name: tool.name,
      label: tool.label,
      description: tool.description,
      parameters: tool.schema,
      // Omitting strict can make the model supply mutually exclusive selectors together.
      strict: false,
      defaultInactive: true,
      loadMode: 'essential',
      async execute(_id, args, signal, _update, ctx) {
        if (!current(ctx) || !mayUseShiftTool(tool.name, roleFor(ctx), editShared && !child(ctx))) throw Error(MAIN_SHIFT_TOOLS)
        const token = generation
        const branch = turn
        const execute = async () => {
          signal?.throwIfAborted()
          if (!current(ctx, token)) throw Error(MAIN_SHIFT_TOOLS)
          const project = await load(ctx)
          if (!current(ctx, token)) throw Error(MAIN_SHIFT_TOOLS)
          const adapter = modules(ctx, project)
          if (!(await adapter.tools()).some(t => t.name === tool.name) || !current(ctx, token)) throw Error(MAIN_SHIFT_TOOLS)
          if (tool.name === TOOL && args.action !== 'prepare') await branch?.beforeShift(project, ctx)
          if (!current(ctx, token)) throw Error(MAIN_SHIFT_TOOLS)
          signal?.throwIfAborted()
          const done = await adapter.run(tool, normalizeReadInput(tool.name, args))
          if ('deny' in done) throw Error(done.deny)
          if (done.started && branch?.current) {
            const started = await load(ctx)
            if (branch.current) {
              if (done.startMap && !looks.map) looks = { ...looks, map: done.startMap }
              await show(ctx, started)
            }
          }
          return { content: [{ type: 'text', text: done.result }], details: undefined }
        }
        return tool.writes && branch ? branch.write(execute) : execute()
      },
    })
  }
  for (const name of [SHIFT_COMMAND, RESUME_COMMAND]) {
    omp.registerCommand(name, {
      description: name === SHIFT_COMMAND ? SHIFT_NOW_DESCRIPTION : RESUME_DESCRIPTION,
      handler: async (args, ctx) => {
        if (!current(ctx) || roleFor(ctx) !== 'main' || !omp.sendUserMessage) return
        const branch = turn
        if (!branch) return
        const project = await load(ctx)
        if (!branch.current || !project.started || !project.settings.enabled || level === 1) return
        if (!ctx.isIdle() || branch.busy) return ctx.ui.notify('Wait for the current turn to finish.', 'info')
        await branch.confirm(project)
        if (!branch.current) return
        let text: string
        if (name === SHIFT_COMMAND) text = SHIFT_NOW(args.trim(), level)
        else {
          const saved = await resumeWithInput(branch, project)
          if (!branch.current) return
          ctx.ui.notify(saved.text, 'info')
          if (!saved.prompt) return
          text = [resumeGo(saved.restored), args.trim()].filter(Boolean).join('\n')
          resume = { text, saved }
        }
        if (!ctx.isIdle() || branch.busy || ctx.hasPendingMessages()) {
          resume = undefined
          return ctx.ui.notify('Wait for the current turn to finish.', 'info')
        }
        try {
          await omp.sendUserMessage(text, { attribution: 'agent', deliverAs: 'aside' })
        } finally {
          if (branch.current && resume?.text === text) resume = undefined
        }
      },
    })
  }
  omp.registerCommand(TASKS_COMMAND, {
    description: TASKS_DESCRIPTION,
    handler: async (_, ctx) => {
      if (!current(ctx) || roleFor(ctx) !== 'main') return
      const project = await load(ctx)
      if (project.started && project.settings.enabled) ctx.ui.notify(await tasksView(project), 'info')
    },
  })
  // On revive the host discards the prompt hook's return value. Its context
  // transform works on a fresh copy for each request, outside the transcript.
  omp.on('context', async (event, ctx) => {
    if (!current(ctx) || !enabled) return
    const token = generation
    // A policy change can discard a prepared prompt and immediately run the
    // hook again. Consume its one-time notes only on the accepted request.
    if (delivered) {
      const confirm = delivered
      delivered = undefined
      await confirm()
    }
    if (!current(ctx, token) || !revived || !child(ctx)) return
    const project = await load(ctx)
    const worker = await modules(ctx, project).context(memory)
    if (!worker || !current(ctx, token)) return
    await observeContext(project, 'omp', session, 'prompt', worker.memory.observation)
    if (!current(ctx, token)) return
    memory = worker.memory
    // Revived tasks bypass normal prompt delivery. Replay additions at their original positions on each request.
    if (worker.notice) wakeNotes.push({ at: event.messages.length, text: worker.notice })
    const hidden = (content: string) => ({ role: 'custom', customType: 'shift', content, display: false, timestamp: 0 })
    const messages = [...event.messages]
    for (const entry of wakeNotes.toReversed()) messages.splice(entry.at, 0, hidden(entry.text))
    return { messages: [hidden(worker.text), ...messages] }
  })
  omp.on('before_agent_start', async (event, ctx) => {
    if (session === identity(ctx) && root !== ctx.cwd) await start(undefined, ctx)
    if (!current(ctx) || role === 'unverified') return
    delivered = undefined
    const token = generation
    if (roleFor(ctx) === 'main') await turn?.prompt()
    if (!current(ctx, token)) return
    const project = await load(ctx)
    if (!current(ctx, token)) return
    await show(ctx, project)
    if (!current(ctx, token) || !enabled || roleFor(ctx) === 'unverified') return
    revived = event.reason === 'revive' && child(ctx)
    wakeNotes = []
    if (revived) return
    if (roleFor(ctx) === 'worker') {
      const reads = workerBatch.pending()
      const worker = await modules(ctx, project).context(memory ?? carriedWorker, reads)
      if (!worker || !current(ctx, token)) return
      await observeContext(project, 'omp', session, 'prompt', worker.memory.observation)
      if (!current(ctx, token)) return
      if (worker.changed || reads)
        delivered = async () => {
          if (reads) workerBatch.take()
          if (!worker.changed) return
          memory = worker.memory
          omp.appendEntry(workerEntry, memory)
        }
      return { systemPrompt: [...event.systemPrompt, worker.text], ...note(worker.notice) }
    }
    const branch = turn
    if (!branch) return
    await branch.confirm(project)
    if (!branch.current) return
    const fresh = !block
    if (!block) {
      const files = await sessionFiles(project, { level })
      const counts = await taskCounts(project)
      const map = await initialMap(project, files, carried ?? looks.map?.suggested)
      if (!branch.current) return
      carried = undefined
      block = {
        root,
        level,
        doctrine: sessionDoctrine(project.settings, level).doctrine,
        files: renderSessionFiles(files, counts),
      }
      looks = { ...looks, map, mapNotes: [] }
      omp.appendEntry(blockEntry, block)
      omp.appendEntry(checkpointEntry, { root, checkpoint: mapCheckpoint(looks) })
    }
    const manual = resume && event.prompt === resume.text ? resume.saved : undefined
    boundary = undefined
    const told = await atPrompt(courier(ctx, project), { runStarts: true, owner: !manual })
    if (manual?.prompt) told.notes.push(manual.prompt)
    const id = manual?.waiting ?? told.waiting
    let shiftStart = manual?.start ?? told.start
    if (!fresh && (manual?.restored || (id && isSaved(id)))) {
      const counts = await taskCounts(project)
      if (counts) told.notes.unshift(counts)
      shiftStart = startWithCounts(shiftStart, counts)
    }
    if (!branch.current || !block) return
    const { doctrine, files } = block
    await observeContext(project, 'omp', session, 'prompt', { role: 'main', doctrine, files })
    await observeStart(project, 'omp', session, shiftStart, { doctrine, files })
    if (!branch.current) return
    const content = told.notes.join('\n\n')
    const customType = id || manual?.cached ? branch.offer(id ?? '', content, manual?.cached) : 'shift'
    delivered = async () => {
      resume = undefined
      await told.delivered(false)
    }
    return {
      systemPrompt: [...event.systemPrompt, doctrine, ...(files ? [files] : [])],
      ...(content ? { message: { customType, content, display: false } } : {}),
    }
  })
  omp.on('tool_call', async (event, ctx) => {
    if (ours.has(event.toolName) && (!current(ctx) || !mayUseShiftTool(event.toolName, roleFor(ctx), editShared && !child(ctx))))
      return { block: true, reason: MAIN_SHIFT_TOOLS }
    if (event.toolName === TOOL && event.parentToolCallId) return { block: true, reason: OMP_SEPARATE_SHIFT }
    if (!enabled || !current(ctx) || event.parentToolCallId) return
    if (roleFor(ctx) !== 'main') {
      if (editShared && !child(ctx)) workerBatch.begin(event.toolCallId)
      return
    }
    const token = generation
    const project = await load(ctx)
    if (!current(ctx, token)) return
    const notes = await beforeTool(courier(ctx, project))
    if (current(ctx, token)) calls.set(event.toolCallId, notes)
  })
  omp.on('tool_execution_end', async (event, ctx) => {
    if (!current(ctx)) return
    if (roleFor(ctx) === 'worker') {
      workerBatch.end(event.toolCallId)
      return
    }
    if (roleFor(ctx) !== 'main' || !calls.delete(event.toolCallId)) return
    const token = generation
    const project = await load(ctx)
    if (current(ctx, token)) await afterTool(courier(ctx, project), [], null)
  })
  omp.on('tool_result', async (event, ctx) => {
    if (!enabled || !current(ctx)) return
    const token = generation
    const file =
      event.toolName === 'read' && !event.isError && typeof event.input.path === 'string'
        ? toolPath(ctx.cwd, event.input.path.replace(/(?<=\.(?:md|mdx|txt)):(?:raw|[-+,:\d])+$/, ''))
        : undefined
    if (roleFor(ctx) === 'worker' && !revived) {
      if (!workerBatch.end(event.toolCallId, file && editShared && !child(ctx) ? fromRoot(ctx.cwd, file) : undefined)) return
      const worker = await modules(ctx, await load(ctx)).context(memory ?? carriedWorker, workerBatch.take())
      if (!current(ctx, token) || !worker?.changed) return
      memory = worker.memory
      omp.appendEntry(workerEntry, memory)
      if (worker.notice) return { additionalContext: worker.notice }
      return
    }
    if (roleFor(ctx) !== 'main') return
    const notes = calls.get(event.toolCallId)
    if (!notes && !(event.parentToolCallId && calls.has(event.parentToolCallId))) return
    if (notes) calls.delete(event.toolCallId)
    const path = !event.isError && ['edit', 'write'].includes(event.toolName) && event.input.path
    const project = await load(ctx)
    if (!current(ctx, token)) return
    const result = {
      own: ours.has(event.toolName),
      read: file,
      readOnly: ['read', 'grep', 'find', 'ls'].includes(event.toolName),
      content: typeof event.input.content === 'string' ? event.input.content : undefined,
      written: typeof path === 'string' ? toolPath(ctx.cwd, path) : undefined,
      shellWrite: event.toolName === 'bash' && !event.isError,
    }
    if (!notes) return nestedResult(courier(ctx, project), result)
    const added = await afterTool(courier(ctx, project), notes, result)
    if (current(ctx, token) && added.length) return { additionalContext: added.join('\n\n') }
  })
}
