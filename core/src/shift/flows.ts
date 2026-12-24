import { docsReport, refreshDocs } from '../documents/upkeep'
import { ABOUT_MAX, BOARD, HOLD, LETTER_SECTIONS, NAMES } from '../layout'
import { formatK, frontmatter, openingParagraph, sections } from '../markdown'
import { basename, resolvePath } from '../paths'
import {
  archiveCall,
  deliveryStatus,
  hasArchive,
  noticeId,
  readSaved,
  retention,
  savedEntries,
  type SavedEntry,
  savedFiles,
} from '../project/archive'
import { type Project } from '../project/load'
import { keepRecordsOut, staleLayout } from '../project/privacy'
import { readRecords, recentShifts } from '../project/store'
import { checkLetter, checkWork, ownerRevisionProblem } from '../records/validation'
import { ACCEPTED, continuePrompt, deliveredFiles, EXCLUDED, resumePrompt, retiredLetter, sinceLetter, waitContext } from '../texts/prompts'
import { CONTINUING, NOT_MADE, UNCONFIRMED, UNSETTLED, WAITING } from '../texts/rows'
import { BOARD_FORMAT } from '../texts/terms'
import { type HandedBack, type PendingShift, type Settled, type ShiftInput, type WaitNote, type Work } from '../types'
import { OUTCOME, readAbout, renderAbout, shiftFill } from './about'
import { renderHistory } from './history'

// An adapter supplies the loaded project and the current shift request.

export type ShiftCall = { input: ShiftInput; at: number; sessionId: string }

// Checks the letter and the records, saves them together as a pending entry in the archive.
export async function acceptShift(project: Project, call: ShiftCall): Promise<{ deny: string } | { shift: PendingShift; result: string }> {
  const { store, root, settings } = project
  const { input } = call
  const stale = await staleLayout(project)
  if (stale !== null) return { deny: stale }
  const letter = await store.read(resolvePath(root, input.letter))
  if (letter === null)
    return { deny: `No letter found. Save your working letter using the format from shift(action="prepare") and try again.` }
  const letterProblem = checkLetter(letter)
  if (letterProblem !== null) return { deny: letterProblem }

  const parts = sections(letter)
  const opening = parts.get(LETTER_SECTIONS[0]) ?? ''
  const description = input.about ?? openingParagraph(opening)
  if (!description) return { deny: 'Start "Where I am" with a paragraph describing the work and its outcome.' }
  if (description.length > ABOUT_MAX)
    return { deny: `Shorten the opening paragraph of "Where I am" to ${ABOUT_MAX} characters. Keep further details in the next paragraph.` }

  const kept = await keepRecordsOut(project)
  if ('deny' in kept) return kept
  if (settings.enabled) await refreshDocs(project)
  const work = await readRecords(project)
  if (work === null) return { deny: `No board. Create it before retrying. ${BOARD_FORMAT}` }
  const entries = await savedEntries(project)
  const workProblem = await currentWorkProblem(project, work, entries)
  if (workProblem !== null) return { deny: workProblem }

  const shift: PendingShift = {
    after: input.after,
    review: input.review,
    letter,
    hold: parts.get(HOLD) ?? '',
    dir: '',
    board: `${root}/${BOARD}`,
    owner: `${root}/${settings.files.owner}`,
    sessionId: call.sessionId,
    about: description,
    at: call.at,
  }
  const about = renderAbout({ ...shift, result: OUTCOME.pending })
  const files = savedFiles(work, letter, project.settingsText)
  const previous = entries.toReversed().find(e => e.state === 'complete' && readAbout(e.about).session === call.sessionId)
  const acceptedShift = await archiveCall<string | { id: string; initial: string }>(project, {
    action: 'begin',
    withIdentity: true,
    ...(project.working ? { expected: await project.working.revisions(), session: project.working.session } : {}),
    ...(project.working?.key(input.letter) === NAMES.letter ? { file: NAMES.letter } : {}),
    key: JSON.stringify([call.sessionId, call.at]),
    files,
    about,
    compare: previous?.id,
  })
  shift.dir = typeof acceptedShift === 'string' ? acceptedShift : acceptedShift.id
  if (typeof acceptedShift !== 'string') shift.initial = acceptedShift.initial
  if (!shift.dir) return { deny: 'Nothing changed in the records since the last shift. Record progress before shifting.' }
  const earlier = entries.find(e => e.id === shift.dir)
  if (earlier) shift.at = Date.parse(frontmatter(earlier.about).get('at') ?? '')
  const accepted = ACCEPTED(shift.dir, input.after)

  return { shift, result: kept.excluded === null ? accepted : `${EXCLUDED(kept.excluded)}\n\n${accepted}` }
}

export async function currentWorkProblem(project: Project, work: Work, entries?: SavedEntry[]) {
  return checkWork(work, project) ?? ownerRevisionProblem(project, work.owner, entries)
}

export async function shiftHistory(project: Project, count: number, before?: string): Promise<string> {
  const page = (await hasArchive(project))
    ? await archiveCall<{ entries: SavedEntry[]; total: number }>(project, { action: 'page', limit: count, before })
    : { entries: [], total: 0 }
  if (before && !page.entries.length) return 'No earlier saved shifts.'
  return renderHistory(
    page.entries.map(e => ({ name: e.id, about: e.about })),
    page.total,
  )
}

