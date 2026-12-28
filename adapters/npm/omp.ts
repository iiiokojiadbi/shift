// OMP rebinds the extension to each native agent. Keep the host contract small
// so the shared package needs neither pi runtime to load the other one's entry.
import { normalize } from 'node:path'
import {
  acknowledgeWorkerWrite,
  acknowledgeWrite,
  afterTool,
  annotationLine,
  atPrompt,
  attachSkills,
  beforeTool,
  canContinue,
  checkpointChanged,
  type Courier,
  FRESH_GAUGE,
  FRESH_LOOKS,
  type Gauge,
  gaugeStatus,
  hostTools,
  initialSession,
  isSaved,
  letGoGauge,
  type Looks,
  MAIN_SHIFT_TOOLS,
  mapCheckpoint,
  mapReader,
  type MapUpdate,
  mayUseShiftTool,
  measuredThreshold,
  type MemoryPorts,
  NATIVE_CUE,
  nativeShift,
  nestedResult,
  normalizeReadInput,
  type Note,
  observeContext,
  observeStart,
  OMP_OPEN_TODOS,
  OMP_REPLACED,
  OMP_RESUMED,
  OMP_SEPARATE_SHIFT,
  ompAccess,
  pendingNative,
  type Project,
  promptBudget,
  type Receipt,
  registerShift,
  renderSessionFiles,
  replacedWatch,
  RESUME_COMMAND,
  RESUME_DESCRIPTION,
  resumeGo,
  resumeWithInput,
  SESSION_FILES_VERSION,
  sessionDoctrine,
  SHIFT_COMMAND,
  SHIFT_NOW,
  SHIFT_NOW_DESCRIPTION,
  type ShiftRole,
  skillAccess,
  type SkillFile,
  skillNotices,
  type SkillReceipt,
  skillRows,
  startSession,
  startWithCounts,
  type Suggestions,
  type SupportLevel,
  taskCounts,
  TASKS_COMMAND,
  TASKS_DESCRIPTION,
  tasksView,
  TOOL,
  type WorkerMemory,
  type WorkerWatch,
} from '../../core/src/index'
import type { Context, OmpPort } from './omp/port'
import { loadTodoSettings, openTodos } from './omp/todos'
import { OmpTurn } from './omp/turn'
import { branchReminder } from './reminders'
import { projectAt, startupPort, toolPath } from './store'

type Block = { version: number; level: SupportLevel; root: string; doctrine: string; files: string | null }
const skillEntry = 'shift:skill-receipt'
const cueEntry = 'shift:cue'
const nativeEntry = 'shift:native'
const blockEntry = 'shift:main-block'
const checkpointEntry = 'shift:checkpoint'
const workerEntry = 'shift:worker-memory'
const suggestionEntry = 'shift:document-receipts'
const note = (content: string) => (content ? { message: { customType: 'shift', content, display: false } } : {})

const catalog = hostTools('omp')
const ours = new Set(catalog.map(tool => tool.name))
const marker = 'shift:worker'
const identity = (ctx: Context) => 'omp:' + ctx.sessionManager.getSessionId()
const child = (ctx: Context) => ctx.agent.kind === 'sub'
// The host initializes native task agents in print mode, even in a TUI.
const supported = (ctx: Context) => ctx.mode === 'tui' || child(ctx)

type Boundaries = { thresholdPercent: number; speculationPercent: number | null }

// Use the same optional markers as OMP's context gauge. Only the active
// extension scope can identify the right session in a shared directory.
async function sessionBoundaries(ctx: Context, window: number): Promise<Boundaries | undefined> {
  const host = '@oh-my-pi/pi-coding-agent/'
  const { findScopedSettings } = await import(host + 'config/settings')
  const scope = findScopedSettings('')
  if (!scope || !ctx.cwd || scope.getCwd() !== normalize(ctx.cwd)) return
  const { getSessionCompactionBoundaries } = await import(host + 'session/context-usage-runtime')
  return getSessionCompactionBoundaries(scope, window, ctx.model)
}

