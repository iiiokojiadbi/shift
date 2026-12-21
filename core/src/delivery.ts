import { readAbout } from './about'
import { backupNotice } from './backup'
import type { NavigationReceipt } from './changes'
import { outlinePrint } from './changes'
import { omitted } from './doc-exclusions'
import { docStamps, followWrite, MAP_START, mapBounds, refreshDocs, settleDocs } from './docs'
import {
  type ChangedBy,
  changedRecords,
  type ConfirmedEdit,
  handBack,
  recordFingerprint,
  recordPrint,
  type Seen,
  staleLayout,
} from './flows'
import { type GaugeKeeper, PROGRESS_PREFIX, UNASSISTED_HINT } from './hint'
import { KNOWLEDGE, LETTER, MOD, NAMES } from './layout'
import { type Loop, loopHint, loopOffer, waitingNote } from './loop'
import { currentMap, type MapPrints, sameSourceStamp, savedDocument } from './map'
import { textFingerprint } from './markdown'
import type { OwnerTotals } from './owner-budget'
import { fromRoot } from './paths'
import type { Project } from './project'
import { archiveCall, deliveryStatus, missedShift, noticeId, readSaved } from './saved'
import { reviewWatch } from './shadow'
import { continuePrompt, NOTE_KINDS, type NoteKind, retiredLetter, sinceLetter, UPGRADE_NOTE, waitContext } from './texts/prompts'
import { TOLD } from './texts/rows'
import type { SupportLevel } from './types'
import { upgradeOffer } from './upgrade'

// Everything the mod tells the agent goes through here: a hint, the check of the records changed, the docs settled
// after a run, the waiting letter. An adapter fills two slots — a tool's result and the next prompt — and puts
// what comes back where its harness lets it; the kinds, their order, their one format and the owner's rows are here.
// Nothing is queued: every note is pulled at the slot it goes with.

// What the mod last saw of the records and how many of the main agent's tools run now: a change seen while one runs
// may be that tool's own. `written`: the files written since the docs were last settled, from the project's root.
// `docs`: the documents' stamps as the last prompt saw them, so one a script changed is settled like one written.
export type Looks = {
  seen: Seen | null
  running: number
  map?: MapPrints
  mapNotes?: string[]
  written?: readonly string[]
  docs?: Record<string, string>
  ownerStarted?: boolean
  backupIssue?: string
  upgradeDelivered?: boolean
  docsFormat?: string
}

export const FRESH_LOOKS: Looks = { seen: null, running: 0 }

// Save only observations that need to survive reattachment. Running tools belong to the old process.
export type MapCheckpoint = Pick<
  Looks,
  'map' | 'mapNotes' | 'seen' | 'docs' | 'docsFormat' | 'backupIssue' | 'upgradeDelivered' | 'ownerStarted'
>

export function mapCheckpoint(looks: Looks): MapCheckpoint {
  const { map, mapNotes, seen, docs, docsFormat, backupIssue, upgradeDelivered, ownerStarted } = looks
  return { map, mapNotes, seen, docs, docsFormat, backupIssue, upgradeDelivered, ownerStarted }
}

export function checkpointChanged(before: Looks, after: Looks): boolean {
  return (
    before.map !== after.map ||
    before.mapNotes !== after.mapNotes ||
    before.docsFormat !== after.docsFormat ||
    before.ownerStarted !== after.ownerStarted ||
    before.backupIssue !== after.backupIssue ||
    before.upgradeDelivered !== after.upgradeDelivered ||
    !same(before.seen, after.seen)
  )
}

export type RecordCourier = {
  level?: SupportLevel
  confirmedEdit?: ConfirmedEdit
  project(): Promise<Project>
  looks(): Promise<Looks>
  // A change applied to the looks as they are then.
  updateLooks(change: (current: Looks) => Looks): Promise<void>
}

export type Courier = RecordCourier & { loop: Loop; gauge: GaugeKeeper }

// A note before it goes: its kind and what it says.
export type Note = { kind: NoteKind; body: string; observed?: Observation }

// How a tool of the main agent ended; null when it threw.
export type ToolEnd = {
  // The mod's own tool: it writes the records validly, so what it wrote is only remembered.
  own: boolean
  // How the adapter attributes changes without a file receipt.
  recordSource?: ChangedBy
  // A tool that ran read-only changed nothing: no look after it.
  readOnly: boolean
  // The file it wrote, absolute, when it wrote one and did not fail: the docs follow it, settled with the next prompt.
  written?: string
  // A matched shell tool may write arbitrary paths.
  shellWrite?: boolean
  // Full-file write input, when the host supplies it.
  content?: string
}

