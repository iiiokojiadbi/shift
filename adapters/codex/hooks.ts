import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import {
  acknowledgeWait,
  acknowledgeWorkerWrite,
  acknowledgeWrite,
  afterToolRecords,
  archivedWait,
  beforeTool,
  builtInRules,
  containsOffer,
  deliveryStatus,
  docRoots,
  docStamps,
  fileBlock,
  FRESH_LOOKS,
  isNotice,
  isSaved,
  isShiftReview,
  launchProfile,
  type Looks,
  MAIN_SHIFT_TOOLS,
  mayUseShiftTool,
  MEMORY_ONLY,
  missedShift,
  type NavigationReceipt,
  observeContext,
  observeStart,
  OWNER_NOT_STARTED,
  type OwnerTotals,
  PROGRESS_PREFIX,
  type Project,
  promptRecords,
  type ReadUpdate,
  type RecordCourier,
  refreshDocs,
  registerSub,
  renderSessionFiles,
  RESUME_COMMAND,
  resumeShift,
  retainPending,
  savedShiftRole,
  SERVER_HINT,
  sessionFiles,
  SHIFT_COMMAND,
  SHIFT_NOW,
  SHIFT_REVIEW_REQUIRED,
  type ShiftRole,
  staleLayout,
  START_TOOL,
  startSession,
  startupRole,
  type StartupRolePort,
  startWithCounts,
  taskCounts,
  TASKS_COMMAND,
  tasksView,
  TOOL,
  TOOLS,
  workerEditing,
  type WorkerWatch,
  workingLetterHint,
  wrap,
} from '../../core/src'
import { projectAt } from '../npm/store'
import { recentEdits } from './edits'
import { freshSample, type Sample, sample } from './gauge'
import { queuedShift, readHandover, readyHandover, replacedSince } from './handover'
import { mapAtTool, mapHash, type MapPrints, observeMap } from './map'
import { stateFile } from './profile'
import { contextBody, type Fields, fields } from './protocol'

type ContextReceipt = { offset: number; length: number; hash: string }
const fingerprint = (text: string) => createHash('sha256').update(text).digest('hex')

type HookState = {
  level?: 1 | 3
  root: string
  mainThread?: true
  role?: ShiftRole
  parentSession?: string
  childDelivered?: boolean
  childOffset?: number
  childPath?: string
  originChecked?: boolean
  watch?: WorkerWatch
  rulesLevel?: 1 | 3
  looks: Looks
  mapOffset?: number
  editOffset?: number
  offered?: ContextReceipt & { dir: string; marker: string; turn?: string }
  context?: ContextReceipt
  doctrineHash?: string
  shells?: string[]
  turn?: string
  map?: MapPrints
  mapOnly?: true
  docsSettings?: string
  warnings?: string[]
  reportedProblem?: string | null
  discardedId?: string
  lastRecovery?: string
  usage: Sample
}

// Resume rebuilds model history from the rollout. A checkpoint alone cannot prove the hook output
// made it into that history: the process may have stopped, or the history may have been replaced.
async function retainedContext(path: string, receipt: ContextReceipt, marker: string, doctrine?: string) {
  const stream = createReadStream(path, { start: receipt.offset, encoding: 'utf8' })
  const escapedMarker = JSON.stringify(marker).slice(1, -1)
  let retained = false
  let current = false
  let rulesLevel: 1 | 3 | undefined
  try {
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
      if (!line.includes(escapedMarker) && !line.includes('"compacted"') && !line.includes('"thread_rolled_back"')) continue
      let row: Fields
      try {
        row = fields(JSON.parse(line))
      } catch {
        continue
      }
      const item = fields(row.payload)
      if (row.type === 'compacted' || (row.type === 'event_msg' && item.type === 'thread_rolled_back')) retained = false
      if (row.type !== 'response_item' || item.type !== 'message' || item.role !== 'developer' || !Array.isArray(item.content)) continue
      for (const part of item.content) {
        const text = fields(part).text
        if (typeof text !== 'string') continue
        const start = text.indexOf(marker)
        if (start < 0) continue
        if (!retained && containsOffer(text, marker, receipt.length, receipt.hash, fingerprint)) retained = true
        // A later instruction-only update supersedes the original one, even when the setting changes back.
        if (retained && doctrine) {
          current = text.startsWith(doctrine, start)
          // A knowledge-only update leaves the last delivered level's rules in effect.
          if (text.includes(builtInRules.main[1], start)) rulesLevel = 1
          else if (text.includes(builtInRules.main[3], start)) rulesLevel = 3
        }
      }
    }
    return retained ? { current, rulesLevel } : undefined
  } catch {
    return undefined
  } finally {
    stream.destroy()
  }
}

