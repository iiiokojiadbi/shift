import { type GaugeKeeper, offerHint, takeHint } from '../context/hint'
import type { ShiftStart } from '../context/observations'
import { NAMES } from '../layout'
import { basename } from '../paths'
import { archiveCall, deliveryStatus, isNotice, isSaved, noticeId, readSaved, retention, type SavedEntry } from '../project/archive'
import type { Project } from '../project/load'
import {
  compactInstructions,
  continuePrompt,
  FAILURE_NOTE,
  HELD_NOTE,
  NOT_MADE_NOTE,
  ourWords,
  retiredLetter,
  SHIFT_NOW,
  sinceLetter,
  UNCONFIRMED_NOTE,
  UNSETTLED_NOTE,
  waitContext,
  wakeFor,
} from '../texts/prompts'
import { DELIVERED, NOT_CONTINUED } from '../texts/rows'
import type { PendingShift, Settled, WaitNote } from '../types'
import { readAbout } from './about'
import { handBack, resumeShift, settleShift, shiftNotMade, shiftUnconfirmed, shiftUnsettled } from './flows'
import { type PromptDelivery, type Replacement, wakeIfNeeded } from './lifecycle'

// The shift loop: from an accepted shift through the let-go to continuing or waiting for the owner, and the owner's
// next message. The state and its transitions are the core's; an adapter keeps the state where its harness keeps
// state and does only what its harness alone can: let the history go, start a turn, show a row.

export type LoopState = {
  // The shift accepted in this turn, let go once the turn ends.
  pending: (PendingShift & { aborted?: boolean }) | null
  // The letter and the records waiting for the owner's next message.
  note: WaitNote | null
  // A let-go in flight, and whether the owner spoke during it: their message found no letter yet, so the one the
  // shift then leaves for them is sent after it rather than kept for a message they already sent. A harness that can
  // take the owner's message back holds it here instead, and one that can keep it in its hook waits for the shift's
  // message as a note: either way it reaches the agent after the letter, never before it.
  letting?: Letting | null
  // A prompt already being admitted must not be copied to a competing owner turn.
  sending?: string
  // A host admission succeeded but the archive acknowledgement needs another attempt.
  received?: string
}

// The let-go's own state: whether the owner spoke, their messages held, and how many wait in a harness's hook.
export type Letting = { dir?: string; heard: boolean; held?: HeldMessage[]; waiting?: number }

// An owner's message held back while a shift is under way; what it carried besides the text, as the harness gave it.
export type HeldMessage = { text: string; attachments?: readonly unknown[] }

export type Level = 'info' | 'warning' | 'error'

export type Loop = {
  read(): Promise<LoopState>
  // A change applied to the state as it is then.
  update(change: (current: LoopState) => LoopState): Promise<void>
  tell(row: string, level: Level): void
}

// What only the harness does at a let-go.
export type LetGoHarness = {
  // How full the history is now; undefined before the first reading.
  fill(): Promise<number | undefined>
  // Lets the history go with the instructions: reports the fills around it, or why it did not. `carry`
  // is the message a harness able to put it into the replacement history takes; `carried` says that it did, and then
  // the message is never told again as the turn's prompt.
  letGo(instructions: string, carry?: string): Promise<Replacement>
  // Starts the agent's next turn with the prompt, and what the owner's held messages carried besides their text.
  continueWith?(prompt: string, attachments?: readonly unknown[], receipt?: WaitNote & { localOnly?: boolean }): Promise<void>
  // Remember the clean message for the next prepared session block.
  starting?(start: ShiftStart): void | Promise<void>
  // Return from continueWith proves admission by default. A queue needs a later receipt.
  admission?: 'queued' | PromptDelivery
  // What the harness refreshes once the history is let go, before the message after it.
  afterLetGo?(): Promise<void>
  // Parks a wait letter in durable history before the waiting outcome is observable.
  parkWait?: (note: WaitNote) => Promise<void>
}

export const FRESH_LOOP: LoopState = { pending: null, note: null }