// Apply a successful write only to the session whose last observation matches
// its exact base. A later, different disk version must still produce a notice.
export type Receipt = (
  project: Project,
  path: string,
  before: string | null,
  after: string | null,
  budget?: OwnerTotals,
  navigation?: NavigationReceipt,
) => Promise<void>

export function acknowledgeWrite(
  looks: Looks,
  project: Project,
  path: string,
  before: string | null,
  after: string | null,
  fingerprint?: (text: string) => string,
  budget?: OwnerTotals,
  navigation?: NavigationReceipt,
): Looks {
  const previous = before === null ? undefined : recordFingerprint(project, path, before)
  const map = looks.map
  const doc = map?.documents?.[path]
  // A receipt can arrive before the observer has switched modes. Match
  // the last observed text even if the new settings would generate a toc.
  const matchesBase = () => {
    if (!doc || before === null) return false
    if (doc.navigation !== undefined) return doc.content === String(textFingerprint(before))
    if (project.settings.docs.shadow.length && doc.outline) return doc.outline.hash === outlinePrint(before).hash
    return doc.content === previous
  }
  if (map && doc && !path.startsWith(`${KNOWLEDGE}/`) && !project.settings.files.always.includes(path) && after !== null && matchesBase()) {
    if (navigation?.previous !== undefined && doc.navigation !== navigation.previous) return looks
    const saved = savedDocument(project, path, after, fingerprint)
    // A receipt covers only the text. A concurrent annotation still needs delivery.
    // Preserve the observed format until the mode notice has been delivered.
    if (doc.navigation === undefined) delete saved.navigation
    else {
      saved.content = String(textFingerprint(after))
      saved.navigation = doc.navigation
      if (navigation?.addressVersion) saved.addressVersion = navigation.addressVersion
      saved.header = doc.header
      if (doc.pending) saved.pending = doc.pending
      if (doc.annotations) saved.annotations = doc.annotations
      if (navigation?.previous !== undefined) {
        saved.navigation = navigation.next
        delete saved.pending
        delete saved.annotations
        Object.assign(saved, reviewWatch(navigation.hints))
        saved.header = (fingerprint ?? (s => String(textFingerprint(s))))(
          '- `' + path + '`' + (navigation.hints.description ? ' — ' + navigation.hints.description : ''),
        )
      }
    }
    const documents = { ...map.documents, [path]: saved }
    return { ...looks, map: { ...map, documents } }
  }
  if (!looks.seen || looks.seen[path]?.split('#').pop() !== previous) return looks
  const seen = { ...looks.seen }
  if (after === null) delete seen[path]
  else seen[path] = recordPrint(project, path, after, project.working?.saved.get(project.working.key(path) ?? '') ?? '', budget)
  return { ...looks, seen }
}

// Only the first parallel tool observes the pre-call snapshot. Unless the
// host delivers it at entry, keep the old cursor until a result can carry it.
export async function beforeTool(courier: RecordCourier, immediate = false): Promise<Note[]> {
  const claim: { first?: boolean } = {}
  await courier.updateLooks(current => {
    claim.first = current.running === 0
    return { ...current, running: current.running + 1 }
  })
  if (claim.first !== true) return []
  await checkMap(courier)
  const outside = await look(courier, 'other')
  if (outside === null) return []
  if (immediate || !outside.body) await remember(courier, outside)

  return outside.body === null ? [] : [{ kind: 'records', body: outside.body, observed: { base: outside.base, seen: outside.seen } }]
}

// Called only at an unassisted boundary. A shared or file-backed letter cannot prove authorship.
export async function workingLetterHint(project: Project): Promise<string> {
  const w = project.working
  if (!w?.session || w.key(LETTER) !== NAMES.letter) return ''
  const state = await archiveCall<string>(project, {
    action: 'letter-state',
    session: w.session,
    key: project.deliveryKey ?? project.actor,
  }).catch(() => null)
  if (state !== 'unknown' && state !== 'changed') return ''
  const reason =
    state === 'changed' ? 'Your working letter differs from the last delivered one.' : 'Your working letter may be out of date.'
  return `${reason} Read letter.md with shift_record and check it against the board before relying on it.`
}

async function withLetterHint(courier: Courier, hint: string) {
  if (hint !== UNASSISTED_HINT) return hint
  const note = await courier
    .project()
    .then(workingLetterHint)
    .catch(() => '')
  return note ? `${hint} ${note}` : hint
}