// Prefer the letter waiting for this chat. Otherwise restore the newest saved letter.
export async function resumeShift(
  project: Project,
  actor = project.actor,
  cached?: string,
): Promise<{ text: string; prompt?: string; waiting?: string; restored?: string; initial?: string | undefined }> {
  const status = await deliveryStatus(project, cached, actor, 'resume')
  const newest = status.resolved ? status.saved : (await savedEntries(project)).at(-1)
  const notice = status.notice
  const warning = notice ? retiredLetter(notice.reason) : ''
  const receipt = notice ? { waiting: noticeId(notice.id) } : {}
  if (newest || status.id) {
    const waiting = status.id
    const saved = status.saved ?? (await readSaved(project, waiting || newest?.id || '', NAMES.letter, 'delivery'))
    const letter = saved.files[NAMES.letter]
    if (letter === undefined) throw new Error(`Missing letter in saved shift ${saved.id}.`)
    const about = readAbout(saved.about)
    return {
      restored: saved.id,
      initial: saved.initial,
      text: `Picking up shift ${saved.id}.`,
      ...(waiting ? { waiting } : receipt),
      prompt:
        (warning ? `${warning}\n\n` : '') +
        sinceLetter(
          resumePrompt(letter, await handBack(project, saved.id, actor, !!waiting), about.shifted ? null : about.result),
          saved.newer,
        ),
    }
  }
  if (notice) return { text: warning, prompt: warning, ...receipt }
  return { text: 'No shifts in this project yet.' }
}

// The records, the last shifts and the documents' remarks as they are now, for the message after a shift. A harness
// that carries the message into the replacement history reads them before the let-go, not after it.
export async function handBack(project: Project, dir: string, actor?: string, preview = true): Promise<HandedBack> {
  return {
    work: await readRecords(project),
    knowledge: project.settings.knowledge,
    owner: project.settings.files.owner,
    recent: await recentShifts(project, dir, project.deliveryKey ?? actor, preview),
    dir,
    remarks: await docsReport(project),
  }
}

// The harness did not let the history go: about.md says why, the row tells the owner — even when about.md fails.
export async function shiftNotMade(project: Project, shift: PendingShift, why: string, tokensBefore: number | undefined): Promise<string> {
  const row = NOT_MADE(basename(shift.dir), why)

  return recordFailure(project, shift, renderAbout({ ...shift, tokensBefore, result: OUTCOME.notShifted(why) }), row, 'failed')
}

// Until the host supplies evidence, protect the snapshot without advancing the delivery baseline.
export async function shiftUnconfirmed(project: Project, shift: PendingShift, why: string, tokensBefore: number | undefined) {
  const about = renderAbout({ ...shift, tokensBefore, result: OUTCOME.unknown(why) })
  return recordFailure(project, shift, about, UNCONFIRMED(basename(shift.dir), why), 'unsettled')
}

// The harness let the history go, but what follows failed: about.md and the row say so, the letter stays on disk.
export async function shiftUnsettled(
  project: Project,
  shift: PendingShift,
  why: string,
  tokensBefore: number | undefined,
): Promise<string> {
  const row = UNSETTLED(basename(shift.dir), why)

  return recordFailure(project, shift, renderAbout({ ...shift, tokensBefore, result: OUTCOME.unsettled(why) }), row, 'unsettled')
}

// A failure's about.md, written before the row is told; a failed write still leaves the row.
async function recordFailure(
  project: Project,
  shift: PendingShift,
  about: string,
  row: string,
  state: 'failed' | 'unsettled',
): Promise<string> {
  try {
    await archiveCall(project, {
      action: 'finish',
      id: shift.dir,
      state,
      about,
      ...retention(project),
    })

    return row
  } catch (error) {
    return `${row} (and ${NAMES.about} was not written: ${String(error)})`
  }
}

export type LetGo = {
  shift: PendingShift
  carried?: boolean | undefined
  parkWait?(note: WaitNote): Promise<void>
  before: number | undefined
  after: number | undefined
}

// After the let-go: save the outcome, then continue or wait, as the agent asked. `back` is what
// the message hands back, read before the let-go when the harness carries it into the replacement history.
export async function settleShift(project: Project, letGo: LetGo, back?: HandedBack): Promise<Settled> {
  const { shift, before, after } = letGo
  const shrank = `${before === undefined ? '?' : formatK(before)} → ${after === undefined ? '?' : formatK(after)}`
  const outcome = (result: string) => {
    const about = renderAbout({ ...shift, tokensBefore: before, tokensAfter: after, result })
    return archiveCall(project, {
      action: 'finish',
      id: shift.dir,
      state: 'complete',
      session: project.deliveryKey ?? shift.sessionId,
      wait: !letGo.carried,
      about,
      ...retention(project),
    })
  }
  const handed = back ?? (await handBack(project, shift.dir, shift.sessionId))
  const name = basename(shift.dir)

  const files = deliveredFiles(handed.work)
  if (shift.after === 'continue') {
    await outcome(OUTCOME.continuing(shrank))
    const prompt = continuePrompt(shift.letter, handed)

    return { after: 'continue', prompt, note: { context: prompt, dir: shift.dir, files }, row: CONTINUING(name, shrank, shift.dir) }
  }

  const note = { context: waitContext(shift.letter, handed), dir: shift.dir, files }
  // Publish the waiting outcome only once a harness with durable thread history has parked the letter.
  await letGo.parkWait?.(note)
  await outcome(OUTCOME.waiting(shrank, 'waiting for the user'))

  return { after: 'wait', note, row: WAITING(name, shrank) }
}

// The fill the stretch started from, if the last shift that let the history go was this session's: a fresh process
// counts from there. A shift not made, or still pending, left the history as it was and is passed over.
export async function shiftBase(project: Project, sessionId: string): Promise<number | null> {
  const entries = await savedEntries(project)
  const last = entries.toReversed().find(e => e.state === 'complete' && readAbout(e.about).session === sessionId)
  return last ? shiftFill(last.about, sessionId) : null
}