// A host may reopen with an unusable pending receipt. Release the owner's
// already held input to the next prompt without starting a let-go.
export function restoredLoop(state: LoopState): LoopState {
  // Sending belongs to a live call only. On reload its saved offer can be retried.
  return validLoop(state.sending ? { ...state, sending: undefined } : state)
}

function validLoop(state: LoopState): LoopState {
  if (!state.pending || isSaved(state.pending.dir)) return state
  const held = state.letting?.held ?? []
  const note = state.note
  return {
    pending: null,
    letting: null,
    note: held.length
      ? {
          dir: note?.dir ?? '',
          files: note?.files ?? [],
          context: withHeld(note?.context ?? '', held),
          held: [...(note?.held ?? []), ...held],
        }
      : note,
  }
}

// An accepted shift waits for its turn to end.
export async function holdShift(loop: Loop, shift: PendingShift): Promise<void> {
  await loop.update(state => ({ ...state, pending: shift }))
}

// A hint for the agent if the fill calls for one, given at once; none while a shift is pending.
export async function loopHint(loop: Loop, gauge: GaugeKeeper): Promise<string | null> {
  if ((await loop.read()).pending !== null) return null

  return takeHint(gauge)
}

// The same, offered with the next prompt and given once `take` says it went.
export async function loopOffer(loop: Loop, gauge: GaugeKeeper) {
  if ((await loop.read()).pending !== null) return null

  return offerHint(gauge)
}

export async function discarded(project: Project, pending: PendingShift) {
  return (
    !!project.store.archive &&
    isSaved(pending.dir) &&
    (await archiveCall(project, {
      action: 'waiting',
      key: 'discarded',
      session: project.deliveryKey ?? pending.sessionId,
      id: pending.dir,
    })) === true
  )
}

// Once the turn has ended: a pending shift lets the history go, unless the turn was aborted. Every outcome is written
// to the shift's about.md and told to the owner; nothing is lost silently.
export async function afterTurn(project: Project, loop: Loop, harness: LetGoHarness, aborted: boolean, expected?: string): Promise<void> {
  // Claim in the same update that takes responsibility for arriving owner input.
  const claim: { shift?: LoopState['pending'] } = {}
  await loop.update(state => {
    const current = validLoop(state)
    // A delayed end or recovery timer must not claim a later acceptance.
    if (expected !== undefined && current.pending?.dir !== expected) return current
    claim.shift = current.pending
    if (!current.pending) return current
    return { ...current, pending: null, letting: { ...lettingOf(current), dir: current.pending.dir } }
  })
  const { shift } = claim
  if (shift === undefined || shift === null) return
  // A fallback can beat the terminal callback to this claim, not undo a
  // cancellation already recorded for the same acceptance.
  const cancelled = aborted || shift.aborted === true
  try {
    let removed: boolean
    try {
      removed = !cancelled && (await discarded(project, shift))
    } catch {
      // Do not let go on a failed read. Leave the accepted snapshot available to recover.
      const message = 'Could not check the pending shift. History is intact. Check shift_history before retrying.'
      loop.tell(message, 'error')
      await finish(loop, harness, message, { context: message, dir: shift.dir, files: [FAILURE_NOTE] })
      return
    }
    if (removed) {
      const message = retiredLetter('discarded')
      const key = noticeId(shift.dir)
      const notice = { context: message, dir: key, files: [] }
      if ((await loop.read()).letting?.heard) await finish(loop, harness, message, notice, () => confirmDelivery(loop, project, key))
      else {
        await loop.update(state => ({ ...state, note: state.note ?? notice }))
        await finish(loop, harness, '', { context: '', dir: shift.dir, files: [] })
      }
      return
    }
    await letGoShift(project, loop, harness, shift, cancelled)
  } catch (error) {
    // In particular, a failed checkpoint must never trigger a new turn with
    // the held text alone. A retry only parks the input still owned here.
    await parkRecovery(loop, shift.dir)
    throw error
  }
  await finish(loop, harness, '', { context: '', dir: shift.dir, files: [] })
}

