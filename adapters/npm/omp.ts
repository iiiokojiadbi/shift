// OMP rebinds the extension to each native agent. Keep the host contract small
// so the shared package needs neither pi runtime to load the other one's entry.
import { resolve } from 'node:path'
import {
  acknowledgeWrite,
  afterTool,
  atPrompt,
  beforeTool,
  checkpointChanged,
  type Courier,
  FRESH_GAUGE,
  FRESH_LOOKS,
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
  MEMORY_ONLY,
  type Note,
  observeContext,
  type Project,
  renderSessionFiles,
  RESUME_COMMAND,
  RESUME_DESCRIPTION,
  RESUME_GO,
  resumeWithInput,
  sessionDoctrine,
  sessionFiles,
  SHIFT_COMMAND,
  SHIFT_NOW,
  SHIFT_NOW_DESCRIPTION,
  type ShiftRole,
  shownTools,
  startSession,
  startupRole,
  type SupportLevel,
  taskCounts,
  TASKS_COMMAND,
  TASKS_DESCRIPTION,
  tasksView,
  TOOL,
  TOOLS,
  WAIT_ONLY,
  type WorkerMemory,
  workerMemory,
} from '../../core/src/index'
import { type CompactEvent, type CompactOptions, type Entry, OmpTurn, type Stop } from './omp-turn'
import { projectAt, startupPort } from './store'

type Block = { level?: SupportLevel; root: string; doctrine: string; files: string | null }
const blockEntry = 'shift:main-block'
const checkpointEntry = 'shift:checkpoint'
const workerEntry = 'shift:worker-memory'
const note = (content: string) => (content ? { message: { customType: 'shift', content, display: false } } : {})

