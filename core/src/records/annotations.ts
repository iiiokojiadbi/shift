import { GLOSSARY, KNOWLEDGE, NAMES } from '../layout'
import { isInside, normalize, stripDotPrefix } from '../paths'
import { archiveCall } from '../project/archive'
import type { Project } from '../project/load'
import { keepRecordsOut } from '../project/privacy'
import { readKnowledge } from '../project/store'
import { evidenceWarning } from '../texts/suggestions'
import { annotationRows, annotationSelection, chatRows, placeReader, summaries } from './annotation-reader'
import { CHAT_NOTICE, chatId } from './chat'
import { knowledgeFile, recordLabel } from './names'
import { annotationCaption, expansion, overlaps, relatedText, samePlace } from './places'
import { agentRevision, storedRevision } from './revisions'
import { skillLocation, visibleSkill } from './skills'

export type AnnotationEntry = { id: string; revision: string; paths: string[] }
type Place = {
  note?: string
  claim?: string
  focus?: boolean
  routeOnly?: boolean
  path: string
  lines?: string
  section?: string
  symbol?: string
  pointer?: string
}
type Located = Place & {
  placeId: string
  edgeId: string
  check: string
  ownerState: string
  reason: string
  state: string
  currentLines?: string
}
export type Annotation = { origin?: string; previous?: string; id: string; revision: string; text: string; places: Located[] }
export type AnnotationSummary = Omit<Annotation, 'text' | 'places'> & {
  caption: string
  sameText?: boolean
  places: Omit<Located, 'edgeId' | 'placeId' | 'reason'>[]
}
type IndexRow = Annotation | AnnotationSummary
type DisplayPlace = IndexRow['places'][number]
const unavailable = 'Annotation unavailable.'
const internal = (path: string) => path.startsWith(KNOWLEDGE + '/')

function placeLabel(p: Project, path: string) {
  const skill = visibleSkill(p, path)
  if (skill) return skill.name + '/' + path.split('/').slice(2).join('/')
  return path === GLOSSARY ? 'glossary' : recordLabel(path)
}

export async function article(p: Project, id: string) {
  const rows = chatId(id)
    ? (await chatRows(p, { projection: 'full', filter: { annotation: id.slice(1) } })).rows
    : await annotationRows(p, { projection: 'full', filter: { annotation: id } })
  if (rows.length !== 1 || rows[0]?.id !== id) throw Error(unavailable)
  return rows[0]!
}

function place(p: Project, raw: unknown): Place {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Choose a place by project path, knowledge name or glossary.')
  const {
    path: filePath,
    skill,
    name,
    lines,
    section,
    symbol,
    pointer,
    note,
    claim,
    routeOnly,
    focus,
    ...rest
  } = raw as Record<string, unknown>
  if (typeof filePath === 'string' && filePath.startsWith('@skills/')) throw Error('Use skill with the visible name.')
  const path = skill !== undefined ? skillLocation(p, skill, filePath) : filePath
  if (Object.keys(rest).length || (path === undefined) === (name === undefined)) throw Error('Choose one path or name per place.')
  const glossary = name === 'glossary'
  if (glossary && (symbol !== undefined || pointer !== undefined)) throw Error('Choose a glossary term, lines or the whole glossary.')
  const file = glossary ? NAMES.glossary : undefined
  if (name !== undefined && !file) throw Error('For a record place use name="glossary".')
  const target = file ? '.shift/' + file : path
  if (typeof target !== 'string' || (!file && (internal(target) || target === GLOSSARY)))
    throw Error('Use name for knowledge or the glossary.')
  const fields = { lines, section, symbol, pointer }
  if (Object.values(fields).some(value => value !== undefined && (typeof value !== 'string' || !value.trim())))
    throw Error('Expected a nonempty place selector.')
  return { path: target, ...fields, note, claim, routeOnly, focus } as Place
}

