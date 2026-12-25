import { CONTEXT_HOSTS, type ContextHost, MOD_HOST } from '../context/observations'
import { DOCS_MAX_DEPTH, DOCS_PINNED_MAX_CHARS, GLOSSARY, LEGACY_USER, OWNER, SETTINGS, SHIFT_FILE } from '../layout'
import { quote } from '../markdown'
import { isInside, normalize } from '../paths'

// The owner's settings for one project; the agent does not edit them.
export type Settings = {
  // false turns the mod off in this project: no tools, no doctrine, no hints, no shifts.
  enabled: boolean
  // Optional in the file. The set of explicit keys distinguishes an owner choice from the safe default.
  knowledge: Placement
  history: { full: number; brief: number }
  hints: { soft: boolean; progress: boolean }
  // true lets the project's git take the records in; false keeps them out, the mod excludes them itself.
  commit: boolean
  // Where the files loaded into every session live, relative to the project's root; `always` are the project's own
  // files the owner wants whole in every session too.
  files: { shift: string; owner: string; glossary: string; always: string[] }
  docs: DocsSettings
}

// The project's documents the mod keeps: the folders, relative to the project's root (none — the mod touches no
// document), whether each document carries a toc, and the limits a document is
// checked against after an edit (null — no such check).
export type DocsSettings = {
  sources: string[]
  exclude: string[]
  maxDepth: number
  startupTokens: number
  maxPinned: number
  toc: boolean
  maxDescription: number | null
  maxLines: number | null
}

export function docRoots(docs: DocsSettings) {
  return docs.sources
}

export const PLACEMENTS = ['local', 'project', 'split'] as const
export type Placement = (typeof PLACEMENTS)[number]

export function historyWindow(settings: Settings): number {
  return settings.history.full + settings.history.brief
}

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  knowledge: 'local',
  history: { full: 1, brief: 9 },
  hints: { soft: true, progress: false },
  commit: false,
  files: { shift: SHIFT_FILE, owner: OWNER, glossary: GLOSSARY, always: [] },
  docs: {
    sources: ['docs'],
    exclude: [],
    maxDepth: DOCS_MAX_DEPTH,
    startupTokens: 12000,
    maxPinned: DOCS_PINNED_MAX_CHARS,
    toc: false,
    maxDescription: null,
    maxLines: null,
  },
}

type Value = string | boolean | number | string[]

// What a key's value is, and what is wrong with a value of another sort; null when it fits.
const KINDS = {
  flag: (value: Value) => (typeof value === 'boolean' ? null : 'true or false'),
  path: (value: Value) => (typeof value === 'string' && isInside(value) ? null : 'a path inside the project'),
  files: (value: Value) => (Array.isArray(value) && value.every(isInside) ? null : 'a list of files inside the project'),
  docs: (value: Value) => (Array.isArray(value) && value.every(isInside) ? null : 'a list of folders or documents inside the project'),
  limit: (value: Value) => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? null : 'a safe whole number above 0'),
  budget: (value: Value) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 64 ? null : 'a safe whole number of at least 64',
  count: (value: Value) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? null : 'a safe whole number of 0 or more',
  placement: (value: Value) => ((PLACEMENTS as readonly unknown[]).includes(value) ? null : `one of ${quote(PLACEMENTS)}`),
}

// A key of the settings file: the mod's version it came in, what it does, the sort of its value and where it lives in
// the settings — a field, or a table and a field. One row is all a new key needs.
type Key = {
  key: string
  since: string
  kind: keyof typeof KINDS
  at: [keyof Settings] | ['files' | 'docs' | 'history' | 'hints', string]
  about: string
}