// After a tool of the main agent: the notes from before it, what it changed in the records, and a hint if the fill
// calls for one — wrapped, each told to the owner as it goes into the result. A file it wrote is only followed.
export async function afterTool(
  courier: Courier,
  before: readonly Note[],
  done: ToolEnd | null,
  showRow?: (row: string) => void,
): Promise<string[]> {
  const notes = await afterToolRecords(courier, before, done)
  if (done === null) return []
  const hint = await loopHint(courier.loop, courier.gauge).catch(() => null)
  if (hint !== null) notes.push({ kind: 'hint', body: await withLetterHint(courier, hint) })

  for (const note of notes) {
    if (!tellOwner(note)) continue
    const row = TOLD(note.body)
    if (showRow) showRow(row)
    else courier.loop.tell(row, 'info')
  }
  return notes.map(wrap)
}

export async function afterToolRecords(courier: RecordCourier, before: readonly Note[], done: ToolEnd | null): Promise<Note[]> {
  await courier.updateLooks(current => ({ ...current, running: Math.max(0, current.running - 1) }))
  if (done === null) return []
  const notes = [...before]
  const observed = before[0]?.observed
  if (observed) await remember(courier, observed)
  const update = done.readOnly || (await courier.looks()).running ? null : await look(courier, done.recordSource ?? 'unknown')
  if (update !== null) await remember(courier, update)
  if (update?.body) notes.push({ kind: 'records', body: update.body })
  if (done.written !== undefined) await follow(courier, done.written)
  if (done.written || done.shellWrite) await checkMap(courier, done)
  if ((await courier.looks()).mapNotes?.length) {
    let claimed: readonly string[] = []
    await courier.updateLooks(current => {
      claimed = current.running ? [] : (current.mapNotes ?? [])
      return claimed.length ? { ...current, mapNotes: [] } : current
    })
    if (claimed.length) notes.push(...visibleMapNotes(await courier.project(), claimed))
  }
  return notes
}

// A file written by a subagent: the docs follow it, settled with the main agent's next prompt.
export async function afterWrite(courier: Courier, file: string): Promise<void> {
  await follow(courier, file)
}

// With the next prompt: what changed between turns, the docs written in the run settled, a hint, and after a wait the
// letter, last, when the owner speaks. With a tool running — a message queued mid-run — the docs wait: it may be an edit.
// Nothing is marked told — the records seen, the docs settled, the hint, the letter — until `delivered` says the prompt
// went with them: a prompt that failed or was dropped leaves every note for the next one.
export async function ownerStarted(courier: RecordCourier) {
  await courier.updateLooks(current => (current.ownerStarted ? current : { ...current, ownerStarted: true }))
}

export async function atPrompt(
  courier: Courier,
  { runStarts, owner, hintQueued, promptVisible }: { runStarts: boolean; owner: boolean; hintQueued?: boolean; promptVisible?: boolean },
): Promise<{
  waiting?: string | undefined
  start?: import('./observed-context').ShiftStart | undefined
  notes: string[]
  attachments?: readonly unknown[] | undefined
  hint?: { text: string; confirm(): Promise<void>; cancel(): Promise<void> }
  delivered(includeLetter?: boolean): Promise<void>
}> {
  const records = await promptRecords(courier, runStarts, false)
  const notes = records.notes
  const letter = owner ? await waitingNote(courier.loop, await courier.project()) : null
  const first = owner && !(await courier.looks()).ownerStarted
  // Reserve only after the waiting letter lookup, which can fail before a prompt exists.
  const hint = hintQueued ? null : await loopOffer(courier.loop, courier.gauge).catch(() => null)
  if (first && !letter && !hint && !(await courier.loop.read()).pending) {
    const missed = await missedShift(await courier.project()).catch(() => '')
    if (missed) notes.push({ kind: 'recovery', body: missed })
  }
  // A downstream hook can keep just the reminder and remove adjacent notices.
  const reminder: Note | undefined =
    hint !== null && !(letter && hint.text === UNASSISTED_HINT)
      ? { kind: 'hint', body: await withLetterHint(courier, hint.text) }
      : undefined
  const offered =
    hint && reminder
      ? {
          text: wrap(reminder),
          confirm: async () => {
            await hint.take()
            if (!promptVisible) courier.loop.tell(TOLD(reminder.body), 'info')
          },
          cancel: hint.cancel,
        }
      : undefined

  return {
    ...(offered && { hint: offered }),
    waiting: letter?.dir,
    start: letter?.start,
    attachments: letter?.attachments,
    notes: [...notes.map(wrap), ...(offered ? [offered.text] : []), ...(letter === null ? [] : [letter.context])],
    delivered: async (includeLetter = true) => {
      // A failed checkpoint write cannot undo an already delivered reminder.
      await hint?.take()
      await records.delivered()
      if (first) await ownerStarted(courier)
      if (!promptVisible) {
        for (const note of notes) if (tellOwner(note)) courier.loop.tell(TOLD(note.body), 'info')
        if (reminder) courier.loop.tell(TOLD(reminder.body), 'info')
      }
      if (includeLetter) await letter?.delivered()
    },
  }
}

