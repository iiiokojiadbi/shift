import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import {
  acknowledgeWait,
  acknowledgeWorkerWrite,
  acknowledgeWrite,
  afterTool,
  afterTurn,
  afterWrite,
  atPrompt,
  awaitReplacement,
  beforeTool,
  confirmDelivery,
  countGrowth,
  type Courier,
  docStamps,
  dropWaiting,
  expectedLetter,
  FAILURE_NOTE,
  FRESH_GAUGE,
  FRESH_LOOKS,
  FRESH_LOOP,
  type Gauge,
  gaugeStatus,
  handoverModules,
  initialSession,
  isSaved,
  isShiftReview,
  letGoGauge,
  LETTER,
  type Looks,
  type Loop,
  type LoopState,
  MAIN_SHIFT_TOOLS,
  mapCheckpoint,
  type MapPrints,
  mayUseShiftTool,
  nativeContext,
  nativeShift,
  NOT_CONTINUED,
  NOT_STARTED,
  type Note,
  observeContext,
  observeStart,
  observeUsage,
  type Project,
  type Reading,
  registerShift,
  registerSub,
  renderSessionFiles,
  replacedWatch,
  type ReportReplacement,
  resumeShift,
  retainPending,
  sessionDoctrine,
  sessionSnapshot,
  SHIFT_REVIEW_REQUIRED,
  shiftBase,
  type ShiftRole,
  type ShiftStart,
  shownTools,
  SOURCES,
  START_TOOL,
  startSession,
  taskCounts,
  TASKS_DESCRIPTION,
  tasksView,
  TOOL,
  waitingNote,
  type WorkerWatch,
} from '../../core/src'
import { projectAt } from '../npm/store'
import { hookMapRead, hookStarted, hookWrite, requireMainBinding } from './checkpoint'
import { readOnlyActions, recentEdits } from './edits'
import { usageReading } from './gauge'
import { prepareHandover, readHandover, readyHandover, wakeInput, withSessionDb } from './handover'
import type { LauncherContext } from './launcher/context'
import { contextItems } from './launcher/parts'
import { checkpointHash, mapAtTool, observeMap } from './map'
import { deferred, type Fields, fields, type Request, shiftContext, textInput } from './protocol'

export const namespace = 'shift'

const COLD_THREAD =
  'This thread was created before Shift started and keeps the tools it was created with. The other Shift tools arrive with a new thread in this project.'

const extraTools = [
  { name: 'unshift', description: 'Read the latest shift and resume from its letter.' },
  { name: 'shift_tasks', description: TASKS_DESCRIPTION },
]

// The namespace a thread is created with: the tools the project shows — the one that starts Shift where it has not
// started — and the owner's own tools only where Shift runs.
export function toolSpec(project: Project, role: ShiftRole = 'main', editShared = false) {
  const tools = shownTools(project.settings, project.started, role, undefined, editShared).map(tool => ({
    type: 'function',
    name: tool.name,
    description: tool.description,
    inputSchema: tool.schema,
  }))
  if (role === 'main' && project.started && project.settings.enabled)
    for (const tool of extraTools) tools.push({ ...tool, type: 'function', inputSchema: { type: 'object', properties: {} } })
  return { type: 'namespace', name: namespace, description: 'The project work records and the shift.', tools }
}

export class Session {
  private loopState: LoopState = { ...FRESH_LOOP }
  private gauge: Gauge = { ...FRESH_GAUGE }
  private reading: Reading = { tokens: undefined, window: 0, threshold: undefined }
  private looks: Looks = { ...FRESH_LOOKS }
  private prints?: MapPrints
  private mapOffset?: number
  private loaded: string | null = null
  private settingsStarted = false
  private prepared = false
  private lastBoundary?: string
  private starting: ShiftStart | undefined
  private enabled = false
  private observation = Promise.resolve()
  private workerContextDelivered = false
  private workerWatch?: WorkerWatch
  private readonly shells = new Set<string>()
  private readonly startedTools = new Map<string, Note[]>()
  private activeTurn?: string
  private turnEnd = deferred<void>()
  private replay: Promise<unknown> = Promise.resolve()
  private toolsDone: Promise<unknown> = Promise.resolve()
  private acceptingTurn?: string
  private barrier?: ReturnType<typeof deferred<void>> & { owner?: boolean }
  private transition?: { report: ReportReplacement; turn?: string; completedItem: boolean }
  private readonly loop: Loop
  private readonly courier: Courier