async function parkRecovery(loop: Loop, dir: string) {
  await loop.update(current => {
    if (current.letting?.dir !== dir) return current
    const held = current.letting.held ?? []
    const note = { dir, files: [FAILURE_NOTE], context: withHeld(UNCONFIRMED_NOTE(dir), held), held }
    return { ...current, letting: null, note }
  })
}

function lettingOf(current: LoopState): Letting {
  return { ...current.letting, heard: current.letting?.heard === true }
}

async function letGoShift(project: Project, loop: Loop, harness: LetGoHarness, shift: PendingShift, aborted: boolean): Promise<void> {
  const before = await harness.fill().catch(() => undefined)
  const name = basename(shift.dir)
  if (aborted) {
    const why = 'the turn was aborted'
    loop.tell(await shiftNotMade(project, shift, why, before), 'warning')
    await tellAgent(loop, harness, shift, NOT_MADE_NOTE(name, why), false)
    return
  }

  // A continue shift's message is built before the let-go: a harness able to put it into the replacement history takes
  // it there, so everything admitted after the compaction reads the letter first.
  const back = shift.after === 'continue' ? await handBack(project, shift.dir, shift.sessionId).catch(() => null) : null
  const carry = back === null ? undefined : continuePrompt(shift.letter, back)
  let done: Replacement
  try {
    done = await harness.letGo(compactInstructions(shift), carry)
  } catch (error) {
    done = { outcome: 'unknown', reason: String(error) }
  }
  if (done.outcome === 'unknown') {
    loop.tell(await shiftUnconfirmed(project, shift, ourWords(done.reason), before), 'error')
    // No second attempt or wake on ambiguous evidence. Keep the owner's input for recovery.
    await parkRecovery(loop, shift.dir)
    return
  }
  if (done.outcome === 'refused') {
    const why = ourWords(done.reason)
    loop.tell(await shiftNotMade(project, shift, why, before), 'error')
    await tellAgent(loop, harness, shift, NOT_MADE_NOTE(name, why), true)
    return
  }
  const carried = carry !== undefined && done.carried === true
  let settled: Settled
  try {
    await harness.afterLetGo?.()
    settled = await settleShift(
      project,
      {
        shift,
        parkWait: harness.parkWait,
        carried,
        before: done.before ?? before,
        after: done.after ?? (await harness.fill().catch(() => undefined)),
      },
      back ?? undefined,
    )
  } catch (error) {
    const why = ourWords(String(error))
    loop.tell(await shiftUnsettled(project, shift, why, done.before ?? before), 'error')
    await tellAgent(loop, harness, shift, UNSETTLED_NOTE(name, why, shift.dir), true)
    return
  }
  if (settled.after === 'wait') {
    loop.tell(settled.row, 'info')
    if (harness.parkWait) await dropWaiting(loop)
    else await leave(loop, harness, settled.note, project)
    return
  }
  loop.tell(settled.row, 'info')
  // The shift is settled and written; a turn that does not start is told, not recorded against it, and its letter
  // waits for the owner's next message as after a wait. A letter an earlier shift left waiting is older than this one.
  await dropWaiting(loop).catch(() => undefined)
  // A message the harness carried is in the history already: the turn starts from one line, never the whole message
  // told twice. A note kept for a turn that did not start carries that line too.
  if (carried) await rememberStart(harness, shift.dir, settled.prompt, shift.initial)
  const text = carried ? wakeFor(shift.dir) : settled.prompt
  const confirm = !carried && isSaved(shift.dir) ? () => confirmDelivery(loop, project, shift.dir) : undefined
  await finish(loop, harness, text, carried ? { ...settled.note, context: text } : settled.note, confirm, shift.initial)
}

// A failed shift is told to the agent, who was told it was accepted: at once when it was to continue and may go on,
// otherwise with the owner's next message.
async function tellAgent(loop: Loop, harness: LetGoHarness, shift: PendingShift, context: string, goOn: boolean): Promise<void> {
  const note = { context, dir: shift.dir, files: [FAILURE_NOTE] }
  if (goOn && shift.after === 'continue') await finish(loop, harness, context, note)
  else await leave(loop, harness, note)
}

