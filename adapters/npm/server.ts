import { createHash } from 'node:crypto'
import type { Plugin } from '@opencode/plugin'
import type {
  Courier,
  Gauge,
  GaugeKeeper,
  LetGoHarness,
  Level,
  Looks,
  Loop,
  LoopState,
  MapReceipt,
  Note,
  PendingShift,
  Project,
  ShiftRole,
  WaitNote,
} from '../../core/src/index'
import {
  acceptMapReceipt,
  acknowledgeWorkerWrite,
  acknowledgeWrite,
  addGrowth,
  afterTool,
  afterTurn,
  afterWrite,
  atPrompt,
  awaitReplacement,
  awaitShift,
  beforeTool,
  checkpointChanged,
  compactInstructions,
  confirmDelivery,
  containsOffer,
  contentChars,
  countGrowth,
  discarded,
  documentRead,
  FRESH_GAUGE,
  FRESH_LOOKS,
  FRESH_LOOP,
  fromRoot,
  gaugeStatus,
  HELD_NOTE,
  hintOptions,
  initialMap,
  isSaved,
  isShiftReview,
  launchProfile,
  letGoGauge,
  MAIN_SHIFT_TOOLS,
  mapCheckpoint,
  mayUseShiftTool,
  mergeClaims,
  MOD,
  observeContext,
  observeStart,
  OWNER_NOT_STARTED,
  ownerStarted,
  readSuggestions,
  refreshDocs,
  registerShift,
  registerSub,
  renderSessionFiles,
  replacedWatch,
  type Replacement,
  type ReportReplacement,
  restoredLoop,
  RESUME_COMMAND,
  RESUME_DESCRIPTION,
  resumeWithInput,
  retainPending,
  runEnded,
  SESSION_FILES_VERSION,
  sessionDoctrine,
  sessionFiles,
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
  staleLayout,
  START_TOOL,
  startSession,
  startupRole,
  startWithCounts,
  type Suggestions,
  takeMapNotes,
  taskCounts,
  TASKS_COMMAND,
  TASKS_DESCRIPTION,
  tasksView,
  TOOL,
  TOOLS,
  unassistedInstructions,
  WorkerBatch,
  workerEditing,
  type WorkerMemory,
  type WorkerWatch,
} from '../../core/src/index'
import { hasArchive } from '../../core/src/saved'
import { limitRpc, modelKey, sessionLimits } from './opencode-limits'
import { projectAt, startupPort, toolPath } from './store'

type Definition = Plugin.Plugin

const OURS: ReadonlySet<string> = new Set(TOOLS.map(tool => tool.name))
// opencode's tools that only read, and those that write one file by `path`.
const READING: ReadonlySet<string> = new Set(['read', 'glob', 'grep'])
const WRITING: ReadonlySet<string> = new Set(['edit', 'write'])
// opencode keeps this much of the latest history whole beside the digest, unless its config says otherwise.
const KEPT_TOKENS = 15_000
// A token is about four characters: the step's tokens stand for the response's text, which the event does not carry.
const CHARS_PER_TOKEN = 4
// The rows the owner sees above what the mod sends the agent.
const CONTINUED = `${MOD}: the letter and the records`
// How long the owner's message waits for a shift's let-go before it goes as it is.
const HOLD_LIMIT = 10 * 60_000
// Attachment preparation may fail without an inbox event. Recheck history before retrying.
const ADMISSION_WAIT = 10_000

type WorkerPatch = {
  files: Record<string, WorkerWatch['files'][string] | null>
  suggested: Suggestions
  mode?: WorkerWatch['mode']
  sources?: WorkerWatch['sources'] | null
}
type WorkerOffer = {
  messageID: string
  notice: string
  patch: WorkerPatch
  reservedUntil?: number
  reads?: string[]
  added?: string[]
  edited?: string[]
}
type WorkerCarry = WorkerWatch & { offers?: WorkerOffer[] }
type WorkerState = WorkerMemory & { offers?: WorkerOffer[]; retryReads?: string[] }

// Unlike a change on disk, a read cannot be rediscovered by the next scan.
function retryWorkerReads(state: WorkerState, offer: WorkerOffer) {
  const reads = offer.reads?.filter(path => Object.hasOwn(offer.patch.suggested, path))
  if (reads?.length) state.retryReads = state.retryReads ? state.retryReads.concat(reads) : reads
  const files = state.watch?.files
  if (!files) return
  for (const path of offer.added ?? []) if (offer.patch.suggested[path]) delete files[path]
  for (const path of offer.edited ?? []) {
    const file = files[path]
    if (file && offer.patch.suggested[path]) files[path] = { ...file, edited: true }
  }
}

// Compaction replaces the baseline, not the inbox. Keep the reminder
// claims and how to retry them, never an old file snapshot.
function workerCarry(saved?: WorkerState): WorkerCarry | undefined {
  const watch = saved?.watch
  if (!watch) return
  const carry = replacedWatch(watch)
  if (!saved.offers?.length) return carry
  const offers: WorkerOffer[] = []
  for (const offer of saved.offers ?? []) {
    const { suggested } = offer.patch
    if (Object.keys(suggested).length) offers.push({ ...offer, patch: { files: {}, suggested } })
  }
  return { ...(carry ?? { root: watch.root, files: {}, replaced: true }), offers }
}

function workerReads(state: WorkerState, reads?: string[]) {
  return state.retryReads && reads ? state.retryReads.concat(reads) : (state.retryReads ?? reads)
}

// Compare against offered changes, but persist only the paths each prompt
// owns. A cancelled prompt cannot roll back a later tool's observation.
function workerPatch(state: WorkerState, before: WorkerWatch, after: WorkerWatch) {
  const patch: WorkerPatch = { files: {}, suggested: {} }
  for (const [path, value] of Object.entries(after.files)) {
    const old = before.files[path]
    if (old !== value && (!old || JSON.stringify(value) !== JSON.stringify(old))) patch.files[path] = value
  }
  for (const path in before.files) if (!Object.hasOwn(after.files, path)) patch.files[path] = null
  if (after.suggested !== before.suggested) {
    // A retired review title belongs to the receipt that already held it.
    // Shrinking a reservation must not create an accepted reminder.
    if (state.watch?.suggested) state.watch.suggested = retainPending(state.watch.suggested, after.files)
    for (const offer of state.offers ?? []) offer.patch.suggested = retainPending(offer.patch.suggested, after.files)!
    for (const [path, titles] of Object.entries(after.suggested ?? {})) {
      const prior = before.suggested?.[path]
      if (!prior) patch.suggested[path] = titles
      else if (prior !== titles) {
        const added = titles.filter(title => !prior.includes(title))
        if (added.length) patch.suggested[path] = added
      }
    }
  }
  if (after.mode !== before.mode) patch.mode = after.mode
  if (after.sources !== before.sources && JSON.stringify(after.sources) !== JSON.stringify(before.sources))
    patch.sources = after.sources ?? null
  return patch
}

function applyWorkerPatch(watch: WorkerWatch, patch: WorkerPatch) {
  const files = { ...watch.files }
  for (const [path, value] of Object.entries(patch.files)) {
    if (value) files[path] = value
    else delete files[path]
  }
  const next = { ...watch, files }
  if (Object.keys(patch.suggested).length) next.suggested = mergeClaims(watch.suggested, patch.suggested)
  if (patch.mode) next.mode = patch.mode
  if (patch.sources !== undefined) next.sources = patch.sources ?? undefined
  return next
}

function workerView(state: WorkerState) {
  let watch = state.watch
  for (const offer of state.offers ?? []) if (watch && offer.reservedUntil !== undefined) watch = applyWorkerPatch(watch, offer.patch)
  if (watch?.suggested && !state.watch?.suggested) watch.introPending = true
  return watch
}

function commitWorkerPatch(state: WorkerState, patch: WorkerPatch, through?: WorkerOffer) {
  if (state.watch) state.watch = applyWorkerPatch(state.watch, patch)
  for (const older of state.offers ?? []) {
    if (older === through) break
    for (const path in patch.files) delete older.patch.files[path]
    // An older prompt can still own a different title in the same file.
    for (const path in patch.suggested) if (!older.patch.suggested[path]?.length) delete older.patch.suggested[path]
    if (patch.mode) delete older.patch.mode
    if (patch.sources !== undefined) delete older.patch.sources
  }
}