async function contextFor(input: Fields, project: Project, state: HookState, restoring = false, alreadyDelivered?: string) {
  const problem = project.problem
  const event = input.hook_event_name
  const edits = await recentEdits(project, input, state.editOffset)
  const recordOffset = state.editOffset
  // The map observes a longer interval than record checks, including an entire tool call.
  let nextMapOffset = edits.offset
  async function mapEdits() {
    const found = state.mapOffset === recordOffset ? edits : await recentEdits(project, input, state.mapOffset)
    nextMapOffset = found.offset
    return found
  }
  const courier: RecordCourier = {
    level: state.level ?? 3,
    confirmedEdit: edits.confirmed,
    project: async () => project,
    looks: async () => state.looks,
    updateLooks: async change => {
      state.looks = change(state.looks)
    },
  }
  const sameTurn = typeof input.turn_id === 'string' && input.turn_id === state.turn
  if (!sameTurn && typeof input.turn_id === 'string') {
    state.shells = []
    state.turn = input.turn_id
    state.looks.running = 0
  }
  // A steer can submit another prompt while this turn's tool is still writing.
  if (event === 'UserPromptSubmit' && sameTurn && state.looks.running > 0) return { notes: [], waiting: '' }
  if (state.looks.running === 0 || event === 'PostToolUse') state.editOffset = edits.offset
  if (event === 'PreToolUse' || event === 'PostToolUse') {
    let mapNote = ''
    const before = event === 'PreToolUse'
    const shell = input.tool_name === 'Bash' && typeof input.tool_use_id === 'string' ? input.tool_use_id : undefined
    const matched = shell !== undefined && state.shells?.includes(shell)
    if (
      state.map?.documents &&
      ((before && state.looks.running === 0 && !state.shells?.length) ||
        (!before && matched && (!edits.readOnlyShell || state.shells?.length === 1)))
    ) {
      const update = await mapAtTool(project, state.map, mapEdits)
      state.map = update.prints
      mapNote = update.note
      state.mapOffset = nextMapOffset
    }
    if (shell !== undefined) {
      if (before && !matched) state.shells = [...(state.shells ?? []), shell]
      if (!before && matched) state.shells = state.shells?.filter(id => id !== shell)
    }
    const shiftTool = TOOLS.find(tool => input.tool_name === `mcp__shift__${tool.name}`)
    const outside = !!edits.confirmed || state.looks.running === 0 || (shiftTool?.writes === false && state.looks.running === 1)
    const notes =
      event === 'PreToolUse'
        ? await beforeTool(courier, true)
        : await afterToolRecords(courier, [], {
            own: shiftTool?.writes === true,
            recordSource: outside ? 'other' : 'unknown',
            readOnly: false,
          })
    if (!problem || notes.some(note => note.body.includes(problem))) state.reportedProblem = problem
    return { notes: [mapNote, ...notes.map(wrap)], waiting: '' }
  }
  state.shells = []
  const start = await startSession(project, true, event === 'SessionStart', state.level)
  const transcript = typeof input.transcript_path === 'string' ? input.transcript_path : undefined
  const resume = event === 'SessionStart' && input.source === 'resume'
  const kept =
    resume &&
    transcript &&
    state.context &&
    (await retainedContext(transcript, state.context, start.doctrine.slice(0, start.doctrine.indexOf('\n')), start.doctrine))
  const fresh = !state.map || state.mapOnly || (event === 'SessionStart' && !kept)
  const doctrineHash = fingerprint(start.doctrine)
  // A cached command skips the probe. Retain its last warning until the next probe.
  const warnings = start.rows.map(row => row.text)
  const changedWarnings = warnings.filter(row => fresh || !state.warnings?.includes(row))
  state.warnings = warnings
  // An empty folder has no document stamp; creating or removing it still changes the map.
  const present = await Promise.all(docRoots(project.settings.docs).map(path => project.store.exists(`${project.root}/${path}`)))
  const docsSettings = JSON.stringify([project.settings.docs, project.settings.files.shift, present])
  if (fresh) {
    if (!(await staleLayout(project))) await refreshDocs(project)
    state.looks = {
      ...FRESH_LOOKS,
      ownerStarted: state.looks.ownerStarted,
      upgradeDelivered: state.looks.upgradeDelivered,
      backupIssue: state.looks.backupIssue,
      docs: await docStamps(project),
    }
  } else if (state.docsSettings !== docsSettings) {
    if (!(await staleLayout(project))) await refreshDocs(project, { tocs: false })
  }
  if (state.map && !state.map.documents && !state.map.mode && state.docsSettings) {
    const [prior] = JSON.parse(state.docsSettings)
    state.map.mode = prior.shadow?.length ? 'Shadow Docs' : prior.dirs?.length ? 'Managed' : 'Native'
  }
  state.docsSettings = docsSettings
  const legacyStamps = state.looks.docs
  const records = await promptRecords(
    courier,
    true,
    event !== 'SessionStart' && !restoring,
    contextBody(typeof input.prompt === 'string' ? input.prompt : ''),
    alreadyDelivered,
    state.discardedId,
  )
  const recordNotes = records.notes.map(wrap)
  const alreadyReported = problem && (state.reportedProblem === problem || recordNotes.some(note => note.includes(problem)))
  const notes = changedWarnings.filter(row => fresh || !problem || !alreadyReported || !row.includes(problem))
  state.reportedProblem = problem
  const files = await sessionFiles(project, { refresh: false, level: state.level })
  const { confirmed } = await mapEdits()
  state.mapOffset = nextMapOffset
  const reset = fresh && !state.mapOnly
  const changes = await observeMap(project, reset ? undefined : state.map, files, state.looks.docs ?? {}, confirmed, legacyStamps)
  await records.delivered()
  if (reset && state.map?.suggested) changes.prints.suggested = retainPending(state.map.suggested, changes.prints.documents)
  if (state.mapOnly && changes.note) notes.push(changes.note)
  delete state.mapOnly
  state.map = changes.prints
  let prepared: { doctrine: string; files: string | null } | undefined
  if (fresh) {
    // A parked letter may wait for days before the next model turn.
    const loaded = renderSessionFiles(files, restoring || isSaved(records.waiting) ? '' : await taskCounts(project))
    const block = [start.doctrine, loaded].filter(Boolean).join('\n\n')
    const source = event === 'SessionStart' ? 'session-start' : 'prompt'
    prepared = { doctrine: start.doctrine, files: loaded }
    await observeContext(project, 'codex', project.actor, source, { role: 'main', ...prepared })
    const offset = transcript
      ? await stat(transcript).then(
          s => s.size,
          () => undefined,
        )
      : undefined
    state.context = offset === undefined ? undefined : { offset, length: block.length, hash: fingerprint(block) }
    notes.unshift(block)
  } else {
    if (kept ? !kept.current : state.doctrineHash !== undefined && state.doctrineHash !== doctrineHash) {
      const level = state.level ?? 3
      const rules =
        (kept ? kept.rulesLevel : state.rulesLevel) === level
          ? null
          : fileBlock(project.settings.files.owner, builtInRules.main[level], 'decisions')
      if (rules) notes.unshift(rules)
      notes.unshift(start.doctrine)
      await observeContext(project, 'codex', project.actor, resume ? 'session-start' : 'prompt', {
        role: 'main',
        doctrine: start.doctrine,
        files: rules,
      })
    }
    notes.push(changes.note)
  }
  state.rulesLevel = state.level ?? 3
  state.doctrineHash = doctrineHash
  notes.push(...recordNotes)
  return { notes, waiting: records.waiting, letter: records.recovery, initial: records.initial, prepared }
}

