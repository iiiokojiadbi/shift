import type { Project } from '../project/load'
import { annotationRows, chatRows } from './annotation-reader'
import type { Annotation } from './annotations'
import { chatId } from './chat'
import { recordLabel } from './names'
import { visibleSkill } from './skills'

export type Neighborhood = { annotation?: string; path?: string; place?: string }

// The caller supplies the complete visible marks. No numbers or placeholder
// nodes are allocated for unreadable places. The same edge serves both lookups.
function neighborhood(rows: Pick<Annotation, 'id' | 'places'>[], query: Neighborhood = {}, project?: Project) {
  const nodes = new Map<
    string,
    { id: string; kind: 'annotation' | 'place'; scope: 'global' | 'project'; path?: string; selector?: string; skill?: string }
  >()
  const edges = []
  for (const row of rows) {
    if (query.annotation && query.annotation !== row.id) continue
    const targets = row.places.filter(t => (!query.path || query.path === t.path) && (!query.place || query.place === t.placeId))
    if (!targets.length && (query.path || query.place)) continue
    const scope = row.id.startsWith('#') ? 'project' : 'global'
    nodes.set(row.id, { id: row.id, kind: 'annotation', scope })
    for (const target of targets) {
      const { edgeId, placeId, path, symbol, pointer, section, lines, currentLines, note, claim, routeOnly, focus, state, check } = target
      const skill = project && visibleSkill(project, path)
      if (!nodes.has(placeId))
        nodes.set(placeId, {
          id: placeId,
          kind: 'place',
          scope: skill?.scope ?? scope,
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
  const { annotation, place, path } = query
  const chatOnly = annotation?.startsWith('C#') || place?.startsWith('C:')
  const rows = chatOnly ? [] : await annotationRows(p, { projection: 'graph', graph: query })
  if (path === undefined && (annotation === undefined || chatId(annotation)) && (place === undefined || place.startsWith('C:'))) {
    const graph = { annotation: annotation?.slice(1), place: place?.slice(2) }
    const shared = await chatRows(p, { projection: 'graph', graph })
    for (const row of shared.rows) {
      // A place is scoped to its archive even when paths and selectors match.
      for (const target of row.places) {
        target.placeId = 'C:' + target.placeId
        target.edgeId = 'C:' + target.edgeId
      }
      rows.push(row)
    }
  }
  return neighborhood(rows, query, p)
}
