import { DECISIONS, DIR, KNOWLEDGE, knowledgeGroup } from '../../core/src/layout'
import { basename } from '../../core/src/paths'
import { agentName } from '../../core/src/records/names'

// Keep storage keys in links and requests. A project document can have
// the same basename as an internal record.
export function recordLabel(path: string, _glossaryPath?: string) {
  if (path === DECISIONS) return 'decisions'
  if (!path.startsWith(DIR + '/')) return path
  const key = path.slice(DIR.length + 1)
  const name = agentName(key)
  return name === key && !['board', 'glossary', 'map', 'letter'].includes(key) ? path : name
}

export function groupedLabels(paths: string[]) {
  const labels = new Map<string, string>()
  const seen = new Map<string, string>()
  for (const path of paths) {
    if (!path.startsWith(KNOWLEDGE + '/') || labels.has(path)) continue
    const name = recordLabel(path)
    const subject = name.slice(name.indexOf(':') + 1)
    const key = knowledgeGroup(basename(path)) + ':' + subject
    const other = seen.get(key)
    if (other) labels.set(other, recordLabel(other))
    labels.set(path, other ? name : subject)
    seen.set(key, path)
  }
  return labels
}