// MCP runs in another process. Merge its write into the same per-thread
// checkpoint that the next hook will read, never into another session.
export function hookWrite(
  file: string,
  project: Project,
  path: string,
  before: string | null,
  after: string | null,
  budget?: OwnerTotals,
  navigation?: NavigationReceipt,
) {
  updateCheckpoint(file, project, state => {
    if (checkpointRole(state) === 'worker') {
      state.watch = acknowledgeWorkerWrite(state.watch, project, path, before, after, budget, navigation)
    } else if (checkpointRole(state) === 'main') {
      const { map, ...looks } = acknowledgeWrite(
        { ...state.looks, map: state.map },
        project,
        path,
        before,
        after,
        mapHash,
        budget,
        navigation,
      )
      state.map = map
      state.looks = looks
    }
  })
}

// A mid-turn start supplies the map baseline for subsequent tools, not
// evidence of the first session block in the hook's own delivery channel.
export function hookStarted(file: string, project: Project, prints: MapPrints) {
  updateCheckpoint(file, project, state => {
    if (checkpointRole(state) !== 'main' || state.map) return
    state.map = prints
    state.mapOnly = true
  })
}

export function hookRead(file: string, project: Project, role: ShiftRole, change: Parameters<ReadUpdate>[0]) {
  updateCheckpoint(file, project, state => {
    if (checkpointRole(state) !== role) return
    if (role === 'main' && state.map) state.map = change(state.map)
    if (role === 'worker' && state.watch) state.watch = change(state.watch)
  })
}