export function placeAddress(p: Project, row: Place & { currentLines?: string }) {
  const path = placeLabel(p, row.path)
  const location = row.section ?? row.symbol ?? row.pointer
  return (
    path + (location ? ' → ' + location : '') + (row.currentLines ? ' L' + row.currentLines : row.lines ? ' (was L' + row.lines + ')' : '')
  )
}
export function annotationNotice(
  rows: AnnotationSummary[] | null,
  path: string,
  range?: import('./sources').ReadRange | import('./sources').ReadRange[],
) {
  const selected = range ? (Array.isArray(range) ? range : [range]) : []
  if (!rows) return '[Annotation check unavailable.]\n\n'
  const ids = rows
    .filter(row =>
      row.places.some(place => {
        if (place.path !== path) return false
        if (!selected.length) return true
        if (!place.currentLines) return !place.lines && !place.section && !place.symbol && !place.pointer
        const [start, end] = place.currentLines.split('-').map(Number)
        return selected.some(r => (end ?? start!) > r.first && start! <= (r.after ?? Infinity))
      }),
    )
    .map(row => row.id + (row.places.some(pendingPlace) ? ' (review)' : ''))
  return ids.length ? '[Annotations: ' + ids.join(', ') + ']\n\n' : ''
}

export const pendingPlace = (row: DisplayPlace) =>
  !['match', 'moved', 'route'].includes(row.state) || (!row.routeOnly && row.check !== 'match')
function caption(item: IndexRow) {
  return 'caption' in item ? item.caption : annotationCaption(item.text)
}
export function annotationLine(p: Project, item: IndexRow) {
  const first = item.places[0]
  const reason = caption(item) || (first ? bookmarkLabel(p, first, item.places.length) : '')
  const skill = item.places.map(place => visibleSkill(p, place.path)).find(Boolean)
  const scope = chatId(item.id)
    ? '[global chat, read only] '
    : skill
      ? skill.name + ' [' + (item.id.startsWith('G#') ? 'global' : 'project') + '] '
      : ''
  const status = item.places.some(pendingPlace) ? '· review ' : skill ? '· ' : ''
  return '- ' + item.id + ' ' + scope + status + reason
}

function bookmarkLabel(p: Project, place: DisplayPlace, count: number) {
  const address = placeAddress(p, place)
  return count === 1 && place.routeOnly && place.note ? annotationCaption(address + ' — ' + place.note) : address
}

function compareNotes(a: string, b: string) {
  const order = '#GC'.indexOf(a[0]!) - '#GC'.indexOf(b[0]!)
  if (order) return order
  const n = BigInt(a.split('#')[1]!),
    m = BigInt(b.split('#')[1]!)
  return n > m ? 1 : n < m ? -1 : 0
}

type Selection = 'review' | 'at'

async function selectedAnnotations(p: Project, selection: Selection, path?: string) {
  if (p.problem || !p.settings.enabled || !p.store.nativeRecords) throw Error('Annotation check unavailable.')
  const rows = await summaries(p, path)
  return rows.filter(row => selection === 'at' || row.places.some(pendingPlace)).sort((a, b) => compareNotes(a.id, b.id))
}

function summaryLine(p: Project, row: IndexRow) {
  const text = annotationLine(p, row)
  const issue = row.places.find(item => !['match', 'moved', 'route'].includes(item.state)) ?? row.places.find(pendingPlace)
  if (!issue) return text
  const reason =
    issue.state === 'match' || issue.state === 'moved' ? (issue.ownerState === 'changed' ? 'claim changed' : issue.check) : issue.state
  const line = text + ' — ' + placeAddress(p, issue) + ' [' + reason + ']'
  if (line.length <= 1200) return line
  const lead = issue ?? row.places[0]!
  const short = (s: string) => (s.length <= 400 ? s : s.slice(0, 396).replace(/[\uD800-\uDBFF]$/, '') + '…')
  return [
    '- ' + row.id,
    issue && 'review',
    short(caption(row)),
    short(placeAddress(p, lead)) + ' [' + lead.state + ']',
    row.places.length > 1 && row.places.length - 1 + ' other places',
    'Open by ID for details.',
  ]
    .filter(Boolean)
    .join(' · ')
}

