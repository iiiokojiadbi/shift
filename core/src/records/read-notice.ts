import type { Project } from '../project/load'
import { annotationNotice } from './annotations'
import { startRoutes } from './source-map'
import { type ReadRange, type SourceNotice, sourceNotice, type SourceReport, sourceReports } from './sources'

// The resolved source, not the selector used to open it, determines the warnings.
export type ReadReports = Map<string, { text: string; rows: Promise<SourceReport[]> }>
export async function readNotice(
  project: Project,
  path: string,
  text: string,
  range?: ReadRange | ReadRange[],
  _worker = false,
  cache?: ReadReports,
  single = false,
) {
  const marks = await annotationNotice(project, path, range)
  const saved = cache?.get(path)
  const snapshot = saved?.text === text ? saved : { text, rows: sourceReports(project, path, false, text) }
  cache?.set(path, snapshot)
  const rows = await snapshot.rows.catch(() => null)
  const sources: SourceNotice = rows ? sourceNotice(project, path, text, rows, range) : { warnings: [], points: [], unavailable: true }
  const starts = rows && !range && single ? startRoutes(rows.find(row => !row.section)) : undefined
  const route = starts?.text
  if (starts) {
    sources.offered = starts.keys.size
    sources.points = sources.points.filter(item => item.section && !starts.keys.has(item.key))
  }
  return { marks, sources, route, advice: '' }
}

export function sourceInventory(project: Project, query: string | string[] = [], cli = true) {
  return sourceReports(project, new Set(typeof query === 'string' ? [query] : query), cli)
}
