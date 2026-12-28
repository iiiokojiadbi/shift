import { archiveCall, hasArchive } from '../project/archive'
import type { Project } from '../project/load'
import type { Annotation, AnnotationEntry } from './annotations'
import { recordLabel } from './names'
import { visibleSkill } from './skills'

export type Neighborhood = { annotation?: string; path?: string; place?: string }

// The caller supplies the complete visible marks. No numbers or placeholder
// nodes are allocated for unreadable places. The same edge serves both lookups.
export function neighborhood(rows: Pick<Annotation, 'id' | 'places'>[], query: Neighborhood = {}, project?: Project) {
  const nodes = new Map<
    string,
    { id: string; kind: 'annotation' | 'place'; scope: 'global' | 'project'; path?: string; selector?: string; skill?: string }
  >()
  const edges = []
  for (const row of rows) {
    if (query.annotation && query.annotation !== row.id) continue
    const targets = row.places.filter(t => (!query.path || query.path === t.path) && (!query.place || query.place === t.placeId))
    if (!targets.length && (query.path || query.place)) continue
    const scope = row.id.startsWith('G#') ? 'global' : 'project'
    nodes.set(row.id, { id: row.id, kind: 'annotation', scope })
    for (const target of targets) {
      const { edgeId, placeId, path, symbol, pointer, section, lines, currentLines, note, claim, routeOnly, focus, state, check } = target
      const skill = project && visibleSkill(project, path)
      if (!nodes.has(placeId))
        nodes.set(placeId, {
          id: placeId,
          kind: 'place',
          scope: skill?.scope ?? 'project',
          skill: skill?.name,
          path: skill ? path.split('/').slice(2).join('/') : recordLabel(path),
          selector: symbol ?? pointer ?? section ?? currentLines ?? lines,
        })
      edges.push({
        id: edgeId,
        scope,
        from: row.id,
        to: placeId,
        claim: claim || undefined,
        note,
        focus,
        evidence: !routeOnly,
        state,
        check: routeOnly ? undefined : check,
      })
    }
  }
  return { nodes: [...nodes.values()], edges }
}

export async function annotationGraph(p: Project, query: Neighborhood = {}) {
  if (p.problem || (p.started && !p.settings.enabled)) return { nodes: [], edges: [] }
  const rows: Pick<Annotation, 'id' | 'places'>[] = [...(p.skills?.notes ?? [])]
  if (p.working && (await hasArchive(p))) {
    const index = await archiveCall<AnnotationEntry[]>(p, { action: 'annotation-index', graph: query })
    const visible = p.working.placeReader()
    const selected = []
    for (const item of index) if (await visible(item.paths)) selected.push(item)
    if (selected.length)
      rows.push(
        ...(await archiveCall<Pick<Annotation, 'id' | 'places'>[]>(p, {
          action: 'annotation-report',
          settings: p.settingsText,
          selected,
          graph: query,
        })),
      )
  }
  return neighborhood(rows, query, p)
}
