import { DIR, KNOWLEDGE, NAMES } from '../layout'
import { dirname } from '../paths'

const records = new Set<string>([NAMES.board, NAMES.letter, NAMES.map, NAMES.decisions, NAMES.glossary])
export function agentName(file: string): string {
  const match = /^annotations\/([1-9]\d*)\.md$/.exec(file)
  return match ? '#' + match[1] : file
}

export function knowledgeFile(name: string) {
  if (typeof name === 'string' && /^#[1-9]\d*$/.test(name)) return 'annotations/' + name.slice(1) + '.md'
}

export function recordFile(name: unknown, saved = false): string {
  if (typeof name === 'string') {
    if (records.has(name) || (saved && name === NAMES.about)) return name
    if (saved && name === NAMES.settings) return name
    const file = knowledgeFile(name)
    if (file) return file
  }
  throw Error('Use a Shift name such as board, letter, map, decisions, glossary or #42. Use path for project documents.')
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