// A note for the owner's next message — or, when the owner already spoke while the history was let go, sent after
// that message at once; kept for the next one if it does not go.
async function leave(loop: Loop, harness: LetGoHarness, note: WaitNote, project?: Project): Promise<void> {
  const heard = { now: false }
  await loop.update(current => {
    heard.now = current.letting?.heard === true
    return heard.now ? current : { ...current, note, letting: null }
  })
  if (heard.now) {
    const id = project && isSaved(note.dir) ? note.dir : undefined
    if (!project || !id) return finish(loop, harness, note.context, note)
    // Recheck the exact wait in one snapshot. A second completion may have
    // retired it between settlement and admission of the held owner message.
    let fresh: WaitNote
    let confirm: (() => Promise<void>) | undefined
    let initial: string | undefined
    try {
      const status = await deliveryStatus(project, id)
      if (status.notice) {
        const key = noticeId(status.notice.id)
        fresh = { dir: key, files: [], context: retiredLetter(status.notice.reason) }
        confirm = () => confirmDelivery(loop, project, key)
      } else if (status.removed || (status.id && status.id !== id))
        fresh = { dir: id, files: [], context: 'This letter is no longer waiting. Check the current board.' }
      else {
        initial = status.saved?.initial
        fresh = { ...note, context: await archivedWait(project, id, status.saved) }
        confirm = () => confirmDelivery(loop, project, id)
      }
    } catch {
      fresh = { dir: id, files: [FAILURE_NOTE], context: 'Could not verify the waiting letter. Check shift_history and the current board.' }
    }
    await finish(loop, harness, fresh.context, fresh, confirm, initial)
  }
}

async function rememberStart(harness: LetGoHarness, id: string, continuation: string, initial: string | undefined) {
  try {
    await harness.starting?.({ id, initial, continuation })
  } catch {
    // Optional observations must never interrupt delivery.
  }
}

// The shift's last message, and the end of its let-go in the same change, so a message of the owner's after it is not
// held at all. The owner's held messages go after the prompt that starts the next turn; a turn that does not start
// keeps them with the note for the owner's next message. An owner's message waiting in the harness's hook takes the
// prompt itself, as a note, and goes after the let-go: started apart, the prompt would follow the owner's message.
async function finish(
  loop: Loop,
  harness: LetGoHarness,
  prompt: string,
  keep: WaitNote,
  delivered?: () => Promise<void>,
  initial?: string,
): Promise<void> {
  const taken: { held: HeldMessage[]; waits: boolean } = { held: [], waits: true }
  await loop.update(current => {
    const attempt = isNotice(keep.dir) ? keep.dir.slice(7) : keep.dir
    if (current.letting?.dir !== attempt) return current
    taken.held = current.letting.held ?? []
    taken.waits = !harness.continueWith || (current.letting.waiting ?? 0) > 0
    const text = withHeld(prompt, taken.held)
    // Release the held input and park it for a queue in one state transition.
    const park = taken.waits || (harness.admission === 'queued' && (delivered || taken.held.length))
    return {
      ...current,
      note: text && park ? { ...keep, context: text, held: taken.held } : current.note,
      letting: null,
      sending: !taken.waits && text ? keep.dir : undefined,
    }
  })
  const text = withHeld(prompt, taken.held)
  if (taken.waits || text === '' || !harness.continueWith) return
  try {
    const admission = harness.admission
    const note =
      delivered || (admission && taken.held.length) ? { ...keep, context: text, held: taken.held, localOnly: !delivered } : undefined
    if (typeof admission === 'object' && delivered && !taken.held.length && !isNotice(keep.dir)) {
      await wakeIfNeeded(admission)
    } else {
      if (delivered && isSaved(keep.dir)) await rememberStart(harness, keep.dir, prompt, initial)
      await harness.continueWith(text, attachmentsOf(taken.held), note)
    }
  } catch (error) {
    const kept = { ...keep, context: withHeld(keep.context, taken.held), held: taken.held }
    let failed = false
    await loop.update(current => {
      if (current.sending !== keep.dir) return current
      // The branch may have confirmed the queued offer before a late send error.
      if (harness.admission === 'queued' && (delivered || taken.held.length) && !sameNote(current.note, kept))
        return { ...current, sending: undefined }
      failed = true
      return { ...current, sending: undefined, note: kept }
    })
    if (failed) loop.tell(NOT_CONTINUED(String(error), keep.files.includes(FAILURE_NOTE) ? FAILURE_NOTE : undefined), 'error')
    return
  }
  try {
    if (!harness.admission) await delivered?.()
  } finally {
    await loop.update(current => (current.sending === keep.dir ? { ...current, sending: undefined } : current))
  }
}

