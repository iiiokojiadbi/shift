import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type {
  CompactionEntry,
  CompactionResult,
  ExtensionAPI,
  ExtensionContext,
  InputEvent,
  SessionEntry,
  ToolResultEvent,
} from '@earendil-works/pi-coding-agent'
import { estimateTokens, findCutPoint, SettingsManager } from '@earendil-works/pi-coding-agent'
import type { TSchema } from 'typebox'
import type {
  ContinueWith,
  Courier,
  Gauge,
  GaugeKeeper,
  LetGoHarness,
  Looks,
  Loop,
  LoopState,
  Note,
  Project,
  SessionFile,
  ShiftRole,
} from '../../core/src/index'
import {
  acknowledgeWorkerWrite,
  acknowledgeWrite,
  addGrowth,
  afterTool,
  afterTurn,
  afterWrite,
  atPrompt,
  awaitReplacement,
  beforeTool,
  checkpointChanged,
  contentChars,
  countGrowth,
  documentRead,
  dropWaiting,
  formatK,
  FRESH_GAUGE,
  FRESH_LOOKS,
  FRESH_LOOP,
  fromRoot,
  gaugeStatus,
  HELD,
  hintOptions,
  holdOwner,
  initialMap,
  isNotice,
  isSaved,
  isShiftReview,
  launchProfile,
  letGoGauge,
  MAIN_SHIFT_TOOLS,
  mapCheckpoint,
  mayUseShiftTool,
  measuredThreshold,
  MOD,
  nestedResult,
  normalizeReadInput,
  observeContext,
  observeStart,
  OWNER_NOT_STARTED,
  ownerStarted,
  readSuggestions,
  registerShift,
  renderSessionFiles,
  replacedWatch,
  RESUME_COMMAND,
  RESUME_DESCRIPTION,
  resumeWithInput,
  sessionDoctrine,
  sessionFiles,
  sessionRoleFor,
  SETTINGS,
  SHIFT_COMMAND,
  SHIFT_NOW_DESCRIPTION,
  SHIFT_REVIEW_REQUIRED,
  shiftBase,
  shiftCommandProblem,
  shiftNow,
  type ShiftStart,
  shownTools,
  SOURCES,
  startSession,
  startupRole,
  startWithCounts,
  type Suggestions,
  taskCounts,
  TASKS_COMMAND,
  TASKS_DESCRIPTION,
  tasksView,
  TOOL,
  TOOLS,
  WorkerBatch,
  workerEditing,
  type WorkerMemory,
  type WorkerWatch,
} from '../../core/src/index'
import { projectAt, startupPort, toolPath } from './store'

const OURS: ReadonlySet<string> = new Set(TOOLS.map(tool => tool.name))
// pi's tools that only read: nothing to look at after them.
const READING: ReadonlySet<string> = new Set(['read', 'grep', 'find', 'ls'])

// The custom entry that keeps a wait note across a reload: the extension's own state lives only as long as its runtime.
const DELIVERY_ENTRY = `${MOD}:delivery`
const LETTER_BRANCH = `${MOD}:letter-branch`
const OFFER_ENTRY = `${MOD}:offered`
type LetterOffer = {
  id: string
  hash: string
  cached?: string
  localOnly?: boolean
  start?: { initial: string; length: number; hash: string }
}
const hashText = (text: string) => createHash('sha256').update(text).digest('hex')
const WAIT_ENTRY = `${MOD}:wait`

// RPC has a UI API too. Older hosts without mode information keep their existing behavior.
function nonTerminal(ctx: ExtensionContext) {
  return ctx.mode === 'print' || ctx.mode === 'json' || ctx.mode === 'rpc'
}

