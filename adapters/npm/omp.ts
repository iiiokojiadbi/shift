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
  FRESH_LOOP,
  type Gauge,
  gaugeStatus,
  hintOptions,
  initialMap,
  letGoGauge,
  type Level,
  type Looks,
  type LoopState,
  MAIN_SHIFT_TOOLS,
  mapCheckpoint,
  mayUseShiftTool,
  MEMORY_ONLY,
  type Note,
  observeContext,
  type Project,
  renderSessionFiles,
  sessionDoctrine,
  sessionFiles,
  type ShiftRole,
  shownTools,
  startSession,
  startupRole,
  taskCounts,
  TASKS_COMMAND,
  TASKS_DESCRIPTION,
  tasksView,
  TOOL,
  TOOLS,
  type WorkerMemory,
  workerMemory,
} from '../../core/src/index'
import { projectAt, startupPort } from './store'

type Entry = { customType?: string; data?: unknown }
type Block = { root: string; doctrine: string; files: string | null }
const blockEntry = 'shift:main-block'
const checkpointEntry = 'shift:checkpoint'
const workerEntry = 'shift:worker-memory'
const note = (content: string) => (content ? { message: { customType: 'shift', content, display: false } } : {})

type Context = {
  cwd: string
  mode: string
  agent: { kind: 'main' | 'sub' }
  sessionManager: { getSessionId(): string; getEntries(): readonly Entry[]; getBranch(): readonly Entry[] }
  getContextUsage(): { tokens: number; contextWindow: number } | undefined
  ui: { notify(text: string, level: Level): void }
}
type Call = { toolName: string; toolCallId: string; input: Record<string, unknown>; parentToolCallId?: string }
type Events = {
  session_clear: unknown
  session_start: unknown
  session_switch: unknown
  session_tree: unknown
  session_branch: unknown
  session_compact: unknown
  before_agent_start: { systemPrompt: string[]; reason?: string }
  context: { messages: readonly unknown[] }
  tool_call: Call
  tool_result: Call & { isError: boolean }
  tool_execution_end: { toolCallId: string }
}
export interface OmpPort {
  on<K extends keyof Events>(event: K, handler: (event: Events[K], ctx: Context) => Promise<unknown>): void
  registerTool(tool: {
    name: string
    label: string
    description: string
    parameters: object
    defaultInactive: boolean
    loadMode: 'essential'
    execute(id: string, args: Record<string, unknown>, signal: unknown, update: unknown, ctx: Context): Promise<unknown>
  }): void
  registerCommand(name: string, command: { description: string; handler: (args: string, ctx: Context) => Promise<void> }): void
  getActiveTools(): string[]
  setActiveTools(names: string[]): Promise<void>
  appendEntry(name: string, data: unknown): void
}
const ours = new Set(TOOLS.filter(tool => tool.name !== TOOL).map(tool => tool.name))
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
  let loop: LoopState = FRESH_LOOP
  let delivered: (() => Promise<void>) | undefined
  let revived = false
  let wakeNotes: { at: number; text: string }[] = []
  let memory: WorkerMemory | undefined
  const calls = new Map<string, Note[]>()
  const current = (ctx: Context) => supported(ctx) && session === identity(ctx) && root === ctx.cwd
  const roleFor = (ctx: Context) => (child(ctx) ? 'worker' : role)
  const load = (ctx: Context) => projectAt(ctx.cwd, identity(ctx))
  function reset(replaced = false) {
    block = undefined
    delivered = undefined
    looks = { ...FRESH_LOOKS, ownerStarted: replaced && looks.ownerStarted }
    gauge = replaced ? letGoGauge(true) : FRESH_GAUGE
    loop = FRESH_LOOP
    memory = undefined
    revived = false
    wakeNotes = []
    calls.clear()
  }
  async function show(ctx: Context, project?: Project) {
    const active = omp.getActiveTools()
    const names = project ? shownTools(project.settings, project.started, roleFor(ctx), 1).map(t => t.name) : []
    const next = [...active.filter(name => !ours.has(name)), ...names]
    if (next.length !== active.length || next.some(name => !active.includes(name))) await omp.setActiveTools(next)
    const activeProject = !!project?.started && project.settings.enabled
    if (enabled && !activeProject) reset()
    enabled = activeProject
  }
  async function start(_: unknown, ctx: Context) {
    session = ''
    role = 'unverified'
    reset()
    if (!supported(ctx)) return show(ctx)
    root = ctx.cwd
    session = identity(ctx)
    const saved = ctx.sessionManager.getEntries().some(row => row.customType === marker && row.data === true)
    role = await startupRole(child(ctx), saved ? 'worker' : undefined, startupPort(ctx.cwd))
    if (role === 'worker' && !saved && !child(ctx)) omp.appendEntry(marker, true)
    const project = await projectAt(ctx.cwd, session, undefined, role === 'main' ? 'start' : undefined)
    for (const entry of ctx.sessionManager.getBranch().toReversed()) {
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
        if (saved.root === root) block = saved
        else looks = FRESH_LOOKS
        break
      }
    }
    if (role === 'main') {
      const state = await startSession(project, true, true, 1)
      for (const row of state.rows) ctx.ui.notify(row.text, row.level)
    }
    await show(ctx, project)
  }
  for (const event of ['session_start', 'session_switch', 'session_branch', 'session_tree'] as const) omp.on(event, start)
  omp.on('session_clear', async (_, ctx) => {
    if (current(ctx)) reset()
  })
  omp.on('session_compact', async (_, ctx) => {
    if (current(ctx)) {
      const wake = revived
      reset(true)
      revived = wake
    }
  })

  function courier(ctx: Context, project: Project): Courier {
    return {
      level: 1,
      project: async () => project,
      looks: async () => looks,
      updateLooks: async change => {
        const prior = looks
        looks = change(looks)
        if (block && checkpointChanged(prior, looks)) omp.appendEntry(checkpointEntry, { root, checkpoint: mapCheckpoint(looks) })
      },
      loop: {
        read: async () => loop,
        update: async change => {
          loop = change(loop)
        },
        tell: (text, level) => ctx.ui.notify(text, level),
      },
      gauge: {
        read: async () => gauge,
        update: async change => {
          gauge = change(gauge)
        },
        history: async () => ({}),
        base: async () => null,
        reading: async () => {
          const usage = ctx.getContextUsage()
          return {
            ...hintOptions(project.settings.hints),
            level: 1,
            tokens: usage?.tokens,
            window: usage?.contextWindow ?? 0,
            threshold: undefined,
          }
        },
      },
    }
  }

  for (const tool of TOOLS) {
    if (tool.name === TOOL) continue
    omp.registerTool({
      name: tool.name,
      label: tool.label,
      description: tool.description,
      parameters: tool.schema,
      defaultInactive: true,
      loadMode: 'essential',
      async execute(_id, args, _signal, _update, ctx) {
        if (!current(ctx) || !mayUseShiftTool(tool.name, roleFor(ctx))) throw Error(MAIN_SHIFT_TOOLS)
        const project = await load(ctx)
        const port = courier(ctx, project)
        const done = await tool.run(args, {
          level: 1,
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
          status: async () => MEMORY_ONLY + '\n' + (await gaugeStatus(port.gauge)),
          cannotLetGo: async () => MEMORY_ONLY,
        })
        if ('deny' in done) throw Error(done.deny)
        if (done.started && current(ctx)) await show(ctx, await load(ctx))
        return { content: [{ type: 'text', text: done.result }], details: undefined }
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
    // A policy change can discard a prepared prompt and immediately run the
    // hook again. Consume its one-time notes only on the accepted request.
    if (delivered) {
      const confirm = delivered
      delivered = undefined
      await confirm()
    }
    if (!revived || !child(ctx)) return
    const project = await load(ctx)
    const worker = await workerMemory(project, memory)
    if (!worker) return
    await observeContext(project, 'omp', session, 'prompt', worker.memory.observation)
    memory = worker.memory
    // Revived tasks bypass normal prompt delivery. Replay additions at their original positions on each request.
    if (worker.notice) wakeNotes.push({ at: event.messages.length, text: worker.notice })
    const hidden = (content: string) => ({ role: 'custom', customType: 'shift', content, display: false, timestamp: 0 })
    const messages = [...event.messages]
    for (const entry of wakeNotes.toReversed()) messages.splice(entry.at, 0, hidden(entry.text))
    return { messages: [hidden(worker.text), ...messages] }
  })
  omp.on('before_agent_start', async (event, ctx) => {
    delivered = undefined
    if (session === identity(ctx) && root !== ctx.cwd) await start(undefined, ctx)
    if (!current(ctx)) return
    const project = await load(ctx)
    await show(ctx, project)
    if (!enabled || roleFor(ctx) === 'unverified') return
    revived = event.reason === 'revive' && child(ctx)
    wakeNotes = []
    if (revived) return
    if (roleFor(ctx) === 'worker') {
      const worker = await workerMemory(project, memory)
      if (!worker) return
      await observeContext(project, 'omp', session, 'prompt', worker.memory.observation)
      if (worker.changed)
        delivered = async () => {
          memory = worker.memory
          omp.appendEntry(workerEntry, memory)
        }
      return { systemPrompt: [...event.systemPrompt, worker.text], ...note(worker.notice) }
    }
    if (!block) {
      const files = await sessionFiles(project)
      block = { root, doctrine: sessionDoctrine(project.settings, 1).doctrine, files: renderSessionFiles(files, await taskCounts(project)) }
      looks = { ...looks, map: await initialMap(project, files), mapNotes: [] }
      omp.appendEntry(blockEntry, block)
      omp.appendEntry(checkpointEntry, { root, checkpoint: mapCheckpoint(looks) })
    }
    const told = await atPrompt(courier(ctx, project), { runStarts: true, owner: true })
    const { doctrine, files } = block
    await observeContext(project, 'omp', session, 'prompt', { role: 'main', doctrine, files })
    delivered = told.delivered
    return { systemPrompt: [...event.systemPrompt, doctrine, ...(files ? [files] : [])], ...note(told.notes.join('\n\n')) }
  })
  omp.on('tool_call', async (event, ctx) => {
    if (ours.has(event.toolName) && (!current(ctx) || !mayUseShiftTool(event.toolName, roleFor(ctx))))
      return { block: true, reason: MAIN_SHIFT_TOOLS }
    if (!enabled || !current(ctx) || roleFor(ctx) !== 'main' || event.parentToolCallId) return
    calls.set(event.toolCallId, await beforeTool(courier(ctx, await load(ctx))))
  })
  omp.on('tool_execution_end', async (event, ctx) => {
    if (current(ctx) && roleFor(ctx) === 'main' && calls.delete(event.toolCallId)) await afterTool(courier(ctx, await load(ctx)), [], null)
  })
  omp.on('tool_result', async (event, ctx) => {
    if (!enabled || !current(ctx)) return
    if (roleFor(ctx) === 'worker' && !revived) {
      const worker = await workerMemory(await load(ctx), memory)
      if (!worker?.changed) return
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
    const added = await afterTool(courier(ctx, await load(ctx)), notes, {
      own: ours.has(event.toolName),
      readOnly: ['read', 'grep', 'find', 'ls'].includes(event.toolName),
      content: typeof event.input.content === 'string' ? event.input.content : undefined,
      written: typeof path === 'string' ? resolve(ctx.cwd, path) : undefined,
      shellWrite: event.toolName === 'bash' && !event.isError,
    })
    if (added.length) return { additionalContext: added.join('\n\n') }
  })
}