export async function promptRecords(
  courier: RecordCourier,
  runStarts: boolean,
  parkedWait = false,
  submitted = '',
  alreadyDelivered?: string,
  cached?: string,
) {
  if (runStarts) await courier.updateLooks(current => ({ ...current, running: 0 }))
  const notes: Note[] = []
  const { running, upgradeDelivered, backupIssue } = await courier.looks()
  const project = await courier.project()
  const issue = running === 0 ? await backupNotice(project).catch(() => undefined) : undefined
  if (issue && issue !== backupIssue) notes.push({ kind: 'records', body: `${issue} Run shift_setup(section="backup").` })
  if (issue === '' && backupIssue) await courier.updateLooks(current => ({ ...current, backupIssue: '' }))
  const acknowledge =
    running === 0 && project.upgradeMark && !(await staleLayout(project)) ? await upgradeOffer(project).catch(() => undefined) : undefined
  // A previous prompt already carried the note. Retry its receipt even if this prompt has no notes to deliver.
  if (acknowledge && upgradeDelivered) {
    const saved = await acknowledge().catch(() => false)
    if (saved) await courier.updateLooks(current => ({ ...current, upgradeDelivered: false }))
  } else if (acknowledge)
    notes.push({
      kind: 'migration',
      body:
        courier.level === 1
          ? 'Before other work, run shift_setup(section="migration") and shift_guide(section="migration"). Verify the migration and update the board and working letter.'
          : UPGRADE_NOTE,
    })
  const session = project.actor
  const status = running === 0 && parkedWait ? await deliveryStatus(project, cached) : undefined
  const durableWait = status?.id || (status?.notice ? noticeId(status.notice.id) : '')
  let waiting = parkedWait && durableWait !== alreadyDelivered ? durableWait : ''
  let initial: string | undefined
  let recovery = ''
  if (waiting && status?.notice) recovery = retiredLetter(status.notice.reason)
  else if (waiting) {
    const saved = status?.saved ?? (await readSaved(project, waiting, NAMES.letter, 'delivery'))
    initial = saved.initial
    if (readAbout(saved.about).after === 'continue') {
      // A normal automatic continuation already carries the letter. Its caller acknowledges enqueue.
      const letter = saved.files[NAMES.letter] ?? ''
      if (submitted.startsWith(`<shift id="${waiting}">\nShift done.`) && submitted.includes(letter.trim())) waiting = ''
      else recovery = continuePrompt(letter, await handBack(project, waiting, session))
    } else recovery = sinceLetter(waitContext(saved.files[NAMES.letter] ?? '', await handBack(project, waiting, session)), saved.newer)
  }
  const outside = running === 0 ? await look(courier, 'other') : null
  if (outside?.body === null) await remember(courier, outside)
  if (outside?.body != null) notes.push({ kind: 'records', body: outside.body })
  if (running === 0) await checkMap(courier)
  const mapNotes = running === 0 ? ((await courier.looks()).mapNotes ?? []) : []
  notes.push(...visibleMapNotes(project, mapNotes))
  if (running === 0) await scripted(courier)
  const docs = running === 0 ? await settle(courier) : null
  if (docs !== null) notes.push({ kind: 'docs', body: docs.body })
  return {
    notes,
    waiting,
    initial,
    recovery,
    delivered: async () => {
      if (issue && issue !== backupIssue) await courier.updateLooks(current => ({ ...current, backupIssue: issue }))
      if (acknowledge && !upgradeDelivered)
        await acknowledge().catch(() => courier.updateLooks(current => ({ ...current, upgradeDelivered: true })))
      if (mapNotes.length) await takeMapNotes(courier, mapNotes)
      // Kept unless a look since has kept newer records: putting back the older ones would tell their change again.
      if (outside?.body != null) await remember(courier, outside)
      if (docs !== null) {
        const skipped = await docs.write().catch(() => docs.paths)
        const settled = docs.paths.filter(path => !skipped.includes(path))
        await forget(courier, settled)
        await restamp(courier, settled)
      }
    },
  }
}