export default function shift(pi: ExtensionAPI): void {
  // Pi workers run in child processes and inherit the main process environment.
  const inherited = process.env.SHIFT_PI_MAIN
  const binding = (cwd: string) => `${process.pid}:${resolve(cwd)}`
  const child = inherited !== undefined && inherited !== '' && !inherited.startsWith(`${process.pid}:`)
  let role: ShiftRole = 'unverified'
  let editShared = false
  const profile = launchProfile('pi', startupPort(process.cwd()))
  let carried: Suggestions | undefined
  let carriedWorker: WorkerWatch | undefined
  let workerBatch = new WorkerBatch()
  async function knowledge(project: Project, saved?: WorkerMemory, reads?: string[]) {
    return registerShift({
      knowledge: {
        role: child ? 'worker' : role,
        editShared: !child && editShared,
        project: async () => project,
        tools: !child,
        notifyChanges: true,
      },
    }).context(saved ?? carriedWorker, reads)
  }
  const workerEntry = `${MOD}:worker-watch`
  const suggestionEntry = `${MOD}:document-receipts`
  function receipts(ctx: ExtensionContext, data: unknown) {
    const saved = data as { session: string; root: string; role: ShiftRole; suggested: Suggestions }
    if (saved.session === ctx.sessionManager.getSessionId() && saved.root === ctx.cwd && saved.role === role) return saved.suggested
  }
  let memory: WorkerMemory | undefined
  let workerSession = ''
  let pendingWorker: WorkerMemory | undefined
  let acceptPrompt: (() => Promise<void>) | undefined
  function restoreWorker(ctx: ExtensionContext) {
    const id = ctx.sessionManager.getSessionId()
    if (workerSession !== id) {
      workerSession = id
      carriedWorker = undefined
      workerBatch = new WorkerBatch()
      pendingWorker = memory = undefined
      for (const entry of ctx.sessionManager.getBranch().toReversed()) {
        if (entry.type === 'compaction') break
        if (entry.type === 'custom' && entry.customType === suggestionEntry) {
          const suggested = receipts(ctx, entry.data)
          if (suggested) carriedWorker = { root: ctx.cwd, files: {}, suggested, replaced: true }
          break
        }
        if (entry.type === 'custom' && entry.customType === workerEntry) {
          memory = entry.data as WorkerMemory
          break
        }
      }
    }
  }
  function rememberWorker(value: WorkerMemory) {
    memory = value
    if (!child) pi.appendEntry(workerEntry, value)
  }
  async function workerPrompt(ctx: ExtensionContext, project?: Project) {
    restoreWorker(ctx)
    const block = await knowledge(project ?? (await branchProject(ctx)), memory, workerBatch.pending())
    pendingWorker = block?.changed ? block.memory : undefined
    if (block?.notice) return { message: { customType: MOD, content: block.notice, display: false } }
  }
  pi.on('context_with_system', async (event, ctx) => {
    if (role === 'main' && acceptPrompt) {
      const confirm = acceptPrompt
      acceptPrompt = undefined
      await confirm()
    }
    if (child ? (await profile) === 'off' : role !== 'worker') return
    const first = event.messages[0]
    if (first?.role !== 'system') return
    restoreWorker(ctx)
    const project = await branchProject(ctx)
    const block = await knowledge(project, pendingWorker ?? memory)
    if (!block) return
    if (pendingWorker) {
      workerBatch.take()
      rememberWorker(pendingWorker)
    } else if (!block.notice && block.changed) rememberWorker(block.memory)
    pendingWorker = undefined
    await observeContext(project, 'pi', workerSession, 'prompt', block.memory.observation)
    return { messages: [{ ...first, sections: { ...first.sections, shift_map: block.text } }, ...event.messages.slice(1)] }
  })
  function clearWorker() {
    carriedWorker = replacedWatch(memory?.watch ?? carriedWorker)
    workerBatch = new WorkerBatch()
    pendingWorker = memory = undefined
  }
  function withNotes(event: ToolResultEvent, added: string[]) {
    return {
      content: [...event.content, ...added.map(each => ({ type: 'text' as const, text: each }))],
      structuredContent: event.structuredContent,
    }
  }
  async function workerTool(event: ToolResultEvent, ctx: ExtensionContext) {
    restoreWorker(ctx)
    const file =
      event.toolName === 'read' && !event.isError && typeof event.input.path === 'string' && editShared && !child
        ? toolPath(ctx.cwd, event.input.path)
        : undefined
    if (!workerBatch.end(event.toolCallId, file ? fromRoot(ctx.cwd, file) : undefined)) return
    const block = await knowledge(await branchProject(ctx), memory, workerBatch.take())
    if (!block?.changed) return
    rememberWorker(block.memory)
    if (block.notice) return withNotes(event, [block.notice])
  }
  if (child) {
    pi.on('tool_result', async (event, ctx) => {
      if ((await profile) !== 'off') return workerTool(event, ctx)
    })
    pi.on('session_compact', clearWorker)
    pi.on('session_tree', clearWorker)
    pi.on('before_agent_start', async (_, ctx) => {
      if ((await profile) !== 'off') return workerPrompt(ctx)
    })
    return
  }
  let launched: Promise<ShiftRole> | undefined
  const roleEntry = `${MOD}:role`
  // Forking before the marker can copy an empty path into a new runtime. The host supplies the old file.
  async function workerSource(file: string | undefined) {
    if (!file) return true
    const stream = createReadStream(file, { encoding: 'utf8' })
    try {
      for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
        if (!line.includes(roleEntry)) continue
        const row = JSON.parse(line)
        if (row.type === 'custom' && row.customType === roleEntry && row.data === 'worker') return true
      }
      return false
    } catch {
      return true
    } finally {
      stream.destroy()
    }
  }
  let loop: LoopState = FRESH_LOOP
  // The host mutates the session manager in place when it changes branches.
  // Old callbacks can settle the archive but cannot write or wake the new tip.
  let generation = 0
  let gauge: Gauge = FRESH_GAUGE
  // Set by the owner's own input, consumed by the run it starts.
  let ownerTyped = false
  // false when the project's settings turn the mod off, and false until the project starts Shift; read at each
  // session start.
  let enabled = true
  let started = true
  // The documents' tocs and the map are refreshed at the first run of a session, before anything looks at them.
  let mapFile: SessionFile | null | undefined
  let counts = ''
  let others: SessionFile[] = []
  let doctrine = ''
  let loadedBlock: string | null = null
  const mapEntry = `${MOD}:map`
  const fileEntry = `${MOD}:map-file`

  // A command can acknowledge the branch message before its first prompt is prepared.
  let admitted: ShiftStart | undefined
  let offer: LetterOffer | null = null
  function offerLetter(id: string | undefined, text: string, cached?: string, localOnly = false, start?: ShiftStart) {
    if (id === '' && loop.note?.held?.length) {
      id = loop.note.dir
      localOnly = true
    }
    if (id === undefined || (!localOnly && !isSaved(id) && !isNotice(id))) return false
    offer = { id, hash: hashText(text), cached, localOnly }
    // Save only the bounds and digest of Shift's own prefix. The host retains the message across a reload.
    if (start?.initial && start.id === id && start.continuation && text.startsWith(start.continuation)) {
      offer.start = { initial: start.initial, length: start.continuation.length, hash: hashText(start.continuation) }
    }
    pi.appendEntry(OFFER_ENTRY, offer)
    return true
  }

  // pi queues sends without returning their outcome. Only the matching message on
  // this branch proves admission, including after a failed start or a process restart.
  async function confirmLetter(ctx: ExtensionContext) {
    if (!offer) return
    const pending = offer
    const active = loopOf(ctx)
    const branch = ctx.sessionManager.getBranch()
    for (let i = branch.length - 1; i >= 0; i--) {
      const entry = branch[i]
      if (!entry || (entry.type === 'custom' && entry.customType === OFFER_ENTRY)) break
      const content =
        entry.type === 'custom_message' && entry.customType === MOD
          ? entry.content
          : entry.type === 'message' && entry.message.role === 'user'
            ? entry.message.content
            : undefined
      if (!content) continue
      const text =
        typeof content === 'string'
          ? content
          : content
              .filter(part => part.type === 'text')
              .map(part => part.text)
              .join('')
      if (hashText(text) !== pending.hash) continue
      await dropWaiting(active, pending.localOnly ? undefined : await branchProject(ctx), pending.id, pending.cached)
      if (pending === offer) {
        pi.appendEntry(OFFER_ENTRY, null)
        offer = null
        if (pending.start) {
          const continuation = text.slice(0, pending.start.length)
          if (hashText(continuation) === pending.start.hash) admitted = { id: pending.id, initial: pending.start.initial, continuation }
        }
      }
      return
    }
  }

  function restoreBranch(ctx: ExtensionContext) {
    admitted = undefined
    workerSession = ''
    acceptPrompt = undefined
    generation++
    const offered = ctx.sessionManager.getBranch().findLast(entry => entry.type === 'custom' && entry.customType === OFFER_ENTRY)
    offer = offered?.type === 'custom' ? (offered.data as LetterOffer | null) : null
    looks = FRESH_LOOKS
    carried = undefined
    mapFile = undefined
    counts = ''
    loadedBlock = null
    outside.clear()
    for (const entry of ctx.sessionManager.getBranch().toReversed()) {
      if (entry.type === 'compaction') break
      if (entry.type !== 'custom') continue
      if (entry.customType === suggestionEntry) {
        carried = receipts(ctx, entry.data)
        break
      }
      if (entry.customType === mapEntry && !looks.map) looks = { ...looks, ...(entry.data as ReturnType<typeof mapCheckpoint>) }
      if (entry.customType === fileEntry) {
        const saved = entry.data as {
          root?: string
          map: SessionFile | null
          counts?: string
          others?: SessionFile[]
          doctrine?: string
        } | null
        if (!saved?.others || !saved.doctrine || saved.root !== ctx.cwd) {
          looks = FRESH_LOOKS
          break
        }
        doctrine = saved.doctrine
        others = saved.others
        counts = saved.counts ?? ''
        mapFile = saved.map
        break
      }
    }
    if (!looks.map) mapFile = undefined
    if (
      !looks.ownerStarted &&
      ctx.sessionManager
        .getEntries()
        .some(
          entry =>
            (entry.type === 'message' && entry.message.role === 'user') ||
            (entry.type === 'custom' && entry.customType === mapEntry && (entry.data as Looks)?.ownerStarted),
        )
    )
      looks = { ...looks, ownerStarted: true }
  }
  // The records as last seen and the agent's tools running now; what changed before each tool began, by its call.
  let looks: Looks = FRESH_LOOKS
  const outside = new Map<string, Note[]>()

  const text = (body: string) => ({ content: [{ type: 'text' as const, text: body }], details: undefined })
  const schema = (shape: object) => shape as TSchema

  // Every tool of the table; the session's start takes the ones the project does not show out of the active set.
  for (const tool of TOOLS) {
    pi.registerTool({
      name: tool.name,
      label: tool.label,
      description: tool.description,
      parameters: schema(tool.schema),
      ...(tool.writes ? { executionMode: 'sequential' as const } : {}),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        if (nonTerminal(ctx)) throw Error('Shift requires an interactive pi terminal.')
        const actor = ctx.sessionManager.getSessionId()
        const done = await registerShift({
          knowledge: {
            host: 'pi',
            tools: true,
            role,
            editShared,
            project: () => branchProject(ctx),
            documentRead: (p, paths) =>
              role === 'main'
                ? documentRead(
                    courierOf(ctx, async () => p),
                    p,
                    paths,
                  )
                : workerBatch.defer(paths)
                  ? Promise.resolve('')
                  : readSuggestions(p, paths, async change => {
                      if (!memory?.watch || workerSession !== actor) return
                      const watch = change(memory.watch)
                      if (watch !== memory.watch) rememberWorker({ ...memory, watch })
                    }),
            workerReceipt: async (...args) => {
              if (memory && workerSession === actor) rememberWorker({ ...memory, watch: acknowledgeWorkerWrite(memory.watch, ...args) })
            },
          },
          memory: () => ({
            receipt: (project, path, before, after, budget, navigation) =>
              courierOf(ctx).updateLooks(looks => acknowledgeWrite(looks, project, path, before, after, undefined, budget, navigation)),
            loaded: async () => loadedBlock,
            reading: () => keeperOf(ctx, () => branchProject(ctx)).reading(),
            status: () => gaugeStatus(keeperOf(ctx, () => branchProject(ctx))),
          }),
          shift: () => ({
            sessionId: async () => ctx.sessionManager.getSessionId(),
            now: async () => Date.now(),
            loop: loopOf(ctx),
            cannotLetGo: async () => cannotLetGo(ctx, compaction(ctx).keepRecentTokens),
          }),
          continue: resumeOn(generation),
        }).run(tool, normalizeReadInput(tool.name, params as Record<string, unknown>))
        if ('deny' in done) throw new Error(done.deny)
        // The project has Shift now — started here or found started: its tools are active from here on, and its
        // doctrine comes with the next run.
        if (done.started === true) {
          await follow(ctx)
          if (done.startMap && !looks.map) looks = { ...looks, map: done.startMap }
        }

        return text(done.result)
      },
    })
  }

  pi.on('session_shutdown', (_event, ctx) => {
    if (process.env.SHIFT_PI_MAIN === binding(ctx.cwd)) delete process.env.SHIFT_PI_MAIN
  })

  function show(project: Project) {
    const names = shownTools(project.settings, project.started, role, undefined, editShared).map(tool => tool.name)
    pi.setActiveTools([...pi.getActiveTools().filter(name => !OURS.has(name)), ...names])
  }

  async function enterMain(ctx: ExtensionContext) {
    const start = await startSession(await branchProject(ctx, 'start'))
    enabled = start.enabled
    started = start.started
    for (const row of start.rows) tell(ctx, row.text, row.level)
    pi.setActiveTools([...pi.getActiveTools().filter(name => !OURS.has(name)), ...start.tools.map(tool => tool.name)])
    if (enabled) loop = { ...FRESH_LOOP, ...branchWait(ctx) }
  }

  // The project's phase as it is now, not as this process last saw it: the owner may have removed Shift's records or
  // turned it off, and another chat may have started it. The cached state and the active tools follow.
  async function follow(ctx: ExtensionContext, loaded?: Project): Promise<Project> {
    const project = loaded ?? (await branchProject(ctx))
    const nowStarted = project.started
    const nowEnabled = project.started && project.settings.enabled
    if (nowStarted === started && nowEnabled === enabled) return project
    // The tools first: a host that refuses them leaves the flags as they were, for the next call to try again.
    show(project)
    started = nowStarted
    enabled = nowEnabled
    // What the session cached of the project it left — its map, the records it saw, its task command — is read anew.
    mapFile = undefined
    loadedBlock = null
    looks = { ...looks, map: undefined, mapNotes: [] }
    outside.clear()

    return project
  }

  // What an owner who types a command in a project without Shift is told: nothing is run, nothing is written.
  const withoutShift = (ctx: ExtensionContext, project: Project) =>
    ctx.ui.notify(project.started ? `${MOD} is off in this project: ${SETTINGS} has enabled = false.` : OWNER_NOT_STARTED, 'info')

  function ownerCommand(ctx: ExtensionContext) {
    if (nonTerminal(ctx)) return false
    if (role === 'main') return true
    tell(ctx, MAIN_SHIFT_TOOLS, 'info')
    return false
  }

  pi.registerCommand(TASKS_COMMAND, {
    description: TASKS_DESCRIPTION,
    handler: async (_args, ctx) => {
      if (!ownerCommand(ctx)) return
      const project = await follow(ctx)
      if (!enabled) return withoutShift(ctx, project)
      ctx.ui.notify(await tasksView(project), 'info')
    },
  })

  function commandBlocked(ctx: ExtensionContext) {
    const problem = shiftCommandProblem(loop)
    if (problem) tell(ctx, problem, 'info')
    return !!problem
  }

  pi.registerCommand(SHIFT_COMMAND, {
    description: SHIFT_NOW_DESCRIPTION,
    handler: async (args, ctx) => {
      if (!ownerCommand(ctx)) return
      const project = await follow(ctx)
      if (!enabled) return withoutShift(ctx, project)
      // A normal run can take a follow-up. An accepted shift owns the next turn.
      if (commandBlocked(ctx)) return
      await confirmLetter(ctx)
      const now = await shiftNow(loopOf(ctx), args.trim(), project)
      const change = now.dir && isSaved(now.dir) && mapFile !== undefined ? await taskCounts(project) : ''
      if (change) now.text = change + '\n\n' + now.text
      if (commandBlocked(ctx)) return
      const queued = offerLetter(now.dir, now.text, undefined, false, startWithCounts(now.start, change))
      pi.sendUserMessage(withImages(now.text, now.attachments), ctx.isIdle() ? undefined : { deliverAs: 'followUp' })
      if (!queued) await now.delivered()
    },
  })

  pi.registerCommand(RESUME_COMMAND, {
    description: RESUME_DESCRIPTION,
    // The owner's words typed with the command go after the letter, as their own message that starts the turn.
    handler: async (args, ctx) => {
      if (!ownerCommand(ctx)) return
      const project = await follow(ctx)
      if (!enabled) return withoutShift(ctx, project)
      if (commandBlocked(ctx)) return
      await confirmLetter(ctx)
      await ownerStarted(courierOf(ctx))
      const resumed = await resumeWithInput(loopOf(ctx), project)
      const change = resumed.restored && resumed.prompt && mapFile !== undefined ? await taskCounts(project) : ''
      if (change) resumed.prompt = change + '\n\n' + resumed.prompt
      if (commandBlocked(ctx)) return
      ctx.ui.notify(resumed.text, 'info')
      if (resumed.prompt === undefined) return
      const words = args.trim()
      // Typed mid-run, both wait for the run to end.
      const busy = ctx.isIdle() ? {} : { deliverAs: 'followUp' as const }
      const queued = offerLetter(
        resumed.waiting ?? resumed.cached,
        resumed.prompt,
        resumed.cached,
        !resumed.waiting,
        startWithCounts(resumed.start, change),
      )
      pi.sendMessage(
        { customType: MOD, content: withImages(resumed.prompt, resumed.attachments), display: true },
        { triggerTurn: words === '', ...busy },
      )
      if (!queued) await resumed.delivered()
      if (words !== '') pi.sendUserMessage(words, ctx.isIdle() ? undefined : { deliverAs: 'followUp' })
    },
  })

  // Tools are registered before the project is known, so an off project only takes them out of the active set.
  // A wait note survives a reload: the last wait entry on the branch says whether one is still undelivered.
  pi.on('session_start', async (event, ctx) => {
    if (nonTerminal(ctx)) {
      enabled = false
      role = 'unverified'
      pi.setActiveTools(pi.getActiveTools().filter(name => !OURS.has(name)))
      return
    }
    // Native workers inherit this marker and skip registering Shift tools in their child processes.
    process.env.SHIFT_PI_MAIN = binding(ctx.cwd)
    const entries = ctx.sessionManager.getEntries()
    const saved = entries.findLast(entry => entry.type === 'custom' && entry.customType === roleEntry)
    const previous = saved?.type === 'custom' ? saved.data : undefined
    role = 'unverified'
    launched ??= startupRole(false, undefined, startupPort(ctx.cwd), { profile: await profile })
    const inherited = previous !== 'worker' && event.reason === 'fork' && (await workerSource(event.previousSessionFile))
    const verified = sessionRoleFor(await launched, inherited ? 'worker' : previous)
    editShared = verified === 'worker' && (await workerEditing(startupPort(ctx.cwd), await profile))
    role = verified
    if ((role === 'worker' || inherited) && previous !== 'worker') pi.appendEntry(roleEntry, 'worker')
    enabled = false
    started = false
    if (role === 'main') {
      restoreBranch(ctx)
      await enterMain(ctx)
    } else if (role === 'unverified') {
      pi.setActiveTools(pi.getActiveTools().filter(name => !OURS.has(name)))
    } else {
      workerSession = ''
      acceptPrompt = undefined
      generation++
      show(await branchProject(ctx))
    }
  })

  // Another branch has its own wait note, or none: a letter of the branch left behind never goes with this one.
  // Its history too: the gauge is counted anew from the branch.
  pi.on('session_tree', async (event, ctx) => {
    if (role === 'worker') workerSession = ''
    if (!enabled) return
    // Returning to an existing tip keeps its working letter. Continuing from
    // inside the tree creates a sibling with its own durable letter identity.
    if (
      event.newLeafId !== event.oldLeafId &&
      (event.summaryEntry || ctx.sessionManager.getEntries().some(entry => entry.parentId === event.newLeafId))
    ) {
      pi.appendEntry(LETTER_BRANCH, randomUUID())
    }
    loop = { ...FRESH_LOOP, ...branchWait(ctx) }
    gauge = FRESH_GAUGE
    restoreBranch(ctx)
  })

  // The owner's own input: only a message that starts a run takes the waiting letter with it. An extension's message
  // comes after any owner input another extension took without a run, so it clears what that left.
  pi.on('input', async (event, ctx) => {
    if (event.source === 'extension') {
      ownerTyped = false
      return
    }
    if (!enabled) return
    // While a shift waits for its run to end or lets the history go, the owner's message is held and goes after the
    // letter: pi sends what was typed during the let-go as soon as it ends, before the letter. A command runs as it is.
    if (!event.text.startsWith('/') && (await holdOwner(loopOf(ctx), { text: event.text, attachments: event.images }))) {
      tell(ctx, HELD, 'info')
      return { action: 'handled' as const }
    }
    if (event.streamingBehavior === undefined) ownerTyped = true
  })

  // The doctrine every run; between turns a hint, and after a wait the letter, follow the owner's message.
  pi.on('before_agent_start', async (event, ctx) => {
    if (nonTerminal(ctx) || role === 'unverified') return
    if (role !== 'main') {
      const project = await branchProject(ctx)
      show(project)
      return workerPrompt(ctx, project)
    }
    acceptPrompt = undefined
    const project = once(ctx)
    const loadedProject = await follow(ctx, await project())
    if (!enabled) return
    // A task command from an earlier project, or one the owner removed or replaced: the instructions name the setup
    // tool instead. It is a file in its folder, not anything that sits at its path.
    await confirmLetter(ctx)
    // A session's first run refreshes the tocs and the map before the documents' stamps are first looked at.
    const fresh = mapFile === undefined
    if (fresh) {
      doctrine = sessionDoctrine(loadedProject.settings).doctrineBody
      const files = await sessionFiles(loadedProject)
      mapFile = files.find(file => file.path === loadedProject.settings.files.shift) ?? null
      looks = { ...looks, map: await initialMap(loadedProject, files, carried ?? looks.map?.suggested), mapNotes: [] }
      carried = undefined
      counts = await taskCounts(loadedProject)
      others = files.filter(file => file.path !== loadedProject.settings.files.shift)
      pi.appendEntry(fileEntry, { root: ctx.cwd, map: mapFile, counts, others, doctrine })
      pi.appendEntry(mapEntry, mapCheckpoint(looks))
    }
    // Records changed between runs — by the owner's hand or another session — a hint, and after a wait the letter.
    const owner = event.messageType === 'user' && ownerTyped
    if (owner) ownerTyped = false
    const told = await atPrompt(courierOf(ctx, project), { runStarts: true, owner })
    let start = told.start ?? admitted
    admitted = undefined
    if (!fresh && told.waiting && isSaved(told.waiting)) {
      const change = await taskCounts(loadedProject)
      if (change) told.notes.unshift(change)
      start = startWithCounts(start, change)
    }
    event.systemPromptOptions.sections[MOD] = doctrine
    // pi wraps contextFiles as project paths. Only real extras and previously delivered
    // legacy entries belong there. Preserve the saved representation until compaction.
    const files = mapFile ? [mapFile, ...others] : others
    loadedBlock = renderSessionFiles(files, counts)
    const extras = others.filter(file => !file.name)
    const block = extras.length
      ? renderSessionFiles(
          files.filter(file => file === mapFile || file.name),
          counts,
        )
      : loadedBlock
    if (block) event.systemPromptOptions.sections.shift_map = block
    const ours = new Set(files.map(file => file.path))
    event.systemPromptOptions.contextFiles = [
      ...event.systemPromptOptions.contextFiles.filter(file => !ours.has(file.path)),
      ...extras.map(file => ({ path: file.path, content: file.text })),
    ]
    await observeContext(loadedProject, 'pi', ctx.sessionManager.getSessionId(), 'prompt', { role: 'main', doctrine, files: loadedBlock })
    await observeStart(loadedProject, 'pi', ctx.sessionManager.getSessionId(), start, { doctrine, files: loadedBlock })
    if (told.notes.length === 0) return told.delivered()

    const content = withImages(told.notes.join('\n\n'), told.attachments)
    const queued = offerLetter(told.waiting, told.notes.join('\n\n'))
    acceptPrompt = () => told.delivered(!queued)
    return { message: { customType: MOD, content, display: true } }
  })

  // Every message of the history is counted by source.
  pi.on('message_end', async (event, ctx) => {
    if (!enabled) return
    const source = growthSource(event.message)
    if (source !== null)
      await countGrowth(
        keeperOf(ctx, () => branchProject(ctx)),
        source,
        messageChars(event.message),
      )
  })

  // Every note to the agent mid-run goes with a tool's result: what changed in the records around a tool of the agent,
  // the docs after a write, a hint. A nested tool's write gets only the docs.
  pi.on('tool_call', async (event, ctx) => {
    if (OURS.has(event.toolName) && !mayUseShiftTool(event.toolName, role, editShared)) return { block: true, reason: MAIN_SHIFT_TOOLS }
    if (event.toolName === TOOL && event.input.action !== 'prepare' && !isShiftReview(event.input.review))
      return { block: true, reason: SHIFT_REVIEW_REQUIRED }
    if (event.parentToolCallId !== undefined) return
    if (role === 'worker' && editShared) {
      restoreWorker(ctx)
      workerBatch.begin(event.toolCallId)
      return
    }
    if (!enabled) return
    outside.set(event.toolCallId, await beforeTool(courierOf(ctx, once(ctx))))
  })

  pi.on('tool_result', async (event, ctx) => {
    if (role === 'worker') return workerTool(event, ctx)
    if (!enabled) return
    if (event.toolName === TOOL && event.input.action !== 'prepare' && !isShiftReview(event.input.review)) return
    const path = (event.toolName === 'edit' || event.toolName === 'write') && !event.isError ? event.input.path : undefined
    const written = typeof path === 'string' ? toolPath(ctx.cwd, path) : undefined
    const courier = courierOf(ctx, once(ctx))
    const file =
      event.toolName === 'read' && !event.isError && typeof event.input.path === 'string' ? toolPath(ctx.cwd, event.input.path) : undefined
    const content = typeof event.input.content === 'string' ? event.input.content : undefined
    if (event.parentToolCallId !== undefined) {
      if (outside.has(event.parentToolCallId))
        await nestedResult(courier, { read: file, written, content, shellWrite: event.toolName === 'bash' && !event.isError })
      else if (written !== undefined) await afterWrite(courier, written)
      return
    }
    const matched = outside.has(event.toolCallId)
    const before = outside.get(event.toolCallId) ?? []
    outside.delete(event.toolCallId)
    const added = await afterTool(courier, before, {
      own: OURS.has(event.toolName),
      read: file,
      readOnly: READING.has(event.toolName),
      written,
      content,
      shellWrite: matched && event.toolName === 'bash' && !event.isError,
    })
    if (added.length === 0) return

    return withNotes(event, added)
  })

  // A call blocked before it ran has no result: it ends here, so the tools after it still know what runs.
  pi.on('tool_execution_end', async (event, ctx) => {
    if (role === 'worker') {
      workerBatch.end(event.toolCallId)
      return
    }
    if (!enabled || !outside.has(event.toolCallId)) return
    outside.delete(event.toolCallId)
    await afterTool(courierOf(ctx), [], null)
  })

  // pi's own let-go at its threshold would go without the letter's Hold: an accepted shift lets go once the run settles.
  pi.on('session_before_compact', async event => {
    if (enabled && loop.pending !== null && event.reason === 'threshold') return { cancel: true }
  })

  // The shift lets go once the run has settled: compacting aborts whatever runs, so never from inside the turn. Not
  // awaited: pi defers every prompt until its settled handlers return, so an owner's message sent during the let-go
  // would come only after the shift is over, too late to be held, and run before the shift's message.
  pi.on('agent_settled', async (event, ctx) => {
    if (!enabled) return
    const branch = generation
    await confirmLetter(ctx)
    if (admitted && branch === generation && mapFile !== undefined) {
      const start = admitted
      admitted = undefined
      const project = await branchProject(ctx)
      if (branch === generation)
        await observeStart(project, 'pi', ctx.sessionManager.getSessionId(), start, { doctrine, files: loadedBlock })
    }
    if (branch !== generation || loop.pending === null) return
    const expected = loop.pending.dir
    const active = loopOf(ctx)
    void branchProject(ctx)
      .then(project => afterTurn(project, active, letGoOf(ctx, branch), event.aborted, expected))
      .catch((error: unknown) => tell(ctx, `the shift did not finish: ${String(error)}`, 'error'))
  })

  // Any compaction starts a new stretch; one the agent did not ask for is told to it at its next look.
  pi.on('session_compact', (event, ctx) => {
    admitted = undefined
    acceptPrompt = undefined
    const suggested = role === 'worker' ? (memory?.watch?.suggested ?? carriedWorker?.suggested) : (looks.map?.suggested ?? carried)
    if (suggested) pi.appendEntry(suggestionEntry, { root: ctx.cwd, session: ctx.sessionManager.getSessionId(), role, suggested })
    if (role === 'worker') clearWorker()
    if (!enabled) return
    gauge = letGoGauge(event.reason !== 'manual')
    carried = suggested
    mapFile = undefined
    looks = { ...looks, map: undefined, mapNotes: [] }
  })

  // The notes to the agent over the extension's runtime: the looks at the records, the loop and the gauge.
  function courierOf(ctx: ExtensionContext, project: () => Promise<Project> = once(ctx)): Courier {
    return {
      loop: loopOf(ctx),
      gauge: keeperOf(ctx, project),
      project,
      looks: async () => looks,
      updateLooks: async change => {
        const previous = looks
        looks = change(previous)
        if (checkpointChanged(previous, looks) && (looks.map || previous.ownerStarted !== looks.ownerStarted))
          pi.appendEntry(mapEntry, mapCheckpoint(looks))
      },
    }
  }

  // The loop's state in the extension's runtime; a wait note also in a session entry, so it survives a reload.
  function loopOf(ctx: ExtensionContext): Loop {
    const branch = generation
    return {
      read: async () => (branch === generation ? loop : FRESH_LOOP),
      update: async change => {
        if (branch !== generation) return
        const before = loop
        const next = change(before)
        if (next.pending && next.pending !== before.pending) pi.appendEntry(DELIVERY_ENTRY, next.pending.dir)
        const held = next.letting?.held
        if (next.note !== before.note || next.received !== before.received || held !== before.letting?.held) {
          // Input marked handled leaves pi's queue. Park it before returning, even if the
          // process dies before the host reports a result or the archive has a wait.
          const note = held?.length ? { dir: '', context: '', files: [], held } : next.note
          pi.appendEntry(WAIT_ENTRY, { note, received: next.received })
        }
        loop = next
      },
      tell: (row, level) => tell(ctx, row, level),
    }
  }

  function resumeOn(branch: number, start?: ShiftStart): ContinueWith {
    return async (prompt, attachments, receipt) => {
      if (branch !== generation) throw new Error('The active branch changed.')
      // The images of the owner's held messages go with it as pi gave them.
      const content = withImages(prompt, attachments)
      if (receipt) offerLetter(receipt.dir, prompt, undefined, receipt.localOnly, start)
      pi.sendMessage({ customType: MOD, content, display: true }, { triggerTurn: true })
    }
  }

  // pi compacts with callbacks; the next turn starts from a custom message.
  function letGoOf(ctx: ExtensionContext, branch: number): LetGoHarness {
    let starting: ShiftStart | undefined
    return {
      fill: async () => ctx.getContextUsage()?.tokens ?? undefined,
      letGo: instructions =>
        awaitReplacement(report => {
          if (branch !== generation) return report({ outcome: 'unknown', reason: 'The active branch changed.' })
          const boundary = () => ctx.sessionManager.getBranch().findLast(entry => entry.type === 'compaction')?.id
          const previous = boundary()
          ctx.compact({
            customInstructions: instructions,
            onError: error => {
              // pi can throw from post-compaction work after appending the new history.
              let unchanged = false
              try {
                unchanged = branch === generation && boundary() === previous
              } catch {
                // A lost branch cannot establish that the original history is intact.
              }
              report({ outcome: unchanged ? 'refused' : 'unknown', reason: error.message })
            },
            onComplete: (result: CompactionResult) =>
              report({
                outcome: 'replaced',
                before: result.tokensBefore ?? undefined,
                after: result.estimatedTokensAfter ?? undefined,
              }),
          })
        }),
      admission: 'queued',
      starting: start => {
        if (branch === generation) starting = start
      },
      continueWith: (...args) => resumeOn(branch, starting)(...args),
    }
  }

  // The active settings include trust decisions and runtime overrides. Resolve model-specific values in pi.
  function compaction(ctx: ExtensionContext) {
    return SettingsManager.inMemory({ compaction: pi.getSettings().compaction }).getCompactionSettings(ctx.model)
  }

  // The gauge in the extension's runtime; the history and the base read from the session. pi compacts by itself once
  // the free room falls under `reserveTokens`.
  function keeperOf(ctx: ExtensionContext, project: () => Promise<Project>): GaugeKeeper {
    return {
      read: async () => gauge,
      update: async change => {
        gauge = change(gauge)
      },
      history: async () => {
        let counted = FRESH_GAUGE
        for (const message of ctx.sessionManager.buildSessionProjection().messages) {
          const source = growthSource(message)
          if (source !== null) counted = addGrowth(counted, source, messageChars(message))
        }

        return counted.growth
      },
      base: async () => shiftBase(await project(), ctx.sessionManager.getSessionId()),
      reading: async () => {
        const usage = ctx.getContextUsage()
        const window = usage?.contextWindow ?? ctx.model?.contextWindow ?? 0
        const settings = compaction(ctx)

        return {
          ...hintOptions((await project()).settings.hints),
          tokens: usage?.tokens ?? undefined,
          window,
          threshold: settings.enabled ? measuredThreshold(window, window - settings.reserveTokens) : null,
        }
      },
    }
  }
}