// This boundary describes a position in the live selection, not a snapshot or a map receipt.
export async function annotationPage(p: Project, selection: Selection, path?: unknown, after?: unknown) {
  const key = typeof path === 'string' ? knowledgeFile(path) : undefined
  const file = key ? '.shift/' + key : typeof path === 'string' ? stripDotPrefix(path) : undefined
  if (!key && file && internal(file)) throw Error('Use the knowledge name from the map.')
  if (selection === 'at' && (!file?.trim() || !isInside(file) || normalize(file) !== file || /[\\\p{Cc}]|^[a-z]:/iu.test(file)))
    throw Error('For "at" supply one project-relative file path, e.g. src/check.ts.')
  if (selection === 'review' && path !== undefined) throw Error('Use review without a path.')
  if (after !== undefined && (typeof after !== 'string' || !/^G?#[1-9]\d{0,19}$/.test(after)))
    throw Error('Continue after a positive annotation ID, e.g. "#19".')

  const rows = await selectedAnnotations(p, selection, file)
  const items: { id: string; review: boolean; line: string }[] = []
  let length = 0
  let next: string | undefined
  for (const row of rows) {
    if (typeof after === 'string' && compareNotes(row.id, after) <= 0) continue
    const line = summaryLine(p, row)
    if (items.length === 10 || length + line.length > 4000) {
      next = items[items.length - 1]!.id
      break
    }
    items.push({ id: row.id, review: row.places.some(pendingPlace), line })
    length += line.length + 1
  }
  return { total: rows.length, review: rows.filter(row => row.places.some(pendingPlace)).length, items, next }
}

export function formatAnnotationPage(page: Awaited<ReturnType<typeof annotationPage>>, continuation?: string) {
  if (!page.items.length) return page.total ? 'No more matching annotations.' : 'No matching annotations.'
  return [
    page.total + (page.total === 1 ? ' annotation · ' : ' annotations · ') + page.review + ' to review',
    ...page.items.map(r => r.line),
    continuation,
  ]
    .filter(Boolean)
    .join('\n')
}

async function listedAnnotations(p: Project) {
  const [local, shared] = await Promise.all([summaries(p), chatRows(p, { projection: 'summary' })])
  return { here: shared.here, rows: local.concat(shared.rows) }
}

export async function readAnnotations(p: Project, id: string) {
  if (id === 'annotations') return (await listedAnnotations(p)).rows.map(item => annotationLine(p, item)).join('\n') || 'No annotations.'
  return formatArticle(p, await article(p, id))
}

export function formatArticle(p: Project, row: Annotation) {
  return [
    chatId(row.id) ? row.id + ' [global chat, read only. Places refer to the chat folder.]' : row.id + ' ' + agentRevision(row.revision),
    row.text,
    ...row.places.map(
      (item, i) =>
        i +
        1 +
        '. ' +
        placeAddress(p, item) +
        ' · ' +
        item.state +
        (item.claim ? ' · ' + item.claim : '') +
        (item.note ? ' — ' + item.note : '') +
        (item.routeOnly || item.state === item.check ? '' : ' · ' + item.check),
    ),
  ]
    .filter(Boolean)
    .join('\n')
}

// Compare only visible summaries. A shared link to a whole manual can
// occur on many unrelated notes, as can a short reminder such as "todo".
function relatedMark(rows: AnnotationSummary[], id: string, targets: Place[], text: string) {
  let sameText: string | undefined
  let exact: string | undefined
  let overlap: string | undefined
  const distinctive = text.length >= 24 || text.split(' ').length >= 3
  const generalLink = (s: Place) => s.routeOnly && !s.lines && !s.symbol && !s.section && !s.pointer
  for (const row of rows) {
    if (row.id === id) continue
    if (row.sameText && distinctive) sameText ??= row.id
    for (const saved of row.places) {
      if (saved.lines && (!saved.currentLines || !['match', 'moved', 'route'].includes(saved.state))) continue
      const current = saved.lines ? { ...saved, lines: saved.currentLines } : saved
      if (generalLink(current)) continue
      for (const target of targets) {
        if (generalLink(target)) continue
        if (samePlace(current, target)) {
          if (row.sameText) return row.id + ' (same text and place)'
          exact ??= row.id
        } else if (overlaps(current, target)) overlap ??= row.id
      }
    }
  }
  if (sameText) return sameText + ' (same text)'
  if (exact) return exact + ' (same place)'
  if (overlap) return overlap + ' (overlapping places)'
}

export async function editAnnotation(p: Project, raw: Record<string, unknown>, worker = false) {
  if (!p.store.nativeRecords || p.problem) throw Error('Choose a configured project.')
  const { annotation: id, places = [], detach = [], replacement, revision, action, ...rest } = raw
  if (typeof id === 'string' && chatId(id)) throw Error('Edit this annotation in the global chat folder.')
  if (!p.working?.session) throw Error('A session identity is required to edit records.')
  if (worker && (id !== 'new' || raw.places !== undefined || raw.detach !== undefined || action === 'delete'))
    throw Error('Only main manages annotation places.')
  const remove = action === 'delete'
  if (
    typeof id !== 'string' ||
    Object.keys(rest).some(k => rest[k] !== undefined) ||
    typeof action !== 'string' ||
    !['annotate', 'prepare', 'delete'].includes(action) ||
    !Array.isArray(places) ||
    !Array.isArray(detach) ||
    (replacement !== undefined && typeof replacement !== 'string')
  )
    throw Error('Use annotation with prepare, annotate or delete.')
  if (remove && (id === 'new' || replacement !== undefined || places.length || detach.length))
    throw Error('Delete an annotation with its ID and revision alone.')
  if (action !== 'prepare' && (typeof revision !== 'string' || !revision))
    throw Error('Supply the prepared revision or the current revision for deletion.')
  if (remove && storedRevision(String(revision)) === undefined) throw Error('Invalid record revision. Read the current annotation.')
  const existing = id === 'new' ? undefined : (await annotationSelection(p, { projection: 'full', filter: { annotation: id } }))[0]
  if (id !== 'new' && !existing) throw Error(unavailable)
  if (
    action === 'prepare' &&
    ((existing && replacement !== undefined) || detach.length || revision !== undefined) &&
    (!existing || existing.revision !== (typeof revision === 'string' ? storedRevision(revision) : undefined))
  )
    throw Error('Reread the annotation, merge any changes and pass its current revision (r-) to prepare a replacement or detach.')
  const targets = places.map(item => place(p, item))
  if (!(await placeReader(p)(targets.map(target => target.path))))
    throw Error('Choose a shared knowledge record, glossary or a visible project source.')
  if (action !== 'prepare') {
    const kept = await keepRecordsOut(p)
    if ('deny' in kept) throw Error(kept.deny)
  }
  let result
  try {
    result = await archiveCall<{ id: string; revision?: string; removed?: boolean; places?: unknown; lostEvidence?: string[] }>(p, {
      action: action === 'prepare' ? 'annotation-preview' : 'annotation-save',
      settings: p.settingsText,
      origin: worker ? 'Worker' : 'Main',
      session: p.working?.session,
      channel: p.activityChannel,
      id,
      previous: existing?.revision,
      places: targets,
      detach,
      replacement,
      remove,
      revision: remove ? storedRevision(String(revision)) : revision,
    })
    if (
      action !== 'prepare' &&
      (!/^#[1-9]\d*$/.test(result.id) ||
        (id !== 'new' && result.id !== id) ||
        (remove ? result.removed !== true : !result.revision?.startsWith('r-') || !Number.isInteger(result.places)))
    )
      throw Error('Invalid archive receipt.')
  } catch (error) {
    if (action === 'prepare') throw error
    const code = (error as { code?: string })?.code
    if (code === 'ARCHIVE_NOT_STARTED') throw error
    const lookup =
      targets[0]?.path === GLOSSARY
        ? 'shift_read(annotation="at", name="glossary")'
        : targets[0] && internal(targets[0].path)
          ? 'shift_read(annotation="at", name=' + JSON.stringify(placeLabel(p, targets[0].path)) + ')'
          : targets.length
            ? 'shift_read(annotation="at", path=' + JSON.stringify(targets[0]!.path) + ')'
            : 'shift_read(annotation="annotations")'
    const check =
      id === 'new'
        ? 'Check existing annotations with ' + lookup + '. Compare the text and all places before creating another mark.'
        : 'Read ' +
          id +
          ' again and check the intended change.' +
          (detach.length ? ' Locate the intended place again before detaching.' : '')
    if (code === 'ANNOTATION_CONFLICT' || code === 'ANNOTATION_REJECTED') {
      const reason = code === 'ANNOTATION_CONFLICT' ? 'The request or stored state changed.' : (error as Error).message
      const advice = id === 'new' ? 'If a previous reply was lost or a similar mark may exist, check first. ' + check : check
      const retry =
        remove || (id === 'new' && code === 'ANNOTATION_REJECTED')
          ? ''
          : ' Prepare again with the final text and places. Repeat those exact edits with the new revision.'
      throw Error('Edit rejected. ' + reason + ' ' + advice + retry)
    }
    const retry =
      id === 'new'
        ? 'Retry the identical annotate call with the same revision. Before preparing another creation, check what was saved. '
        : ''
    throw Error('Save outcome unknown. ' + retry + check + ' Stop if unsure.\n' + String(error), { cause: error })
  }
  if (action === 'prepare' && Array.isArray(result.places)) {
    const advice = result.lostEvidence ? [evidenceWarning(result.lostEvidence)] : []
    delete result.lostEvidence
    const after = result.places.length
    // The index counts distinct paths. The preview applies each addition
    // and numbered removal exactly once, even within one source file.
    const before = after - targets.length + detach.length
    if (after > Math.max(5, before)) advice.push(expansion(before, after))
    if (existing && targets.some(t => visibleSkill(p, t.path)) && !existing.paths.some(path => visibleSkill(p, path)))
      advice.push('Readers without this skill will lose access to the entire annotation. Keep shared advice separate if needed.')
    if ((id === 'new' || after > before) && (targets.length || replacement)) {
      const match = typeof replacement === 'string' ? relatedText(replacement) : ''
      const rows = await summaries(p, undefined, match)
      const other = relatedMark(rows, id, targets, match)
      if (other) advice.push('Related mark ' + other + '. Extend it for the same question. Keep different questions separate.')
    }
    if (advice.length) Object.assign(result, { advice: advice.join(' ') })
  }
  if (result.revision) result.revision = agentRevision(result.revision)
  return JSON.stringify(result, (_key, value) => {
    if (typeof value?.path === 'string' && (value.path === GLOSSARY || internal(value.path))) {
      const { path: _path, ...selection } = value
      return { name: placeLabel(p, value.path), ...selection }
    }
    return value
  })
}

export async function annotationMap(p: Project) {
  const { rows, here }: { rows: IndexRow[]; here: boolean } = p.store.nativeRecords
    ? await listedAnnotations(p)
    : {
        here: false,
        rows: (await readKnowledge(p))
          .filter(item => /^[1-9]\d*\.md$/.test(item.name))
          .map(item => ({ id: '#' + item.name.slice(0, -3), text: item.text, revision: '', places: [] })),
      }
  const locations = new Map(rows.filter(row => !chatId(row.id)).map(row => [row.id, row.places.map(place => place.path)]))
  const marks = rows
    .sort((a, b) => Number(b.places.some(pendingPlace)) - Number(a.places.some(pendingPlace)) || compareNotes(a.id, b.id))
    .map(row => annotationLine(p, row))
  if (here) marks.unshift(CHAT_NOTICE)
  return { marks, locations }
}

export async function pendingAnnotations(p: Project) {
  const ids = (await selectedAnnotations(p, 'review')).map(row => row.id)
  if (!ids.length) return ''
  const list = ids.join(', ')
  const summary = 'Annotations to review: ' + ids.length + (list.length <= 80 ? ' (' + list + ')' : '')
  return summary + '. Inspect with shift_read(annotation="' + (ids.length === 1 ? ids[0] : 'review') + '").'
}