  constructor(
    readonly id: string,
    readonly root: string,
    private readonly path: string | undefined,
    private readonly request: Request,
    private readonly tell: (text: string) => void,
    private readonly hookFile?: string,
    // The thread was created in a project that had not started Shift, so its namespace holds the start tool alone.
    private readonly createdCold = false,
    private readonly currentRole?: () => ShiftRole,
    private readonly launcher?: LauncherContext,
  ) {
    this.loop = {
      read: async () => this.loopState,
      update: async change => {
        this.loopState = change(this.loopState)
      },
      tell,
    }
    this.courier = {
      loop: this.loop,
      project: () => projectAt(root, id),
      looks: async () => this.looks,
      updateLooks: async change => {
        this.looks = change(this.looks)
      },
      gauge: {
        read: async () => this.gauge,
        update: async change => {
          this.gauge = change(this.gauge)
        },
        history: async () => ({}),
        base: async () => shiftBase(await projectAt(root, id), id),
        reading: async () => ({ ...this.reading, progress: (await projectAt(root, id)).settings.hints.progress }),
      },
    }
  }

  private async prompt(owner: boolean) {
    if (this.hookFile) {
      const letter = owner ? await waitingNote(this.loop) : null
      return {
        waiting: letter?.dir,
        text: letter?.context ?? '',
        delivered: letter?.delivered ?? (async () => {}),
      }
    }
    await this.observation
    const project = await projectAt(this.root, this.id, undefined, this.settingsStarted ? undefined : 'start')
    this.settingsStarted = true
    this.enabled = project.settings.enabled
    if (!project.settings.enabled) {
      if (project.problem) this.tell(project.problem)
      return { text: '', delivered: async () => {} }
    }
    const retained = await this.launcher?.restore('main')
    if (retained?.snapshot.role === 'main') {
      this.requireRole('main')
      if (retained.waiting) await confirmDelivery(this.loop, project, retained.waiting)
      this.looks = { ...FRESH_LOOKS, ...retained.snapshot.looks }
      this.prints = retained.snapshot.prints
      this.mapOffset = retained.snapshot.mapOffset
      this.loaded = retained.files
      this.prepared = true
    }
    const first = !this.prepared
    let initial: Awaited<ReturnType<typeof sessionSnapshot>> | undefined
    if (first || retained) {
      const started = await startSession(project)
      for (const row of started.rows) this.tell(row.text)
    }
    if (first) {
      initial = await sessionSnapshot(project)
      this.looks.docs = await docStamps(project, initial.shadow)
    }
    const notes = await atPrompt(this.courier, { runStarts: true, owner })
    const session = initial ?? (await sessionSnapshot(project, { refresh: 'observe' }))
    const block = first ? renderSessionFiles(session.files, await taskCounts(project)) : this.loaded
    const edits = await recentEdits(project, { session_id: this.id, transcript_path: this.path }, this.mapOffset)
    const changes = await observeMap(project, first ? undefined : this.prints, session, edits.confirmed)
    if (first && this.prints?.suggested) changes.prints.suggested = retainPending(this.prints.suggested, changes.prints.documents)
    const current = first || retained ? sessionDoctrine(project.settings).doctrine : ''
    const doctrine = retained?.instructions.startsWith(current) ? '' : current
    const text = [doctrine, first ? block : changes.note, ...notes.notes].filter(Boolean).join('\n\n')
    if (doctrine) await observeContext(project, 'codex', this.id, 'prompt', { role: 'main', doctrine, files: first ? block : null })
    const offered = await this.launcher?.offer(text, first ? { doctrine, files: block } : undefined)
    const start = notes.start ?? this.starting
    this.starting = undefined
    await observeStart(project, 'codex', this.id, start, first ? { doctrine, files: block } : undefined)
    return {
      text,
      waiting: notes.waiting,
      stage: () => {
        const looks = mapCheckpoint(this.looks)
        if (owner) looks.ownerStarted = true
        this.launcher?.stage({ role: 'main', looks, prints: changes.prints, mapOffset: edits.offset }, offered, text, notes.waiting)
      },
      delivered: async () => {
        await notes.delivered()
        this.prepared = true
        this.loaded = block
        this.prints = changes.prints
        this.mapOffset = edits.offset
        this.saveMain(offered)
      },
    }
  }

