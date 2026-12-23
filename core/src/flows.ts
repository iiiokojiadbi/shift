import { OUTCOME, readAbout, renderAbout, shiftFill } from './about'
import { addAddresses, type AddressNotices, addressSource, hasAddresses, knowledgePath } from './addresses'
import { contentCheck, describeChange, type OutlinePrint, outlinePrint, workerChanges, type WorkerWatch } from './changes'
import {
  alwaysFiles,
  docsReport,
  excludedDoc,
  isDoc,
  presentedMap,
  refreshDocs,
  type ShadowIndex,
  shadowMapIndex,
  withMap,
  withToc,
  workerAccess,
} from './docs'
import { renderHistory } from './history'
import {
  ABOUT_MAX,
  BOARD,
  BOARD_KEY,
  DIR,
  GUIDE_TOOL,
  HOLD,
  KNOWLEDGE,
  LEGACY_USER,
  LETTER,
  LETTER_SECTIONS,
  NAMES,
  OWNER,
  SETTINGS,
} from './layout'
import { formatK, frontmatter, openingParagraph, sections, textFingerprint } from './markdown'
import { budgetNotice, ownerSnapshot, type OwnerTotals } from './owner-budget'
import { basename, dirname, join, resolvePath } from './paths'
import { keepRecordsOut } from './privacy'
import type { Project } from './project'
import { recordLabel } from './record-names'
import { checkLetter, checkWork, checkWritten, ownerForSession, ownerRevisionProblem } from './records'
import { archiveCall, deliveryStatus, hasArchive, noticeId, readSaved, retention, savedEntries, type SavedEntry, savedFiles } from './saved'
import { observeSources } from './sources'
import { readRecords, recentShifts } from './store'
import {
  ACCEPTED,
  continuePrompt,
  deliveredFiles,
  EXCLUDED,
  fileBlock,
  renderTaskCounts,
  renderWorkerContext,
  resumePrompt,
  retiredLetter,
  sinceLetter,
  waitContext,
} from './texts/prompts'
import { CONTINUING, NOT_MADE, UNCONFIRMED, UNSETTLED, WAITING } from './texts/rows'
import { userBlock, userRules } from './texts/user'
import type { HandedBack, PendingShift, SessionFile, Settled, ShiftInput, SupportLevel, WaitNote, Work } from './types'
import { sourceOf } from './working'

// The flows that do not depend on the harness: an adapter hands them the loaded project and what only it knows.

export type ShiftCall = { input: ShiftInput; at: number; sessionId: string }

// What the mod last saw of the records: per file, by its path from the project's root, its stamp and a fingerprint of
// its text as `<stamp>#<outline>#<fingerprint>`. Older checkpoints omit the outline.
export type Seen = Record<string, string>

// Who changed the records since the mod last looked: the agent's own tool — a write, a shell command, a script — or
// someone else between its tools: the owner's hand, another session.
export type ChangedBy = 'agent' | 'other' | 'unknown'

// The records changed since the mod last looked, each checked by the checks of its file, so what the shift would refuse
// is told as it is written, not hundreds of K later. The agent's own change is told only when broken; someone else's
// is told always, so the agent reads it before writing over it. The first look only remembers. Generated map and toc changes have their own delivery slot.
export type ConfirmedEdit = (path: string, current: string | null, previous: string | undefined) => boolean

export function recordFingerprint(project: Project, path: string, text: string): string {
  let observed = text
  if (path === project.settings.files.shift) observed = withMap(text, '').trim()
  else if (
    project.settings.docs.toc &&
    !excludedDoc(project.settings, path) &&
    isDoc(path, project.settings.docs.dirs, project.settings.docs.maxDepth)
  )
    observed = withToc(text) ?? text
  return String(textFingerprint(observed))
}