function withImages(text: string, attachments?: readonly unknown[]) {
  const images = (attachments ?? []) as NonNullable<InputEvent['images']>
  return images.length ? [{ type: 'text' as const, text }, ...images] : text
}

// The wait note of the branch the session stands on: its last wait entry, written whenever the note changes. A note
// cleared by a message rewound off this branch still waits on it: every clearing is followed by the message that
// carries the letter — the mod's, or the owner's /shift. The system prompt pi records as a message carries none.
type BranchWait = Pick<LoopState, 'note' | 'received'>
function branchWait(ctx: ExtensionContext): BranchWait {
  let followed = false
  for (const entry of ctx.sessionManager.getBranch().toReversed()) {
    if (entry.type === 'custom' && entry.customType === OFFER_ENTRY && entry.data === null) followed = true
    if ((entry.type === 'custom_message' && entry.customType === MOD) || (entry.type === 'message' && entry.message.role !== 'system'))
      followed = true
    if (entry.type === 'custom' && entry.customType === DELIVERY_ENTRY) break
    if (entry.type !== 'custom' || entry.customType !== WAIT_ENTRY) continue
    const wait = entry.data as BranchWait | undefined
    if (wait && (wait.note !== null || wait.received || followed)) return wait
  }

  return { note: null }
}