function workerUpdate(saved: WorkerState, before: WorkerWatch | undefined, memory: WorkerMemory) {
  if (!before || !memory.watch || !saved.offers?.length) return memory
  commitWorkerPatch(saved, workerPatch(saved, before, memory.watch))
  return { ...memory, watch: saved.watch, offers: saved.offers }
}
const workerKey = (id: string) => `worker-block:${id}`
type WaitOffer = {
  start?: ShiftStart
  admitted?: boolean
  messageID: string
  waiting: string
  prefix: string
  length: number
  digest: string
  noteDigest: string | null
}

type PendingNotes = { id: string; text: string; confirm: () => Promise<void> }
type PendingHint = PendingNotes & { hint: NonNullable<Awaited<ReturnType<typeof atPrompt>>['hint']>; expires?: number }

// What the plugin keeps of one session; the plugin is one per project, shared by its sessions.
type Session = {
  // The project's settings turn the mod on for it, read as the session first comes; the rows that start it, told once.
  enabled: boolean
  // false in a project that has not started Shift: the one tool that starts it is shown, nothing else.
  started: boolean
  rows: { text: string; level: Level }[]
  loop: LoopState
  // The loop's last update, which the next one waits for.
  updating: Promise<void>
  // The owner's last message through the prompt hook, which the next one waits for: messages held for a shift take its
  // message once and keep their order.
  prompting: Promise<void>
  waitOffers: WaitOffer[]
  admitted: WaitOffer | null
  starting?: ShiftStart | undefined
  pendingNotes?: PendingNotes
  queuedMaps: (MapReceipt & { id: string; expires?: number })[]
  queuedHint?: PendingHint
  receiving: Promise<void>
  gauge: Gauge
  looks: Looks
  carried?: Suggestions
  // The last step's prompt size: the history as the model read it.
  fill: number | undefined
  // Preserve the end reason while a prompt can race the terminal event's I/O.
  run: 'running' | 'idle' | 'interrupted'
  // The Hold of the shift being let go, and what its let-go ended in.
  hold: string | undefined
  manualInput?: string
  lastEnd?: string
  compactionSeq?: number
  letGo?: { report: ReportReplacement; before?: number; id?: string; early: Map<string, Replacement> }
  // A start may be observed after its first tool. Only an end invalidates that tool.
  endedRuns: number
  // The doctrine and the session's files as the session started or last let go: a block read anew every
  // request would show records the history has not reached yet and break the prompt's cache on every write.
  block: { doctrine: string; files: string | null } | undefined
}

type Ended = { sessionID: string; text?: string; error?: unknown; tokens?: { input?: number } }