function withHeld(context: string, held: readonly HeldMessage[]): string {
  if (held.length === 0) return context
  const words = HELD_NOTE(held.map(message => message.text))

  return context === '' ? words : `${context}\n\n${words}`
}

function attachmentsOf(held: readonly HeldMessage[]): readonly unknown[] | undefined {
  const all = held.flatMap(message => message.attachments ?? [])

  return all.length === 0 ? undefined : all
}

// The owner's message while a shift waits for its turn to end or lets the history go, from a harness that can take it
// back: held, to go after the letter, and true; false when no shift is under way and the message goes as it is.
export async function holdOwner(loop: Loop, message: HeldMessage): Promise<boolean> {
  const held = { now: false }
  await loop.update(state => {
    const current = validLoop(state)
    held.now = current.pending !== null || current.letting != null
    return held.now
      ? { ...current, letting: { ...lettingOf(current), heard: true, held: [...(current.letting?.held ?? []), message] } }
      : current
  })

  return held.now
}

// The owner's message while a shift is under way, from a harness that cannot take it back but can keep it in its hook
// until the shift is over: it then carries the shift's message, which waits for it as a note. The harness waits while
// `sleep` lets it, up to `limit` ms; true once the shift it waited for is over, false when none was under way or it
// gave up — the message then goes as it is, and the shift's message is sent on its own.
export async function awaitShift(
  loop: Loop,
  sleep: (ms: number) => Promise<void | false>,
  limit: number,
  recover?: (dir: string) => Promise<boolean>,
): Promise<boolean> {
  const under: { dir?: string; pending: boolean } = { pending: false }
  await loop.update(current => {
    const dir = current.pending?.dir ?? current.letting?.dir
    if (!dir) return current
    under.dir = dir
    under.pending = current.pending !== null
    return { ...current, letting: { ...lettingOf(current), waiting: (current.letting?.waiting ?? 0) + 1 } }
  })
  if (!under.dir) return false
  let finished = false
  try {
    // Register before doing I/O for a missing end event. The real callback
    // can finish in the meantime and must leave its letter for this prompt.
    if (under.pending && recover && !(await recover(under.dir))) return false
    for (let waited = 0; waited < limit; waited += WAIT_STEP) {
      const { pending, letting } = await loop.read()
      if ((pending?.dir ?? letting?.dir) !== under.dir) {
        finished = true
        return true
      }
      if ((await sleep(WAIT_STEP)) === false) return false
    }
    return false
  } finally {
    if (!finished)
      await loop.update(current => {
        const { pending, letting } = current
        if (!letting || (pending?.dir ?? letting.dir) !== under.dir) return current
        const waiting = (letting.waiting ?? 1) - 1
        return { ...current, letting: pending && !waiting && !letting.heard ? null : { ...letting, waiting } }
      })
  }
}

const WAIT_STEP = 250