// The run is over: no tool of it runs any more, whatever a process that ended mid-tool left counted.
export async function runEnded(courier: Courier): Promise<void> {
  await courier.updateLooks(current => (current.running === 0 ? current : { ...current, running: 0 }))
}

// Advance this observer only. Queue external changes until a successful tool result or prompt can carry them.
async function checkMap(courier: RecordCourier, done?: ToolEnd): Promise<void> {
  const { map: previous, docs } = await courier.looks()
  if (!previous) return
  const project = await courier.project()
  const file = done?.written && fromRoot(project.root, done.written)
  let confirmedFile = false
  const confirmed: ConfirmedEdit = (path, text) => {
    if (path === file && done?.content !== undefined && done.content === text) confirmedFile = true
    return (path === file && confirmedFile) || !!courier.confirmedEdit?.(path, text, previous.documents?.[path]?.content)
  }
  const evidence = (file && done?.content !== undefined) || courier.confirmedEdit
  const changed = await currentMap(project, previous, evidence ? confirmed : undefined, docs).catch(() => null)
  if (!changed || changed.prints === previous) return
  await courier.updateLooks(current => {
    // A parallel writer may have completed another file already. Only acknowledge this tool's path.
    // The first idle observation checks every remaining path against its own previous contents.
    if (file && done && !done.shellWrite) {
      const next = changed.prints.documents?.[file]
      const map = current.map
      if (!confirmedFile || !next || !map?.documents || map.documents[file]?.stamp !== previous.documents?.[file]?.stamp) return current
      return {
        ...current,
        map: { ...map, documents: { ...map.documents, [file]: next }, map: { ...map.map, [file]: changed.prints.map[file] ?? '' } },
      }
    }
    if (JSON.stringify(previous) !== JSON.stringify(current.map)) return current
    const body = changed.note
    return { ...current, map: changed.prints, mapNotes: body ? [...(current.mapNotes ?? []), body] : current.mapNotes }
  })
}