// Every key, so an agent after an update sees what is new.
export const SETTING_KEYS: readonly Key[] = [
  {
    key: 'enabled',
    since: '0.2.9',
    kind: 'flag',
    at: ['enabled'],
    about: 'true enables Shift in this project. false turns off its tools, instructions and reminders.',
  },
  {
    key: 'knowledge',
    since: '0.2.9',
    kind: 'placement',
    at: ['knowledge'],
    about:
      'Choose "local" for private knowledge, "project" for project docs, or "split" for both. Unset keeps knowledge local until the user chooses.',
  },
  {
    key: 'commit',
    since: '0.2.9',
    kind: 'flag',
    at: ['commit'],
    about: 'true allows the project to commit Shift records. false keeps them private using the local Git exclude file.',
  },
  {
    key: 'history.full',
    since: 'schema 2',
    kind: 'limit',
    at: ['history', 'full'],
    about: 'Number of recent letters returned in full, including the current letter (integer >= 1).',
  },
  {
    key: 'history.brief',
    since: 'schema 2',
    kind: 'count',
    at: ['history', 'brief'],
    about: 'Number of earlier descriptions (integer >= 0). The archive retains full + brief completed shifts.',
  },
  {
    key: 'hints.soft',
    since: 'schema 2',
    kind: 'flag',
    at: ['hints', 'soft'],
    about: 'true allows an early reminder when the host has room. false delivers only the final reminder.',
  },
  {
    key: 'hints.progress',
    since: 'schema 3',
    kind: 'flag',
    at: ['hints', 'progress'],
    about: 'Show estimated context remaining every 50,000 tokens of growth. Off by default, independent of shift reminders.',
  },
  {
    key: 'docs.max_depth',
    since: 'schema 2',
    kind: 'count',
    at: ['docs', 'maxDepth'],
    about: 'Subfolder levels below each listed directory (integer >= 0). Zero reads its direct files. Explicit files are always eligible.',
  },
  {
    key: 'files.owner',
    since: '0.3.0',
    kind: 'path',
    at: ['files', 'owner'],
    about: 'Project-relative path to the user Markdown file. Unset uses the project record store.',
  },
  {
    key: 'files.glossary',
    since: '0.3.0',
    kind: 'path',
    at: ['files', 'glossary'],
    about: 'Project-relative path to the glossary Markdown file. Unset uses the project record store.',
  },
  {
    key: 'files.always',
    since: '0.5.0',
    kind: 'files',
    at: ['files', 'always'],
    about: 'List of project-relative files to load in full in every session. [] adds none.',
  },
  {
    key: 'docs.exclude',
    since: 'schema 1',
    kind: 'files',
    at: ['docs', 'exclude'],
    about:
      'Project-relative files, folders or patterns to omit from documentation. * matches within one name, ** spans directories. [] excludes none.',
  },
  {
    key: 'docs.sources',
    kind: 'docs',
    since: 'schema 4',
    at: ['docs', 'sources'],
    about: 'Folders or individual files for Shadow Docs. Use [] to skip automatic document discovery.',
  },
  {
    key: 'docs.startup_tokens',
    since: '0.64.0',
    kind: 'budget',
    at: ['docs', 'startupTokens'],
    about: 'Token budget for the Shadow Docs startup map (minimum 64, default 12000). Knowledge and other records are separate.',
  },
  {
    key: 'docs.max_pinned',
    since: '0.13.0',
    kind: 'limit',
    at: ['docs', 'maxPinned'],
    about: 'Combined character budget for pinned blocks (integer >= 1). Excess produces a remark. All pins still appear in the full map.',
  },
  {
    key: 'docs.toc',
    since: '0.5.0',
    kind: 'flag',
    at: ['docs', 'toc'],
    about: 'Check existing contents lists against headings without editing the document.',
  },
  {
    key: 'docs.max_description',
    since: '0.5.0',
    kind: 'limit',
    at: ['docs', 'maxDescription'],
    about: 'Maximum description length in characters (integer >= 1). Unset disables this check.',
  },
  {
    key: 'docs.max_lines',
    since: '0.5.0',
    kind: 'limit',
    at: ['docs', 'maxLines'],
    about: 'Maximum document length in lines (integer >= 1). Unset disables this check.',
  },
]

// Where a key's value lives: the settings or one of their tables, and the field in it.
function slot(settings: Settings, { at }: Key): [Record<string, unknown>, string] {
  const [first, second] = at

  return second === undefined ? [settings, first] : [settings[first as 'files' | 'docs' | 'history' | 'hints'], second]
}

// The settings a file gives and the keys it sets itself; what is wrong with it otherwise.
export type ParsedSettings = { settings: Settings; set: ReadonlySet<string> }

export const SETTINGS_SCHEMA = 4
export const INCOMPATIBLE_SETTINGS = `${SETTINGS} requires an explicit upgrade. Back up the project and follow the settings transition in docs/records.md before opening it with this build.`

const EXAMPLES: Record<string, string> = {
  knowledge: '"local"',
  'files.owner': `"${OWNER}"`,
  'files.glossary': `"${GLOSSARY}"`,
  'docs.startup_tokens': String(DEFAULT_SETTINGS.docs.startupTokens),
  'docs.max_description': '200',
  'docs.max_lines': '150',
}

type Row = { raw: string; name?: string; value?: Value }
type Sections = Map<string, Row[]>
type Document = ParsedSettings & { next: string; version: number }