  // Hold the original request, including its attachments and settings, until the shift has settled.
  async ownerRequest(method: string, params: Fields) {
    const barrier = this.barrier
    if (!barrier) {
      if (method === 'turn/steer') return this.request(method, params)
      // A second start must see an accepted injection even if the first turn fails.
      const start = this.replay.then(() => this.startOwner(method, params))
      this.replay = start.catch(() => {})
      return start
    }
    barrier.owner = true
    const replay = this.replay.then(async () => {
      await barrier.promise
      if (method === 'turn/steer' && this.activeTurn) {
        return this.request(method, { ...params, expectedTurnId: this.activeTurn })
      }
      if (this.activeTurn) await this.turnEnd.promise
      const result = await this.startOwner(method, params)
      return method === 'turn/steer' ? { turnId: fields(result.turn).id } : result
    })
    this.replay = replay.catch(() => {})
    return replay
  }

  async afterShift(method: string, params: Fields) {
    await this.barrier?.promise
    return this.request(method, params)
  }

  private saveMain(offered?: Awaited<ReturnType<LauncherContext['offer']>>) {
    if (!this.launcher || !this.prints || this.currentRole?.() !== 'main') return
    this.launcher.save({ role: 'main', looks: mapCheckpoint(this.looks), prints: this.prints, mapOffset: this.mapOffset }, offered)
  }

  workerContext(replaced = false, editShared = false): Promise<void> {
    return this.observe(async () => {
      const retained = !replaced ? await this.launcher?.restore('worker') : undefined
      if (replaced || retained?.snapshot.role === 'worker') {
        this.workerContextDelivered = !!retained
        this.workerWatch = retained?.snapshot.role === 'worker' ? retained.snapshot.watch : replacedWatch(this.workerWatch)
      }
      const project = await projectAt(this.root)
      const block = await registerSub(project, editShared).context(this.workerWatch)
      if (block === null) return
      const { doctrine, files } = block.memory.observation
      const first = !this.workerContextDelivered
      const changed = retained && !retained.instructions.startsWith(doctrine)
      const text = [first && block.text, changed && doctrine, block.notice].filter(Boolean).join('\n\n')
      const offered = await this.launcher?.offer(text, first ? block.memory.observation : undefined)
      if (text) await this.inject(text, 'worker')
      if (first || changed)
        await observeContext(project, 'codex', this.id, 'worker-context', { role: 'worker', doctrine, files: first ? files : null })
      this.workerWatch = block.memory.watch
      this.workerContextDelivered = true
      if (first || changed || retained || block.persistWatch) this.launcher?.save({ role: 'worker', watch: this.workerWatch }, offered)
    })
  }

  private async startOwner(method: string, params: Fields) {
    const start = method === 'thread/queue/start' ? method : 'turn/start'
    const prepared = await this.prompt(true)
    // The original owner input stays intact if another client restricted the thread during preparation.
    const role = this.currentRole?.() ?? 'main'
    if (role === 'worker') await this.workerContext()
    const args = { ...params }
    delete args.expectedTurnId
    return role === 'main' ? this.startMain(start, args, prepared) : this.request(start, args)
  }

