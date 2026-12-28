// Filter whole annotations before fetching content. Saved shifts call the
// same reader with the places captured when the snapshot was created.
import { sourceAccess, workerAccess } from '../documents/access'
import { GLOSSARY } from '../layout'
import { archiveCall, hasArchive } from '../project/archive'
import type { Project } from '../project/load'
import type { Annotation, AnnotationEntry, AnnotationSummary } from './annotations'
import type { Neighborhood } from './graph'
import { type SkillFile, type SkillView, visibleSkill } from './skills'

export function placeReader(p: Project) {
  const source = sourceAccess(p),
    shared = workerAccess(p)
  return async (paths: readonly string[]) => {
    for (const path of paths) if (!(path === GLOSSARY ? await shared(path, false) : await source([{ path }]))) return false
    return true
  }
}

export async function visibleAnnotations(p: Project, index: AnnotationEntry[], withheld?: Set<string>) {
  const allowed = placeReader(p)
  const rows = []
  for (const row of index) {
    if (await allowed(row.paths)) rows.push(row)
    else withheld?.add(row.id)
  }
  return rows
}

type Selection = { annotation?: string; path?: string; skills?: boolean; paths?: ReadonlySet<string> }
type Query =
  | { projection: 'full'; filter?: Selection }
  | { projection: 'summary'; filter?: Selection; match?: string }
  | { projection: 'graph'; graph: Neighborhood }
type Results = { full: Annotation; summary: AnnotationSummary; graph: Pick<Annotation, 'id' | 'places'> }

export async function annotationSelection(p: Project, query: Query) {
  if (!p.store.nativeRecords || p.problem || !p.started || !p.settings.enabled) return []
  if (query.projection !== 'graph' && !query.filter && p.working) return p.working.index()
  if (!(await hasArchive(p))) return []
  // Passage warnings reflect the current places, even when a map or an
  // earlier tool already loaded a working snapshot on this project.
  const paths = query.projection === 'graph' ? undefined : query.filter?.paths
  const selection = query.projection === 'graph' ? { graph: query.graph } : { filter: paths ? { paths: [...paths] } : query.filter }
  const rows = await archiveCall<AnnotationEntry[]>(p, { action: 'annotation-index', ...selection })
  const filter = query.projection === 'graph' ? query.graph : query.filter
  if (
    rows.some(
      row =>
        (filter?.annotation !== undefined && row.id !== filter.annotation) ||
        (filter?.path !== undefined && !row.paths.includes(filter.path)),
    )
  )
    throw Error('Reload the matching archive runtime before reading annotations.')
  if (query.projection !== 'graph' && query.filter?.skills) {
    const scoped = []
    for (const row of rows) {
      if (row.paths.some(path => visibleSkill(p, path))) scoped.push(row)
      else p.skills?.withheld.add(row.id)
    }
    return visibleAnnotations(p, scoped, p.skills?.withheld)
  }
  return visibleAnnotations(p, paths ? rows.filter(row => row.paths.some(path => paths.has(path))) : rows)
}

export async function attachSkills(p: Project, entries: readonly SkillFile[]) {
  p.skills = undefined
  if (!entries.length || p.problem || (p.started && !p.settings.enabled) || !p.store.archive) return
  try {
    const result = await archiveCall<Pick<SkillView, 'skills' | 'index'>>(p, { action: 'skill-view', skills: entries })
    if (!result.skills.length) return
    const withheld = new Set<string>()
    p.skills = { ...result, withheld }
    p.skills.index = await visibleAnnotations(p, result.index, withheld)
  } catch {
    p.skills = undefined
    // A missing client catalog must not prevent a prompt or guess a skill.
  }
}

async function globalRows<Q extends Query>(p: Project, query: Q): Promise<Results[Q['projection']][]> {
  const view = p.skills
  if (!view?.index.length) return []
  const filter = query.projection === 'graph' ? query.graph : query.filter
  const paths = query.projection !== 'graph' && query.filter?.paths
  const candidates = view.index.filter(
    row =>
      (!filter?.annotation || filter.annotation === row.id) &&
      (!filter?.path || row.paths.includes(filter.path)) &&
      (!paths || row.paths.some(path => paths.has(path))),
  )
  const selected = await visibleAnnotations(p, candidates, view.withheld)
  if (!selected.length) return []
  return archiveCall(p, {
    action: 'skill-report',
    projection: query.projection,
    skills: view.skills,
    selected,
    match: query.projection === 'summary' ? query.match : undefined,
  })
}

// Keep the choice of store, visibility and projection together. Presentation
// can rank results, but callers never fetch an article to filter its places.
export async function annotationRows<Q extends Query>(p: Project, query: Q): Promise<Results[Q['projection']][]> {
  const skills = p.skills
  const filter = query.projection === 'graph' ? query.graph : query.filter
  const id = filter?.annotation
  const selected = id?.startsWith('G#') ? [] : await annotationSelection(p, query)
  const local = selected.length
    ? await archiveCall<Results[Q['projection']][]>(p, {
        action: 'annotation-report',
        settings: p.settingsText,
        projection: query.projection,
        graph: query.projection === 'graph' ? query.graph : undefined,
        match: query.projection === 'summary' ? query.match : undefined,
        selected,
      })
    : []
  const global = id?.startsWith('#') ? [] : await globalRows(p, query)
  if (skills !== p.skills) throw Error('Record access changed.')
  if (query.projection === 'graph' || query.filter?.skills) return global.concat(local)
  return local.concat(global)
}

export function summaries(p: Project, path?: string | ReadonlySet<string>, match?: string) {
  const filter = typeof path === 'string' ? { path } : path ? { paths: path } : undefined
  return annotationRows(p, { projection: 'summary', match, filter })
}
