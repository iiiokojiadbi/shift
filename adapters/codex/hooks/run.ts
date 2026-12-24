import { Database } from 'bun:sqlite'
import { createReadStream } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import {
  acknowledgeWait,
  archivedWait,
  deliveryStatus,
  FRESH_LOOKS,
  isNotice,
  isSaved,
  isShiftReview,
  launchProfile,
  MAIN_SHIFT_TOOLS,
  mayUseShiftTool,
  MEMORY_ONLY,
  missedShift,
  observeContext,
  observeStart,
  OWNER_NOT_STARTED,
  PROGRESS_PREFIX,
  registerSub,
  RESUME_COMMAND,
  resumeShift,
  SERVER_HINT,
  SHIFT_COMMAND,
  SHIFT_NOW,
  SHIFT_REVIEW_REQUIRED,
  type ShiftRole,
  START_TOOL,
  startupRole,
  type StartupRolePort,
  startWithCounts,
  taskCounts,
  TASKS_COMMAND,
  tasksView,
  TOOL,
  workerEditing,
  workingLetterHint,
  wrap,
} from '../../../core/src'
import { projectAt } from '../../npm/store'
import { bindRole, checkpoint, checkpointRole, forkRole, legacyState, saveCheckpoint, sessionState } from '../checkpoint'
import { freshSample, sample } from '../gauge'
import { queuedShift, readHandover, readyHandover, replacedSince } from '../handover'
import { checkpointHash } from '../map'
import { stateFile } from '../profile'
import { type Fields, fields } from '../protocol'
import { contextFor, retainedContext } from './context'

const pickerCommands = new Map([
  ['$shift:shift', SHIFT_COMMAND],
  ['$shift:unshift', RESUME_COMMAND],
  ['$shift:tasks', TASKS_COMMAND],
])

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
            const watch = block.memory.watch
            live.watch = fresh && watch ? { ...watch, cursor: block.freshCursor() } : watch
            if (fresh)
              live.context = offset === undefined ? undefined : { offset, length: block.text.length, hash: checkpointHash(block.text) }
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
      if (permissions) await observeContext(project, 'codex', identifier, 'session-start', { ...block.memory.observation, files: null })
      const additionalContext = [fresh && block.text, permissions && block.memory.observation.doctrine, block.notice]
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
        hash: checkpointHash(letter),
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
