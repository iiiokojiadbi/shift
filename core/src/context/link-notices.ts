import { type CheckedLink, reviewLinks, topicSelection } from '../documents/link-review'
import type { ShadowIndex } from '../documents/scan'
import { sectionRange, shadowMode } from '../markdown'
import type { Project } from '../project/load'
import { recordLabel } from '../records/names'
import type { ReadRange } from '../records/sources'
import { noticeHeading } from '../texts/suggestions'
import type { MapUpdate } from './map-reads'

function ids(rows: CheckedLink[]) {
  return (
    rows
      .slice(0, 5)
      .map(row => row.id)
      .join(', ') + (rows.length > 5 ? ` +${rows.length - 5} more` : '')
  )
}

function inspect(id: string) {
  return `Inspect with sft links ${id} or shift_read(link="${id}").`
}

// Compare immutable link IDs, not counts. Removal or loss of visibility
// produces no "restored" event. Only a successfully resolved row can do that.
export async function observeLinks(project: Project, snapshot: ShadowIndex | undefined, previous?: string[], worker = false) {
  try {
    const { links } = await reviewLinks(project, { snapshot, worker })
    const broken = links.filter(row => row.problem)
    const issues = broken.map(row => row.id)
    const lines: string[] = []
    if (previous) {
      const prior = new Set(previous)
      const lost = broken.filter(row => !prior.has(row.id))
      const returned = links.filter(row => !row.problem && prior.has(row.id))
      if (lost.length) lines.push(`Knowledge links unresolved: ${ids(lost)}. ${worker ? 'Report to main.' : inspect(lost[0]!.id)}`)
      if (returned.length) lines.push(`Knowledge links resolve again: ${ids(returned)}. Recheck relevance before use.`)
    }
    return { issues, lines }
  } catch {
    return { issues: previous, lines: [] }
  }
}

export async function pendingLinks(project: Project, snapshot?: ShadowIndex, update?: MapUpdate) {
  const { links } = await reviewLinks(project, { snapshot })
  const broken = links.filter(row => row.problem)
  if (!broken.length) return ''
  let recent = ''
  await update?.(cursor => {
    if (cursor?.initialLinkIssues) {
      const baseline = new Set(cursor.initialLinkIssues)
      recent = `, ${broken.filter(row => !baseline.has(row.id)).length} new since startup`
    }
    return cursor
  })
  const counts = new Map<string, number>()
  for (const row of broken) counts.set(row.file, (counts.get(row.file) ?? 0) + 1)
  const records = [...counts].slice(0, 3).map(([file, n]) => noticeHeading(recordLabel(file)) + ' (' + n + ')')
  if (counts.size > 3) records.push(`+${counts.size - 3} more records`)
  return `Knowledge links: ${broken.length} unresolved${recent}. ${records.join(', ')}. Inspect with sft links --review or shift_setup().`
}

export async function linkNotice(
  project: Project,
  path: string,
  text: string,
  range: ReadRange | ReadRange[] | undefined,
  worker: boolean,
) {
  try {
    const select = topicSelection(path, text, range && (Array.isArray(range) ? range : [range]))
    const { links } = await reviewLinks(project, { select, worker })
    const broken = links.filter(row => row.problem)
    if (!broken.length) return ''
    return `[Unresolved knowledge links: ${ids(broken)}. Check this advice before use. ${worker ? 'Report to main.' : inspect(broken[0]!.id)}]\n\n`
  } catch {
    return '[Knowledge link check unavailable.]\n\n'
  }
}

// Reading documentation should reveal the relevant procedures without
// requiring the startup map to repeat a file's table of contents.
export async function documentLinks(
  project: Project,
  path: string,
  text: string,
  range: ReadRange | ReadRange[] | undefined,
  worker: boolean,
) {
  try {
    const { links } = await reviewLinks(project, { worker, select: row => row.document === path })
    const rows = links.filter(row => {
      if (row.problem) return false
      if (!range || !row.section) return true
      try {
        const target = sectionRange(text, row.section, shadowMode(path))
        return (Array.isArray(range) ? range : [range]).some(
          r => target.first < (r.after ?? Infinity) && r.first < (target.after ?? Infinity),
        )
      } catch {
        return false
      }
    })
    if (!rows.length) return ''
    const topics = new Map<string, CheckedLink[]>()
    for (const row of rows) {
      const key = row.file + '\0' + row.topic
      const group = topics.get(key) ?? []
      group.push(row)
      topics.set(key, group)
    }
    const labels = [...topics.values()].slice(0, 3).map(group => {
      const row = group[0]!
      return ids(group) + ' ' + recordLabel(row.file) + ' → ' + noticeHeading(row.topic)
    })
    if (topics.size > labels.length) labels.push('+' + (topics.size - labels.length) + ' more in the full map')
    return '[Related knowledge: ' + labels.join(' · ') + ']\n\n'
  } catch {
    return '[Knowledge link check unavailable.]\n\n'
  }
}