export default function shift(omp: OmpPort, todoSettings = loadTodoSettings, markers = sessionBoundaries) {
  let role: ShiftRole = 'unverified'
  let promptSkills: SkillFile[] = []
  let session = ''
  let root = ''
  let enabled = false
  let block: Block | undefined
  let looks: Looks = FRESH_LOOKS
  let gauge: Gauge = FRESH_GAUGE
  let installed: string | undefined
  let cue = false
  let expectedMessage: string | undefined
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
  const workerBatch = new Set<string>()
  const calls = new Map<string, Note[]>()
  const current = (ctx: Context, expected = generation) =>
    expected === generation &&
    supported(ctx) &&
    session === identity(ctx) &&
    root === ctx.cwd &&
    root === (ctx.sessionManager.getCwd?.() ?? ctx.cwd)
  const roleFor = (ctx: Context) => (role === 'main' && child(ctx) ? 'worker' : role)
  // The breakdown can traverse the whole history. Share one request inside a turn, even for parallel tools.
  let boundary: { model: string; window: number; value: Promise<{ threshold?: number; preparation?: number }> } | undefined
  const modelKey = (ctx: Context) => JSON.stringify([ctx.model?.provider, ctx.model?.id])
  function requestBoundary(ctx: Context, window: number) {
    if (!ctx.getContextBreakdown || !(window > 0)) return undefined
    const model = modelKey(ctx)
    if (boundary?.model === model && boundary.window === window) return boundary
    const value = (async () => {
      let threshold: number | undefined
      try {
        const usage = await ctx.getContextBreakdown?.()
        if (usage?.contextWindow === window) threshold = measuredThreshold(window, usage.thresholdTokens)
        if (threshold && ctx.model) {
          const bounds = await markers(ctx, window)
          if (bounds?.speculationPercent != null && Math.round((window * bounds.thresholdPercent) / 100) === threshold) {
            const preparation = Math.round((window * bounds.speculationPercent) / 100)
            if (preparation > 0 && preparation < threshold) return { threshold, preparation }
          }
        }
      } catch {
        // A missing marker must not discard a confirmed automatic threshold.
      }
      return { threshold }
    })()
    boundary = { model, window, value }
    return boundary
  }

  function modules(ctx: Context, project: Project, signal?: { aborted: boolean }) {
    const token = generation
    const workerReceipt: Receipt = async (...args) => {
      if (!current(ctx, token) || !memory) return
      memory = { ...memory, watch: acknowledgeWorkerWrite(memory.watch, ...args) }
      omp.appendEntry(workerEntry, memory)
    }
    const updateMap: MapUpdate = async change => {
      if (!current(ctx, token)) return
      if (roleFor(ctx) === 'main' && !child(ctx) && turn) return mapReader(courier(ctx, project))(change)
      if (!memory?.watch) return
      const cursor = change(memory.watch.cursor)
      if (cursor === memory.watch.cursor) return
      memory = { ...memory, watch: { ...memory.watch, cursor } }
      omp.appendEntry(workerEntry, memory)
    }
    const knowledge = {
      updateMap,
      mapCancelled: () => !!signal?.aborted || !current(ctx, token),
      workerReceipt,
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
          return gaugeStatus(port.gauge)
        },
      }
    }
    if (!ctx.compact) return registerShift({ knowledge, memory: mainMemory })
    return registerShift({
      knowledge,
      memory: mainMemory,
      shift: () => ({ sessionId: async () => identity(ctx), now: async () => Date.now(), loop: branch }),
    })
  }
  const load = async (ctx: Context) => {
    const p = await (roleFor(ctx) === 'main' && turn ? turn.project() : projectAt(ctx.cwd, identity(ctx)))
    if (p.settings.enabled && roleFor(ctx) === 'main' && current(ctx)) await attachSkills(p, promptSkills)
    return p
  }
  function reset(replaced = false) {
    carried = replaced ? (looks.map?.suggested ?? carried) : undefined
    carriedWorker = replaced ? replacedWatch(memory?.watch ?? carriedWorker) : undefined
    workerBatch.clear()
    boundary = undefined
    block = undefined
    promptSkills = []
    delivered = undefined
    expectedMessage = undefined
    cue = false
    installed = undefined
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
    const branch = cleared ? [] : ctx.sessionManager.getBranch()
    if (role === 'main' && !cleared && !fork) {
      const last = branch.findLastIndex(e => 'type' in e && (e.type === 'compaction' || e.type === 'reset_boundary'))
      const edge = branch[last]
      if (edge && 'type' in edge && edge.type === 'compaction') installed = edge.id
      cue = !!installed && branch.some((e, i) => i > last && e.customType === cueEntry && e.data === installed)
      const entry = branch.findLast((e, i) => i > last && e.customType === nativeEntry)
      const saved = entry?.data as Gauge['native']
      if (saved && saved.root === root && saved.session === project.working?.session) gauge = letGoGauge(true, saved)
    }
    for (const entry of branch.toReversed()) {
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
        if (saved.root === root && saved.version === SESSION_FILES_VERSION && saved.level === level) block = saved
        else {
          if (saved.root === root) carried = looks.map?.suggested
          looks = saved.root === root ? { ...FRESH_LOOKS, mapNotes: looks.mapNotes, ownerStarted: looks.ownerStarted } : FRESH_LOOKS
        }
        break
      }
    }
    if (role === 'main') {
      // A compaction replaces the map, but the first input belongs to the chat.
      if (!looks.ownerStarted && !fork) {
        const reset = branch.findLastIndex(entry => 'type' in entry && entry.type === 'reset_boundary')
        const seen = branch.some((entry, index) => {
          if (index <= reset || entry.customType !== checkpointEntry) return false
          const saved = entry.data as { root: string; checkpoint: ReturnType<typeof mapCheckpoint> }
          return saved.root === root && saved.checkpoint.ownerStarted
        })
        if (seen) looks = { ...looks, ownerStarted: true }
      }
      const state = await startSession(project, true, true, level, 'omp')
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
  // OMP waits for this callback before checking for unfinished tasks.
  // turn_end can race that check. Leave the response untouched.
  omp.on('assistant_message', async (event, ctx) => {
    if (current(ctx) && roleFor(ctx) === 'main') turn?.assistantMessage(event)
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
      const id = event.compactionEntry?.id
      if (
        id &&
        (installed === id ||
          ctx.sessionManager.getBranch().findLast(e => 'type' in e && (e.type === 'compaction' || e.type === 'reset_boundary'))?.id !== id)
      )
        return
      const wasRevived = revived
      const branch = turn
      const main = roleFor(ctx) === 'main' && enabled
      const own = main && branch?.compacted(event)
      reset(true)
      const suggested = carried ?? carriedWorker?.suggested
      if (suggested) omp.appendEntry(suggestionEntry, { root, session, role, suggested })
      if (own) gauge = letGoGauge(false)
      revived = wasRevived
      installed = id
      if (main && branch && !own) {
        const interrupted = branch.busy || !!(await branch.read()).note
        await branch.interruptPending(OMP_REPLACED)
        if (interrupted || !branch.current || !id || event.fromExtension) return
        const next = gauge
        const project = await branch.project()
        if (!branch.current || gauge !== next || roleFor(ctx) !== 'main') return
        const saved = await nativeShift(project, id).catch(() => undefined)
        if (saved && branch.current && gauge === next) {
          gauge = { ...letGoGauge(true, saved), nativeCue: cue }
          omp.appendEntry(nativeEntry, saved)
        }
      }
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
          if (!branch.current) return
          const before = pendingNative(gauge)
          gauge = change(gauge)
          if (before && !pendingNative(gauge)) omp.appendEntry(nativeEntry, null)
        },
        history: async () => ({ hinted: branchReminder(ctx.sessionManager.getBranch()) }),
        base: async () => null,
        reading: async () => {
          let usage = ctx.getContextUsage()
          const request = requestBoundary(ctx, usage?.contextWindow ?? 0)
          const { threshold, preparation } = (await request?.value) ?? {}
          if (request) {
            usage = ctx.getContextUsage()
            if (request !== boundary || request.model !== modelKey(ctx) || request.window !== usage?.contextWindow)
              return { tokens: undefined, window: 0, threshold: undefined }
          }
          const window = usage?.contextWindow ?? 0
          return {
            progress: project.settings.hints.progress,
            level,
            tokens: usage?.tokens,
            window,
            threshold,
            preparation,
            inputBudget: ctx.model?.contextWindow === window ? promptBudget(window, ctx.model.maxTokens) : undefined,
          }
        },
      },
    }
  }

  for (const tool of catalog) {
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
          const adapter = modules(ctx, project, signal)
          if (!(await adapter.tools()).some(t => t.name === tool.name) || !current(ctx, token)) throw Error(MAIN_SHIFT_TOOLS)
          if (tool.name === TOOL && args.action === undefined && args.after === 'wait')
            await branch?.beforeShift(project, ctx, todoSettings)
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
        if (name === SHIFT_COMMAND) text = SHIFT_NOW(args.trim())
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
    if (!current(ctx)) return
    const token = generation
    // A policy change can discard a prepared prompt and immediately run the
    // hook again. Consume its one-time notes only on the accepted request.
    if (
      delivered &&
      (!expectedMessage ||
        event.messages.some(row => !!row && typeof row === 'object' && 'content' in row && row.content === expectedMessage))
    ) {
      expectedMessage = undefined
      const confirm = delivered
      delivered = undefined
      await confirm()
    }
    if (!enabled || !current(ctx, token)) return
    // In the middle of a turn there may be no new prompt hook. This transform
    // also sees composer predictions. Replay only a fixed public cue.
    if (roleFor(ctx) === 'main') {
      // Automatic compaction can release the next request while the
      // session_compact hook is still reading the archive.
      if (!cue && installed && gauge.unassisted && !delivered && !turn?.busy) {
        cue = true
        gauge.nativeCue = true
        omp.appendEntry(cueEntry, installed)
      }
      if (cue)
        return {
          messages: [{ role: 'custom', customType: cueEntry, content: NATIVE_CUE, display: false, timestamp: 0 }, ...event.messages],
        }
      return
    }
    if (!revived || !child(ctx)) return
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
    expectedMessage = undefined
    const token = generation
    promptSkills = []
    if (roleFor(ctx) === 'main') await turn?.prompt()
    if (!current(ctx, token)) return
    const project = await load(ctx)
    if (!current(ctx, token)) return
    await show(ctx, project)
    if (!current(ctx, token) || roleFor(ctx) === 'unverified') return
    let additions = ''
    let confirmSkills: (() => void) | undefined
    if (roleFor(ctx) === 'main') {
      const lines = event.systemPrompt.flatMap(part => [...part.matchAll(/^<skills>\r?\n([\s\S]*?)^<\/skills>$/gm)].map(item => item[1]))
      const entries = ctx.skills ?? []
      const listed = entries.filter(
        item =>
          !item.hide &&
          ['user', 'project'].includes(item._source?.level ?? '') &&
          entries.filter(other => other.name === item.name).length === 1 &&
          lines.length === 1 &&
          lines[0]?.split(/\r?\n/).includes('- ' + item.name + ': ' + item.description),
      )
      const files: SkillFile[] = listed.map(item => ({
        file: item.filePath,
        name: item.name,
        scope: item._source?.level === 'user' ? 'global' : 'project',
      }))
      if (files.length) {
        const scoped = { ...project }
        await attachSkills(scoped, files)
        const view = await skillRows(scoped).catch(() => undefined)
        if (!current(ctx, token)) return
        if (view) {
          const entries = ctx.sessionManager.getBranch()
          const boundary = entries.findLastIndex(item => 'type' in item && (item.type === 'compaction' || item.type === 'reset_boundary'))
          const last = entries.findLast((item, i) => i > boundary && item.customType === skillEntry)
          const prior = last?.data as { session: string; root: string; enabled: boolean; receipt: SkillReceipt } | undefined
          const receipt = prior?.session === session && prior.root === root && prior.enabled === enabled ? prior.receipt : undefined
          const notice = await skillNotices(
            view,
            receipt,
            enabled ? row => annotationLine(scoped, row) : undefined,
            skillAccess(scoped, view),
          )
          if (!current(ctx, token)) return
          additions = notice.text
          confirmSkills = () => {
            if (!current(ctx, token)) return
            promptSkills = files
            if (additions || Object.keys(receipt ?? {}).length !== Object.keys(notice.receipt).length)
              omp.appendEntry(skillEntry, { session, root, enabled, receipt: notice.receipt })
          }
          if (!enabled && !additions) confirmSkills()
        }
      }
    }
    if (!enabled) {
      if (!additions) return
      expectedMessage = additions
      delivered = async () => confirmSkills?.()
      return note(additions)
    }
    revived = event.reason === 'revive' && child(ctx)
    wakeNotes = []
    if (revived) return
    if (roleFor(ctx) === 'worker') {
      const worker = await modules(ctx, project).context(memory ?? carriedWorker)
      if (!worker || !current(ctx, token)) return
      await observeContext(project, 'omp', session, 'prompt', worker.memory.observation)
      if (!current(ctx, token)) return
      if (worker.changed)
        delivered = async () => {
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
      const { files, map } = await initialSession(project, carried ?? looks.map?.suggested)
      const counts = await taskCounts(project)
      if (!branch.current) return
      carried = undefined
      block = {
        version: SESSION_FILES_VERSION,
        root,
        level,
        doctrine: sessionDoctrine(project.settings, level, canContinue('omp')).doctrine,
        files: renderSessionFiles(files, counts),
      }
      looks = { ...looks, map }
    }
    if (fresh) {
      omp.appendEntry(blockEntry, block)
      omp.appendEntry(checkpointEntry, { root, checkpoint: mapCheckpoint(looks) })
    }
    const manual = resume && event.prompt === resume.text ? resume.saved : undefined
    boundary = undefined
    const told = await atPrompt(courier(ctx, project), { runStarts: true, owner: !manual, restoring: !!manual })
    if (manual?.prompt) told.notes.push(manual.prompt)
    if (additions) told.notes.push(additions)
    const id = manual?.waiting ?? told.waiting
    let shiftStart = manual?.start ?? told.start
    if (!fresh && (manual?.restored || (id && isSaved(id)))) {
      const counts = await taskCounts(project)
      if (counts) told.notes.unshift(counts)
      shiftStart = startWithCounts(shiftStart, counts)
    }
    if (!branch.current || !block) return
    if (shiftStart?.continuation && openTodos(omp, ctx)) {
      told.notes.push(OMP_OPEN_TODOS)
      shiftStart = { ...shiftStart, continuation: shiftStart.continuation + '\n\n' + OMP_OPEN_TODOS }
    }
    const { doctrine, files } = block
    await observeContext(project, 'omp', session, 'prompt', { role: 'main', doctrine, files })
    await observeStart(project, 'omp', session, shiftStart, { doctrine, files })
    if (!branch.current) return
    const content = told.notes.join('\n\n')
    if (additions || told.startupNotice || manual?.prompt || (gauge.offeredRecovery !== undefined && gauge.native && told.hint))
      expectedMessage = content
    const customType = id || manual?.cached ? branch.offer(id ?? '', content, manual?.cached) : 'shift'
    delivered = async () => {
      resume = undefined
      confirmSkills?.()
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
      if (editShared && !child(ctx)) workerBatch.add(event.toolCallId)
      return
    }
    const token = generation
    await turn?.interruptPending(OMP_RESUMED)
    if (!current(ctx, token)) return
    const project = await load(ctx)
    if (!current(ctx, token)) return
    const notes = await beforeTool(courier(ctx, project))
    if (current(ctx, token)) calls.set(event.toolCallId, notes)
  })
  omp.on('tool_execution_end', async (event, ctx) => {
    if (!current(ctx)) return
    if (roleFor(ctx) === 'worker') {
      workerBatch.delete(event.toolCallId)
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
    if (roleFor(ctx) === 'worker' && !revived) {
      workerBatch.delete(event.toolCallId)
      if (workerBatch.size) return
      const worker = await modules(ctx, await load(ctx)).context(memory ?? carriedWorker)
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
      readOnly: ['read', 'grep', 'find', 'ls'].includes(event.toolName),
      content: typeof event.input.content === 'string' ? event.input.content : undefined,
      written: typeof path === 'string' ? toolPath(ctx.cwd, path) : undefined,
      shellWrite: event.toolName === 'bash' && !event.isError,
    }
    if (!notes) return nestedResult(courier(ctx, project), result)
    const added = await afterTool(courier(ctx, project), notes, result)
    if (current(ctx, token) && roleFor(ctx) === 'main' && added.length) return { additionalContext: added.join('\n\n') }
  })
}