const plugin: Definition = {
  id: MOD,
  async setup(ctx) {
    const root = ctx.location.directory
    // Only the stdio-leased local server belongs to the launching terminal.
    const privateServer = process.argv.includes('serve') && process.argv.includes('--stdio') && !process.argv.includes('--service')
    const port = startupPort(root)
    const profile = await launchProfile('opencode', privateServer ? port : { ...port, env: () => undefined })
    if (profile === 'off') return
    const launch = await startupRole(false, undefined, privateServer ? port : undefined, { profile })
    const editor = launch === 'worker' && privateServer && (await workerEditing(port, profile))
    const canEdit = async (id: string) => editor && (await parentOf(id)) === null
    // Registries are project-wide. Each main chat applies settings before it consumes them.
    const first = await projectAt(root)
    let catalog = shownTools(first.settings, first.started, launch, undefined, editor)
    // The owner's commands exist only where Shift runs: a project that has not started it, or turned it off, has none.
    let commandsShown = launch === 'main' && first.started && first.settings.enabled

    // The registries as the project shows them now, reloaded for every chat. A failure puts both back as they were
    // and marks them, so the next refresh reloads them again whatever the variables say by then.
    let unpublished = false
    // One publication at a time: two chats reloading the registries at once would apply them in either order.
    let publishing: Promise<void> = Promise.resolve()
    function publish(tools: (typeof TOOLS)[number][], withCommands: boolean): Promise<void> {
      const run = publishing.then(async () => {
        const previous = { catalog, commandsShown }
        // Both registries are reloaded once one of them is known to be out of step, whatever the variables say.
        const both = unpublished || previous.commandsShown !== withCommands
        catalog = tools
        commandsShown = withCommands
        try {
          await ctx.tool.reload()
          if (both) await ctx.command.reload()
          unpublished = false
        } catch (error) {
          catalog = previous.catalog
          commandsShown = previous.commandsShown
          unpublished = true
          // Each on its own: a host that throws at once must not keep the other from being put back.
          try {
            await ctx.tool.reload()
          } catch {
            // Left to the next refresh.
          }
          try {
            await ctx.command.reload()
          } catch {
            // Left to the next refresh.
          }
          throw error
        }
      })
      publishing = run.catch(() => {})

      return run
    }
    const sessions = new Map<string, Promise<Session>>()
    const parents = new Map<string, string | null>()
    const forks = new Map<string, string>()
    const windows = new Map<string, number>()
    const reports = sessionLimits()
    if (launch === 'main' && ctx.rpc) {
      await ctx.rpc
        .register(limitRpc, {
          begin: async input => {
            if (!commandsShown || !input || typeof input !== 'object' || !('sessionID' in input) || typeof input.sessionID !== 'string')
              return null
            const { sessionID } = input
            const current = reports.watch(sessionID)
            const info = await ctx.session.get({ sessionID })
            if (info.location.directory !== root || info.parentID || (await sessionRole(sessionID)) !== 'main') return null
            const model = info.model ?? (await ctx.model.default())?.data
            return model && current() ? reports.begin(sessionID, modelKey(model)) : null
          },
          report: async input => reports.report(input),
        })
        .catch(() => undefined)
    }
    const outside = new Map<string, Note[]>()
    const editorBatches = new Map<string, WorkerBatch>()
    const workerPrompts = new Map<string, Promise<void>>()
    let stopped = false

    // A session's state, its waiting letter read back from the plugin's storage the first time: it outlives a restart.
    function state(sessionID: string): Promise<Session> {
      const known = sessions.get(sessionID)
      if (known) return known
      const started = openSession(sessionID).catch(error => {
        sessions.delete(sessionID)
        throw error
      })
      sessions.set(sessionID, started)
      return started
    }

    async function openSession(sessionID: string): Promise<Session> {
      // Keep an outstanding archive receipt and the note it replaced in one storage update.
      const wait = (await ctx.storage.get(waitKey(sessionID))) as WaitNote | { received: string; note: WaitNote | null } | undefined
      const { note, received } = wait && 'received' in wait ? wait : { note: wait ?? null, received: undefined }
      const waitOffers = ((await ctx.storage.get(waitOfferKey(sessionID))) ?? []) as WaitOffer[]
      // A shift accepted before the plugin reloaded lets go at the next run's end.
      const pending = ((await ctx.storage.get(pendingKey(sessionID))) ?? null) as PendingShift | null
      const saved = (await ctx.storage.get(`context:${sessionID}`)) as
        | {
            version?: number
            block: Session['block']
            checkpoint: ReturnType<typeof mapCheckpoint>
            carried?: Suggestions
            queuedMaps?: Session['queuedMaps']
          }
        | undefined
      const current = await projectAt(root, sessionID, undefined, 'start')
      const begun = await startSession(current)
      if (catalog.length !== begun.tools.length || commandsShown !== begun.enabled) await publish(begun.tools, begun.enabled)
      if (begun.enabled && !(await staleLayout(current))) {
        try {
          await refreshDocs(current)
        } catch (error) {
          begun.rows.push({ level: 'warning', text: `Could not refresh project documentation: ${String(error)}` })
        }
      }
      const old = !!saved?.block && saved.version !== SESSION_FILES_VERSION
      const files = old
        ? renderSessionFiles(await sessionFiles(current, { refresh: false }), await taskCounts(current))
        : saved?.block?.files
      const removed = pending && begun.enabled && (await discarded(current, pending))
      const restored = removed
        ? { ...FRESH_LOOP, received, note: note ?? { dir: pending.dir, files: [], context: '' } }
        : restoredLoop({ ...FRESH_LOOP, received, note, pending })
      if (removed) {
        if (!note) await saveWait(sessionID, restored)
        await keep(pendingKey(sessionID), null)
      }
      const fresh: Session = {
        enabled: begun.enabled,
        started: begun.started,
        rows: begun.rows,
        loop: restored,
        updating: Promise.resolve(),
        prompting: Promise.resolve(),
        waitOffers: waitOffers.filter(offer => !offer.admitted),
        admitted: waitOffers.find(offer => offer.admitted) ?? null,
        receiving: Promise.resolve(),
        gauge: FRESH_GAUGE,
        looks: { ...FRESH_LOOKS, ...saved?.checkpoint },
        ...(saved?.carried ? { carried: saved.carried } : {}),
        queuedMaps: saved?.queuedMaps ?? [],
        fill: undefined,
        run: 'idle',
        hold: undefined,
        letGo: undefined,
        endedRuns: 0,
        block: saved?.block && { files: files ?? null, doctrine: begun.doctrine },
      }
      if (old) await saveContext(sessionID, fresh)
      return fresh
    }

    // A subagent runs in a child session: only the main agent shifts and is told.
    const roleKey = (id: string) => `role:${id}`
    async function sessionRole(sessionID: string): Promise<ShiftRole> {
      const parent = await parentOf(sessionID)
      if (parent === undefined || (!parent && launch === 'unverified')) return 'unverified'
      // Other clients can restrict a session after this server has seen it.
      const key = roleKey(sessionID)
      if ((await ctx.storage.get(key)) === 'worker') return 'worker'
      let restricted = launch === 'worker' || !!parent
      const seen = new Set([sessionID])
      for (let source = forks.get(sessionID); !restricted && source; source = forks.get(source)) {
        if (seen.has(source)) return 'unverified'
        seen.add(source)
        if ((await ctx.storage.get(roleKey(source))) === 'worker') {
          restricted = true
          break
        }
        const owner = await parentOf(source)
        if (owner === undefined) return 'unverified'
        restricted = !!owner
      }
      if (restricted) {
        await ctx.storage.set(key, 'worker')
        return 'worker'
      }
      return launch
    }

    // A session the mod does not serve: a subagent's, or one the settings turned the mod off for.
    async function apart(sessionID: string): Promise<boolean> {
      return (await sessionRole(sessionID)) !== 'main' || !(await state(sessionID)).enabled
    }

    // The project's phase as it is now, for every chat: the owner may have removed Shift's records or turned it off,
    // and another chat may have started it. The registries and the chat's cached state follow; a failed reload of the
    // registries is the next request's to retry.
    async function refreshCatalog(project: Project): Promise<void> {
      const tools = shownTools(project.settings, project.started, launch, undefined, editor)
      const withCommands = launch === 'main' && project.started && project.settings.enabled
      // A publication another chat has under way is waited for: until it lands, the registries are not what the
      // variables say, and this request would go out with the tools of the project before it.
      await publishing
      if (unpublished || tools.length !== catalog.length || withCommands !== commandsShown) {
        try {
          await publish(tools, withCommands)
        } catch {
          // The registries stay as they were, marked for the next request.
        }
      }
    }

    async function refresh(sessionID: string, session: Session, load?: () => Promise<Project>): Promise<Project> {
      const project = await (load ? load() : projectAt(root, sessionID))
      await refreshCatalog(project)
      const withCommands = project.started && project.settings.enabled
      if (withCommands !== session.enabled || project.started !== session.started) {
        session.started = project.started
        session.enabled = withCommands
        // End events are ignored while disabled. On re-enable retire the old
        // acceptance instead of waiting for a run that may already be over.
        if (!withCommands && session.loop.pending) session.run = 'interrupted'
        session.block = undefined
        await saveContext(sessionID, session)
      }

      return project
    }

    // An owner who types a command where Shift does not run is told so, and nothing is run or written; a subagent's
    // session is left alone.
    async function commandProject(sessionID: string, command: string) {
      if ((await sessionRole(sessionID)) !== 'main') return
      const session = await state(sessionID)
      const project = await refresh(sessionID, session)
      if ((await sessionRole(sessionID)) !== 'main') return
      if (!session.enabled) {
        await tell(
          sessionID,
          project.started ? `${MOD} is off in this project: ${SETTINGS} has enabled = false.` : OWNER_NOT_STARTED,
          'info',
        )
        return
      }
      const problem = command !== TASKS_COMMAND && shiftCommandProblem(session.loop)
      if (problem) {
        await tell(sessionID, problem, 'info', 'steer')
        return
      }
      return project
    }

    async function parentOf(sessionID: string): Promise<string | null | undefined> {
      const known = parents.get(sessionID)
      if (known !== undefined) return known
      const info = await ctx.session.get({ sessionID }).catch(() => undefined)
      if (!info) return undefined
      if (info.fork) forks.set(sessionID, info.fork.sessionID)
      const parent = info.parentID ?? null
      parents.set(sessionID, parent)

      return parent
    }

    // The main session a subagent's session runs under, through any depth.
    async function mainOf(sessionID: string): Promise<string | undefined> {
      const parent = await parentOf(sessionID)

      return parent ? mainOf(parent) : parent === null ? sessionID : undefined
    }

    // A row for the owner: a synthetic message the owner sees by its description; the agent reads it with the next one.
    async function tell(sessionID: string, row: string, _level: Level, delivery: 'steer' | 'queue' = 'queue'): Promise<void> {
      await ctx.session.synthetic({ sessionID, text: row, description: row, resume: false, delivery }).catch(() => {})
    }

    function loopOf(sessionID: string): Loop {
      return {
        read: async () => (await state(sessionID)).loop,
        // One update after another: a change made while the storage still writes the one before would build on a state
        // that may yet be taken back.
        update: async change => {
          const session = await state(sessionID)
          const turn = session.updating.then(async () => {
            const before = session.loop
            const after = change(before)
            session.loop = after
            try {
              if (after.pending !== before.pending) await keep(pendingKey(sessionID), after.pending)
              if (after.note !== before.note || after.received !== before.received) await saveWait(sessionID, after)
            } catch (error) {
              // Not kept, not changed: a shift the storage did not take is not let go either.
              session.loop = before
              throw error
            }
          })
          session.updating = turn.catch(() => {})
          await turn
        },
        // A queued status or retry warning can open another turn even with resume disabled.
        tell: (row, level) => void tell(sessionID, row, level, 'steer'),
      }
    }

    async function saveWait(sessionID: string, { received, note }: LoopState) {
      await keep(waitKey(sessionID), received ? { received, note } : note)
    }

    async function keep(key: string, value: unknown): Promise<void> {
      if (value === null) await ctx.storage.remove(key)
      else await ctx.storage.set(key, value as never)
    }

    // Admission events and prompt preparation share the same receipts. Neither waits for the let-go here.
    function receive(session: Session, run: () => Promise<void>): Promise<void> {
      const next = session.receiving.then(run)
      session.receiving = next.catch(() => {})
      return next
    }

    async function saveWaitOffers(sessionID: string, session: Session, offers: WaitOffer[], admitted = session.admitted): Promise<void> {
      // The receipt may precede the first system block, even across a plugin restart.
      const entries = admitted ? [...offers, admitted] : offers
      await keep(waitOfferKey(sessionID), entries.length ? entries : null)
      session.waitOffers = offers
      session.admitted = admitted
    }

    async function promotedOffer(sessionID: string, session: Session) {
      const messages = await ctx.session.context({ sessionID }).catch(() => [])
      return session.waitOffers.find(offer =>
        messages.some(message => message.type === 'user' && matchesWaitOffer(offer, message.id, message.text)),
      )
    }

    async function takeWaitStart(sessionID: string, session: Session) {
      const offer = session.admitted ?? (await promotedOffer(sessionID, session))
      if (!offer?.start) return
      const start = offer.start
      // Seeing the message in history identifies the prepared start. Leave the receipt to the normal prompt or inbox path.
      delete offer.start
      await saveWaitOffers(sessionID, session, session.waitOffers, null)
      return start
    }

    async function confirmWait(sessionID: string, session: Session, offer: WaitOffer, project: Project): Promise<void> {
      const loop = loopOf(sessionID)
      const archive = offer.waiting && project.store.archive && (await hasArchive(project)) ? project : undefined
      // A standalone receipt in the inbox would make the host answer the status row.
      await confirmDelivery(loop, archive, offer.waiting, note => waitNoteDigest(note) === offer.noteDigest)
      await saveWaitOffers(
        sessionID,
        session,
        session.waitOffers.filter(candidate => candidate.waiting !== offer.waiting || candidate.noteDigest !== offer.noteDigest),
        offer.start ? { ...offer, admitted: true } : session.admitted,
      )
    }

    // A project loaded once for the hook at hand, and only when something asks for it.
    function once(actor?: string): () => Promise<Project> {
      let loading: Promise<Project> | undefined
      return () => {
        loading ??= projectAt(root, actor)
        return loading
      }
    }

    function courierOf(sessionID: string, project: () => Promise<Project> = once(sessionID)): Courier {
      return {
        loop: loopOf(sessionID),
        gauge: keeperOf(sessionID, project),
        project,
        looks: async () => (await state(sessionID)).looks,
        updateLooks: async change => {
          const session = await state(sessionID)
          const previous = session.looks
          session.looks = change(previous)
          if (previous.map?.documents !== session.looks.map?.documents)
            for (const map of session.queuedMaps) map.claims = retainPending(map.claims, session.looks.map?.documents)!
          if (checkpointChanged(previous, session.looks)) await saveContext(sessionID, session)
        },
      }
    }

    function finishMap(session: Session, map: Session['queuedMaps'][number], accepted: boolean) {
      session.queuedMaps = session.queuedMaps.filter(item => item !== map)
      const looks = session.looks
      if (accepted && !looks.map) {
        if (Object.keys(map.claims).length) session.carried = mergeClaims(session.carried, map.claims)
      } else session.looks = accepted ? acceptMapReceipt(looks, map) : { ...looks, mapNotes: map.pending.concat(looks.mapNotes ?? []) }
    }

    async function confirmNotes(sessionID: string, session: Session) {
      if (!session.pendingNotes && !session.queuedHint && !session.queuedMaps.length) return
      const messages = await ctx.session.context({ sessionID }).catch(() => undefined)
      if (!messages) return
      const queuedMaps = session.queuedMaps
      for (const map of queuedMaps) {
        const message = messages.find(m => m.type === 'user' && m.id === map.id)
        if (message?.type === 'user') finishMap(session, map, message.text.includes(map.text))
        else if (map.expires !== undefined && Date.now() >= map.expires) finishMap(session, map, false)
      }
      if (queuedMaps !== session.queuedMaps) await saveContext(sessionID, session)
      const queued = session.queuedHint
      if (queued) {
        const message = messages.find(m => m.type === 'user' && m.id === queued.id)
        if (message?.type === 'user') {
          session.queuedHint = undefined
          if (message.text.includes(queued.text)) await queued.confirm()
          else if (message.text.includes(queued.hint.text)) await queued.hint.confirm()
          else await queued.hint.cancel()
        } else if (queued.expires !== undefined && Date.now() >= queued.expires) {
          // Preparation can fail without an inbox event. Only an admitted message can wait indefinitely.
          session.queuedHint = undefined
          await queued.hint.cancel()
        }
      }
      const pending = session.pendingNotes
      if (pending && messages.some(m => m.type === 'user' && m.id === pending.id && m.text.includes(pending.text))) {
        session.pendingNotes = undefined
        await pending.confirm()
      }
    }

    async function countsNote(session: Session, project: Project) {
      return session.block ? taskCounts(project) : ''
    }

    async function updateWorker(sessionID: string, work: () => Promise<void>) {
      const previous = workerPrompts.get(sessionID)
      const task = previous ? previous.then(work, work) : work()
      workerPrompts.set(sessionID, task)
      try {
        await task
      } finally {
        if (workerPrompts.get(sessionID) === task) workerPrompts.delete(sessionID)
      }
    }

    // Enqueued inputs are still cancellable. Only advance the watch when the notice appears in history.
    async function workerState(sessionID: string): Promise<WorkerState | undefined> {
      let state = (await ctx.storage.get(workerKey(sessionID))) as WorkerState | undefined
      if (!state) {
        const old = (await ctx.storage.get(`worker-watch:${sessionID}`)) as WorkerCarry | undefined
        if (old?.root !== root) return
        const first = await registerSub(await projectAt(root, sessionID), await canEdit(sessionID)).context(old)
        if (!first) return
        const watch = old.replaced ? first.memory.watch : old
        for (const offer of old.offers ?? []) offer.patch.suggested = retainPending(offer.patch.suggested, watch?.files)!
        state = { ...first.memory, watch, offers: old.offers }
        await keep(workerKey(sessionID), state)
        await keep(`worker-watch:${sessionID}`, null)
      }
      if (!state.offers?.length) return state
      const messages = await ctx.session.context({ sessionID }).catch(() => undefined)
      if (!messages) return state
      const remaining = state.offers.filter(offer => {
        const message = messages.find(m => m.type === 'user' && m.id === offer.messageID)
        if (!message && (!offer.reservedUntil || Date.now() < offer.reservedUntil)) return true
        if (message?.type === 'user' && message.text.includes(offer.notice)) commitWorkerPatch(state, offer.patch, offer)
        else retryWorkerReads(state, offer)
        return false
      })
      if (remaining.length !== state.offers.length) {
        state.offers = remaining
        await keep(workerKey(sessionID), state)
      }
      return state
    }

    async function saveContext(sessionID: string, session: Session) {
      // A mid-turn start can deliver a reminder before the first system block.
      const carried = session.looks.map?.suggested ?? session.carried
      const value = session.block
        ? {
            version: SESSION_FILES_VERSION,
            block: session.block,
            checkpoint: mapCheckpoint(session.looks),
            ...(session.queuedMaps.length ? { queuedMaps: session.queuedMaps } : {}),
          }
        : session.looks.ownerStarted || carried || session.queuedMaps.length || session.looks.mapNotes?.length
          ? {
              checkpoint: { ownerStarted: session.looks.ownerStarted, mapNotes: session.looks.mapNotes },
              ...(carried ? { carried } : {}),
              ...(session.queuedMaps.length ? { queuedMaps: session.queuedMaps } : {}),
            }
          : null
      const saving = session.updating.then(() => keep(`context:${sessionID}`, value ?? null))
      session.updating = saving.catch(() => undefined)
      await saving
    }

    // The gauge in the plugin's memory; the history and the base read from the session.
    function keeperOf(sessionID: string, project: () => Promise<Project> = once(sessionID)): GaugeKeeper {
      return {
        read: async () => (await state(sessionID)).gauge,
        update: async change => {
          const session = await state(sessionID)
          session.gauge = change(session.gauge)
        },
        history: async () => growthIn(await ctx.session.context({ sessionID })),
        base: async () => shiftBase(await project(), sessionID),
        reading: async () => ({
          ...hintOptions((await project()).settings.hints),
          tokens: (await state(sessionID)).fill,
          ...(await limits(sessionID)),
        }),
      }
    }

    async function limits(sessionID: string) {
      const unknown = { window: 0, threshold: undefined }
      const current = reports.watch(sessionID)
      const info = await ctx.session.get({ sessionID }).catch(() => undefined)
      if (!info) return unknown
      const ref = info.model ?? (await ctx.model.default().catch(() => undefined))?.data
      if (!ref || !current()) return unknown
      const key = modelKey(ref)
      let window = windows.get(key)
      if (!window) {
        const models = (await ctx.model.list().catch(() => undefined))?.data ?? []
        const model = models.find(each => each.id === ref.id && each.providerID === ref.providerID)
        const sizes = [model?.limit.input, model?.limit.context].filter((n): n is number => typeof n === 'number' && n > 0)
        if (!sizes.length || !current()) return unknown
        window = Math.min(...sizes)
        windows.set(key, window)
      }
      return { window, threshold: reports.read(sessionID, key, window) }
    }

    // opencode lets go through a compaction the runner takes once the session is idle; the Hold rides on its hook.
    function settle(project: Project, sessionID: string, aborted: boolean, expected: string) {
      const loop = loopOf(sessionID)
      void afterTurn(project, loop, letGoOf(sessionID), aborted, expected).catch(error => loop.tell(String(error), 'error'))
    }

    async function sendContinuation(input: Parameters<typeof ctx.session.synthetic>[0], start?: ShiftStart, command = false) {
      const session = await state(input.sessionID)
      // A shift may have been accepted while the command was reading the archive.
      const problem = command && shiftCommandProblem(session.loop)
      if (problem) {
        await tell(input.sessionID, problem, 'info', 'steer')
        return false
      }
      if (start) session.starting = start
      try {
        await ctx.session.synthetic(input)
        return true
      } catch (error) {
        if (session.starting === start) session.starting = undefined
        throw error
      }
    }

    function resumeIn(sessionID: string, start?: ShiftStart) {
      return async (prompt: string) => {
        if ((await sessionRole(sessionID)) !== 'main') throw Error(MAIN_SHIFT_TOOLS)
        await sendContinuation({ sessionID, text: prompt, description: CONTINUED }, start)
      }
    }

    function letGoOf(sessionID: string): LetGoHarness {
      let starting: ShiftStart | undefined
      return {
        fill: async () => (await state(sessionID)).fill,
        letGo: async instructions => {
          const session = await state(sessionID)
          session.hold = instructions
          try {
            return await awaitReplacement(async report => {
              if (stopped) return report(streamClosed)
              const attempt: NonNullable<Session['letGo']> = { report, before: session.fill, early: new Map() }
              session.letGo = attempt
              // A terminal event can beat the reply that identifies the queued item.
              if ((await sessionRole(sessionID)) !== 'main') return report({ outcome: 'refused', reason: MAIN_SHIFT_TOOLS })
              const { id } = await ctx.session.compact({ sessionID, delivery: 'queue' })
              attempt.id = id
              const result = attempt.early.get(id)
              if (result) report(result)
            })
          } finally {
            session.hold = undefined
            session.letGo = undefined
          }
        },
        afterLetGo: async () => {
          await ctx.session.wait({ sessionID })
        },
        starting: start => {
          starting = start
        },
        continueWith: prompt => resumeIn(sessionID, starting)(prompt),
      }
    }

    // The doctrine and the session's files, read at the session's first request and again after each let-go.
    await ctx.session.hook('context', async event => {
      const restrictedContext = async (role: ShiftRole) => {
        const editShared = role === 'worker' && (await canEdit(event.sessionID))
        for (const name of OURS) if (!mayUseShiftTool(name, role, editShared)) delete event.tools?.[name]
        if (role === 'worker') {
          const project = await projectAt(root, event.sessionID)
          const last = await workerState(event.sessionID)
          const block = await registerSub(project, editShared).context(last)
          if (block) {
            event.system.push({ type: 'text', text: block.text })
            if (!last || last.root !== project.root) await keep(workerKey(event.sessionID), block.memory)
            await observeContext(project, 'opencode', event.sessionID, 'prompt', block.memory.observation)
          }
        }
      }
      const role = await sessionRole(event.sessionID)
      if (role !== 'main') return restrictedContext(role)
      const session = await state(event.sessionID)
      const project = await refresh(event.sessionID, session)
      if (!session.enabled) return
      if (session.pendingNotes || session.queuedHint || session.queuedMaps.length)
        await receive(session, () => confirmNotes(event.sessionID, session))
      for (const row of session.rows.splice(0)) await tell(event.sessionID, row.text, row.level)
      if (session.block === undefined) {
        if (!(await staleLayout(project))) await refreshDocs(project, { tocs: false })
        const files = await sessionFiles(project, { refresh: false })
        session.block = {
          doctrine: sessionDoctrine(project.settings).doctrine,
          files: renderSessionFiles(files, await taskCounts(project)),
        }
        session.looks = {
          ...session.looks,
          map: await initialMap(project, files, session.carried ?? session.looks.map?.suggested),
        }
        delete session.carried
        await saveContext(event.sessionID, session)
      }
      // Loading the session can overlap a restriction saved by another connection.
      const latest = await sessionRole(event.sessionID)
      if (latest !== 'main') return restrictedContext(latest)
      event.system.push({ type: 'text', text: session.block.doctrine })
      if (session.block.files !== null) event.system.push({ type: 'text', text: session.block.files })
      let start = session.starting
      session.starting = undefined
      const block = session.block
      if (session.admitted || session.waitOffers.some(offer => offer.start)) {
        await receive(session, async () => {
          start ??= await takeWaitStart(event.sessionID, session)
        }).catch(() => {})
      }
      await observeContext(project, 'opencode', event.sessionID, 'prompt', { role: 'main', ...block })
      await observeStart(project, 'opencode', event.sessionID, start, block)
    })

    // A compaction the agent asked for holds what its letter says; any other gets the summarizer's instructions.
    await ctx.session.hook('compaction', async event => {
      if ((await sessionRole(event.sessionID)) !== 'main') return
      const session = await state(event.sessionID)
      const project = await refresh(event.sessionID, session)
      if (!session.enabled) return
      // One opencode makes by itself while a shift is pending holds that shift's Hold too.
      const pending = session.loop.pending
      const hold =
        session.hold ??
        (pending === null || (await discarded(project, pending).catch(() => true)) ? undefined : compactInstructions(pending))
      if ((await sessionRole(event.sessionID)) !== 'main') return
      const text = hold ?? unassistedInstructions()
      event.system.push({ type: 'text', text })
    })

    // The owner's message: what changed between turns, a hint, and after a wait the letter go with it.
    // The notes go in the owner's message itself: opencode's inbox takes a message of its own separately, before or after
    // the owner's, whether it steers or waits in the queue.
    // While a shift is under way the owner's message waits here, before it enters the session: entered, it would run
    // before the shift's message, which then takes it as a note and goes first.
    await ctx.session.hook('prompt', async event => {
      const { sessionID } = event
      const role = await sessionRole(sessionID)
      if (role !== 'main') {
        const project = await projectAt(root, sessionID)
        await refreshCatalog(project)
        if (role !== 'worker') return
        const offer = async () => {
          const saved = await workerState(sessionID)
          if (!saved) return
          const batch = editorBatches.get(sessionID)
          const pending = batch?.pending()
          const reads = workerReads(saved, pending)
          const watch = workerView(saved)
          const editor = await canEdit(sessionID)
          const block = await registerSub(project, editor).context({ ...saved, watch }, reads)
          if (!block) return
          if (block.notice && event.messageID && watch && block.memory.watch) {
            const offers = saved.offers?.filter(o => o.reservedUntil !== undefined) ?? []
            const patch = workerPatch(saved, watch, block.memory.watch)
            // A later edit may take over the file observation without
            // delivering this reminder. Keep its retry independent of the file.
            const proposal: WorkerOffer = { messageID: event.messageID, notice: block.notice, patch }
            if (editor) proposal.reservedUntil = Date.now() + ADMISSION_WAIT
            for (const [path, titles] of Object.entries(patch.suggested)) {
              const old = watch.files[path]
              const file = patch.files[path]
              if (file && !old) (proposal.added ??= []).push(path)
              else if (file && old && !titles.length && (old.edited || old.print.hash !== file.print.hash))
                (proposal.edited ??= []).push(path)
              else (proposal.reads ??= []).push(path)
            }
            offers.push(proposal)
            await keep(workerKey(sessionID), { ...saved, offers, retryReads: undefined })
          } else if (block.changed || saved.retryReads) await keep(workerKey(sessionID), workerUpdate(saved, watch, block.memory))
          if (block.notice) event.prompt.text += '\n\n' + block.notice
          if (pending && editorBatches.get(sessionID)?.pending() === pending) editorBatches.delete(sessionID)
        }
        return updateWorker(sessionID, offer)
      }
      const session = await state(sessionID)
      const turn = session.prompting.then(async () => {
        // Register the waiting prompt before refreshing the catalog. A fast
        // compaction can finish during that read and otherwise queue a wake.
        const loop = loopOf(sessionID)
        const project = once(sessionID)
        const wait = () =>
          awaitShift(
            loop,
            ms => new Promise<void | false>(done => setTimeout(() => done(session.enabled ? undefined : false), ms)),
            HOLD_LIMIT,
            async dir => {
              const run = session.run
              const current = await project()
              // Do not hold input for a disabled project, even while the run is live.
              if (!current.started || !current.settings.enabled || (await sessionRole(sessionID)) !== 'main') return false
              // On reload we can miss an end. During a live end, use the same
              // reason even if this fallback finishes reading the project first.
              if (run !== 'running') settle(current, sessionID, run === 'interrupted', dir)
              return true
            },
          )
        const active = session.enabled && (session.loop.pending || session.loop.letting)
        let held = active ? await wait() : false
        // The terminal hook may have disabled the project while this prompt
        // was parked. Do not reopen it from the older project snapshot.
        if (active && !session.enabled) return
        await refresh(sessionID, session, project)
        if (!session.enabled || (await sessionRole(sessionID)) !== 'main') return
        if (!active && (session.loop.pending || session.loop.letting)) {
          held = await wait()
          if (!session.enabled) return
        }
        await receive(session, async () => {
          await confirmNotes(sessionID, session)
          // The live enqueue event may have been missed on reload. The SDK exposes promoted messages through context.
          if (session.waitOffers.length) {
            const offer = await promotedOffer(sessionID, session)
            if (offer) await confirmWait(sessionID, session, offer, await project())
          }
          if (!session.looks.map && session.looks.mapNotes?.length) {
            const p = await project()
            session.looks.map = await initialMap(p, await sessionFiles(p), session.carried)
            delete session.carried
          }
          const courier = courierOf(sessionID, project)
          courier.mapReservations = session.queuedMaps
          await countGrowth(courier.gauge, SOURCES.owner, event.prompt.text.length)
          const told = await atPrompt(courier, {
            runStarts: session.run !== 'running',
            owner: true,
            promptVisible: true,
            hintQueued: !!session.queuedHint,
          })
          try {
            if (told.waiting && isSaved(told.waiting)) {
              const counts = await countsNote(session, await project())
              if (counts) told.notes.unshift(counts)
              told.start = startWithCounts(told.start, counts)
            }
            if ((await sessionRole(sessionID)) !== 'main') return told.hint?.cancel()
            if (told.notes.length === 0) return told.delivered()
            const noteDigest = waitNoteDigest(session.loop.note)
            const text = told.notes.join('\n\n')
            await countGrowth(courier.gauge, SOURCES.attachments, text.length)
            const waitText = told.notes.at(-1)
            if (told.waiting !== undefined && waitText !== undefined) {
              // A later hook or attachment preparation can still fail. Record the offer before returning to the host.
              const offers = session.waitOffers.filter(offer => offer.waiting === told.waiting && offer.messageID !== event.messageID)
              offers.push({
                ...(told.start &&
                  (await (await project()).store.exists(root + '/.shift/workspace-id').catch(() => false)) && { start: told.start }),
                messageID: event.messageID,
                waiting: told.waiting,
                prefix: waitText.slice(0, 24),
                length: waitText.length,
                digest: promptDigest(waitText),
                noteDigest,
              })
              await saveWaitOffers(sessionID, session, offers)
            } else if (session.waitOffers.length) await saveWaitOffers(sessionID, session, [])
            if (event.messageID && told.mapOffer) {
              const map = { ...told.mapOffer, id: event.messageID, expires: Date.now() + ADMISSION_WAIT }
              session.looks = takeMapNotes(session.looks, map)
              session.queuedMaps = [...session.queuedMaps, map]
              try {
                await saveContext(sessionID, session)
              } catch (error) {
                finishMap(session, map, false)
                throw error
              }
            }
            // Leave the host's input untouched if saving the offer fails.
            event.prompt.text = held ? `${text}\n\n${HELD_NOTE([event.prompt.text])}` : `${event.prompt.text}\n\n${text}`
            const files = told.attachments as typeof event.prompt.files
            if (files?.length) event.prompt.files = [...files, ...(event.prompt.files ?? [])]
            if (event.messageID) {
              const pending = { id: event.messageID, text, confirm: () => told.delivered(false, false) }
              // Another prompt can be prepared before the first enqueue event reaches us.
              if (told.hint) session.queuedHint = { ...pending, hint: told.hint, expires: Date.now() + ADMISSION_WAIT }
              else session.pendingNotes = pending
            } else {
              if (told.start) session.starting = told.start
              await told.delivered(false)
            }
          } catch (error) {
            // No inbox event will release an offer if preparation itself failed.
            await told.hint?.cancel()
            throw error
          }
        })
      })
      session.prompting = turn.catch(() => undefined)
      await turn
    })

    // Every note to the agent mid-run goes with a tool's result: what changed in the records around a tool of the agent,
    // the docs after a write, a hint. A subagent's write gets only the docs.
    await ctx.tool.hook('execute.before', async event => {
      if (
        event.tool === TOOL &&
        (event.input as Record<string, unknown>).action !== 'prepare' &&
        !isShiftReview((event.input as Record<string, unknown>).review)
      )
        return
      if (await apart(event.sessionID)) {
        if (await canEdit(event.sessionID)) {
          const batch = editorBatches.get(event.sessionID) ?? new WorkerBatch()
          batch.begin(event.id)
          editorBatches.set(event.sessionID, batch)
        }
        return
      }
      outside.set(event.id, await beforeTool(courierOf(event.sessionID)))
    })

    await ctx.tool.hook('execute.after', async event => {
      if (
        event.tool === TOOL &&
        (event.input as Record<string, unknown>).action !== 'prepare' &&
        !isShiftReview((event.input as Record<string, unknown>).review)
      )
        return
      const { sessionID } = event
      const done = event.status === 'completed' ? event.result : null
      function appendNotes(added: string[], shiftNotice?: string) {
        if (done === null || added.length === 0) return
        const blocks = added.map(text => ({ type: 'text' as const, text }))
        const content = typeof done.content === 'string' ? [{ type: 'text' as const, text: done.content }] : (done.content ?? [])
        if (event.status === 'completed') {
          event.result = {
            ...done,
            content: [...content, ...blocks],
            ...(shiftNotice && { metadata: { ...done.metadata, shiftNotice } }),
          }
        }
      }
      const input = event.input as { path?: unknown; filePath?: unknown }
      const source = input.path ?? input.filePath
      const file = done && event.tool === 'read' && typeof source === 'string' ? toolPath(root, source) : undefined
      const path = done !== null && WRITING.has(event.tool) ? source : undefined
      const written = typeof path === 'string' ? toolPath(root, path) : undefined
      const role = await sessionRole(sessionID)
      if (role !== 'main') {
        const batch = editorBatches.get(sessionID)
        const last = !batch || batch.end(event.id, file ? fromRoot(root, file) : undefined)
        if (role === 'worker' && last && event.status === 'completed') {
          editorBatches.delete(sessionID)
          const reads = batch ? batch.take() : file ? [fromRoot(root, file)] : undefined
          await updateWorker(sessionID, async () => {
            const saved = await workerState(sessionID)
            if (!saved) return
            const watch = workerView(saved)
            const block = await registerSub(await projectAt(root, sessionID), await canEdit(sessionID)).context(
              { ...saved, watch },
              workerReads(saved, reads),
            )
            if (block?.notice) appendNotes([block.notice])
            if (block && (block.changed || saved.retryReads)) await keep(workerKey(sessionID), workerUpdate(saved, watch, block.memory))
          })
        }
        if (written !== undefined && (await parentOf(sessionID))) {
          const owner = await mainOf(sessionID)
          if (owner && !(await apart(owner))) await afterWrite(courierOf(owner), written)
        }
        return
      }
      const session = await state(sessionID)
      if (!session.enabled) return
      const courier = courierOf(sessionID)
      if (done !== null) await countGrowth(courier.gauge, event.tool, contentChars(done.content))
      const matched = outside.has(event.id)
      const before = outside.get(event.id) ?? []
      outside.delete(event.id)
      const end =
        done === null
          ? null
          : {
              own: OURS.has(event.tool),
              read: file,
              readOnly: READING.has(event.tool),
              written,
              shellWrite: matched && event.tool === 'shell',
              content: event.tool === 'write' ? (event.input as { content?: string }).content : undefined,
            }
      // A synthetic display row is another prompt and can be cancelled separately.
      // Keep all notes in order in the result; only the terminal reads the display text.
      let notice = ''
      await receive(session, async () => {
        if (done && (session.queuedMaps.length || (session.queuedHint?.expires !== undefined && Date.now() >= session.queuedHint.expires)))
          await confirmNotes(sessionID, session)
        courier.mapReservations = session.queuedMaps
        const added = await afterTool(courier, before, end, row => {
          notice = notice ? `${notice}\n${row}` : row
        })
        if (added.length && (await sessionRole(sessionID)) === 'main') appendNotes(added, notice)
      })
    })

    await ctx.agent.transform(agents => {
      for (const agent of agents.list()) {
        if (agent.mode === 'subagent')
          agents.update(agent.id, role => {
            for (const name of OURS) {
              if (!mayUseShiftTool(name, 'worker')) role.permissions.push({ action: name, resource: '*', effect: 'deny' })
            }
          })
      }
    })

    await ctx.tool.transform(tools => {
      for (const tool of catalog) {
        tools.add({
          name: tool.name,
          description: tool.description,
          input: tool.schema,
          // Called by its name, not through the code-mode tool.
          options: { codemode: false },
          execute: async (input, call) => {
            const role = await sessionRole(call.sessionID)
            const editShared = role === 'worker' && (await canEdit(call.sessionID))
            if (!mayUseShiftTool(tool.name, role, editShared)) throw new Error(MAIN_SHIFT_TOOLS)
            const raw = input as Record<string, unknown>
            const shifting = tool.name === TOOL && raw.action !== 'prepare'
            if (shifting && !isShiftReview(raw.review)) throw new Error(SHIFT_REVIEW_REQUIRED)
            const session = role === 'main' ? await state(call.sessionID) : undefined
            // A tool can be the first evidence of a run after reload. Capture
            // it before project I/O so an interruption during that read wins.
            if (session) session.run = 'running'
            const run = session?.endedRuns
            // What the project is now, not what this chat cached when it opened: a project started since then runs.
            const project = await projectAt(root, call.sessionID)
            if (role === 'main' && (await sessionRole(call.sessionID)) !== 'main') throw new Error(MAIN_SHIFT_TOOLS)
            if (tool.name !== START_TOOL && !(project.started && project.settings.enabled))
              throw new Error(project.started ? `${MOD} is off in this project: its settings say enabled = false.` : OWNER_NOT_STARTED)
            const done = await registerShift({
              knowledge: {
                host: 'opencode',
                tools: true,
                role,
                editShared,
                project: async () => project,
                documentRead: (p, paths) =>
                  role === 'main'
                    ? documentRead({ ...courierOf(call.sessionID, async () => p), mapReservations: session!.queuedMaps }, p, paths)
                    : editorBatches.get(call.sessionID)?.defer(paths)
                      ? Promise.resolve('')
                      : readSuggestions(p, paths, change =>
                          updateWorker(call.sessionID, async () => {
                            const saved = await workerState(call.sessionID)
                            if (!saved?.watch) return
                            const before = workerView(saved)!
                            const watch = change(before)
                            if (watch !== before) await keep(workerKey(call.sessionID), workerUpdate(saved, before, { ...saved, watch }))
                          }),
                        ),
                workerReceipt: (...args) =>
                  updateWorker(call.sessionID, async () => {
                    const saved = await workerState(call.sessionID)
                    if (saved) {
                      const before = workerView(saved)
                      const watch = acknowledgeWorkerWrite(before, ...args)
                      if (watch !== before) await keep(workerKey(call.sessionID), workerUpdate(saved, before, { ...saved, watch }))
                    }
                  }),
              },
              memory: () => ({
                receipt: (project, path, before, after, budget, navigation) =>
                  courierOf(call.sessionID).updateLooks(looks =>
                    acknowledgeWrite(looks, project, path, before, after, undefined, budget, navigation),
                  ),
                loaded: async () => (await state(call.sessionID)).block?.files ?? null,
                reading: () => keeperOf(call.sessionID, async () => project).reading(),
                status: () => gaugeStatus(keeperOf(call.sessionID)),
              }),
              shift: () => ({ sessionId: async () => call.sessionID, now: async () => Date.now(), loop: loopOf(call.sessionID) }),
              continue: resumeIn(call.sessionID),
            }).run(tool, raw)
            if ('deny' in done) throw new Error(done.deny)
            // This chat has Shift from here on; the registries follow at the next request, before the model sees them.
            if (done.started === true && session) {
              if (done.startMap && !session.looks.map) session.looks = { ...session.looks, map: done.startMap }
              session.started = true
              session.enabled = true
              session.block = undefined
            }
            // A shift accepted after its run ended — interrupted while it was written — is not made, never one of a later
            // turn.
            if (shifting && session?.loop.pending && session.endedRuns !== run)
              settle(project, call.sessionID, true, session.loop.pending.dir)

            if (role === 'main' && (await sessionRole(call.sessionID)) !== 'main') throw Error(MAIN_SHIFT_TOOLS)
            return { content: done.result }
          },
        })
      }
    })

    await ctx.command.transform(commands => {
      if (!commandsShown) return
      // The owner's word to shift: once the run going on is over, a turn of its own.
      commands.add({
        name: SHIFT_COMMAND,
        description: SHIFT_NOW_DESCRIPTION,
        execute: async ({ sessionID, prompt }) => {
          const project = await commandProject(sessionID, SHIFT_COMMAND)
          if (!project) return
          const now = await shiftNow(loopOf(sessionID), prompt.text.trim(), project)
          if (now.dir && isSaved(now.dir)) {
            const counts = await countsNote(await state(sessionID), project)
            if (counts) now.text = counts + '\n\n' + now.text
            now.start = startWithCounts(now.start, counts)
          }
          if ((await sessionRole(sessionID)) !== 'main') return
          if (await sendContinuation({ sessionID, text: now.text, description: `/${SHIFT_COMMAND}`, delivery: 'queue' }, now.start, true))
            await now.delivered()
        },
      })
      // The letter first; the owner's words typed with the command come after it as their own message.
      commands.add({
        name: RESUME_COMMAND,
        description: RESUME_DESCRIPTION,
        execute: async ({ sessionID, prompt }) => {
          const project = await commandProject(sessionID, RESUME_COMMAND)
          if (!project) return
          await ownerStarted(courierOf(sessionID, async () => project))
          const resumed = await resumeWithInput(loopOf(sessionID), project)
          let start: ShiftStart | undefined = resumed.start
          if (resumed.restored && resumed.prompt) {
            const counts = await countsNote(await state(sessionID), project)
            if (counts) resumed.prompt = counts + '\n\n' + resumed.prompt
            start = startWithCounts(start, counts)
          }
          const words = prompt.text.trim()
          if ((await sessionRole(sessionID)) !== 'main') return
          if (resumed.prompt === undefined) return tell(sessionID, resumed.text, 'info')
          if (!(await sendContinuation({ sessionID, text: resumed.prompt, description: resumed.text, resume: words === '' }, start, true)))
            return
          // The newest letter went: one waiting for the owner's message is not told again.
          await resumed.delivered()
          if (words !== '') await ctx.session.prompt({ sessionID, text: words })
        },
      })
      // For the owner: it asks the agent nothing; the agent reads it with the next message.
      commands.add({
        name: TASKS_COMMAND,
        description: TASKS_DESCRIPTION,
        execute: async ({ sessionID }) => {
          const project = await commandProject(sessionID, TASKS_COMMAND)
          if (project) await tell(sessionID, await tasksView(project), 'info')
        },
      })
    })

    function reportResult(session: Session, id: string | undefined, result: Replacement) {
      const attempt = session.letGo
      if (!attempt) return
      if (id === undefined || id === attempt.id) attempt.report(result)
      else if (!attempt.id && !attempt.early.has(id)) attempt.early.set(id, result)
    }

    // The runs and the let-gos, by the server's events; a let-go is awaited outside the loop that reads its end.
    async function onEvent(event: { type: string; id?: string; durable?: { seq: number }; data?: unknown }): Promise<void> {
      const data = (event.data ?? {}) as Ended & {
        tokens?: Tokens
        reason?: string
        inboxID?: string
        inputID?: string
        item?: { type: string; payload?: { text?: string } }
      }
      if (event.type === 'config.updated' || event.type === 'model.updated') {
        windows.clear()
        reports.invalidate()
        return
      }
      if (typeof data.sessionID !== 'string') return
      if (['session.model.selected', 'session.deleted', 'session.moved'].includes(event.type)) reports.invalidate(data.sessionID)
      if ((await sessionRole(data.sessionID)) === 'worker') {
        if (event.type === 'session.compaction.ended' || event.type === 'session.revert.committed')
          await updateWorker(data.sessionID, async () => {
            const saved = event.type === 'session.compaction.ended' ? await workerState(data.sessionID) : undefined
            editorBatches.delete(data.sessionID)
            await keep(workerKey(data.sessionID), null)
            await keep(`worker-watch:${data.sessionID}`, workerCarry(saved) ?? null)
          })
        if ((event.type === 'session.inbox.cancelled' || event.type === 'session.inbox.enqueued') && data.inboxID)
          await updateWorker(data.sessionID, async () => {
            const state = await workerState(data.sessionID)
            const offer = state?.offers?.find(item => item.messageID === data.inboxID)
            if (state?.offers && offer) {
              if (event.type === 'session.inbox.cancelled' || !data.item?.payload?.text?.includes(offer.notice)) {
                retryWorkerReads(state, offer)
                state.offers = state.offers.filter(item => item !== offer)
              } else if (offer.reservedUntil) offer.reservedUntil = 0
              await keep(workerKey(data.sessionID), state)
            }
          })
        return
      }
      if (await apart(data.sessionID)) return
      const session = await state(data.sessionID)
      // A replayed end has no input ID and would otherwise look like a fresh manual end.
      if (event.type.startsWith('session.compaction.') && event.durable) {
        if (session.compactionSeq !== undefined && event.durable.seq <= session.compactionSeq) return
        session.compactionSeq = event.durable.seq
      }
      if (
        event.type === 'session.inbox.cancelled' ||
        event.type === 'session.revert.committed' ||
        event.type === 'session.compaction.ended'
      ) {
        await receive(session, async () => {
          const all = event.type !== 'session.inbox.cancelled'
          if (all || session.pendingNotes?.id === data.inboxID) session.pendingNotes = undefined
          if (event.type === 'session.revert.committed') session.queuedMaps = []
          else if (event.type === 'session.compaction.ended') {
            if (session.queuedMaps.length) await confirmNotes(data.sessionID, session)
            for (const map of session.queuedMaps)
              map.pending = map.pending.flatMap(item => {
                if (typeof item === 'string') return []
                const events = item.events.filter(([path]) => Object.hasOwn(map.claims, path))
                return events.length ? [{ note: '', events }] : []
              })
          } else {
            const map = session.queuedMaps.find(item => item.id === data.inboxID)
            if (map) {
              finishMap(session, map, false)
              await saveContext(data.sessionID, session)
            }
          }
          const queued = session.queuedHint
          if (queued && (all || queued.id === data.inboxID)) {
            session.queuedHint = undefined
            await queued.hint.cancel()
          }
          if (session.admitted && (event.type !== 'session.inbox.cancelled' || session.admitted.messageID === data.inboxID))
            await saveWaitOffers(data.sessionID, session, session.waitOffers, null)
        }).catch(() => {})
      }
      switch (event.type) {
        case 'session.inbox.enqueued': {
          const text = data.item?.type === 'user' ? data.item.payload?.text : undefined
          if (text === undefined || data.inboxID === undefined) return
          const { sessionID, inboxID } = data
          await receive(session, async () => {
            const map = session.queuedMaps.find(item => item.id === inboxID)
            if (map) {
              if (text.includes(map.text)) delete map.expires
              else finishMap(session, map, false)
              await saveContext(sessionID, session)
            }
            // An admitted prompt can wait behind running tools and still be cancelled.
            // Keep its reservation separate while preparing the next user message.
            const queued = session.queuedHint
            if (queued?.id === inboxID) {
              if (text.includes(queued.hint.text)) delete queued.expires
              else {
                session.queuedHint = undefined
                await queued.hint.cancel()
              }
            }
            const offer = session.waitOffers.find(offer => matchesWaitOffer(offer, inboxID, text))
            if (offer) await confirmWait(sessionID, session, offer, await projectAt(root, sessionID))
          })
          return
        }
        case 'session.execution.started':
          session.run = 'running'
          return
        case 'session.step.ended': {
          const tokens = data.tokens as Tokens | undefined
          if (tokens === undefined) return
          session.fill = (tokens.input ?? 0) + (tokens.cache?.read ?? 0) + (tokens.cache?.write ?? 0)
          const said = ((tokens.output ?? 0) + (tokens.reasoning ?? 0)) * CHARS_PER_TOKEN
          await countGrowth(keeperOf(data.sessionID), SOURCES.responses, said)
          return
        }
        // Only a let-go asked for answers the shift's: one opencode makes by itself is `auto`. While a shift is pending
        // that one carries the shift's Hold, and the shift still lets go of what came after it.
        case 'session.compaction.started':
          // The end event omits the input ID. The session runner serializes manual compactions.
          if (data.reason === 'manual') session.manualInput = data.inputID
          return
        case 'session.compaction.ended':
          if (event.id && event.id === session.lastEnd) return
          session.lastEnd = event.id
          session.gauge = letGoGauge(data.reason === 'auto')
          session.fill = undefined
          session.starting = undefined
          session.block = undefined
          const suggested = session.looks.map?.suggested
          if (suggested) session.carried = suggested
          session.looks = { ...session.looks, map: undefined, mapNotes: [] }
          if (data.reason === 'manual') {
            const before = session.letGo?.before
            // The digest and kept tail estimate the fill until the next step.
            const after = Math.round((data.text?.length ?? 0) / CHARS_PER_TOKEN) + Math.min(before ?? 0, KEPT_TOKENS)
            reportResult(session, data.inputID ?? session.manualInput, { outcome: 'replaced', before, after })
            session.manualInput = undefined
          }
          await saveContext(data.sessionID, session)
          return
        case 'session.revert.committed':
          session.starting = undefined
          session.block = undefined
          delete session.carried
          session.looks = { ...FRESH_LOOKS, ownerStarted: session.looks.ownerStarted }
          await saveContext(data.sessionID, session)
          return
        case 'session.compaction.failed':
          if (data.reason === 'manual') {
            reportResult(session, data.inputID ?? session.manualInput, {
              outcome: 'refused',
              reason: `the harness did not let the history go: ${errorText(data.error)}`,
            })
            if (!data.inputID || data.inputID === session.manualInput) session.manualInput = undefined
          }
          return
        case 'session.inbox.cancelled':
          if (data.inboxID !== undefined) reportResult(session, data.inboxID, { outcome: 'refused', reason: 'the let-go was cancelled' })
          return
        // A run is over, whichever way it ended: a shift held in it lets go now, unless the owner interrupted it.
        case 'session.execution.succeeded':
        case 'session.execution.failed':
        case 'session.execution.interrupted': {
          const aborted = event.type === 'session.execution.interrupted'
          session.run = aborted ? 'interrupted' : 'idle'
          session.endedRuns += 1
          const pending = session.loop.pending
          const project = once(data.sessionID)
          await runEnded(courierOf(data.sessionID, project))
          if (pending) {
            const current = await project()
            if (current.started && current.settings.enabled) settle(current, data.sessionID, aborted, pending.dir)
            else await refresh(data.sessionID, session, project)
          }
          return
        }
      }
    }

    const streamClosed = { outcome: 'unknown', reason: 'The session event stream closed.' } as const
    function stop() {
      if (stopped) return
      stopped = true
      for (const open of sessions.values()) {
        void open.then(
          session => session.letGo?.report(streamClosed),
          () => {},
        )
      }
    }
    async function subscribe() {
      for await (const event of ctx.event.subscribe()) {
        if (stopped) return
        await onEvent(event as { type: string; data?: unknown }).catch(() => {})
      }
    }
    void subscribe().then(stop, stop)
    return stop
  },
}