function readSections(text: string): { sections: Sections; version: number } | string {
  let rows: Row[] = []
  const sections: Sections = new Map([['', rows]])
  const names = new Set<string>()
  let table = ''
  let version = 0
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = withoutComment(raw).trim()
    const problem = (message: string) => `${SETTINGS}, line ${index + 1}: ${message}.`
    const header = /^\[([A-Za-z0-9_.-]+)\]$/.exec(line)
    if (header) {
      table = header[1] ?? ''
      if (sections.has(table)) return problem(`\`[${table}]\` is opened twice; keep its keys under one`)
      rows = [{ raw }]
      sections.set(table, rows)
    } else if (!line) rows.push({ raw })
    else {
      const pair = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(line)
      const value = pair ? tomlValue(pair[2] ?? '') : undefined
      if (!pair?.[1] || value === undefined)
        return problem(`expected \`key = value\` with a string, true/false, a number or ["strings"], got "${raw.trim()}"`)
      const name = table ? `${table}.${pair[1]}` : pair[1]
      if (names.has(name)) return problem(`\`${name}\` is set twice; keep one`)
      names.add(name)
      if (name === 'schema_version') {
        if (typeof value !== 'number' || !/^\d+$/.test(pair[2]?.trim() ?? '') || !Number.isSafeInteger(value))
          return problem('schema_version must be a nonnegative integer')
        if (value > SETTINGS_SCHEMA) return problem(`schema ${value} requires a newer Shift (this build supports ${SETTINGS_SCHEMA})`)
        version = value
      }
      rows.push({ raw, name: pair[1], value })
    }
  }
  return { sections, version }
}

export const CLIENT_FILE = '.shift/clients.toml'
export type ClientProfile = 'auto' | 'sub' | 'off'
export type ClientPolicy = { profile: ClientProfile; namedRole?: 'worker' | 'sub'; needsName?: boolean }

export function clientProfile(host: ContextHost, text?: string, override?: string): ClientProfile {
  return clientPolicy(host, text, override).profile
}

// Validate the shared file even when this client does not use named roles.
export function clientPolicy(host: ContextHost, text?: string, override?: string, agentName?: string): ClientPolicy {
  const disabled: ClientPolicy = { profile: 'off' }
  if (override && override !== 'sub' && override !== 'auto') return disabled
  const file = readSections(text ?? '')
  if (typeof file === 'string') return disabled
  const agent = agentName?.trim().toLowerCase()
  const policy: ClientPolicy = { profile: 'auto' }
  for (const [table, rows] of file.sections) {
    const named = table === 'omp.roles' || table === `${MOD_HOST}.roles`
    if (table && table !== 'clients' && !named) return disabled
    const roles = new Set<string>()
    for (const { name, value } of rows) {
      if (!name) continue
      if (named) {
        const key = name.toLowerCase()
        if (roles.has(key) || (value !== 'worker' && value !== 'sub')) return disabled
        roles.add(key)
        if (table === `${host}.roles`) {
          if (agent === undefined) policy.needsName = true
          if (key === agent) policy.namedRole = value
        }
        continue
      }
      if (!table || !CONTEXT_HOSTS.some(id => id === name) || (value !== 'auto' && value !== 'sub' && value !== 'off')) return disabled
      if (name === host) policy.profile = value
    }
  }
  if (policy.profile === 'auto' && override === 'sub') policy.profile = 'sub'
  return policy
}

// Startup creates one current file. Reads never upgrade, repair or reformat it.
export function settingsDocument(text: string, create: boolean, sources: string[] = ['docs']): Document | string {
  if (create && !text.trim()) {
    const blocks = new Map<string, string[]>([['', [`schema_version = ${SETTINGS_SCHEMA}`]]])
    for (const row of SETTING_KEYS) {
      const [group, key] = row.key.includes('.') ? row.key.split('.') : ['', row.key]
      const lines = blocks.get(group!) ?? [`[${group}]`]
      const example = EXAMPLES[row.key]
      const value = row.key === 'docs.sources' ? JSON.stringify(sources) : (example ?? settingValue(DEFAULT_SETTINGS, row.key))
      lines.push(`# Shift: ${row.about}`, `${example ? '# ' : ''}${key} = ${value}`)
      blocks.set(group!, lines)
    }
    text = [...blocks.values()].map(lines => lines.join('\n')).join('\n\n') + '\n'
  }
  const file = readSections(text)
  if (typeof file === 'string') return file
  const { sections, version } = file
  if (version !== SETTINGS_SCHEMA) return INCOMPATIBLE_SETTINGS
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    history: { ...DEFAULT_SETTINGS.history },
    hints: { ...DEFAULT_SETTINGS.hints },
    files: { ...DEFAULT_SETTINGS.files },
    docs: { ...DEFAULT_SETTINGS.docs },
  }
  const set = new Set<string>()
  for (const [table, rows] of sections) {
    if (table && !TABLES.has(table)) return `${SETTINGS}: unknown table \`[${table}]\`.`
    for (const row of rows) {
      if (!row.name || row.value === undefined) continue
      const name = table ? `${table}.${row.name}` : row.name
      if (name === 'schema_version') continue
      const key = SETTING_KEYS.find(each => each.key === name)
      if (!key) return `${SETTINGS}: unknown key \`${name}\`.`
      const given = PATH_KINDS.has(key.kind) ? asPaths(row.value) : row.value
      const wanted = KINDS[key.kind](given)
      if (wanted !== null) return `${SETTINGS}: \`${name}\` is ${wanted}, got ${JSON.stringify(row.value)}.`
      const [holder, field] = slot(settings, key)
      holder[field] = given
      set.add(name)
    }
  }
  if (
    !set.has('files.owner') &&
    [settings.files.glossary, ...settings.files.always].some(path => path.toLowerCase() === OWNER.toLowerCase())
  )
    settings.files.owner = LEGACY_USER
  if (settings.docs.sources.some(path => path.split('/').some(part => /^\.(git|shift)$/i.test(part))))
    return `${SETTINGS}: choose sources outside .git and .shift.`
  if (!Number.isSafeInteger(historyWindow(settings))) return `${SETTINGS}: history.full + history.brief must be a safe whole number.`
  return { settings, set, version, next: text }
}

