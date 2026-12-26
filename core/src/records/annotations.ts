import { sourceAccess, workerAccess } from '../documents/access'
import { GLOSSARY, KNOWLEDGE, NAMES } from '../layout'
import { isInside, normalize, stripDotPrefix } from '../paths'
import { archiveCall, hasArchive } from '../project/archive'
import type { Project } from '../project/load'
import { keepRecordsOut } from '../project/privacy'
import { knowledgeFile, recordLabel } from './names'
import { expansion, overlaps } from './places'

export type AnnotationEntry = { id: string; revision: string; paths: string[] }
type Place = { path: string; lines?: string; section?: string; symbol?: string; pointer?: string }
type Located = Place & { state: string; currentLines?: string }
type Annotation = { id: string; revision: string; text: string; places: Located[] }
const unavailable = 'Annotation unavailable.'
const internal = (path: string) => path.startsWith(KNOWLEDGE + '/')

function annotationContext(p: Project) {
  return { settings: p.settingsText }
}

function placeAccess(p: Project) {
  const shared = workerAccess(p)
  const source = sourceAccess(p)
  return (path: string) => {
    if (path === GLOSSARY) return shared(GLOSSARY, false)
    return internal(path) ? shared(path) : source([{ path }])
  }
}

function placeLabel(_p: Project, path: string) {
  return path === GLOSSARY ? 'glossary' : recordLabel(path)
}

async function visible(p: Project) {
  if (!p.store.nativeRecords || p.problem || !p.settings.enabled) return []
  if (p.working) await p.working.all()
  const index = p.working
    ? p.working.annotations
    : (await hasArchive(p))
      ? await archiveCall<AnnotationEntry[]>(p, { action: 'annotation-index' })
      : []
  const allowed = placeAccess(p)
  const result: AnnotationEntry[] = []
  for (const item of index) {
    // A common caption can name any of its places. Hide the whole mark if
    // one lies outside the shared view, even when its other places match.
    let ok = true
    for (const path of item.paths)
      if (!(await allowed(path))) {
        ok = false
        break
      }
    if (ok) result.push(item)
  }
  return result
}

export async function annotations(p: Project, id?: string, path?: string) {
  const selected = (await visible(p)).filter(row => (!id || row.id === id) && (!path || row.paths.includes(path)))
  if (id && !selected.length) throw Error(unavailable)
  if (!selected.length) return []
  return archiveCall<Annotation[]>(p, { action: 'annotation-report', ...annotationContext(p), selected })
}

function place(raw: unknown): Place {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Choose a place by project path, knowledge name or glossary.')
  const { path, name, lines, section, symbol, pointer, ...rest } = raw as Record<string, unknown>
  if (Object.keys(rest).length || (path === undefined) === (name === undefined)) throw Error('Choose one path or name per place.')
  const glossary = name === 'glossary'
  if (glossary && (symbol !== undefined || pointer !== undefined)) throw Error('Choose a glossary term, lines or the whole glossary.')
  const file = glossary ? NAMES.glossary : typeof name === 'string' ? knowledgeFile(name) : undefined
  if (name !== undefined && !file) throw Error('Choose a knowledge name or glossary.')
  const target = file ? '.shift/' + file : path
  if (typeof target !== 'string' || (!file && (internal(target) || target === GLOSSARY)))
    throw Error('Use name for knowledge or the glossary.')
  const fields = { lines, section, symbol, pointer }
  if (Object.values(fields).some(value => value !== undefined && (typeof value !== 'string' || !value.trim())))
    throw Error('Expected a nonempty place selector.')
  return { path: target, ...fields } as Place
}

function label(p: Project, row: Located) {
  const path = placeLabel(p, row.path)
  const location = row.section ?? row.symbol ?? row.pointer
  return (
    path + (location ? ' → ' + location : '') + (row.currentLines ? ' L' + row.currentLines : row.lines ? ' (was L' + row.lines + ')' : '')
  )
}
export async function annotationNotice(p: Project, path: string, range?: import('./sources').ReadRange | import('./sources').ReadRange[]) {
  const selected = range ? (Array.isArray(range) ? range : [range]) : []
  const rows = await annotations(p, undefined, path).catch(() => null)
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
    .map(row => row.id + (row.places.some(pending) ? ' (review)' : ''))
  return ids.length ? '[Annotations: ' + ids.join(', ') + ']\n\n' : ''
}