// A cancelled tool can leave whole notices queued across a settings change.
// Keep each path with its indented details and acknowledge the original queue.
function visibleMapNotes(project: Project, pending: readonly string[]): Note[] {
  const { exclude } = project.settings.docs
  const notes: Note[] = []
  for (let body of pending) {
    if (exclude.length) {
      body = body
        .split(/\n(?=\S)/)
        .filter(row => {
          const path = /^- `([^`]+)`/.exec(row)?.[1]
          return !path || !omitted(exclude, path.replace(/\/$/, ''), path.endsWith('/'))
        })
        .join('\n')
    }
    if (body) notes.push({ kind: 'map', body })
  }
  return notes
}

async function takeMapNotes(courier: RecordCourier, delivered: readonly string[]): Promise<void> {
  await courier.updateLooks(current => {
    const pending = current.mapNotes ?? []
    return delivered.every((body, index) => pending[index] === body) ? { ...current, mapNotes: pending.slice(delivered.length) } : current
  })
}

// The records changed since the last look and what they are now, kept by `remember`; the first look finds nothing to
// tell. A look that fails says nothing: it must never stand between the agent and its tool.
type Observation = { base: Seen | null; seen: Seen }

async function look(courier: RecordCourier, by: ChangedBy): Promise<(Observation & { body: string | null }) | null> {
  try {
    const base = (await courier.looks()).seen
    return { base, ...(await changedRecords(await courier.project(), base, by, courier.confirmedEdit)) }
  } catch {
    return null
  }
}

async function remember(courier: RecordCourier, { base, seen }: Observation): Promise<void> {
  await courier.updateLooks(current => {
    if (same(current.seen, base)) return { ...current, seen }
    if (!current.seen || !base) return current
    // Keep receipts that arrived while this observation waited for delivery.
    const merged = { ...current.seen }
    for (const path of new Set([...Object.keys(base), ...Object.keys(seen)])) {
      if (current.seen[path] !== base[path]) continue
      const value = seen[path]
      if (value === undefined) delete merged[path]
      else merged[path] = value
    }
    return { ...current, seen: merged }
  })
}

// A written file the docs follow is remembered for the next prompt; the map follows a document at once.
async function follow(courier: RecordCourier, file: string): Promise<void> {
  const path = await followWrite(await courier.project(), file).catch(() => null)
  if (path === null) return
  await courier.updateLooks(current =>
    current.written?.includes(path) ? current : { ...current, written: [...(current.written ?? []), path] },
  )
}

// The files written since the last settling, settled now and forgotten once told; a settling that fails says nothing.
// Nothing to tell is settled and forgotten at once: an adapter calls `delivered` only when a note goes.
async function settle(
  courier: RecordCourier,
): Promise<{ body: string; paths: readonly string[]; write(): Promise<readonly string[]> } | null> {
  const written = (await courier.looks()).written ?? []
  if (written.length === 0) return null
  const settled = await settleDocs(await courier.project(), written).catch(() => null)
  if (settled !== null && settled.lines.length > 0) return { body: settled.lines.join('\n'), paths: written, write: settled.write }
  const skipped = (await settled?.write().catch(() => written)) ?? []
  const done = written.filter(path => !skipped.includes(path))
  await forget(courier, done)
  await restamp(courier, done)

  return null
}

// The documents changed since the last prompt that no write of the agent's tools named — a script, a command — are
// taken as written, and the map follows them. The first look only remembers: there is nothing to compare with yet.
async function scripted(courier: RecordCourier): Promise<void> {
  try {
    const project = await courier.project()
    const now = await docStamps(project)
    const { docs: before, docsFormat } = await courier.looks()
    const rollback = !project.settings.docs.shadow.length && Object.values(before ?? {}).some(stamp => stamp.includes('#'))
    const changed = Object.keys(now).filter(path => {
      const prior = before?.[path]
      // A rollback to Managed must not schedule a toc rewrite just because
      // Shadow stamps carry more fields.
      if (rollback && prior?.includes('#') && sameSourceStamp(prior, now[path])) return false
      return prior !== now[path]
    })
    const removed = Object.keys(before ?? {}).some(path => now[path] === undefined)
    if (before !== undefined && (changed.length > 0 || removed || rollback)) {
      await courier.updateLooks(current => ({
        ...current,
        written: [
          ...(current.written ?? []),
          ...changed.filter(path => !path.startsWith(`${KNOWLEDGE}/`) && !(current.written ?? []).includes(path)),
        ],
      }))
      await refreshDocs(project, { tocs: false })
    } else if (docsFormat !== MAP_START && project.settings.enabled && !(await staleLayout(project))) {
      // A running session can still have the old layout with every source stamp unchanged.
      const map = await project.store.read(`${project.root}/${project.settings.files.shift}`)
      const lines = map?.split('\n') ?? []
      const { start, end } = mapBounds(lines)
      if (end >= 0 && lines[start]?.trim() !== MAP_START) await refreshDocs(project, { tocs: false })
    }
    // Remembered once the map follows: a refresh that failed finds the same change at the next look.
    await courier.updateLooks(current => ({ ...current, docs: now, docsFormat: MAP_START }))
  } catch {
    // A look that fails says nothing: the documents are settled at the next one, or at a shift.
  }
}

// A document settled is remembered as it is now, the toc the mod wrote included, so it is not taken for a script's change.
async function restamp(courier: RecordCourier, paths: readonly string[]): Promise<void> {
  if (paths.length === 0) return
  const now = await docStamps(await courier.project()).catch(() => null)
  if (now === null) return
  await courier.updateLooks(current => {
    if (current.docs === undefined) return current
    const docs = { ...current.docs }
    for (const path of paths) {
      if (now[path] === undefined) delete docs[path]
      else docs[path] = now[path]
    }
    return { ...current, docs }
  })
}

// Seen records compared by value: a harness may keep them serialized.
function same(a: Seen | null, b: Seen | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

async function forget(courier: RecordCourier, paths: readonly string[]): Promise<void> {
  await courier.updateLooks(current => ({ ...current, written: (current.written ?? []).filter(path => !paths.includes(path)) }))
}

function tellOwner(note: Note) {
  return (
    note.kind !== 'recovery' &&
    note.kind !== 'migration' &&
    note.kind !== 'map' &&
    (note.kind !== 'records' || note.body.includes('The shift refuses'))
  )
}

// Every note in the mod's tag, by its kind: the agent tells it from what it came with.
export function wrap({ kind, body }: Note): string {
  const label = kind === 'hint' && body.startsWith(PROGRESS_PREFIX) ? 'context usage' : NOTE_KINDS[kind]
  return `<${MOD} note="${label}">\n${body}\n</${MOD}>`
}