  private async startMain(
    method: 'turn/start' | 'thread/queue/start',
    params: Fields,
    prepared: Awaited<ReturnType<Session['prompt']>>,
    automatic = false,
  ) {
    this.requireRole('main')
    const { text, delivered } = prepared
    const items = !this.hookFile && text && contextItems(text)
    // Starting a queued submission takes only its ID. Attach the context to
    // the thread before starting it, never when merely adding an editable draft.
    if (items || (method === 'thread/queue/start' && text)) {
      prepared.stage?.()
      if (items) await this.request('thread/inject_items', { threadId: this.id, items })
      else await this.inject(text)
      // The thread now owns these items, independently of turn admission.
      await delivered()
      this.requireRole('main')
      // Input may have arrived while the server was accepting the letter.
      if (automatic && (this.barrier?.owner || this.activeTurn)) return {}
      return this.request(method, params)
    }
    const args = text
      ? {
          ...params,
          additionalContext: {
            ...fields(params.additionalContext),
            shift: { kind: 'untrusted', value: text },
          },
        }
      : params
    const result = await this.request(method, args)
    await delivered()
    return result
  }

  tool(name: string, raw: Fields, turn: string, role: ShiftRole = 'main', level: 1 | 2 = 2, editShared = false) {
    if (!mayUseShiftTool(name, role, editShared)) return Promise.reject(new Error(MAIN_SHIFT_TOOLS))
    const shifting = name === TOOL && raw.action !== 'prepare'
    if (shifting && !isShiftReview(raw.review)) return Promise.reject(new Error(SHIFT_REVIEW_REQUIRED))
    const checkRole = () => this.requireRole(role)
    const run = this.toolsDone.then(async () => {
      checkRole()
      const project = await projectAt(this.root, this.id)
      checkRole()
      if (!project.started) {
        if (name !== START_TOOL) throw new Error(NOT_STARTED)
      } else if (!project.settings.enabled) throw new Error('Shift is disabled in this project.')
      if (name === 'shift_tasks' || name === 'unshift') {
        await observeUsage(project, name)
        checkRole()
      }
      if (name === 'shift_tasks') return tasksView(project)
      if (name === 'unshift') {
        const last = await resumeShift(project)
        if (last.prompt) await dropWaiting(this.loop, this.hookFile ? undefined : project, last.waiting)
        if (last.restored) return [await taskCounts(project), last.prompt].filter(Boolean).join('\n\n')
        return last.prompt ?? last.text
      }
      const tool = shownTools(project.settings, project.started, role, level, editShared).find(tool => tool.name === name)
      if (!tool) throw new Error(`Unknown tool: ${name}`)
      // Check one resolved selector at a time so a denied read obeys the batch's partial policy.
      let base: string | undefined
      const checkRead = async (file: string) => {
        const root = (base ??= await realpath(this.root))
        const path = resolve(root, file)
        const local = relative(root, await realpath(path).catch(() => path))
        if (isAbsolute(local) || local === '..' || local.startsWith(`..${sep}`)) throw new Error('The file must be inside this project.')
        checkRole()
      }
      if (shifting) await checkRead(LETTER)
      checkRole()
      if (shifting && !this.barrier) this.barrier = deferred<void>()
      const done = await registerShift({
        knowledge: {
          host: 'codex',
          mapHash: checkpointHash,
          tools: true,
          role,
          editShared,
          project: async () => project,
          checkRead,
          updateMap: async change => {
            checkRole()
            if (this.hookFile) return hookMapRead(this.hookFile, project, role, change)
            await this.observe(async () => {
              checkRole()
              if (role === 'main' && this.prints) {
                const cursor = change(this.prints.cursor)
                if (cursor === this.prints.cursor) return
                this.prints = { ...this.prints, cursor }
                this.saveMain()
              } else if (role === 'worker' && this.workerWatch) {
                const cursor = change(this.workerWatch.cursor)
                if (cursor === this.workerWatch.cursor) return
                this.workerWatch = { ...this.workerWatch, cursor }
                this.launcher?.save({ role: 'worker', watch: this.workerWatch })
              }
            })
          },
          workerReceipt: async (...args) => {
            if (this.hookFile) return hookWrite(this.hookFile, ...args)
            await this.observe(async () => {
              checkRole()
              this.workerWatch = acknowledgeWorkerWrite(this.workerWatch, ...args)
              this.launcher?.save({ role: 'worker', watch: this.workerWatch })
            })
          },
        },
        memory: () => ({
          receipt: async (project, path, before, after, budget, navigation) => {
            if (this.hookFile) return hookWrite(this.hookFile, project, path, before, after, budget, navigation)
            await this.observe(async () => {
              checkRole()
              const { map, ...looks } = acknowledgeWrite(
                { ...this.looks, map: this.prints },
                project,
                path,
                before,
                after,
                checkpointHash,
                budget,
                navigation,
              )
              this.prints = map
              this.looks = looks
              this.saveMain()
            })
          },
          loaded: async () => this.loaded,
          reading: () => this.courier.gauge.reading(),
          status: () => gaugeStatus(this.courier.gauge),
        }),
        ...handoverModules(level, () => ({ sessionId: async () => this.id, now: async () => Date.now(), loop: this.loop })),
      }).run(tool, raw)
      if ('deny' in done) throw new Error(done.deny)
      if (done.startMap) {
        checkRole()
        if (this.hookFile) hookStarted(this.hookFile, project, done.startMap)
        else this.prints ??= done.startMap
      }
      if (shifting) {
        if (this.activeTurn === turn) this.acceptingTurn = turn
        else await this.settle(true)
      }
      // A thread created before Shift started keeps the tools it was created with: only a new thread gets the rest.
      return name === START_TOOL && this.createdCold ? `${done.result}\n\n${COLD_THREAD}` : done.result
    })
    this.toolsDone = run.catch(() => {
      if (shifting && !this.loopState.pending && !this.loopState.letting && !this.transition) {
        this.barrier?.resolve()
        this.barrier = undefined
      }
    })
    // Another connection can restrict this thread while a read or an extra tool is running.
    return run.finally(checkRole)
  }