// The note waiting for the owner's message, if any, and what clears it once it went with that message: a failed
// delivery keeps it for the next one.
export async function archivedWait(project: Project, id: string, saved?: SavedEntry) {
  const entry = saved ?? (await readSaved(project, id, NAMES.letter, 'delivery'))
  const letter = entry.files[NAMES.letter]
  if (!letter) throw new Error(`Missing letter in saved shift ${id}.`)
  const render = readAbout(entry.about).after === 'continue' ? continuePrompt : waitContext
  return sinceLetter(render(letter, await handBack(project, id, project.actor)), entry.newer)
}
export { deliveryStatus, isNotice, retiredLetter }
export async function acknowledgeWait(project: Project, id: string) {
  await archiveCall(project, {
    action: 'received',
    session: project.deliveryKey ?? project.actor,
    ...(isNotice(id) ? { key: 'notice', id: id.slice(7) } : { id }),
    ...retention(project),
  })
}
// One receipt path for synchronous admission and host evidence replayed after
// a restart. Only the cached note that accompanied this offer can be cleared.
export async function confirmDelivery(
  loop: Loop,
  project: Project | undefined,
  id: string,
  matches?: (note: WaitNote) => boolean,
): Promise<void> {
  let retry = false
  if (project && (isSaved(id) || isNotice(id))) {
    try {
      await acknowledgeWait(project, id)
    } catch {
      retry = true
      loop.tell('The host received the message. Shift will retry saving its receipt on the next prompt.', 'warning')
    }
  }
  await loop.update(current => {
    const clear = current.note && matches?.(current.note)
    const received = retry ? id : current.received === id ? undefined : current.received
    if (!clear && received === current.received) return current
    return { ...current, received, note: clear ? null : current.note }
  })
}

export async function waitingNote(
  loop: Loop,
  project?: Project,
): Promise<{
  dir: string
  start?: ShiftStart
  context: string
  attachments?: readonly unknown[] | undefined
  delivered: () => Promise<void>
} | null> {
  let state = await loop.read()
  if (state.received && project) {
    await confirmDelivery(loop, project, state.received)
    state = await loop.read()
  }
  if (state.pending && !isSaved(state.pending.dir)) {
    await loop.update(validLoop)
    state = await loop.read()
  }
  const { note: stored, pending, letting } = state
  // The owner spoke while a shift waits to let the history go or lets it go: what it leaves for them follows their
  // message, whether an older letter goes with this one or not.
  if (pending !== null || letting != null)
    await loop.update(current =>
      current.pending === null && current.letting == null ? current : { ...current, letting: { ...current.letting, heard: true } },
    )
  const status = await deliveryStatus(project, stored?.dir)
  const id = status.id
  // The archive wait becomes visible before the host can start a turn.
  // Its active attempt owns that letter, even if the owner submits in this gap.
  const latest = await loop.read()
  if (
    id &&
    (id === state.received ||
      id === latest.received ||
      id === pending?.dir ||
      id === letting?.dir ||
      id === state.sending ||
      id === latest.letting?.dir ||
      id === latest.sending)
  )
    return null
  if (stored && (stored.dir === state.sending || !sameNote(latest.note, stored))) return null
  const saved = status.saved ?? (project && id ? await readSaved(project, id, NAMES.letter, 'delivery') : undefined)
  if (status.removed || status.notice) {
    const held = stored?.held ?? []
    const notice = status.notice
    const dir = notice ? noticeId(notice.id) : id
    const text = notice ? retiredLetter(notice.reason) : id && project ? await archivedWait(project, id, saved) : ''
    if (dir && state.received === dir) return null
    const clear = async () => {
      await confirmDelivery(loop, project, dir, stored ? note => sameNote(note, stored) : undefined)
    }
    if (!text && !held.length) {
      await clear()
      return null
    }
    return {
      dir,
      ...(text && isSaved(dir) && { start: { id: dir, initial: saved?.initial, continuation: text } }),
      context: withHeld(text, held),
      attachments: attachmentsOf(held),
      delivered: clear,
    }
  }
  const archived =
    project && id && (!stored || stored.dir === id || !isSaved(stored.dir)) ? await archivedWait(project, id, saved) : undefined
  const note = stored && !isSaved(stored.dir) ? await recoverOwnerInput(loop, id, archived) : stored
  if (note === null && !id) return null
  const context = archived !== undefined && (!note || note.dir === id) ? withHeld(archived, note?.held ?? []) : (note?.context ?? '')
  return {
    dir: note?.dir ?? id,
    ...(archived && (!note || note.dir === id) && { start: { id, initial: saved?.initial, continuation: archived } }),
    context,
    attachments: attachmentsOf(note?.held ?? []),
    delivered: async () => {
      // Only this note: one parked since is newer, and waits for the next message.
      await confirmDelivery(loop, project, note?.dir ?? id, note ? current => sameNote(current, note) : undefined)
      if (note?.dir || id) loop.tell(DELIVERED(note?.files.length ? note.files : [NAMES.letter], note?.dir ?? id), 'info')
    },
  }
}