function updateCheckpoint(file: string, project: Project, change: (state: HookState) => void) {
  const db = new Database(`${file}.sqlite`, { readwrite: true })
  try {
    db.exec('PRAGMA busy_timeout = 10000')
    db.exec('BEGIN IMMEDIATE')
    const state = checkpoint(db)
    if (state?.root === project.root) {
      change(state)
      saveCheckpoint(db, state)
    }
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}

const slot = { header: 1, map: 2, watch: 3, seen: 4, docs: 5, settings: 6 } as const

// Keep the fields that change during a tool call in a small row. Each writer already
// holds BEGIN IMMEDIATE, including when replacing a thread's root or recording an edit.
function saveCheckpoint(db: Database, state: HookState) {
  const { map, watch, looks, docsSettings, warnings, ...header } = state
  const { seen, docs, ...progress } = looks
  const put = db.query(`INSERT INTO checkpoint(id, state) VALUES (?, ?)
    ON CONFLICT(id) DO UPDATE SET state = excluded.state WHERE checkpoint.state <> excluded.state`)
  function part(id: number, value: unknown) {
    if (value === undefined) db.query('DELETE FROM checkpoint WHERE id = ?').run(id)
    else put.run(id, JSON.stringify(value))
  }
  part(slot.header, { ...header, split: true, looks: { ...progress, seen: null } })
  part(slot.map, map)
  part(slot.watch, watch)
  part(slot.seen, seen ?? undefined)
  part(slot.docs, docs)
  part(slot.settings, docsSettings === undefined && warnings === undefined ? undefined : { docsSettings, warnings })
}

function checkpoint(db: Database): HookState | undefined {
  // One statement gives readers a consistent snapshot without taking a writer lock.
  const rows = db.query<{ id: number; state: string }, []>('SELECT id, state FROM checkpoint ORDER BY id').all()
  if (rows[0]?.id !== slot.header) return
  const { split, ...state } = JSON.parse(rows[0].state) as HookState & { split?: boolean }
  if (!split) return state
  for (const row of rows) {
    if (row.id === slot.map) state.map = JSON.parse(row.state)
    if (row.id === slot.watch) state.watch = JSON.parse(row.state)
    if (row.id === slot.seen) state.looks.seen = JSON.parse(row.state)
    if (row.id === slot.docs) state.looks.docs = JSON.parse(row.state)
    if (row.id === slot.settings) {
      const { docsSettings, warnings } = JSON.parse(row.state)
      state.docsSettings = docsSettings
      state.warnings = warnings
    }
  }
  return state
}

// Read the former profile layout until this thread's first hook migrates its gauge.
async function legacyState(file: string): Promise<HookState | undefined> {
  const binding = await readFile(file, 'utf8').catch(() => '')
  if (!binding) return undefined
  const usage = await readFile(`${file}.usage`, 'utf8').catch(() => '')
  return { root: JSON.parse(binding).root, usage: usage ? JSON.parse(usage) : freshSample(), looks: { ...FRESH_LOOKS } }
}

export async function sessionState(file: string) {
  if (!(await Bun.file(`${file}.sqlite`).exists())) return legacyState(file)
  return currentCheckpoint(file) ?? legacyState(file)
}

// Bound launcher threads already have a checkpoint. Read synchronously to preserve event order.
export function currentCheckpoint(file: string) {
  const db = new Database(`${file}.sqlite`, { readonly: true })
  try {
    db.exec('PRAGMA busy_timeout = 10000')
    const ready = db.query("SELECT 1 FROM sqlite_master WHERE name = 'checkpoint'").get()
    return ready ? checkpoint(db) : undefined
  } finally {
    db.close()
  }
}

const pickerCommands = new Map([
  ['$shift:shift', SHIFT_COMMAND],
  ['$shift:unshift', RESUME_COMMAND],
  ['$shift:tasks', TASKS_COMMAND],
])

export function checkpointRole(state: HookState | undefined): ShiftRole {
  return savedShiftRole(state?.role) ?? (state?.mainThread || state?.turn ? 'main' : 'unverified')
}

export function requireMainBinding(file: string, root: string) {
  const state = currentCheckpoint(file)
  if (state?.root !== root || checkpointRole(state) !== 'main') throw Error(MAIN_SHIFT_TOOLS)
}

// The hook and stdio MCP share the thread's root and role. A worker receipt survives later launches.
export async function bindRole(dir: string, file: string, root: string, proposal: ShiftRole, parentSession?: string): Promise<ShiftRole> {
  const known = await sessionState(file)
  const previous = checkpointRole(known)
  if (
    known?.root === root &&
    (previous === 'worker' || known.role === proposal) &&
    (parentSession === undefined || known.parentSession === parentSession)
  )
    return previous

  await mkdir(dir, { recursive: true, mode: 0o700 })
  const db = new Database(`${file}.sqlite`)
  try {
    db.exec('PRAGMA busy_timeout = 10000')
    db.exec('BEGIN IMMEDIATE')
    db.exec('CREATE TABLE IF NOT EXISTS checkpoint (id INTEGER PRIMARY KEY, state TEXT NOT NULL)')
    const state = checkpoint(db) ?? known
    const saved = checkpointRole(state)
    const role = saved === 'worker' ? saved : proposal
    const binding =
      state?.root === root && (role !== 'worker' || saved === 'worker') ? state : { root, looks: { ...FRESH_LOOKS }, usage: freshSample() }
    binding.role = role
    if (parentSession !== undefined) binding.parentSession = parentSession
    saveCheckpoint(db, binding)
    db.exec('COMMIT')
    return role
  } finally {
    db.close()
  }
}

// The host writes the source thread into the first rollout record on a fork.
export async function forkRole(transcript: string, dir: string) {
  const stream = createReadStream(transcript, { encoding: 'utf8' })
  try {
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
      if (!line) continue
      const record = JSON.parse(line)
      if (record.type !== 'session_meta') break
      const parent = record.payload?.forked_from_id
      if (typeof parent !== 'string' || !parent) return 'original' as const
      return checkpointRole(await sessionState(stateFile(parent, dir).file).catch(() => undefined))
    }
  } catch {
    // A new thread may not have written its rollout yet.
  } finally {
    stream.destroy()
  }
}

