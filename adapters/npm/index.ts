import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import {
  type CompactionResult,
  type ExtensionAPI,
  type ExtensionContext,
  formatSkillsForPrompt,
  type InputEvent,
  SettingsManager,
  type ToolResultEvent,
} from '@earendil-works/pi-coding-agent'
import { type TSchema } from 'typebox'
import {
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
  type Courier,
  type DeliverInput,
  dropWaiting,
  FRESH_GAUGE,
  FRESH_LOOKS,
  FRESH_LOOP,
  type Gauge,
  type GaugeKeeper,
  gaugeStatus,
  HELD,
  holdOwner,
  initialSession,
  isNotice,
  isSaved,
  isShiftReview,
  launchProfile,
  letGoGauge,
  type LetGoHarness,
  type Looks,
  type Loop,
  type LoopState,
  MAIN_SHIFT_TOOLS,
  mapCheckpoint,
  mapReader,
  mayUseShiftTool,
  measuredThreshold,
  MOD,
  nativeShift,
  nestedResult,
  normalizeReadInput,
  type Note,
  observeContext,
  observeStart,
  OWNER_NOT_STARTED,
  ownerStarted,
  pendingNative,
  type Project,
  promptBudget,
  registerShift,
  renderSessionFiles,
  restoredNative,
  RESUME_COMMAND,
  RESUME_DESCRIPTION,
  resumeWithInput,
  SESSION_FILES_VERSION,
  sessionDoctrine,
  type SessionFile,
  sessionRoleFor,
  SETTINGS,
  SHIFT_COMMAND,
  SHIFT_NOW_DESCRIPTION,
  SHIFT_REVIEW_REQUIRED,
  shiftBase,
  shiftCommandProblem,
  shiftNow,
  type ShiftRole,
  type ShiftStart,
  shownTools,
  skillDelivery,
  type SkillFile,
  type SkillReceipt,
  type SkillUpdate,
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
  workerEditing,
} from '../../core/src/index'
import { startupPort, toolPath } from '../../storage/node'
import {
  branchProject,
  branchWait,
  cannotLetGo,
  DELIVERY_ENTRY,
  hashText,
  LETTER_BRANCH,
  type LetterOffer,
  OFFER_ENTRY,
  once,
  promptSkills,
  receipts,
  SUGGESTION_ENTRY,
  WAIT_ENTRY,
} from './pi/branch'
import { piWorker } from './pi/worker'
import { branchReminder } from './reminders'

const skillEntry = 'shift:skills'
type SkillDelivery = {
  root: string
  session: string
  started: boolean
  stamp: number | string
  receipt: SkillReceipt
  updates: SkillUpdate[]
}

// A continuation starts with Shift's custom input. pi can reconstruct its
// timestamp when it restores the session, but retains the custom details.
const inputPrefix = 'shift:input:'
function skillInput(message: { role: string; timestamp?: number; customType?: string; details?: unknown }) {
  if (message.role === 'user') return message.timestamp
  if (
    message.role === 'custom' &&
    message.customType === MOD &&
    typeof message.details === 'string' &&
    message.details.startsWith(inputPrefix)
  )
    return message.details
}
const nativeEntry = 'shift:native'
const OURS: ReadonlySet<string> = new Set(TOOLS.map(tool => tool.name))