  // Observations run in event order, without blocking the RPC reader on a request to that same server.
  private observe(work: () => Promise<void>) {
    const task = this.observation.then(work)
    this.observation = task.catch(error => this.tell(String(error)))
    return task
  }

  private async checkMap() {
    if (!this.prints?.documents) return
    const project = await projectAt(this.root, this.id)
    const edits = await recentEdits(project, { session_id: this.id, transcript_path: this.path }, this.mapOffset)
    const update = await mapAtTool(project, this.prints, async () => edits)
    if (update.note) await this.inject(update.note)
    this.prints = update.prints
    this.mapOffset = edits.offset
  }

  private toolEvent(method: string, item: Fields) {
    const kind = String(item.type)
    const id = String(item.id)
    if (!['dynamicToolCall', 'mcpToolCall', 'commandExecution', 'fileChange', 'collabAgentToolCall', 'webSearch'].includes(kind)) return
    if (method === 'item/started') {
      void this.observe(async () => {
        if (!this.startedTools.size) await this.checkMap()
        if (kind === 'commandExecution') this.shells.add(id)
        this.startedTools.set(id, await beforeTool(this.courier))
      })
    } else if (method === 'item/completed') {
      void this.observe(async () => {
        const notes = this.startedTools.get(id)
        if (!notes) return
        this.startedTools.delete(id)
        if (this.shells.delete(id) && (!this.shells.size || !readOnlyActions(item.commandActions))) await this.checkMap()
        if (kind === 'fileChange' && item.status === 'completed' && Array.isArray(item.changes)) {
          await this.checkMap()
          for (const change of item.changes) {
            const path = fields(change).path
            if (typeof path === 'string') await afterWrite(this.courier, path)
          }
        }
        const own = item.namespace === namespace
        const output = item.aggregatedOutput ?? item.result ?? item.contentItems
        if (output) await countGrowth(this.courier.gauge, typeof item.tool === 'string' ? item.tool : kind, JSON.stringify(output).length)
        const messages = await afterTool(this.courier, notes, { own, readOnly: item.readOnlyHint === true })
        if (messages.length) await this.inject(messages.join('\n\n'))
        this.saveMain()
      })
    }
  }

