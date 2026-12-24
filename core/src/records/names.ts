import { BOARD, DIR, KINDS, KNOWLEDGE, LETTER, NAMES, recordName } from '../layout'
import { dirname } from '../paths'
import type { Settings } from '../project/settings'

// Only the agent uses these names. Keep file identities for archives, addresses,
// receipts and workspace links, including legacy knowledge groups.
const records = {
  board: NAMES.board,
  letter: NAMES.letter,
  map: NAMES.shift,
  decisions: NAMES.owner,
  glossary: NAMES.glossary,
} as const
const historical = { ...records, about: NAMES.about, settings: NAMES.settings, summary: 'summary.md' }
const names = new Map(Object.entries(historical).map(([name, file]) => [file as string, name]))
export function agentName(file: string): string {
  const known = names.get(recordName(file))
  if (known) return known
  if (!file.startsWith('knowledge/') || !file.endsWith('.md')) return file
  // Legacy records may contain delimiters. Escape '%' too so every name round-trips.
  const stem = file.slice('knowledge/'.length, -3).replace(/[%:`\p{Cc}]/gu, c => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'))
  const split = stem.indexOf('-')
  const kind = split < 0 ? stem : stem.slice(0, split)
  if (!Object.hasOwn(KINDS, kind) || split === stem.length - 1) return `knowledge:${stem}`
  return split < 0 ? kind : `${kind}:${stem.slice(split + 1)}`
}

export function knowledgeFile(name: string) {
  const parts = /^([a-z]+)(?::([^/\\:`\p{Cc}]+))?$/u.exec(name)
  if (!parts || !(Object.hasOwn(KINDS, parts[1]!) || parts[1] === 'knowledge')) return
  const stem = parts[1] === 'knowledge' ? parts[2] : name.replace(':', '-')
  if (!stem) return
  const decoded = stem.replace(/%([a-f0-9]{2})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
  if (/[/\\\0]/.test(decoded)) return
  const file = 'knowledge/' + decoded + '.md'
  if (agentName(file) === name) return file
}
export function recordFile(name: unknown, saved = false): string {
  const table = saved ? historical : records
  if (typeof name === 'string') {
    if (Object.hasOwn(table, name)) return table[name as keyof typeof table]
    const file = knowledgeFile(name)
    if (file) return file
  }
  throw Error('Use a Shift name such as board, letter, map, decisions, glossary or experience:build. Use path for project documents.')
}

export function recordPath(name: unknown, files: Settings['files']) {
  const file = recordFile(name)
  if (file === NAMES.owner) return files.owner
  if (file === NAMES.glossary) return files.glossary
  if (file === NAMES.shift) return files.shift
  return `${DIR}/${file}`
}

export function recordLabel(path: string, files: Settings['files']): string {
  if (path === files.shift) return 'map'
  if (path === files.owner) return 'decisions'
  if (path === files.glossary) return 'glossary'
  if (path === BOARD || path === LETTER || (dirname(path) === KNOWLEDGE && !files.always.includes(path)))
    return agentName(path.slice(DIR.length + 1))
  return path
}
