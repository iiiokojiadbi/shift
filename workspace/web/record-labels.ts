import { DECISIONS, DIR } from '../../core/src/layout'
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