export function recordPrint(project: Project, path: string, text: string, stamp: string, budget?: OwnerTotals) {
  const files = project.settings.files
  const body = path === files.owner ? ownerForSession(text, 'main') : path === files.shift ? withMap(text, '').trim() : text
  return `${stamp}#${JSON.stringify({ ...outlinePrint(body, knowledgePath(path) && hasAddresses(project)), budget })}#${recordFingerprint(project, path, text)}`
}

function priorOutline(entry: string): (OutlinePrint & { budget?: OwnerTotals }) | undefined {
  const start = entry.indexOf('#')
  const end = entry.lastIndexOf('#')
  if (start >= 0 && start < end) return JSON.parse(entry.slice(start + 1, end))
  return undefined
}

export async function changedRecords(
  project: Project,
  seen: Seen | null,
  by: ChangedBy,
  confirmed?: ConfirmedEdit,
): Promise<{ seen: Seen; body: string | null }> {
  if (!project.settings.enabled) return { seen: seen ?? {}, body: null }
  // A new stamp alone is not a change: a file rewritten with the same text, or edited and put back, says nothing.
  if (seen && Object.hasOwn(seen, `${DIR}/${BOARD_KEY}`) && !Object.hasOwn(seen, BOARD)) {
    seen = { ...seen, [BOARD]: seen[`${DIR}/${BOARD_KEY}`] ?? '' }
    delete seen[`${DIR}/${BOARD_KEY}`]
  }
  if (seen && project.settings.files.owner === OWNER && Object.hasOwn(seen, LEGACY_USER) && !Object.hasOwn(seen, OWNER)) {
    seen = { ...seen, [OWNER]: seen[LEGACY_USER] ?? '' }
    delete seen[LEGACY_USER]
  }
  const check = contentCheck(seen)
  const now: Seen = Object.create(null)
  const changed: string[] = []
  let warning = ''
  const addresses: AddressNotices = []
  const external = new Map<string, string>()
  const records = watchedFiles(project)
  for (const [path, stamp] of Object.entries(await recordStamps(project, records))) {
    const was = seen && Object.hasOwn(seen, path) ? (seen[path] ?? '') : ''
    const at = was.lastIndexOf('#')
    if (!check.due && at !== -1 && was.slice(0, was.indexOf('#')) === stamp) {
      now[path] = was
      continue
    }
    const text = await project.store.read(`${project.root}/${path}`)
    if (text === null) {
      if (was) now[path] = was
      continue
    }
    let budget: OwnerTotals | undefined
    if (path === project.settings.files.owner) {
      const previous = priorOutline(was)?.budget
      const same = was.slice(at + 1) === recordFingerprint(project, path, text)
      budget = same && previous ? previous : await ownerSnapshot(project, text)
      if (seen && !same && budget) warning = budgetNotice(was ? previous : { main: 0, worker: 0 }, budget)
    }
    const entry = recordPrint(project, path, text, stamp, budget)
    now[path] = entry
    const hash = entry.slice(entry.lastIndexOf('#') + 1)
    const generated = !was && path === project.settings.files.shift && withMap(text, '').trim() === withMap(null, '').trim()
    if (seen !== null && was.slice(at + 1) !== hash && !generated) {
      changed.push(path)
      if (by !== 'agent' && !confirmed?.(path, text, was ? was.slice(at + 1) : undefined)) {
        const old = priorOutline(was)
        const current = priorOutline(entry)
        if (!old || !current || old.hash !== current.hash) {
          const detail = old && current ? describeChange(old, current) : ''
          const status = was ? 'changed' : 'created'
          const source = await sourceOf(project, path, was.split('#')[0] ?? '', stamp)
          external.set(path, status + (source || (by === 'other' ? ' outside your tools' : '')) + (detail ? ` — ${detail}` : ''))
        }
      }
    }
  }
  const lines: string[] = []
  if (seen) {
    for (const path of Object.keys(seen))
      if (
        !(path in now) &&
        (records.has(path) || (dirname(path) === KNOWLEDGE && path.endsWith('.md'))) &&
        !(await project.store.exists(`${project.root}/${path}`))
      ) {
        if (knowledgePath(path)) addresses.push({ index: -1, path, source: null, before: {} })
        if (by === 'agent' || confirmed?.(path, null, seen[path]?.split('#').pop())) continue
        lines.push(`\`${recordLabel(path, project.settings.files)}\` was removed${by === 'other' ? ' outside your tools' : ''}.`)
      }
  }
  const sources = seen?.[':sources']
  if (check.due) {
    const state = await observeSources(project, seen ? JSON.parse(sources ?? '{}') : undefined, lines)
    if (Object.keys(state).length) now[':sources'] = JSON.stringify(state)
  } else if (sources) now[':sources'] = sources
  check.finish(now)
  if (changed.length === 0) await addAddresses(project, lines, addresses)
  if (changed.length === 0) return { seen: now, body: lines.join('\n') || null }

  const work = await readRecords(project)
  let broken = false
  for (const path of changed) {
    const problem = path === LETTER ? await letterProblem(project) : work === null ? null : checkWritten(path, work, project)
    broken ||= problem !== null
    if (knowledgePath(path) && hasAddresses(project)) {
      const text = await project.store.read(project.root + '/' + path)
      if (text !== null)
        addresses.push({
          index: external.has(path) ? lines.length : -1,
          path,
          source: addressSource(path, text),
          before: priorOutline(seen?.[path] ?? '') ?? {},
        })
    }
    if (external.has(path)) lines.push(`\`${recordLabel(path, project.settings.files)}\` ${external.get(path)}. Reread before editing.`)
    if (problem !== null) lines.push(`\`${recordLabel(path, project.settings.files)}\`: ${problem}`)
  }
  await addAddresses(project, lines, addresses)
  if (warning) lines.push(warning)
  if (broken) lines.push('The shift refuses until they are fixed; if you are still writing them, go on.')

  return { seen: now, body: lines.length === 0 ? null : lines.join('\n') }
}