  event(method: string, params: Fields) {
    if (this.enabled && (method === 'item/started' || method === 'item/completed')) {
      const item = fields(params.item)
      this.toolEvent(method, item)
      if (method === 'item/completed' && (item.type === 'agentMessage' || item.type === 'userMessage')) {
        const source = item.type === 'agentMessage' ? SOURCES.responses : SOURCES.owner
        const chars = typeof item.text === 'string' ? item.text.length : JSON.stringify(item.content ?? []).length
        void this.observe(() => countGrowth(this.courier.gauge, source, chars))
      }
    }
    if (method === 'turn/started') {
      this.activeTurn = String(fields(params.turn).id)
      this.turnEnd = deferred<void>()
    }
    if (method === 'turn/completed' && this.activeTurn === fields(params.turn).id) {
      this.activeTurn = undefined
      this.turnEnd.resolve()
    }
    // A session served by the hooks always keeps its reading: the shift it settles is measured from it. A launcher's
    // own session counts only where Shift runs.
    if ((this.hookFile || this.enabled) && method === 'thread/tokenUsage/updated') {
      const usage = fields(params.tokenUsage)
      const tokens = fields(usage.last).totalTokens
      if (typeof tokens === 'number' && typeof usage.modelContextWindow === 'number' && usage.modelContextWindow > 0) {
        this.reading = usageReading(tokens, usage.modelContextWindow)
      }
    }
    const transition = this.transition
    const turn = fields(params.turn)
    if (transition && method === 'turn/started' && transition.turn === undefined) transition.turn = String(turn.id)
    if (method === 'item/completed' && fields(params.item).type === 'contextCompaction') {
      if (transition && (transition.turn === undefined || transition.turn === params.turnId)) {
        transition.turn = String(params.turnId)
        transition.completedItem = true
      } else if (!this.hookFile && this.enabled) {
        const boundary = fields(params.item).id ?? params.turnId
        const key = typeof boundary === 'string' ? boundary : undefined
        if (key && key === this.lastBoundary) return
        this.lastBoundary = key
        this.prepared = false
        this.gauge = letGoGauge(true)
        if (this.enabled)
          void this.observe(async () => {
            const project = await projectAt(this.root, this.id)
            if (!project.settings.enabled) return
            const { files, map: prints } = await initialSession(project, this.prints?.suggested, true, checkpointHash)
            const block = renderSessionFiles(files, await taskCounts(project))
            this.prints = prints
            this.mapOffset = undefined
            const doctrine = sessionDoctrine(project.settings).doctrine
            await observeContext(project, 'codex', this.id, 'compaction', { role: 'main', doctrine, files: block })
            this.requireRole('main')
            if (this.lastBoundary !== key) return
            const saved =
              !this.loopState.pending && !this.loopState.letting
                ? await nativeShift(project, key, 'codex').catch(() => undefined)
                : undefined
            if (this.lastBoundary !== key) return
            this.gauge = letGoGauge(true, saved)
            const letter = await nativeContext(project, saved).catch(() => undefined)
            const text = [doctrine, block, letter].filter(Boolean).join('\n\n')
            const offered = await this.launcher?.offer(text, { doctrine, files: block })
            if (this.lastBoundary !== key) return
            await this.inject(text)
            if (this.lastBoundary !== key) return
            if (letter) this.gauge = letGoGauge(false)
            this.loaded = block
            this.prepared = true
            this.saveMain(offered)
          })
      }
    }
    if (method !== 'turn/completed') return
    if (transition && turn.id === transition.turn) {
      if (transition.completedItem && turn.status === 'completed') transition.report({ outcome: 'replaced' })
      else transition.report({ outcome: 'unknown', reason: 'The server ended the turn without a completed shift.' })
    }
    if (this.acceptingTurn !== undefined && turn.id === this.acceptingTurn) {
      this.acceptingTurn = undefined
      void this.settle(turn.status !== 'completed').catch(error => this.tell(String(error)))
    }
  }