export type Context = {
  compact?(options: CompactOptions): Promise<void>
  isIdle(): boolean
  hasPendingMessages(): boolean
  cwd: string
  mode: string
  agent: { kind: 'main' | 'sub' }
  sessionManager: { getCwd?(): string; getSessionId(): string; getEntries(): readonly Entry[]; getBranch(): readonly Entry[] }
  getContextUsage(): { tokens: number; contextWindow: number } | undefined
  ui: { notify(text: string, level: Level): void }
}
type Call = { toolName: string; toolCallId: string; input: Record<string, unknown>; parentToolCallId?: string }
type Events = {
  session_clear: unknown
  session_start: unknown
  session_switch: unknown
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
  let turn: OmpTurn
  let level: SupportLevel = 1
  let resume: { text: string; saved: Awaited<ReturnType<typeof resumeWithInput>> } | undefined
  let delivered: (() => Promise<void>) | undefined
  let revived = false
  let wakeNotes: { at: number; text: string }[] = []
  let memory: WorkerMemory | undefined
  const calls = new Map<string, Note[]>()
  const current = (ctx: Context) => supported(ctx) && session === identity(ctx) && root === ctx.cwd
  const roleFor = (ctx: Context) => (child(ctx) ? 'worker' : role)
  const load = (ctx: Context) => (roleFor(ctx) === 'main' ? turn.project() : projectAt(ctx.cwd, identity(ctx)))
  function reset(replaced = false) {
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
    const branch = turn
    const active = omp.getActiveTools()
    const names = project ? shownTools(project.settings, project.started, roleFor(ctx), level).map(t => t.name) : []
    const next = [...active.filter(name => !ours.has(name)), ...names]
    if (next.length !== active.length || next.some(name => !active.includes(name))) await omp.setActiveTools(next)
    if (branch !== turn) return
    const activeProject = !!project?.started && project.settings.enabled
    if (enabled && !activeProject) reset()
    enabled = activeProject
  }
  async function start(_: unknown, ctx: Context, fork = false, cleared = false) {
    turn?.close()
    session = ''
    role = 'unverified'
    reset()
    if (!supported(ctx)) return show(ctx)
    root = ctx.cwd
    session = identity(ctx)
    const branch = new OmpTurn(omp, ctx, session)
    turn = branch
    const saved = ctx.sessionManager.getEntries().some(row => row.customType === marker && row.data === true)
    const verified = await startupRole(child(ctx), saved ? 'worker' : undefined, startupPort(ctx.cwd))
    if (!branch.current) return
    role = verified
    if (role === 'worker' && !saved && !child(ctx)) omp.appendEntry(marker, true)
    level = role !== 'main' || !ctx.compact ? 1 : omp.sendUserMessage ? 3 : 2
    const project = role === 'main' ? await turn.restore(fork) : await projectAt(ctx.cwd, session)
    if (!branch.current) return
    for (const entry of cleared ? [] : ctx.sessionManager.getBranch().toReversed()) {
      if ('type' in entry && (entry.type === 'compaction' || entry.type === 'reset_boundary')) break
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
        else looks = FRESH_LOOKS
        break
      }
    }
    if (role === 'main') {
      const state = await startSession(project, true, true, level)
      if (!branch.current) return
      for (const row of state.rows) ctx.ui.notify(row.text, row.level)
    }
    await show(ctx, project)
  }
  for (const event of ['session_start', 'session_switch', 'session_branch'] as const) omp.on(event, start)
  omp.on('session_tree', async (event, ctx) =>
    start(
      event,
      ctx,
      event.newLeafId !== event.oldLeafId &&
        (!!event.summaryEntry || ctx.sessionManager.getEntries().some(e => e.parentId === event.newLeafId)),
    ),
  )
  omp.on('session_clear', async (_, ctx) => {
    if (current(ctx)) await start(undefined, ctx, true, true)
  })
  omp.on('session_shutdown', async () => {
    turn?.close()
    session = ''
  })
  omp.on('input', async (event, ctx) => {
    if (current(ctx) && event.source === 'interactive') turn.input()
  })
  omp.on('session_stop', async (event, ctx) => {
    if (current(ctx) && roleFor(ctx) === 'main') turn.stopped(event)
  })
  omp.on('agent_end', async (event, ctx) => {
    if (!current(ctx) || roleFor(ctx) !== 'main') return
    const branch = turn
    void branch.end(!!event.willContinue).catch((error: unknown) => branch.tell(String(error), 'error'))
  })
  omp.on('session_compact', async (event, ctx) => {
    if (current(ctx)) {
      const wake = revived
      const own = turn.compacted(event)
      reset(true)
      if (own) gauge = letGoGauge(false)
      revived = wake
    }
  })

  function courier(ctx: Context, project: Project): Courier {
    const branch = turn
    return {
      level,
      project: async () => project,
      looks: async () => looks,
      updateLooks: async change => {
        if (!branch.current) return
        const prior = looks
        looks = change(looks)
        if (block && checkpointChanged(prior, looks)) omp.appendEntry(checkpointEntry, { root, checkpoint: mapCheckpoint(looks) })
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
          const usage = ctx.getContextUsage()
          return {
            ...hintOptions(project.settings.hints),
            level,
            tokens: usage?.tokens,
            window: usage?.contextWindow ?? 0,
            threshold: undefined,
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
      defaultInactive: true,
      loadMode: 'essential',
      async execute(_id, args, signal, _update, ctx) {
        if (!current(ctx) || !mayUseShiftTool(tool.name, roleFor(ctx))) throw Error(MAIN_SHIFT_TOOLS)
        const branch = turn
        const execute = async () => {
          signal?.throwIfAborted()
          if (!branch.current) throw Error(MAIN_SHIFT_TOOLS)
          const project = await load(ctx)
          if (tool.name === TOOL) await branch.beforeShift(project)
          if (!branch.current || !shownTools(project.settings, project.started, roleFor(ctx), level).some(t => t.name === tool.name))
            throw Error(MAIN_SHIFT_TOOLS)
          signal?.throwIfAborted()
          const port = courier(ctx, project)
          const done = await tool.run(args, {
            level,
            host: 'omp',
            project: async () => project,
            sessionId: async () => identity(ctx),
            role: roleFor(ctx),
            subagent: child(ctx),
            receipt: async (p, path, before, after, budget) =>
              port.updateLooks(old => acknowledgeWrite(old, p, path, before, after, undefined, budget)),
            now: async () => Date.now(),
            loaded: async () => block?.files ?? null,
            loop: port.loop,
            status: async () =>
              (level === 1 ? MEMORY_ONLY : level === 2 ? WAIT_ONLY : 'Shift level 3.') + '\n' + (await gaugeStatus(port.gauge)),
            cannotLetGo: async () => (level === 1 ? MEMORY_ONLY : null),
          })
          if ('deny' in done) throw Error(done.deny)
          if (done.started && branch.current) {
            const started = await load(ctx)
            if (branch.current) await show(ctx, started)
          }
          return { content: [{ type: 'text', text: done.result }], details: undefined }
        }
        return tool.writes ? branch.write(execute) : execute()
      },
    })
  }
  for (const name of [SHIFT_COMMAND, RESUME_COMMAND]) {
    omp.registerCommand(name, {
      description: name === SHIFT_COMMAND ? SHIFT_NOW_DESCRIPTION : RESUME_DESCRIPTION,
      handler: async (args, ctx) => {
        if (!current(ctx) || roleFor(ctx) !== 'main' || !omp.sendUserMessage) return
        const branch = turn
        const project = await load(ctx)
        if (!branch.current || !project.started || !project.settings.enabled || level === 1) return
        if (!ctx.isIdle() || turn.busy) return ctx.ui.notify('Wait for the current turn to finish.', 'info')
        await branch.confirm(project)
        if (!branch.current) return
        let text: string
        if (name === SHIFT_COMMAND) text = SHIFT_NOW(args.trim(), level)
        else {
          const saved = await resumeWithInput(branch, project)
          if (!branch.current) return
          ctx.ui.notify(saved.text, 'info')
          if (!saved.prompt) return
          text = [RESUME_GO, args.trim()].filter(Boolean).join('\n')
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
    const branch = turn
    // A policy change can discard a prepared prompt and immediately run the
    // hook again. Consume its one-time notes only on the accepted request.
    if (delivered) {
      const confirm = delivered
      delivered = undefined
      await confirm()
    }
    if (!branch.current || !revived || !child(ctx)) return
    const project = await load(ctx)
    const worker = await workerMemory(project, memory)
    if (!worker || !branch.current) return
    await observeContext(project, 'omp', session, 'prompt', worker.memory.observation)
    if (!branch.current) return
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
    if (!current(ctx)) return
    delivered = undefined
    const branch = turn
    await branch.prompt()
    if (!branch.current) return
    const project = await load(ctx)
    if (!branch.current) return
    await show(ctx, project)
    if (!branch.current || !enabled || roleFor(ctx) === 'unverified') return
    revived = event.reason === 'revive' && child(ctx)
    wakeNotes = []
    if (revived) return
    if (roleFor(ctx) === 'worker') {
      const worker = await workerMemory(project, memory)
      if (!worker || !branch.current) return
      await observeContext(project, 'omp', session, 'prompt', worker.memory.observation)
      if (!branch.current) return
      if (worker.changed)
        delivered = async () => {
          memory = worker.memory
          omp.appendEntry(workerEntry, memory)
        }
      return { systemPrompt: [...event.systemPrompt, worker.text], ...note(worker.notice) }
    }
    await branch.confirm(project)
    if (!branch.current) return
    const fresh = !block
    if (!block) {
      const files = await sessionFiles(project)
      const counts = await taskCounts(project)
      const map = await initialMap(project, files)
      if (!branch.current) return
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
    const told = await atPrompt(courier(ctx, project), { runStarts: true, owner: !manual })
    if (manual?.prompt) told.notes.push(manual.prompt)
    const id = manual?.waiting ?? told.waiting
    if (!fresh && (manual?.restored || (id && isSaved(id)))) {
      const counts = await taskCounts(project)
      if (counts) told.notes.unshift(counts)
    }
    if (!branch.current || !block) return
    const { doctrine, files } = block
    await observeContext(project, 'omp', session, 'prompt', { role: 'main', doctrine, files })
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
    if (ours.has(event.toolName) && (!current(ctx) || !mayUseShiftTool(event.toolName, roleFor(ctx))))
      return { block: true, reason: MAIN_SHIFT_TOOLS }
    if (!enabled || !current(ctx) || roleFor(ctx) !== 'main' || event.parentToolCallId) return
    const branch = turn
    const project = await load(ctx)
    if (!branch.current) return
    const notes = await beforeTool(courier(ctx, project))
    if (branch.current) calls.set(event.toolCallId, notes)
  })
  omp.on('tool_execution_end', async (event, ctx) => {
    if (!current(ctx) || roleFor(ctx) !== 'main' || !calls.delete(event.toolCallId)) return
    const branch = turn
    const project = await load(ctx)
    if (branch.current) await afterTool(courier(ctx, project), [], null)
  })
  omp.on('tool_result', async (event, ctx) => {
    if (!enabled || !current(ctx)) return
    const branch = turn
    if (roleFor(ctx) === 'worker' && !revived) {
      const worker = await workerMemory(await load(ctx), memory)
      if (!branch.current || !worker?.changed) return
      memory = worker.memory
      omp.appendEntry(workerEntry, memory)
      if (worker.notice) return { additionalContext: worker.notice }
      return
    }
    if (roleFor(ctx) !== 'main') return
    const notes = calls.get(event.toolCallId)
    if (!notes) return
    calls.delete(event.toolCallId)
    const path = !event.isError && ['edit', 'write'].includes(event.toolName) && event.input.path
    const project = await load(ctx)
    if (!branch.current) return
    const added = await afterTool(courier(ctx, project), notes, {
      own: ours.has(event.toolName),
      readOnly: ['read', 'grep', 'find', 'ls'].includes(event.toolName),
      content: typeof event.input.content === 'string' ? event.input.content : undefined,
      written: typeof path === 'string' ? resolve(ctx.cwd, path) : undefined,
      shellWrite: event.toolName === 'bash' && !event.isError,
    })
    if (branch.current && added.length) return { additionalContext: added.join('\n\n') }
  })
}