// Preserve user comments and every unrelated setting. The caller already
// checked that the project has no explicit glossary selection.
export function projectGlossarySettings(text: string) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const key = 'glossary = "GLOSSARY.md"'
  const sample = /^# glossary = "\.shift\/GLOSSARY\.md"$/m
  if (sample.test(text)) {
    const selected = text.replace(sample, key)
    const parsed = parseSettings(selected)
    if (typeof parsed !== 'string' && parsed.settings.files.glossary === 'GLOSSARY.md') return selected
  }
  const header = /^\s*\[files\][ \t]*(?:#[^\r\n]*)?$/m
  return header.test(text) ? text.replace(header, line => line + eol + key) : text + eol + '[files]' + eol + key + eol
}

export function parseSettings(text: string): ParsedSettings | string {
  const parsed = settingsDocument(text, false)
  return typeof parsed === 'string' ? parsed : { settings: parsed.settings, set: parsed.set }
}

// A key's value in the settings, as TOML; null when the key is unset and has no value of its own.
export function settingValue(settings: Settings, key: string): string | null {
  const row = SETTING_KEYS.find(each => each.key === key)
  if (row === undefined) return null
  const [holder, field] = slot(settings, row)
  const value = holder[field]

  return value === null || value === undefined ? null : JSON.stringify(value).replace(/","/g, '", "')
}

// The tables the keys live in: a header naming anything else is a mistake.
const TABLES = new Set(SETTING_KEYS.flatMap(({ key }) => (key.includes('.') ? [key.slice(0, key.indexOf('.'))] : [])))

// Paths as the mod writes them, from the root: `./USER.md` is `USER.md`, `.` the root itself (no file or folder),
// a path that climbs out left as given for the check to refuse.
const PATH_KINDS = new Set<string>(['path', 'files', 'docs'])

function asPaths(value: Value): Value {
  const one = (path: string) => (path.startsWith('/') ? path : (normalize(path) ?? path))

  return typeof value === 'string' ? one(value) : Array.isArray(value) ? value.map(one) : value
}

function withoutComment(line: string): string {
  let quote: string | null = null
  for (let index = 0; index < line.length; index++) {
    const char = line[index]
    if (quote !== null) {
      if (char === quote) quote = null
    } else if (char === '"' || char === "'") quote = char
    else if (char === '#') return line.slice(0, index)
  }

  return line
}

function tomlValue(raw: string): Value | undefined {
  const value = raw.trim()
  if (value === 'true') return true
  if (value === 'false') return false
  if (/^[+-]?\d+(\.\d+)?$/.test(value)) return Number(value)
  const list = /^\[(.*)\]$/.exec(value)
  if (list !== null) return strings(list[1] ?? '')

  return quoted(value)
}

// The strings of a one-line array, each quoted, commas between them and one allowed after the last; undefined for
// anything else, such as `[,]`. A comma inside quotes is part of its string.
function strings(inside: string): string[] | undefined {
  const items: string[] = []
  const item = /\s*("[^"\\]*"|'[^']*')\s*(,|$)/y
  let at = 0
  while (at < inside.length && inside.slice(at).trim() !== '') {
    item.lastIndex = at
    const found = item.exec(inside)
    if (found === null) return undefined
    const value = quoted(found[1] ?? '')
    if (value === undefined) return undefined
    items.push(value)
    at = item.lastIndex
    if (found[2] === '' && at < inside.length) return undefined
  }

  return items
}

function quoted(value: string): string | undefined {
  const found = /^"([^"\\]*)"$|^'([^']*)'$/.exec(value)

  return found === null ? undefined : (found[1] ?? found[2])
}