  private async settle(aborted: boolean) {
    const barrier = this.barrier
    const file = this.hookFile
    const shift = this.loopState.pending
    const receipt = file && shift ? { root: this.root, dir: shift.dir } : undefined
    const phase = () =>
      file && receipt
        ? withSessionDb(file, db => {
            const row = readHandover(db, this.root)
            return row?.dir === receipt.dir ? row.phase : undefined
          })
        : undefined
    try {
      await this.observation
      const completed = await afterTurn(
        await projectAt(this.root, this.id),
        this.loop,
        {
          fill: async () => this.reading.tokens,
          parkWait: receipt ? async () => {} : undefined,
          letGo: async instructions => {
            await this.inject(instructions)
            if (file && receipt) {
              const path = this.path ?? fields((await this.request('thread/read', { threadId: this.id })).thread).path
              const start =
                typeof path === 'string'
                  ? await stat(path).then(
                      s => s.size,
                      () => undefined,
                    )
                  : undefined
              prepareHandover(file, this.root, receipt.dir, start)
            }
            this.reading = { ...this.reading, tokens: undefined }
            const timer = setTimeout(() => this.tell('Still waiting for the server to finish the shift.'), 60_000)
            try {
              const result = await awaitReplacement(async report => {
                this.transition = { report, completedItem: false }
                this.requireRole('main')
                await this.request('thread/compact/start', { threadId: this.id })
              })
              if (result.outcome === 'replaced' && file && receipt) withSessionDb(file, db => readyHandover(db, receipt))
              return result
            } catch (error) {
              // A disconnect can follow installation. Keep the prepared offset for recovery on resume.
              if (!fields(error).rpcError || this.transition?.completedItem || (receipt && phase() !== 'prepared')) throw error
              if (file && receipt)
                withSessionDb(file, db =>
                  db.query("DELETE FROM handover WHERE root = ? AND dir = ? AND phase = 'prepared'").run(this.root, receipt.dir),
                )
              return { outcome: 'refused', reason: String(error) }
            } finally {
              clearTimeout(timer)
              this.transition = undefined
            }
          },
          afterLetGo: async () => {
            this.gauge = letGoGauge(false)
            this.prepared = false
          },
          starting: start => {
            if (!this.hookFile) this.starting = start
          },
        },
        aborted,
      )
      // A real input queued behind the barrier will pick up the same letter.
      // The installed hook makes the final decision when the server admits the wake.
      if (completed?.after === 'continue' && !barrier?.owner && !this.activeTurn) {
        try {
          const id = completed.note.dir
          this.requireRole('main')
          if (file) {
            if (phase() === 'ready')
              await this.request('thread/queue/add', {
                threadId: this.id,
                clientUserMessageId: crypto.randomUUID(),
                input: [textInput(wakeInput(id, this.root))],
              })
          } else {
            const prepared = await this.prompt(true)
            if (!barrier?.owner && !this.activeTurn && prepared.waiting === id) {
              await this.startMain(
                'turn/start',
                { threadId: this.id, input: [textInput(shiftContext(expectedLetter(id)))] },
                prepared,
                true,
              )
            }
          }
        } catch (error) {
          this.tell(NOT_CONTINUED(String(error)))
        }
      }
      // The launcher reads the archived wait alongside the next real input.
      // With hooks, a separate process can already have offered it.
      const note = this.loopState.note
      const delivered = phase()
      if (receipt && delivered && isSaved(receipt.dir) && delivered === 'delivered')
        await acknowledgeWait(await projectAt(this.root, this.id), receipt.dir)
      if (receipt && delivered && note?.dir === receipt.dir && !note.files.includes(FAILURE_NOTE)) {
        await dropWaiting(this.loop)
      } else if (file && note) {
        const prepared = await this.prompt(true)
        await this.inject(prepared.text || note.context)
        await prepared.delivered()
        if (this.hookFile && isSaved(note.dir)) await acknowledgeWait(await projectAt(this.root, this.id), note.dir)
      }
    } finally {
      this.barrier = undefined
      barrier?.resolve()
    }
  }

  private requireRole(role: ShiftRole) {
    if (this.hookFile && role === 'main') requireMainBinding(this.hookFile, this.root)
    if (this.currentRole && this.currentRole() !== role) throw new Error(MAIN_SHIFT_TOOLS)
  }

  private async inject(text: string, role: ShiftRole = 'main') {
    this.requireRole(role)
    await this.request('thread/inject_items', {
      threadId: this.id,
      items: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: shiftContext(text) }] }],
    })
  }

  get shifting() {
    return !!this.barrier
  }

  close() {
    this.activeTurn = undefined
    this.turnEnd.resolve()
    this.transition?.report({ outcome: 'unknown', reason: 'The app server disconnected during the shift.' })
    this.barrier?.resolve()
  }
}
