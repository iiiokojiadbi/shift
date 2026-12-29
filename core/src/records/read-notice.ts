import type { Project } from '../project/load'
import { summaries } from './annotation-reader'
import { annotationNotice, type AnnotationSummary, placeAddress } from './annotations'
import { recordLabel } from './names'
import { annotationCaption } from './places'
import { sourceCall, startRoutes } from './source-map'
import { pointKey, type ReadRange, type SourceNotice, sourceNotice, type SourceReport, sourceReports } from './sources'

export type Passage = { path: string; text: string; range?: ReadRange | ReadRange[] }

// Load the evidence once per batch, then apply the exact section ranges to
// each answer. A competing edit must not suppress checks for other files.
async function reports(project: Project, texts: Map<string, string>) {
  const paths = new Set(texts.keys())
  const annotations = await summaries(project, paths)
  const sources = await sourceReports(project, paths, false, texts)
  const byPath = new Map<string, { annotations: AnnotationSummary[]; sources: SourceReport[] }>()
  for (const path of paths) byPath.set(path, { annotations: [], sources: [] })
  for (const row of annotations) {
    for (const path of new Set(row.places.map(place => place.path))) byPath.get(path)?.annotations.push(row)
  }
  for (const row of sources) byPath.get(row.path)?.sources.push(row)
  return byPath
}

export async function readNotices(project: Project, passages: (Passage | undefined)[], single: boolean) {
  const texts = new Map<string, string>()
  for (const passage of passages) if (passage) texts.set(passage.path, passage.text)
  if (!texts.size) return []
  const batch = texts.size > 1 ? await reports(project, texts).catch(() => undefined) : undefined
  const results = []
  const individual = new Map<string, { text: string; annotations: AnnotationSummary[] | null; sources: SourceReport[] | null }>()
  for (const passage of passages) {
    if (!passage) {
      results.push(undefined)
      continue
    }
    const { path, text } = passage
    const data = texts.get(path) === text ? batch?.get(path) : undefined
    let saved = individual.get(path)
    if (!data) {
      if (saved?.text !== text) {
        saved = {
          text,
          annotations: await summaries(project, path).catch(() => null),
          sources: await sourceReports(project, path, false, text).catch(() => null),
        }
        individual.set(path, saved)
      }
      results.push(notice(project, passage, saved.annotations, saved.sources, single))
    } else results.push(notice(project, passage, data.annotations, data.sources, single))
  }
  return results
}

function notice(
  project: Project,
  { path, text, range }: Passage,
  annotations: AnnotationSummary[] | null,
  rows: SourceReport[] | null,
  single: boolean,
) {
  const marks = annotationNotice(annotations, path, range)
  const sources: SourceNotice = rows ? sourceNotice(path, text, rows, range) : { warnings: [], points: [], unavailable: true }
  const root = !range ? rows?.find(row => !row.section) : undefined
  if (root?.state === 'route') {
    // Empty bookmarks share the response budget. Fill spare slots only
    // after the author's starting points from all reads have been placed.
    sources.bookmark = sourceCall(path)
    sources.points = root.sources.map(place => ({
      key: pointKey(place),
      line: annotationCaption(placeAddress(project, place) + (place.note ? ' — ' + place.note : '')) + ' [' + place.state + ']',
      record: recordLabel(path),
      priority: place.focus ? 'direct' : 'fallback',
      located: false,
    }))
    return { marks, sources }
  }
  const starts = single ? startRoutes(root) : undefined
  if (starts) {
    sources.offered = starts.keys.size
    sources.points = sources.points.filter(item => item.section && !starts.keys.has(item.key))
  }
  return { marks, sources, route: starts?.text }
}

export function sourceInventory(project: Project, query: string | string[] = [], cli = true) {
  return sourceReports(project, new Set(typeof query === 'string' ? [query] : query), cli)
}