// Only held owner input can outlive an invalid host receipt. Bind it to the
// current archive wait so a host that confirms message admission clears both.
async function recoverOwnerInput(loop: Loop, id: string, archived = ''): Promise<WaitNote | null> {
  let recovered: WaitNote | null = null
  await loop.update(state => {
    const current = state.note
    if (!current || isSaved(current.dir)) {
      recovered = current
      return state
    }
    const held = current.held ?? []
    recovered = held.length ? { dir: id, context: withHeld(archived, held), held, files: [] } : null
    return { ...state, note: recovered }
  })
  return recovered
}

// Unlike ordinary owner input, a command can enqueue another turn or select
// an older letter. Reserve both actions for the end of the current handover.
export function shiftCommandProblem(state: LoopState) {
  return state.pending || state.letting || state.sending ? 'A shift is in progress. Retry the command after it finishes.' : undefined
}

// A manual restore may select a different snapshot. Never lose owner input
// that had been queued with an older copy of the letter.
export async function resumeWithInput(loop: Loop, project: Project) {
  const cached = (await loop.read()).note
  const resumed = await resumeShift(project, project.actor, cached?.dir)
  const held = cached?.held ?? []
  const prompt = withHeld(resumed.prompt ?? '', held)
  return {
    ...resumed,
    ...(resumed.waiting &&
      resumed.prompt &&
      isSaved(resumed.waiting) && { start: { id: resumed.waiting, initial: resumed.initial, continuation: resumed.prompt } }),
    prompt: prompt || undefined,
    attachments: attachmentsOf(held),
    cached: cached?.dir,
    delivered: async () => {
      await confirmDelivery(loop, project, resumed.waiting ?? '', cached ? note => sameNote(note, cached) : undefined)
    },
  }
}

// A waiting letter delivered another way — by /unshift, or by a newer shift's — is not delivered again.
export async function dropWaiting(loop: Loop, project?: Project, expected?: string, cached?: string): Promise<void> {
  await confirmDelivery(
    loop,
    project,
    expected ?? '',
    note => expected === undefined || note.dir === expected || note.dir === (cached ?? (isNotice(expected) ? expected.slice(7) : expected)),
  )
}

// Notes compared by value: a harness may keep them serialized.
function sameNote(a: WaitNote | null, b: WaitNote): boolean {
  return a !== null && a.dir === b.dir && a.context === b.context
}

// The owner's /shift: the ask to shift, after a letter still waiting for them, which goes with it — the agent shifts
// from its records, never past a letter it has not read.
export async function shiftNow(
  loop: Loop,
  words: string,
  project?: Project,
  level: 2 | 3 = 3,
): Promise<{
  dir?: string
  start?: ShiftStart | undefined
  text: string
  attachments?: readonly unknown[] | undefined
  delivered: () => Promise<void>
}> {
  const letter = await waitingNote(loop, project)
  const ask = SHIFT_NOW(words, level)

  return letter === null
    ? { text: ask, delivered: async () => {} }
    : {
        dir: letter.dir,
        start: letter.start,
        text: `${letter.context}\n\n${ask}`,
        attachments: letter.attachments,
        delivered: letter.delivered,
      }
}
