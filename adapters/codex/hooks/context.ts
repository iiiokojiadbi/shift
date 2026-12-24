import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import {
  afterToolRecords,
  beforeTool,
  containsOffer,
  docRoots,
  docStamps,
  FRESH_LOOKS,
  isSaved,
  observeContext,
  type Project,
  promptRecords,
  type RecordCourier,
  refreshDocs,
  renderSessionFiles,
  retainPending,
  sessionSnapshot,
  staleLayout,
  startSession,
  taskCounts,
  TOOLS,
  wrap,
} from '../../../core/src'
import type { ContextReceipt, HookState } from '../checkpoint'
import { recentEdits } from '../edits'
import { checkpointHash, mapAtTool, observeMap } from '../map'
import { contextBody, type Fields, fields } from '../protocol'

// Resume rebuilds model history from the rollout. A checkpoint alone cannot prove the hook output
// made it into that history: the process may have stopped, or the history may have been replaced.
export async function retainedContext(path: string, receipt: ContextReceipt, marker: string, doctrine?: string) {
  const stream = createReadStream(path, { start: receipt.offset, encoding: 'utf8' })
  const escapedMarker = JSON.stringify(marker).slice(1, -1)
  let retained = false
  let current = false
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
        if (!retained && containsOffer(text, marker, receipt.length, receipt.hash, checkpointHash)) retained = true
        // A later instruction-only update supersedes the original one, even when the setting changes back.
        if (retained && doctrine) current = text.startsWith(doctrine, start)
      }
    }
    return retained ? { current } : undefined
  } catch {
    return undefined
  } finally {
    stream.destroy()
  }
}

export async function contextFor(input: Fields, project: Project, state: HookState, restoring = false, alreadyDelivered?: string) {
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
  const doctrineHash = checkpointHash(start.doctrine)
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
  const session = await sessionSnapshot(project, { refresh: 'observe' })
  const { confirmed } = await mapEdits()
  state.mapOffset = nextMapOffset
  const reset = fresh && !state.mapOnly
  const changes = await observeMap(project, reset ? undefined : state.map, session, state.looks.docs ?? {}, confirmed, legacyStamps)
  await records.delivered()
  if (reset && state.map?.suggested) changes.prints.suggested = retainPending(state.map.suggested, changes.prints.documents)
  if (state.mapOnly && changes.note) notes.push(changes.note)
  delete state.mapOnly
  state.map = changes.prints
  let prepared: { doctrine: string; files: string | null } | undefined
  if (fresh) {
    // A parked letter may wait for days before the next model turn.
    const loaded = renderSessionFiles(session.files, restoring || isSaved(records.waiting) ? '' : await taskCounts(project))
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
    state.context = offset === undefined ? undefined : { offset, length: block.length, hash: checkpointHash(block) }
    notes.unshift(block)
  } else {
    if (kept ? !kept.current : state.doctrineHash !== undefined && state.doctrineHash !== doctrineHash) {
      notes.unshift(start.doctrine)
      await observeContext(project, 'codex', project.actor, resume ? 'session-start' : 'prompt', {
        role: 'main',
        doctrine: start.doctrine,
        files: null,
      })
    }
    notes.push(changes.note)
  }
  state.doctrineHash = doctrineHash
  notes.push(...recordNotes)
  return { notes, waiting: records.waiting, letter: records.recovery, initial: records.initial, prepared }
}