// What a let-go summarizes: the conversation, not the system prompt pi records as a message of its own.
function summarized(entry: SessionEntry): boolean {
  return entry.type === 'message' ? entry.message.role !== 'system' : entry.type === 'custom_message' || entry.type === 'branch_summary'
}

// pi lets go only of the messages before the cut it finds by keepRecentTokens, counted from the last let-go; with none
// there — a history no bigger, the cut on its first message — it refuses as "session too small". The same cut is
// found here, before the shift is accepted.
function cannotLetGo(ctx: ExtensionContext, keep: number): string | null {
  const branch = ctx.sessionManager.getBranch()
  const last = branch.findLastIndex(entry => entry.type === 'compaction')
  const kept = last === -1 ? -1 : branch.findIndex(entry => entry.id === (branch[last] as CompactionEntry).firstKeptEntryId)
  const start = kept === -1 ? Math.max(0, last + 1) : kept
  const cut = findCutPoint(branch, start, branch.length, keep)
  if (branch.slice(start, cut.firstKeptEntryIndex).some(summarized)) return null
  const since = branch.slice(start).reduce((sum, entry) => sum + (entry.type === 'message' ? estimateTokens(entry.message) : 0), 0)

  return `the history since the last let-go is about ${formatK(since)} tokens, and pi keeps its last ${formatK(keep)} whole, so it has nothing to let go.`
}

