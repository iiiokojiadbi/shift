import { sourceAccess, workerAccess } from '../documents/access'
import { KNOWLEDGE } from '../layout'
import { archiveCall, hasArchive } from '../project/archive'
import type { Project } from '../project/load'
import { keepRecordsOut } from '../project/privacy'
import { knowledgeFile, recordLabel } from './names'

export type AnnotationEntry = { id: string; revision: string; paths: string[] }
type Place = { path: string; lines?: string; section?: string; symbol?: string; pointer?: string }
type Located = Place & { state: string; currentLines?: string }
type Annotation = { id: string; revision: string; text: string; places: Located[] }
const unavailable = 'Annotation unavailable.'
const internal = (path: string) => path.startsWith(KNOWLEDGE + '/')

async function visible(p: Project) {
  if (!p.store.nativeRecords || p.problem || !p.settings.enabled) return []
  if (p.working) await p.working.all()
  const index = p.working
    ? p.working.annotations
    : (await hasArchive(p))
      ? await archiveCall<AnnotationEntry[]>(p, { action: 'annotation-index' })
      : []
  const shared = workerAccess(p)
  const source = sourceAccess(p)
  const result: AnnotationEntry[] = []
  for (const item of index) {
    // A common caption can name any of its places. Hide the whole mark if
    // one lies outside the shared view, even when its other places match.
    let ok = true
    for (const path of item.paths)
      if (!(await (internal(path) ? shared(path) : source([{ path }])))) {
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
  return archiveCall<Annotation[]>(p, { action: 'annotation-report', working: !!p.working, settings: p.settingsText, selected })
}

function place(p: Project, raw: unknown): Place {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Choose a place with path or knowledge name.')
  const { path, name, lines, section, symbol, pointer, ...rest } = raw as Record<string, unknown>
  if (Object.keys(rest).length || (path === undefined) === (name === undefined)) throw Error('Choose one path or knowledge name per place.')
  const file = typeof name === 'string' ? knowledgeFile(name) : undefined
  if (name !== undefined && !file) throw Error('Choose a knowledge name.')
  const target = file ? '.shift/' + file : path
  if (typeof target !== 'string' || (!file && internal(target))) throw Error('Use name for knowledge.')
  const fields = { lines, section, symbol, pointer }
  if (Object.values(fields).some(value => value !== undefined && (typeof value !== 'string' || !value.trim())))
    throw Error('Expected a nonempty place selector.')
  return { path: target, ...fields } as Place
}

function label(p: Project, row: Located) {
  const path = recordLabel(row.path, p.settings.files)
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
  const targets = places.map(row => place(p, row))
  const shared = workerAccess(p)
  const source = sourceAccess(p)
  for (const target of targets)
    if (!(await (internal(target.path) ? shared(target.path) : source([target]))))
      throw Error('Choose a shared knowledge record or a visible project source.')
  if (action !== 'prepare') {
    const kept = await keepRecordsOut(p, 'history')
    if ('deny' in kept) throw Error(kept.deny)
  }
  const result = await archiveCall(p, {
    action: action === 'prepare' ? 'annotation-preview' : 'annotation-save',
    working: !!p.working,
    settings: p.settingsText,
    id,
    previous: existing?.revision,
    places: targets,
    detach,
    replacement,
    remove,
    revision,
  })
  return JSON.stringify(result, (key, value) =>
    key === 'path' && typeof value === 'string' && internal(value) ? recordLabel(value, p.settings.files) : value,
  )
}

// Keep long lists out of startup. The explicit map still contains every row.
export async function annotationMap(p: Project, session: boolean, contextOnly?: boolean, assets: string[] = []) {
  const rows = await annotations(p)
  const locations = new Map(rows.map(row => [row.id, row.places.map(place => place.path)]))
  const marks = rows
    .sort((a, b) => Number(b.places.some(pending)) - Number(a.places.some(pending)) || Number(a.id.slice(1)) - Number(b.id.slice(1)))
    .map(row => annotationLine(p, row))
  const files = assets.map(path => '- File `' + path + '`')
  const complete = [...marks, ...files].join('\n')
  let remaining = session ? 4000 : Infinity
  function group(title: string, entries: string[]) {
    if (!entries.length) return ''
    const visible = []
    for (const line of entries) {
      if (line.length > remaining) continue
      visible.push(line)
      remaining -= line.length + 1
    }
    if (visible.length < entries.length)
      visible.push(
        entries.length - visible.length + ' more. ' + (contextOnly ? 'Ask the main agent.' : 'Use shift_read(name="map", missing="*").'),
      )
    return ['## ' + title, '', ...visible].join('\n')
  }
  return { text: [group('Annotations', marks), group('Assets', files)].filter(Boolean).join('\n\n'), complete, locations }
}

export async function annotationChanges(
  p: Project,
  previous: Record<string, boolean | string> | undefined,
  next: Record<string, boolean | string>,
  lines: string[],
) {
  for (const item of await annotations(p)) {
    const { id, revision, places } = item
    const signature = JSON.stringify([revision, ...places.map(r => r.state)])
    next[id] = signature
    if (!previous || previous[id] === signature) continue
    const issues = places.filter(pending)
    lines.push(
      issues.length
        ? id +
            ' — check ' +
            issues.map(r => label(p, r) + ' (' + r.state + ')').join(', ') +
            '. ' +
            (places.length - issues.length) +
            ' other places match.'
        : id + (previous[id] ? ' — annotation updated or sources match again.' : ' — new annotation.'),
    )
  }
  if (previous)
    for (const id of Object.keys(previous)) if (id.startsWith('#') && !next[id]) lines.push(id + ' — annotation no longer available.')
}