const pending = (row: Located) => !['match', 'moved'].includes(row.state)
export function annotationLine(p: Project, item: Annotation) {
  const issues = item.places.filter(pending)
  const details = item.places.map(row => label(p, row) + (pending(row) ? ' [' + row.state + ']' : ''))
  return (
    '- ' +
    item.id +
    (issues.length ? ' · review' : '') +
    (item.text ? ' ' + item.text : '') +
    (details.length ? ' — ' + details.join(' · ') : '')
  )
}

type Selection = 'review' | 'at'

async function selectedAnnotations(p: Project, selection: Selection, path?: string) {
  if (p.problem || !p.settings.enabled || !p.store.nativeRecords) throw Error('Annotation check unavailable.')
  const rows = await annotations(p, undefined, path)
  return rows.filter(row => selection === 'at' || row.places.some(pending)).sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
}

function summaryLine(p: Project, row: Annotation) {
  const text = annotationLine(p, row)
  if (text.length <= 1200) return text
  const issue = row.places.find(pending)
  const lead = issue ?? row.places[0]!
  const short = (s: string) => (s.length <= 400 ? s : s.slice(0, 396).replace(/[\uD800-\uDBFF]$/, '') + '…')
  return [
    '- ' + row.id,
    issue && 'review',
    short(row.text),
    short(label(p, lead)) + ' [' + lead.state + ']',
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
  if (after !== undefined && (typeof after !== 'string' || !/^#[1-9]\d*$/.test(after) || !Number.isSafeInteger(Number(after.slice(1)))))
    throw Error('Continue after a positive annotation ID, e.g. "#19".')
  const start = typeof after === 'string' ? Number(after.slice(1)) : 0
  const rows = await selectedAnnotations(p, selection, file)
  const items: { id: string; review: boolean; line: string }[] = []
  let length = 0
  let next: string | undefined
  for (const row of rows) {
    if (Number(row.id.slice(1)) <= start) continue
    const line = summaryLine(p, row)
    if (items.length === 10 || length + line.length > 4000) {
      next = items[items.length - 1]!.id
      break
    }
    items.push({ id: row.id, review: row.places.some(pending), line })
    length += line.length + 1
  }
  return { total: rows.length, review: rows.filter(row => row.places.some(pending)).length, items, next }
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

export async function readAnnotations(p: Project, id: string) {
  const rows = await annotations(p, id === 'annotations' ? undefined : id)
  if (id === 'annotations') return rows.map(item => annotationLine(p, item)).join('\n') || 'No annotations.'
  const row = rows[0]!
  return [row.id + ' ' + row.revision, row.text, ...row.places.map((item, i) => i + 1 + '. ' + label(p, item) + ' · ' + item.state)]
    .filter(Boolean)
    .join('\n')
}

export async function editAnnotation(p: Project, raw: Record<string, unknown>) {
  if (!p.store.nativeRecords || p.problem) throw Error('Choose a configured project.')
  const { annotation: id, places = [], detach = [], replacement, revision, action, ...rest } = raw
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
  const existing = id === 'new' ? undefined : (await visible(p)).find(row => row.id === id)
  if (id !== 'new' && !existing) throw Error(unavailable)
  if (action === 'prepare' && (detach.length || revision !== undefined) && (!existing || existing.revision !== revision))
    throw Error('Read the annotation and pass its current revision to prepare a detach.')
  const targets = places.map(place)
  const allowed = placeAccess(p)
  for (const target of targets)
    if (!(await allowed(target.path))) throw Error('Choose a shared knowledge record, glossary or a visible project source.')
  if (action !== 'prepare') {
    const kept = await keepRecordsOut(p)
    if ('deny' in kept) throw Error(kept.deny)
  }
  let result
  try {
    result = await archiveCall<{ id: string; revision?: string; removed?: boolean; places?: unknown }>(p, {
      action: action === 'prepare' ? 'annotation-preview' : 'annotation-save',
      ...annotationContext(p),
      id,
      previous: existing?.revision,
      places: targets,
      detach,
      replacement,
      remove,
      revision,
    })
    if (
      action !== 'prepare' &&
      (!/^#[1-9]\d*$/.test(result.id) ||
        (id !== 'new' && result.id !== id) ||
        (remove ? result.removed !== true : !result.revision?.startsWith('n-') || !Number.isInteger(result.places)))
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
    const advice: string[] = []
    const before = existing?.paths.length ?? 0
    const after = result.places.length
    if (after > Math.max(5, before)) advice.push(expansion(before, after))
    if ((id === 'new' || after > before) && (targets.length || replacement)) {
      const normalize = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ')
      const caption = typeof replacement === 'string' ? normalize(replacement) : ''
      const rows = await annotations(p)
      const other =
        rows.find(
          row =>
            row.id !== id &&
            row.places.some(s => {
              if (!s.lines) return targets.some(t => overlaps(t, s))
              if (!s.currentLines || !['match', 'moved'].includes(s.state)) return false
              return targets.some(t => overlaps(t, { ...s, lines: s.currentLines }))
            }),
        ) ??
        (caption && rows.find(row => row.id !== id && normalize(row.text) === caption))
      if (other) advice.push('Related mark ' + other.id + '. Extend it for the same question. Keep different questions separate.')
    }
    if (advice.length) Object.assign(result, { advice: advice.join(' ') })
  }
  return JSON.stringify(result, (_key, value) => {
    if (typeof value?.path === 'string' && (value.path === GLOSSARY || internal(value.path))) {
      const { path: _path, ...selection } = value
      return { name: placeLabel(p, value.path), ...selection }
    }
    return value
  })
}

export async function annotationMap(p: Project) {
  const rows = await annotations(p)
  const locations = new Map(rows.map(row => [row.id, row.places.map(place => place.path)]))
  const marks = rows
    .sort((a, b) => Number(b.places.some(pending)) - Number(a.places.some(pending)) || Number(a.id.slice(1)) - Number(b.id.slice(1)))
    .map(row => annotationLine(p, row))
  return { marks, locations }
}

export async function pendingAnnotations(p: Project) {
  const ids = (await selectedAnnotations(p, 'review')).map(row => row.id)
  if (!ids.length) return ''
  const list = ids.join(', ')
  const summary = 'Annotations to review: ' + ids.length + (list.length <= 80 ? ' (' + list + ')' : '')
  return summary + '. Inspect with shift_read(annotation="' + (ids.length === 1 ? ids[0] : 'review') + '").'
}

export async function annotationChanges(
  p: Project,
  previous: Record<string, boolean | string> | undefined,
  next: Record<string, boolean | string>,
  lines: string[],
) {
  const recovered: string[] = []
  const state = (value: string) => (value === 'moved' ? 'match' : value)
  for (const item of await annotations(p)) {
    const { id, revision, places } = item
    const states = places.map(r => state(r.state))
    const signature = JSON.stringify([revision, ...states])
    next[id] = signature
    if (!previous || previous[id] === signature) continue
    // Stored observations can still distinguish a move from a match. Neither
    // changes the advice, even while a different place is awaiting review.
    const prior = previous[id]
    const [oldRevision, ...before]: string[] = typeof prior === 'string' ? JSON.parse(prior) : []
    const edited = oldRevision !== revision
    if (!edited && before.length === states.length && before.every((value, i) => state(value) === states[i])) continue
    const issues = places.filter(pending)
    const change = !oldRevision ? 'new annotation' : edited ? 'annotation updated' : ''
    if (issues.length) {
      const targets = issues.map(r => label(p, r) + ' (' + r.state + ')').join(', ')
      lines.push(id + ' — ' + (change ? change + '. Check ' : 'check ') + targets + '.')
    } else if (change) lines.push(id + ' — ' + change + '.')
    else recovered.push(id)
  }
  if (previous)
    for (const id of Object.keys(previous)) if (id.startsWith('#') && !next[id]) lines.push(id + ' — annotation no longer available.')
  return recovered
}