export default plugin

type Tokens = { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } }

// The waiting letter of a session, in the plugin's storage.
function waitKey(sessionID: string): string {
  return `wait:${sessionID}`
}

function waitOfferKey(sessionID: string): string {
  return `wait-offers:${sessionID}`
}

function promptDigest(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function waitNoteDigest(note: WaitNote | null): string | null {
  return note === null ? null : promptDigest(JSON.stringify(note))
}

function matchesWaitOffer(offer: WaitOffer, messageID: string, text: string): boolean {
  return offer.messageID === messageID && containsOffer(text, offer.prefix, offer.length, offer.digest, promptDigest)
}

// The shift a session accepted and has not let go yet: a reload of the plugin must not drop it.
function pendingKey(sessionID: string): string {
  return `pending:${sessionID}`
}

function errorText(error: unknown): string {
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null && 'message' in error) return String(error.message)

  return JSON.stringify(error)
}

// The growth of the history since the last let-go, counted the way rows are counted as they come.
function growthIn(messages: readonly unknown[]): Record<string, number> {
  let gauge = FRESH_GAUGE
  for (const message of messages as { type: string; status?: string; text?: string; content?: unknown }[]) {
    // A let-go that failed or still runs left the history before it whole.
    if (message.type === 'compaction') gauge = message.status === undefined || message.status === 'completed' ? FRESH_GAUGE : gauge
    else if (message.type === 'user') gauge = addGrowth(gauge, SOURCES.owner, message.text?.length ?? 0)
    else if (message.type === 'synthetic') gauge = addGrowth(gauge, SOURCES.attachments, message.text?.length ?? 0)
    else if (message.type === 'assistant' && Array.isArray(message.content)) {
      for (const block of message.content as { type: string; name?: string; state?: { content?: unknown } }[]) {
        if (block.type === 'tool') gauge = addGrowth(gauge, block.name ?? SOURCES.tools, contentChars(block.state?.content))
        else gauge = addGrowth(gauge, SOURCES.responses, contentChars(block))
      }
    }
  }

  return gauge.growth
}