// Native children can replace their history without a second startup hook.
// Advance only over complete rollout rows, including when an append spans two hooks.
async function childHistory(path: string, offset: number) {
  const size = (await stat(path).catch(() => undefined))?.size
  if (size === undefined || size === offset) return { offset, replaced: false }
  const start = size < offset ? 0 : offset
  if (!size) return { offset: 0, replaced: false }
  const stream = createReadStream(path, { start, end: size - 1, encoding: 'utf8' })
  let cursor = start
  let replaced = false
  try {
    let tail = ''
    for await (const chunk of stream) {
      const lines = (tail + chunk).split('\n')
      tail = lines.pop()!
      for (const line of lines) {
        cursor += Buffer.byteLength(line) + 1
        if (!line.includes('"compacted"')) continue
        try {
          if (JSON.parse(line).type === 'compacted') replaced = true
        } catch {
          // A malformed row is not evidence of a history change.
        }
      }
    }
    return { offset: cursor, replaced }
  } catch {
    return { offset, replaced: false }
  } finally {
    stream.destroy()
  }
}

// A startup hook binds the role before opening the project's main lifecycle. Other hooks use that receipt.
export async function runHook(
  input: Fields,
  dir: string,
  file: string,
  port?: StartupRolePort,
  support?: (explicit: boolean) => Promise<1 | 3 | undefined>,
) {
  const event = input.hook_event_name
  const child = event === 'SubagentStart' || (typeof input.agent_id === 'string' && input.agent_id !== '')
  const root = String(input.cwd)
  const known = child ? undefined : await sessionState(file)
  const opening = event === 'SessionStart' || (event === 'UserPromptSubmit' && !known)
  const profile = await launchProfile('codex', port)
  if (profile === 'off') return {}
  let role: ShiftRole = child ? 'worker' : checkpointRole(known)
  const inherited =
    !child && !known?.originChecked && role !== 'worker' && typeof input.transcript_path === 'string'
      ? await forkRole(input.transcript_path, dir)
      : undefined
  // A fork can start before its rollout is flushed. Only a confirmed main source can grant main access.
  const restricted = inherited === 'worker' || inherited === 'unverified' || (input.source === 'fork' && inherited !== 'main')
  if (!child && (opening || (profile === 'sub' && role === 'main') || restricted)) {
    const proposal = await startupRole(false, restricted ? 'worker' : known?.role, port, { profile })
    role = await bindRole(dir, file, root, proposal)
  }
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  const token = prompt.split(/\s/, 1)[0] ?? ''
  const command = pickerCommands.get(token) ?? /^\/\/?([^/\s]+)$/.exec(token)?.[1]
  if (role !== 'main') {
    const prefix = 'mcp__shift__'
    const tool = typeof input.tool_name === 'string' ? input.tool_name : ''
    const editor =
      role === 'worker' &&
      !child &&
      !known?.parentSession &&
      (opening || event === 'UserPromptSubmit' || event === 'PreToolUse') &&
      (await workerEditing(port, profile))
    if (input.hook_event_name === 'PreToolUse' && tool.startsWith(prefix) && !mayUseShiftTool(tool.slice(prefix.length), role, editor))
      return {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason:
            tool === `${prefix}shift`
              ? 'Only the main session can make a shift.'
              : tool === `${prefix}${START_TOOL}`
                ? 'Only the main session can start Shift.'
                : MAIN_SHIFT_TOOLS,
        },
      }
    if (!child && ([SHIFT_COMMAND, RESUME_COMMAND, TASKS_COMMAND].some(name => name === command) || queuedShift(prompt)))
      return { continue: false, stopReason: MAIN_SHIFT_TOOLS }
    const start = event === 'SessionStart' || event === 'SubagentStart' || (!child && role === 'worker' && known?.role !== 'worker')
    if (role === 'worker' && (start || event === 'UserPromptSubmit' || event === 'PreToolUse')) {
      const identifier = child ? input.agent_id : input.session_id
      if (typeof identifier !== 'string' || !identifier || (child && identifier === input.session_id)) return {}
      const target = child ? stateFile(identifier, dir).file : file
      const project = await projectAt(root)
      if (!project.started || !project.settings.enabled) return {}
      if (event === 'SubagentStart' && typeof input.session_id === 'string') await bindRole(dir, target, root, 'worker', input.session_id)
      const prior = await sessionState(target)
      if (prior?.root !== root || prior.role !== 'worker' || (child && prior.parentSession !== input.session_id)) return {}
      const childPath = child && typeof input.transcript_path === 'string' ? input.transcript_path : undefined
      const history = childPath ? await childHistory(childPath, prior.childPath === childPath ? (prior.childOffset ?? 0) : 0) : undefined
      const block = await registerSub(project, editor).context(history?.replaced ? undefined : prior.watch)
      if (block === null) return {}
      const transcript = !child && typeof input.transcript_path === 'string' ? input.transcript_path : undefined
      const kept =
        start &&
        input.source === 'resume' &&
        transcript &&
        prior.context &&
        (await retainedContext(
          transcript,
          prior.context,
          block.memory.observation.doctrine.split('\n')[0]!,
          block.memory.observation.doctrine,
        ))
      const fresh = child ? !(prior.childDelivered || prior.watch) || !!history?.replaced : start && !kept
      const permissions = kept && !kept.current
      const offset =
        fresh && transcript
          ? await stat(transcript).then(
              s => s.size,
              () => undefined,
            )
          : undefined
      if (block.persistWatch || fresh || (history && (history.offset !== prior.childOffset || childPath !== prior.childPath))) {
        const db = new Database(`${target}.sqlite`)
        try {
          db.exec('PRAGMA busy_timeout = 10000')
          db.exec('BEGIN IMMEDIATE')
          const live = checkpoint(db)
          if (live?.root !== root || live.role !== 'worker' || live.parentSession !== prior.parentSession) return {}
          if (
            live.childDelivered !== prior.childDelivered ||
            live.childPath !== prior.childPath ||
            live.childOffset !== prior.childOffset ||
            JSON.stringify(live.watch) !== JSON.stringify(prior.watch)
          ) {
            if (child || !start) return {}
          } else {
            if (child && fresh) live.childDelivered = true
            if (history) {
              live.childPath = childPath
              live.childOffset = history.offset
            }
            live.watch = block.memory.watch
            if (fresh)
              live.context = offset === undefined ? undefined : { offset, length: block.text.length, hash: fingerprint(block.text) }
            saveCheckpoint(db, live)
          }
          db.exec('COMMIT')
        } finally {
          db.close()
        }
      }
      if (fresh)
        await observeContext(
          project,
          'codex',
          identifier,
          event === 'SubagentStart' ? 'subagent-start' : child ? 'compaction' : 'session-start',
          block.memory.observation,
        )
      const rules = permissions && fileBlock(project.settings.files.owner, block.rules, 'decisions')
      if (rules) await observeContext(project, 'codex', identifier, 'session-start', { ...block.memory.observation, files: rules })
      const additionalContext = [fresh && block.text, permissions && block.memory.observation.doctrine, rules, block.notice]
        .filter(Boolean)
        .join('\n\n')
      if (additionalContext) return { hookSpecificOutput: { hookEventName: event, additionalContext } }
    }
    return {}
  }
  const project = await projectAt(
    String(input.cwd),
    typeof input.session_id === 'string' ? input.session_id : undefined,
    undefined,
    opening ? 'start' : undefined,
  )
  // A project that has not started Shift: no context, no observation, no write in it — only the root kept outside.
  if (!project.started) {
    if ([SHIFT_COMMAND, RESUME_COMMAND, TASKS_COMMAND].some(name => name === command))
      return { continue: false, stopReason: OWNER_NOT_STARTED }
    // A continuation queued by a shift in another project is not the owner's word here: it never reaches the model.
    if (queuedShift(prompt)) return { continue: false, stopReason: 'The queued shift belongs to a different project or an earlier shift.' }

    return {}
  }
  if (!project.settings.enabled && [SHIFT_COMMAND, RESUME_COMMAND, TASKS_COMMAND].some(name => name === command))
    return { continue: false, stopReason: 'Shift is disabled in this project.' }
  const shifting = event === 'PreToolUse' && input.tool_name === `mcp__shift__${TOOL}`
  const probe = opening || event === 'UserPromptSubmit' || shifting || !known?.level || known.root !== root
  const detected =
    support && probe && project.settings.enabled
      ? await support(command === SHIFT_COMMAND || !known?.level || known.root !== root)
      : undefined
  const level = detected ?? (known?.root === root ? known.level : undefined) ?? (support ? 1 : 3)
  const preparing = shifting && fields(input.tool_input).action === 'prepare'
  if (shifting && (detected === 1 || (!preparing && !isShiftReview(fields(input.tool_input).review)))) {
    return {
      hookSpecificOutput: {
        hookEventName: event,
        permissionDecision: 'deny',
        permissionDecisionReason:
          preparing || isShiftReview(fields(input.tool_input).review) ? MEMORY_ONLY + ' ' + SERVER_HINT : SHIFT_REVIEW_REQUIRED,
      },
    }
  }
  if (command === SHIFT_COMMAND && level === 1) return { continue: false, stopReason: MEMORY_ONLY + ' ' + SERVER_HINT }
  if (command === TASKS_COMMAND) {
    // Stop before observing a turn, so a display-only command cannot consume a pending note or hint.
    let report: string
    try {
      if (token !== prompt) report = `Usage: ${token}`
      else report = await tasksView(project)
    } catch (error) {
      report = `Could not display ${token}: ${String(error)}`
    }
    return { continue: false, stopReason: report }
  }
  const tool = input.hook_event_name === 'PreToolUse' || input.hook_event_name === 'PostToolUse'
  if (tool && !project.settings.enabled) return {}
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const db = new Database(`${file}.sqlite`)
  try {
    db.exec('PRAGMA busy_timeout = 10000')
    db.exec('BEGIN IMMEDIATE')
    db.exec('CREATE TABLE IF NOT EXISTS checkpoint (id INTEGER PRIMARY KEY, state TEXT NOT NULL)')
    let state = checkpoint(db) ?? (await legacyState(file))
    if (state && checkpointRole(state) !== 'main') return {}
    if (!state || state.root !== project.root || !project.settings.enabled)
      state = { root: project.root, looks: { ...FRESH_LOOKS }, usage: freshSample() }
    state.role = 'main'
    if (inherited === 'main' || inherited === 'original') state.originChecked = true
    const notify = project.settings.enabled && level === 1 && state.level !== 1
    if (probe || !state.level) state.level = level
    const row = project.settings.enabled ? readHandover(db, project.root) : null
    if (
      row?.phase === 'prepared' &&
      input.hook_event_name === 'SessionStart' &&
      (input.source === 'compact' ||
        (input.source === 'resume' &&
          typeof input.transcript_path === 'string' &&
          row.offset !== null &&
          (await replacedSince(input.transcript_path, row.offset))))
    ) {
      readyHandover(db, row)
      row.phase = 'ready'
    }
    const submit = input.hook_event_name === 'UserPromptSubmit'
    const transcript = typeof input.transcript_path === 'string' ? input.transcript_path : undefined
    const queued = queuedShift(prompt)
    const wake = queued && row && queued.dir === row.dir && queued.matches(project.root)
    if (queued && !wake) {
      saveCheckpoint(db, state)
      db.exec('COMMIT')
      return { continue: false, stopReason: 'The queued shift belongs to a different project or an earlier shift.' }
    }
    const offer = state.offered
    const retry =
      (input.hook_event_name === 'SessionStart' && input.source === 'resume') ||
      (submit && (!input.turn_id || input.turn_id !== offer?.turn))
    if (offer && (isSaved(offer.dir) || isNotice(offer.dir)) && transcript && (await retainedContext(transcript, offer, offer.marker))) {
      await acknowledgeWait(project, offer.dir)
      if (isNotice(offer.dir) && state.discardedId === offer.dir.slice(7)) delete state.discardedId
      if (row?.dir === offer.dir && row.phase === 'offered') {
        row.phase = 'delivered'
        db.query("UPDATE handover SET phase = 'delivered' WHERE root = ? AND dir = ?").run(row.root, row.dir)
      }
      delete state.offered
    } else if (retry) {
      if (row?.phase === 'offered') {
        row.phase = 'ready'
        db.query("UPDATE handover SET phase = 'ready' WHERE root = ? AND dir = ?").run(row.root, row.dir)
      }
      delete state.offered
    }
    // The server queue admits a wake only to a new idle turn. The owner may
    // already have continued in a different turn while this wake was queued.
    if (wake && row.phase !== 'ready') {
      saveCheckpoint(db, state)
      db.exec('COMMIT')
      const stopReason = row.phase === 'delivered' ? 'The shift already continued with the user.' : 'The shift letter is not ready.'
      return { continue: false, stopReason }
    }
    let handover = submit && row?.phase === 'ready' ? row : null
    let ready: Awaited<ReturnType<typeof deliveryStatus>>['saved']
    if (handover && project.settings.enabled) {
      const status = await deliveryStatus(project, handover.dir, project.actor, 'cache')
      ready = status.saved
      if (status.removed || (status.id && status.id !== handover.dir)) {
        db.query('DELETE FROM handover WHERE root = ? AND dir = ?').run(project.root, handover.dir)
        if (status.notice) state.discardedId = status.notice.id
        handover = null
        if (wake) {
          saveCheckpoint(db, state)
          db.exec('COMMIT')
          return { continue: false, stopReason: 'This shift is no longer awaiting delivery.' }
        }
      }
    }
    const firstSubmit = submit && (!state.map || state.mapOnly)
    const delivery = project.settings.enabled
      ? await contextFor(
          input,
          project,
          state,
          !!handover || (!submit && row?.phase === 'ready') || command === RESUME_COMMAND,
          state.offered?.dir ?? (row?.phase === 'delivered' ? row.dir : undefined),
        )
      : { notes: [], waiting: '' }
    const { notes } = delivery
    let initial = delivery.initial
    let waiting = delivery.waiting
    let letter = delivery.letter
    let restored = false
    if (handover) {
      initial = ready?.initial
      waiting = handover.dir
      letter = await archivedWait(project, waiting, ready)
      db.query("UPDATE handover SET phase = 'offered' WHERE root = ? AND dir = ?").run(project.root, waiting)
    } else if (command === RESUME_COMMAND) {
      const last = await resumeShift(project, project.actor, state.discardedId)
      restored = !!last.restored
      initial = last.initial
      waiting = last.waiting ?? ''
      letter = last.prompt ?? `<shift note="from the user's /unshift">${last.text}</shift>`
    }
    if (submit && !state.looks.ownerStarted && project.settings.enabled) {
      state.looks.ownerStarted = true
      if (!letter && !command && !row && !state.offered && !state.lastRecovery) {
        const missed = await missedShift(project).catch(() => '')
        if (missed) notes.push(wrap({ kind: 'recovery', body: missed }))
      }
    }
    let counts = ''
    if (letter && (isSaved(waiting) || restored || (firstSubmit && command === RESUME_COMMAND))) {
      counts = await taskCounts(project)
      if (counts) notes.push(counts)
    }
    if (letter) notes.push(letter)
    else if (
      input.hook_event_name === 'SessionStart' &&
      input.source === 'compact' &&
      (!row || row.phase === 'delivered') &&
      project.settings.enabled
    ) {
      const size = transcript
        ? await stat(transcript).then(
            info => info.size,
            () => 0,
          )
        : 0
      const boundary = JSON.stringify([transcript, size, input.turn_id])
      if (state.lastRecovery !== boundary) {
        const recovery = await workingLetterHint(project)
        if (recovery) {
          notes.push(wrap({ kind: 'hint', body: recovery }))
          state.lastRecovery = boundary
        }
      }
    }
    if (submit || tool) delete state.lastRecovery
    if (waiting && letter) {
      state.offered = {
        dir: waiting,
        marker: letter.split('\n', 1)[0] ?? letter,
        offset: transcript
          ? await stat(transcript).then(
              info => info.size,
              () => 0,
            )
          : 0,
        length: letter.length,
        hash: fingerprint(letter),
        ...(typeof input.turn_id === 'string' ? { turn: input.turn_id } : {}),
      }
    }
    if (command === SHIFT_COMMAND) notes.push(SHIFT_NOW(''))
    if (project.settings.enabled && input.hook_event_name !== 'PreToolUse' && typeof input.transcript_path === 'string') {
      const hint = await sample(
        state.usage,
        input.transcript_path,
        input.source === 'compact',
        project.settings.hints,
        typeof input.turn_id === 'string' ? input.turn_id : undefined,
        state.level,
      )
      if (hint && !(command === SHIFT_COMMAND && hint.startsWith(PROGRESS_PREFIX))) notes.push(wrap({ kind: 'hint', body: hint }))
    }
    saveCheckpoint(db, state)
    db.exec('COMMIT')
    if (!project.settings.enabled && project.problem && input.hook_event_name === 'SessionStart') return { systemMessage: project.problem }
    if (letter && isSaved(waiting)) {
      await observeStart(
        project,
        'codex',
        project.actor,
        startWithCounts({ id: waiting, initial, continuation: letter }, counts),
        delivery.prepared,
      )
    } else if (delivery.prepared && input.hook_event_name === 'SessionStart') {
      // A waiting letter can survive the local handover checkpoint.
      const readyId = row?.phase === 'ready' ? row.dir : undefined
      const pending = await deliveryStatus(project, readyId, project.actor, 'cache').catch(() => undefined)
      const id = pending?.id || readyId
      if (id && id === pending?.saved?.id)
        await observeStart(project, 'codex', project.actor, { id, initial: pending.saved.initial }, delivery.prepared)
    }
    const context = notes.filter(Boolean).join('\n\n')
    return {
      ...(notify ? { systemMessage: 'Shift level 1 (project knowledge and working records). ' + SERVER_HINT } : {}),
      ...(context ? { hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext: context } } : {}),
    }
  } finally {
    db.close()
  }
}