// The project loaded once for the hook at hand.
async function branchProject(ctx: ExtensionContext, lifecycle?: 'start'): Promise<Project> {
  const actor = ctx.sessionManager.getSessionId()
  const entries = ctx.sessionManager.getBranch()
  const anchor = entries.findLast(entry => entry.type === 'custom' && entry.customType === DELIVERY_ENTRY)
  const branch = anchor?.type === 'custom' && typeof anchor.data === 'string' ? anchor.data : null
  const letter = entries.findLast(entry => entry.type === 'custom' && entry.customType === LETTER_BRANCH)
  const letterSession = letter?.type === 'custom' ? JSON.stringify([actor, letter.data]) : actor
  const project = await projectAt(ctx.cwd, actor, letterSession, lifecycle)
  project.deliveryKey = JSON.stringify([actor, branch])
  return project
}

function once(ctx: ExtensionContext): () => Promise<Project> {
  const loading = branchProject(ctx)
  return () => loading
}

// A row for the owner; a context gone stale with its session has no one to tell.
function tell(ctx: ExtensionContext, row: string, kind: 'info' | 'warning' | 'error'): void {
  try {
    ctx.ui.notify(row, kind)
  } catch {
    // The row is in about.md all the same.
  }
}

// Who a message came from, as the hint names it; digests of earlier history and a shell output the owner kept out of
// the context are not counted.
function growthSource(message: { role: string; toolName?: string; excludeFromContext?: boolean }): string | null {
  if (message.excludeFromContext === true) return null
  if (message.role === 'assistant') return SOURCES.responses
  if (message.role === 'user' || message.role === 'bashExecution') return SOURCES.owner
  if (message.role === 'toolResult') return message.toolName ?? SOURCES.tools
  if (message.role === 'compactionSummary' || message.role === 'branchSummary') return null

  return SOURCES.attachments
}

// A shell command the owner ran has its command and output instead of content; a change of the system prompt carries
// its text in sections.
function messageChars(message: object): number {
  const sections =
    'sections' in message && typeof message.sections === 'object' && message.sections !== null
      ? Object.values(message.sections).reduce((sum: number, text) => sum + (typeof text === 'string' ? text.length : 0), 0)
      : 0
  if ('content' in message) return contentChars(message.content) + sections
  if ('output' in message && typeof message.output === 'string') return message.output.length

  return sections
}
