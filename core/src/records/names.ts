import { DIR, KINDS, KNOWLEDGE, knowledgeGroup, NAMES } from '../layout'
import { dirname } from '../paths'

// Knowledge references in the map and in source evidence share a reserved namespace.
const records = new Set<string>([NAMES.board, NAMES.letter, NAMES.map, NAMES.decisions, NAMES.glossary])
export function agentName(file: string): string {
  if (!file.startsWith('knowledge/') || !knowledgeGroup(file.slice(10))) return file
  // Subjects may contain delimiters. Escape '%' too so every name round-trips.
  const stem = file.slice('knowledge/'.length, -3).replace(/[%:`\p{Cc}]/gu, c => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'))
  const split = stem.indexOf('-')
  return stem.slice(0, split) + ':' + stem.slice(split + 1)
}

export function knowledgeFile(name: string) {
  const parts = /^([a-z]+):([^/\\:`\p{Cc}]+)$/u.exec(name)
  if (!parts || !Object.hasOwn(KINDS, parts[1]!)) return
  const stem = name.replace(':', '-')
  const decoded = stem.replace(/%([a-f0-9]{2})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
  if (/[/\\\0]/.test(decoded)) return
  const file = 'knowledge/' + decoded + '.md'
  if (agentName(file) === name) return file
}
export function recordFile(name: unknown, saved = false): string {
  if (typeof name === 'string') {
    if (records.has(name) || (saved && name === NAMES.about)) return name
    if (saved && name === NAMES.settings) return name
    const file = knowledgeFile(name)
    if (file) return file
  }
  throw Error('Use a Shift name such as board, letter, map, decisions, glossary or experience:build. Use path for project documents.')
}

export function recordPath(name: unknown) {
  const file = recordFile(name)
  return `${DIR}/${file}`
}

export function recordLabel(path: string): string {
  if (path.startsWith(DIR + '/') && (records.has(path.slice(DIR.length + 1)) || dirname(path) === KNOWLEDGE))
    return agentName(path.slice(DIR.length + 1))
  return path
}