// pi's tools that only read: nothing to look at after them.
const READING: ReadonlySet<string> = new Set(['read', 'grep', 'find', 'ls'])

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
  const worker = piWorker(pi, child, () => ({ role, editShared }))
  let acceptPrompt: (() => Promise<void>) | undefined
  // The loader is only a candidate list. Other extensions can still change
  // it before pi builds the system message.
  let candidates: (SkillFile & { section: string })[] = []
  let forced = () => false
  // Skill additions also run outside started projects. A tree change there
  // does not reset the shift loop, but must still invalidate pending delivery.
  let skillGeneration = 0
  function invalidateSkills(ctx: ExtensionContext) {
    skillGeneration++
    promptSkills.delete(ctx.sessionManager)
  }
  let nativeMessage: string | undefined
  pi.on('context_with_system', async (event, ctx) => {
    const admission = skillGeneration
    if (
      role === 'main' &&
      acceptPrompt &&
      (!nativeMessage ||
        event.messages.some(message => message.role === 'custom' && message.customType === MOD && message.content === nativeMessage))
    ) {
      nativeMessage = undefined
      const confirm = acceptPrompt
      acceptPrompt = undefined
      await confirm()
    }
    if (admission !== skillGeneration) return
    if (!child && role === 'main' && candidates.length) {
      const manager = ctx.sessionManager
      promptSkills.delete(manager)
      if (forced()) return
      const session = manager.getSessionId()
      const token = generation
      const currentBranch = () => admission === skillGeneration && token === generation && manager.getSessionId() === session
      let catalog: string | null | undefined
      for (const message of event.messages)
        if (message.role === 'system' && message.sections && 'skills' in message.sections) catalog = message.sections.skills
      if (!catalog) return
      const files = candidates
        .filter(row => row.section && catalog.includes(row.section))
        .map(({ name, file, scope }) => ({ name, file, scope }))
      if (!files.length) return
      const project = await branchProject(ctx)
      const delivery = await skillDelivery(project, files)
      if (!delivery || !currentBranch()) return
      const branch = manager.getBranch()
      const start = branch.findLastIndex(entry => entry.type === 'compaction')
      const history: SkillDelivery[] = []
      for (const entry of branch.slice(start + 1)) {
        if (entry.type !== 'custom' || entry.customType !== skillEntry) continue
        const item = entry.data as SkillDelivery
        if (item.session === session && item.root === ctx.cwd && (!item.started || project.started)) history.push(item)
      }
      const last = history.at(-1)
      let current: SkillDelivery | undefined
      const at = event.messages.findLastIndex(message => skillInput(message) !== undefined)
      const stamp = at < 0 ? undefined : skillInput(event.messages[at]!)
      if (
        stamp !== undefined &&
        last?.stamp !== stamp &&
        !event.messages.slice(at + 1).some(message => message.role === 'assistant' || message.role === 'toolResult')
      ) {
        const notice = await delivery.offer(last?.receipt)
        if (!currentBranch()) return
        if (notice) {
          current = {
            root: ctx.cwd,
            session,
            started: project.started,
            stamp,
            receipt: notice.receipt,
            updates: notice.updates,
          }
          history.push(current)
        }
      }
      // context_with_system transforms a copy. Replay accepted notes at the
      // same input, only on the branch where they were delivered.
      const messages = [...event.messages]
      for (const item of history.toReversed()) {
        const at = messages.findLastIndex(message => skillInput(message) === item.stamp)
        if (at < 0) continue
        const content = await delivery.replay(item.updates)
        if (content)
          messages.splice(at + 1, 0, {
            role: 'custom',
            customType: skillEntry,
            content,
            display: false,
            timestamp: messages[at]!.timestamp,
          })
      }
      if (!currentBranch()) return
      promptSkills.set(manager, { session, root: ctx.cwd, files })
      if (current) pi.appendEntry(skillEntry, current)
      if (history.length) return { messages }
      return
    }
    if (child ? (await profile) === 'off' : role !== 'worker') return
    const first = event.messages[0]
    if (first?.role !== 'system') return
    const text = await worker.context(ctx)
    if (text === undefined) return
    return { messages: [{ ...first, sections: { ...first.sections, shift_map: text } }, ...event.messages.slice(1)] }
  })
  function withNotes(event: ToolResultEvent, added: string[]) {
    return {
      content: [...event.content, ...added.map(each => ({ type: 'text' as const, text: each }))],
      structuredContent: event.structuredContent,
    }
  }
  async function workerTool(event: ToolResultEvent, ctx: ExtensionContext) {
    const notice = await worker.result(ctx, event.toolCallId)
    if (notice) return withNotes(event, [notice])
  }
  if (child) {
    pi.on('tool_result', async (event, ctx) => {
      if ((await profile) !== 'off') return workerTool(event, ctx)
    })
    pi.on('session_compact', worker.clear)
    pi.on('session_tree', () => worker.invalidate())
    pi.on('before_agent_start', async (_, ctx) => {
      if ((await profile) !== 'off') return worker.prompt(ctx)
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
  let installed: string | undefined
  // Set by the owner's own input, consumed by the run it starts.
  let ownerTyped = false
  // false when the project's settings turn the mod off, and false until the project starts Shift; read at each
  // session start.
  let enabled = true
  let started = true
  // The documents' tocs and the map are refreshed at the first run of a session, before anything looks at them.
  let mapFile: SessionFile | null | undefined
  let counts = ''
  let records: SessionFile[] = []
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
      if (pending.localOnly && pending.id === pendingNative(gauge)?.id) await restoredNative(keeperOf(ctx, once(ctx)), pending.id)
      else await dropWaiting(active, pending.localOnly ? undefined : await branchProject(ctx), pending.id, pending.cached)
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
    worker.invalidate()
    acceptPrompt = undefined
    generation++
    const branch = ctx.sessionManager.getBranch()
    const last = branch.findLastIndex(e => e.type === 'compaction')
    installed = branch[last]?.id
    const marker = branch.findLast((entry, index) => index > last && entry.type === 'custom' && entry.customType === nativeEntry)
    const snapshot = marker?.type === 'custom' ? (marker.data as Gauge['native']) : undefined
    gauge = snapshot && snapshot.root === ctx.cwd ? letGoGauge(true, snapshot) : FRESH_GAUGE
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
      if (entry.customType === SUGGESTION_ENTRY) {
        carried = receipts(ctx, entry.data, role)
        break
      }
      if (entry.customType === mapEntry && !looks.map) looks = { ...looks, ...(entry.data as ReturnType<typeof mapCheckpoint>) }
      if (entry.customType === fileEntry) {
        const saved = entry.data as {
          root?: string
          map: SessionFile | null
          counts?: string
          others?: SessionFile[]
          mapIndex: number
          version?: number
          doctrine?: string
        } | null
        if (!saved || saved.version !== SESSION_FILES_VERSION || !saved.others || !saved.doctrine || saved.root !== ctx.cwd) {
          looks = saved?.root === ctx.cwd ? { ...FRESH_LOOKS, mapNotes: looks.mapNotes, ownerStarted: looks.ownerStarted } : FRESH_LOOKS
          break
        }
        doctrine = saved.doctrine
        counts = saved.counts ?? ''
        mapFile = saved.map
        records = mapFile ? saved.others.toSpliced(saved.mapIndex, 0, mapFile) : saved.others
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
        const currentGeneration = generation
        const done = await registerShift({
          knowledge: {
            host: 'pi',
            tools: true,
            role,
            editShared,
            project: () => branchProject(ctx),
            mapCancelled: () => !!_signal?.aborted || currentGeneration !== generation,
            updateMap: role === 'main' ? mapReader(courierOf(ctx)) : worker.mapReader(actor),
            workerReceipt: worker.receipt(actor),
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
    ctx.ui.notify(
      project.problem ?? (project.started ? `${MOD} is off in this project: ${SETTINGS} has enabled = false.` : OWNER_NOT_STARTED),
      'info',
    )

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
        resumed.waiting ?? resumed.cached ?? (pendingNative(gauge)?.id === resumed.restored ? resumed.restored : undefined),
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
    candidates = []
    invalidateSkills(ctx)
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
      worker.invalidate()
      acceptPrompt = undefined
      generation++
      show(await branchProject(ctx))
    }
  })

  // Another branch has its own wait note, or none: a letter of the branch left behind never goes with this one.
  // Its history too: the gauge is counted anew from the branch.
  pi.on('session_tree', async (event, ctx) => {
    candidates = []
    invalidateSkills(ctx)
    if (role === 'worker') worker.invalidate()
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
    candidates = []
    invalidateSkills(ctx)
    if (nonTerminal(ctx) || role === 'unverified') return
    if (role !== 'main') {
      const project = await branchProject(ctx)
      show(project)
      return worker.prompt(ctx, project)
    }
    acceptPrompt = undefined
    const admission = skillGeneration
    const project = once(ctx)
    const loadedProject = await follow(ctx, await project())
    if (admission !== skillGeneration) return
    const options = event.systemPromptOptions
    forced = () => options.forceSystemPrompt !== undefined
    const skillReader = options.forceSystemPrompt === undefined && options.selectedTools?.some(name => name === 'read' || name === 'bash')
    const entries = (skillReader && !options.sections.skills ? (options.skills ?? []) : []).filter(
      skill =>
        !skill.disableModelInvocation && (skill.sourceInfo?.scope === 'user' || skill.sourceInfo?.scope === 'project') && skill.description,
    )
    candidates = entries.map(skill => ({
      name: skill.name,
      file: skill.filePath,
      scope: skill.sourceInfo.scope === 'user' ? 'global' : 'project',
      section: formatSkillsForPrompt([skill]).match(/  <skill>\n[\s\S]*?\n  <\/skill>/)?.[0] ?? '',
    }))
    if (!enabled) return
    // A task command from an earlier project, or one the owner removed or replaced: the instructions name the setup
    // tool instead. It is a file in its folder, not anything that sits at its path.
    await confirmLetter(ctx)
    // A session's first run refreshes the tocs and the map before the documents' stamps are first looked at.
    const fresh = mapFile === undefined
    if (fresh) {
      const { files, map } = await initialSession(loadedProject, carried ?? looks.map?.suggested)
      records = files
      mapFile = records.find(file => file.name === 'map') ?? null
      looks = { ...looks, map }
      carried = undefined
      counts = await taskCounts(loadedProject)
    }
    if (fresh || !doctrine) {
      doctrine = sessionDoctrine(loadedProject.settings).doctrineBody
      const mapIndex = mapFile ? records.indexOf(mapFile) : -1
      const others = mapFile ? records.toSpliced(mapIndex, 1) : records
      pi.appendEntry(fileEntry, { version: SESSION_FILES_VERSION, root: ctx.cwd, map: mapFile, mapIndex, counts, others, doctrine })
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
    // Only project extras belong in contextFiles. pi wraps each of them as a path.
    const files = records
    loadedBlock = renderSessionFiles(files, counts)
    const extras = files.filter(file => file !== mapFile && !file.name)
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
    nativeMessage = gauge.offeredRecovery !== undefined && gauge.native && told.hint ? told.notes.join('\n\n') : undefined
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
      worker.begin(ctx, event.toolCallId)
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
    const content = typeof event.input.content === 'string' ? event.input.content : undefined
    if (event.parentToolCallId !== undefined) {
      if (outside.has(event.parentToolCallId))
        await nestedResult(courier, { written, content, shellWrite: event.toolName === 'bash' && !event.isError })
      else if (written !== undefined) await afterWrite(courier, written)
      return
    }
    const matched = outside.has(event.toolCallId)
    const before = outside.get(event.toolCallId) ?? []
    outside.delete(event.toolCallId)
    const added = await afterTool(courier, before, {
      own: OURS.has(event.toolName),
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
      worker.cancel(event.toolCallId)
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
  pi.on('session_compact', async (event, ctx) => {
    const id = event.compactionEntry?.id
    if (id && (installed === id || id !== ctx.sessionManager.getBranch().findLast(entry => entry.type === 'compaction')?.id)) return
    invalidateSkills(ctx)
    installed = id
    admitted = undefined
    acceptPrompt = undefined
    const suggested = role === 'worker' ? worker.suggestions() : (looks.map?.suggested ?? carried)
    if (suggested) pi.appendEntry(SUGGESTION_ENTRY, { root: ctx.cwd, session: ctx.sessionManager.getSessionId(), role, suggested })
    if (role === 'worker') worker.clear()
    if (!enabled) return
    const automatic = event.reason !== 'manual'
    const next = letGoGauge(automatic)
    gauge = next
    carried = suggested
    mapFile = undefined
    looks = { ...looks, map: undefined, mapNotes: [] }
    if (role !== 'main' || loop.pending || loop.letting) return
    const branch = generation
    const project = await branchProject(ctx)
    if (branch !== generation || gauge !== next || role !== 'main') return
    const saved = await nativeShift(project, id, 'pi', automatic && !event.fromExtension).catch(() => undefined)
    if (saved && branch === generation && gauge === next) {
      gauge = letGoGauge(true, saved)
      pi.appendEntry(nativeEntry, saved)
    }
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

  function resumeOn(branch: number, start?: ShiftStart): DeliverInput {
    return async (prompt, attachments, receipt) => {
      if (branch !== generation || role !== 'main' || !enabled) throw new Error('The active branch changed.')
      // The images of the owner's held messages go with it as pi gave them.
      const content = withImages(prompt, attachments)
      if (receipt) offerLetter(receipt.dir, prompt, undefined, receipt.localOnly, start)
      // A clean continuation needs no second, transcript-sized status row.
      const display = !receipt || !!receipt.held?.length
      const details = inputPrefix + randomUUID()
      pi.sendMessage({ customType: MOD, content, display, details }, { triggerTurn: true })
    }
  }

  // Held input and automatic continuation use the same queued message and receipt.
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
      deliverInput: (...args) => resumeOn(branch, starting)(...args),
    }
  }

  // The active settings include trust decisions and runtime overrides. Resolve model-specific values in pi.
  function compaction(ctx: ExtensionContext) {
    return SettingsManager.inMemory({ compaction: pi.getSettings().compaction }).getCompactionSettings(ctx.model)
  }

  // The gauge in the extension's runtime; the history and the base read from the session. pi compacts by itself once
  // the free room falls under `reserveTokens`.
  function keeperOf(ctx: ExtensionContext, project: () => Promise<Project>): GaugeKeeper {
    const branch = generation
    return {
      read: async () => (branch === generation ? gauge : FRESH_GAUGE),
      update: async change => {
        if (branch !== generation) return
        const before = pendingNative(gauge)
        gauge = change(gauge)
        if (before && !pendingNative(gauge)) pi.appendEntry(nativeEntry, null)
      },
      history: async () => {
        let counted = FRESH_GAUGE
        for (const message of ctx.sessionManager.buildSessionProjection().messages) {
          const source = growthSource(message)
          if (source !== null) counted = addGrowth(counted, source, messageChars(message))
        }

        return { growth: counted.growth, hinted: branchReminder(ctx.sessionManager.getBranch()) }
      },
      base: async () => shiftBase(await project(), ctx.sessionManager.getSessionId()),
      reading: async () => {
        const usage = ctx.getContextUsage()
        const window = usage?.contextWindow ?? ctx.model?.contextWindow ?? 0
        const settings = compaction(ctx)

        return {
          progress: (await project()).settings.hints.progress,
          tokens: usage?.tokens ?? undefined,
          window,
          threshold: settings.enabled ? measuredThreshold(window, window - settings.reserveTokens) : null,
          inputBudget: ctx.model?.contextWindow === window ? promptBudget(window, ctx.model.maxTokens) : undefined,
        }
      },
    }
  }
}

function withImages(text: string, attachments?: readonly unknown[]) {
  const images = (attachments ?? []) as NonNullable<InputEvent['images']>
  return images.length ? [{ type: 'text' as const, text }, ...images] : text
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