function watchedFiles({ settings }: Project): Set<string> {
  return new Set([BOARD, LETTER, SETTINGS, settings.files.owner, settings.files.glossary, settings.files.shift, ...settings.files.always])
}

// Every file the record checks look at, by its path from the project's root, with its stamp: a listing per folder,
// no file read.
async function recordStamps(project: Project, own: Set<string>): Promise<Seen> {
  const { store, root } = project
  const stamped = async (dir: string, only?: (name: string) => boolean): Promise<Seen> =>
    Object.fromEntries(
      Object.entries(await store.stamps(join(root, dir)))
        .filter(([name]) => (only ? only(name) : name.endsWith('.md')))
        .map(([name, stamp]) => [join(dir, name), stamp]),
    )
  const parts = await Promise.all([
    ...[...new Set([...own].map(dirname))].map(dir => stamped(dir, name => own.has(join(dir, name)))),
    stamped(KNOWLEDGE),
  ])

  return Object.assign({}, ...parts)
}

async function letterProblem({ store, root }: Project): Promise<string | null> {
  const letter = await store.read(`${root}/${LETTER}`)

  return letter === null ? null : checkLetter(letter)
}

// Checks the letter and the records, saves them together as a pending entry in the archive.
export async function acceptShift(project: Project, call: ShiftCall): Promise<{ deny: string } | { shift: PendingShift; result: string }> {
  const { store, root, settings } = project
  const { input } = call
  const stale = await staleLayout(project)
  if (stale !== null) return { deny: stale }
  const letter = await store.read(resolvePath(root, input.letter))
  if (letter === null) return { deny: `No letter found. Write the letter using ${GUIDE_TOOL}(section="letter") and call again.` }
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
  if (work === null) return { deny: `No board: create the board using ${GUIDE_TOOL}(section="board") and call again.` }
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

// Rebuild older cached blocks that could contain an unpublished documentation map.
export const SESSION_FILES_VERSION = 8

// The observer must checkpoint exactly the files used to render the block.
// Never serialize document bodies into host session state.
const deliveredShadow = new WeakMap<SessionFile[], ShadowIndex>()

export function takeShadowSnapshot(files: SessionFile[]) {
  const snapshot = deliveredShadow.get(files)
  deliveredShadow.delete(files)
  return snapshot
}

// What comes into every session: SHIFT.md with a fresh map of the docs, USER.md, GLOSSARY.md, with
// paths from the project's root; none when the mod is off here. `refresh: false` reads them as they are, writing nothing.
export async function sessionFiles(
  project: Project,
  { refresh = true, role = 'main', level = 3 }: { refresh?: boolean; role?: 'main' | 'worker'; level?: SupportLevel } = {},
): Promise<SessionFile[]> {
  if (!project.settings.enabled || (await staleLayout(project)) !== null) return []
  if (role === 'main' && refresh) await refreshDocs(project)
  const snapshot = project.settings.docs.shadow.length ? await shadowMapIndex(project) : undefined
  const files = await sharedRecords(project, role, role === 'worker' ? workerAccess(project) : undefined, snapshot)
  if (project.started) includeRules(project, files, userRules(role === 'worker' ? 'read' : level))
  if (snapshot) deliveredShadow.set(files, snapshot)
  return files
}

// Decorate only the copy for this recipient, never the user text watched for edits.
function includeRules(project: Project, files: SessionFile[], rules: string) {
  const path = project.settings.files.owner
  const file = files.find(item => item.path === path)
  if (file) file.text = userBlock(rules, file.text)
  else files.push({ path, text: rules, name: 'decisions' })
}

// Workers read published records without refreshing the map or loading main-only extras.
export type KnowledgeOptions = { tools?: boolean; notifyChanges?: boolean; editShared?: boolean; reads?: string[] }

export async function readWorkerContext(project: Project, previous?: WorkerWatch, options?: KnowledgeOptions, reuseFiles = false) {
  if (!project.started || !project.settings.enabled || (await staleLayout(project)) !== null) return null
  const allowed = workerAccess(project)
  const snapshot = project.settings.docs.shadow.length ? await shadowMapIndex(project) : undefined
  const shared = await sharedRecords(project, 'worker', allowed, snapshot, reuseFiles)
  const changes =
    options && !options.notifyChanges
      ? { watch: undefined, notice: '', persistWatch: false }
      : await workerChanges(
          project,
          shared,
          previous,
          allowed,
          snapshot,
          options?.editShared && options.tools !== false,
          options?.reads,
        ).catch(() => ({
          watch: previous,
          notice: '',
          persistWatch: false,
        }))
  const tools = options?.tools ?? true
  const rules = userRules(!tools ? 'context' : options?.editShared ? 'edit' : 'read')
  includeRules(project, shared, rules)
  const block = renderWorkerContext(
    shared,
    project.settings.docs.shadow.length ? 'shadow' : project.settings.docs.dirs.length > 0,
    tools,
    options?.editShared,
    project.settings.files.owner,
  )
  return { ...block, ...changes, rules }
}

export type WorkerMemory = {
  root: string
  observation: ReturnType<typeof renderWorkerContext>['observation']
  rulesSpan?: { start: number; end: number }
  watch?: WorkerWatch
  tools?: boolean
  editShared?: boolean
}

// The rendered files belong to the history. Advance the watch separately, only when the host accepts a notice.
export async function workerMemory(project: Project, saved?: WorkerMemory | WorkerWatch, options?: KnowledgeOptions) {
  const prior = saved?.root === project.root && 'observation' in saved && saved.observation.role === 'worker' ? saved : undefined
  const watch = saved && 'files' in saved ? saved : prior?.watch
  const tools = options?.tools ?? true
  const editShared = tools && !!options?.editShared
  const sameTools = (prior?.tools ?? true) === tools && !!prior?.editShared === editShared
  const current = await readWorkerContext(project, watch, options, !!prior)
  if (!current) return null
  let observation = prior?.observation ?? current.observation
  let start = prior ? prior.rulesSpan?.start : current.rulesAt
  if (prior && !sameTools) {
    const savedFiles = prior.observation.files ?? ''
    const span = prior.rulesSpan
    let files: string
    if (span) {
      files = savedFiles.slice(0, span.start) + current.rules + savedFiles.slice(span.end)
    } else {
      // Older snapshots have no generated section. Keep their decisions and map intact.
      const block = fileBlock(project.settings.files.owner, current.rules, 'decisions')
      files = savedFiles ? `${savedFiles}\n\n${block}` : block
      start = files.length - block.length + block.indexOf('\n') + 1
    }
    observation = { ...current.observation, files }
  }
  const rulesSpan = prior && sameTools ? prior.rulesSpan : start === undefined ? undefined : { start, end: start + current.rules.length }
  const memory = { root: project.root, observation, rulesSpan, watch: current.watch, tools, editShared }
  return {
    memory,
    text: [observation.doctrine, observation.files].filter(Boolean).join('\n\n'),
    rules: current.rules,
    notice: current.notice,
    persistWatch: current.persistWatch,
    changed: !prior || !sameTools || current.persistWatch || (!!prior.watch && !current.watch),
  }
}

async function sharedRecords(
  project: Project,
  role: 'main' | 'worker',
  allowed?: ReturnType<typeof workerAccess>,
  snapshot?: ShadowIndex,
  reuseFiles = false,
): Promise<SessionFile[]> {
  const { store, root, settings } = project
  const { shift, owner, glossary } = settings.files
  const extras = role === 'main' ? await alwaysFiles(project, undefined, true) : new Map<string, string>()
  const paths = [...new Set([shift, owner, glossary, ...extras.keys()])]
  const loaded = await Promise.all(
    paths.map(async path => {
      if (allowed && !(await allowed(path, false))) return { path, text: null }
      const text = extras.get(path) ?? (await store.read(`${root}/${path}`))
      // A restored worker keeps its delivered files. Its watch compares only
      // the rules outside the map and the individual document fingerprints.
      if (path === shift && snapshot && reuseFiles) return { path, text: withMap(text || null, '') }
      if (path === shift && (text !== null || settings.docs.shadow.length || extras.size))
        return { path, text: await presentedMap(project, text ?? '', allowed, true, snapshot, false, extras) }
      return { path, text: path === owner && text !== null ? ownerForSession(text, role) : text }
    }),
  )
  const result: SessionFile[] = []
  for (const { path, text } of loaded) {
    if (text === null) continue
    result.push(extras.has(path) ? { path, text } : { path, text, name: recordLabel(path, settings.files) })
  }
  return result
}
// Avoid writing the documentation map into another tool’s workspace at the same path.
export async function staleLayout({ store, root }: Project): Promise<string | null> {
  if ((await store.exists(`${root}/${DIR}/sessions`)) && !(await store.exists(`${root}/${BOARD}`))) {
    return `${DIR}/ here is the shift skill's: it has sessions/ and no board. Check the project root before using Shift here.`
  }

  return null
}

// Sample only when preparing the main session block. The optional board must never block a shift.
export async function taskCounts(project: Project): Promise<string> {
  if (!project.started || !project.settings.enabled || !project.store.archive) return ''
  try {
    const counts = await archiveCall<Parameters<typeof renderTaskCounts>[0]>(project, { action: 'task-counts' })
    return renderTaskCounts(counts)
  } catch {
    return ''
  }
}

export async function tasksView(_project: Project): Promise<string> {
  return 'Run sft case list in the project to see your cases or sft web to open the Shift board. For help, run sft case --help or sft idea --help.'
}

export { keepRecordsOut } from './privacy'
