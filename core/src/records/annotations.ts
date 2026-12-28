import { sourceAccess, workerAccess } from '../documents/access'
import { GLOSSARY, KNOWLEDGE, NAMES } from '../layout'
import { isInside, normalize, stripDotPrefix } from '../paths'
import { archiveCall, hasArchive } from '../project/archive'
import type { Project } from '../project/load'
import { keepRecordsOut } from '../project/privacy'
import { readKnowledge } from '../project/store'
import { knowledgeFile, recordLabel } from './names'
import { expansion, overlaps } from './places'
import { agentRevision, storedRevision } from './revisions'
import { skillContext, type SkillFile, skillLocation, type SkillView, visibleSkill } from './skills'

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

function placeLabel(p: Project, path: string) {
  const skill = visibleSkill(p, path)
  if (skill) return skill.name + '/' + path.split('/').slice(2).join('/')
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
  const global = (p.skills?.notes ?? []).filter(row => (!id || row.id === id) && (!path || row.places.some(target => target.path === path)))
  if (id?.startsWith('G#')) {
    if (global.length !== 1) throw Error(unavailable)
    return global
  }
  const selected = (await visible(p)).filter(row => (!id || row.id === id) && (!path || row.paths.includes(path)))
  if (id && !selected.length) throw Error(unavailable)
  if (!selected.length) return global
  return [...(await archiveCall<Annotation[]>(p, { action: 'annotation-report', ...annotationContext(p), selected })), ...global]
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

const pending = (row: Located) => !['match', 'moved', 'route'].includes(row.state) || (!row.routeOnly && row.check !== 'match')
function caption(item: Annotation) {
  const first = item.text
    .split(/\r?\n/)
    .map(v => v.trim().replace(/^#{1,6}\s+/, ''))
    .filter(Boolean)
  const summary = first[0] ? (item.text.trimStart().startsWith('#') ? first.slice(0, 2).join(' — ') : first[0]) : ''
  return summary.length > 240 ? summary.slice(0, 236).replace(/[\uD800-\uDBFF]$/, '') + '…' : summary
}
export function annotationLine(p: Project, item: Annotation) {
  const reason = caption(item) || (item.places[0] ? label(p, item.places[0]) : '')
  const skill = item.places.map(place => visibleSkill(p, place.path)).find(Boolean)
  const scope = skill ? skill.name + ' [' + (item.id.startsWith('G#') ? 'global' : 'project') + '] · ' : ''
  return '- ' + item.id + ' ' + scope + (item.places.some(pending) ? '· review ' : '') + reason
}

function compareNotes(a: string, b: string) {
  const order = Number(a.startsWith('G')) - Number(b.startsWith('G'))
  if (order) return order
  const n = BigInt(a.split('#')[1]!),
    m = BigInt(b.split('#')[1]!)
  return n > m ? 1 : n < m ? -1 : 0
}

type Selection = 'review' | 'at'

async function selectedAnnotations(p: Project, selection: Selection, path?: string) {
  if (p.problem || !p.settings.enabled || !p.store.nativeRecords) throw Error('Annotation check unavailable.')
  const rows = await annotations(p, undefined, path)
  return rows.filter(row => selection === 'at' || row.places.some(pending)).sort((a, b) => compareNotes(a.id, b.id))
}

function summaryLine(p: Project, row: Annotation) {
  const text = annotationLine(p, row)
  const issue = row.places.find(item => !['match', 'moved', 'route'].includes(item.state)) ?? row.places.find(pending)
  if (!issue) return text
  const reason =
    issue.state === 'match' || issue.state === 'moved' ? (issue.ownerState === 'changed' ? 'claim changed' : issue.check) : issue.state
  const line = text + ' — ' + label(p, issue) + ' [' + reason + ']'
  if (line.length <= 1200) return line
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
  return [
    row.id + ' ' + agentRevision(row.revision),
    row.text,
    ...row.places.map(
      (item, i) =>
        i +
        1 +
        '. ' +
        label(p, item) +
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

export async function editAnnotation(p: Project, raw: Record<string, unknown>, worker = false) {
  if (!p.store.nativeRecords || p.problem) throw Error('Choose a configured project.')
  const { annotation: id, places = [], detach = [], replacement, revision, action, ...rest } = raw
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
  const existing = id === 'new' ? undefined : (await visible(p)).find(row => row.id === id)
  if (id !== 'new' && !existing) throw Error(unavailable)
  if (
    action === 'prepare' &&
    (detach.length || revision !== undefined) &&
    (!existing || existing.revision !== (typeof revision === 'string' ? storedRevision(revision) : undefined))
  )
    throw Error('Read the annotation and pass its current revision to prepare a detach.')
  const targets = places.map(item => place(p, item))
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
      origin: worker ? 'Worker' : 'Main',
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
  const rows: Annotation[] = p.store.nativeRecords
    ? await annotations(p)
    : (await readKnowledge(p))
        .filter(item => /^[1-9]\d*\.md$/.test(item.name))
        .map(item => ({ id: '#' + item.name.slice(0, -3), text: item.text, revision: '', places: [] }))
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

export async function attachSkills(p: Project, entries: readonly SkillFile[]) {
  p.skills = undefined
  if (!entries.length || p.problem || (p.started && !p.settings.enabled) || !p.store.archive) return
  try {
    const result = await archiveCall<SkillView>(p, { action: 'skill-view', skills: entries })
    if (!Array.isArray(result.skills) || !result.skills.length) return
    p.skills = result
    const allowed = sourceAccess(p)
    const notes = []
    const withheld = new Set<string>()
    for (const note of result.notes) {
      if (await allowed(note.places)) notes.push(note)
      else withheld.add(note.id)
    }
    p.skills = { ...result, notes, withheld }
  } catch {
    p.skills = undefined
    // A missing client catalog must not prevent a prompt or guess a skill.
  }
}

// The session block stays fixed. Build the skill rows separately after
// the client has resolved visibility, even if the ordinary map was cached.
export async function skillRows(p: Project) {
  const view = p.skills
  if (!view) return
  if (!p.started || !p.working || !(await hasArchive(p))) return view
  const index = await archiveCall<AnnotationEntry[]>(p, { action: 'annotation-index' })
  const allowed = placeAccess(p)
  const selected = []
  for (const item of index) {
    if (!item.paths.some(path => visibleSkill(p, path))) {
      view.withheld?.add(item.id)
      continue
    }
    if ((await Promise.all(item.paths.map(allowed))).every(Boolean)) selected.push(item)
    else view.withheld?.add(item.id)
  }
  if (!selected.length) return view
  const local = await archiveCall<Annotation[]>(p, { action: 'annotation-report', ...annotationContext(p), selected })
  return { ...view, notes: [...view.notes, ...local] }
}

// A saved caption may refer to a file which has since been detached.
// Replaying it requires access to both the old and current selections.
export function skillAccess(p: Project, view: SkillView) {
  const allowed = placeAccess(p)
  return async (id: string, paths: string[]) => {
    if (view.withheld?.has(id)) return false
    if (!id) return !!view.notes.length
    for (const path of paths) {
      if (id.startsWith('G#') && visibleSkill(p, path)?.scope !== 'global') return false
      if (!(await allowed(path))) return false
    }
    return true
  }
}

// Some hosts disclose a path only when the skill is actually used.
export async function openedSkill(p: Project, entry: SkillFile) {
  await attachSkills(p, [entry])
  if (!p.skills) return ''
  const view = await skillRows(p)
  if (!view) return ''
  const shared = skillContext(p.skills)
  return [shared, ...view.notes.filter(row => row.id.startsWith('#')).map(row => annotationLine(p, row) + '\n' + row.text)]
    .filter(Boolean)
    .join('\n\n')
}
