import { DIR, MOD } from '../layout'
import { lineOutside, type MappedSection, mapSectionRows, type Pin } from '../markdown'
import { dirname } from '../paths'
import { type DocsSettings } from '../project/settings'
import { knowledgeFile } from '../records/names'
import { workerAccess } from './access'

export function mapEntryPath(label: string | undefined, knowledge: boolean) {
  if (!knowledge || !label || label.includes('/')) return label
  const file = knowledgeFile(label)
  return file ? `${DIR}/${file}` : label
}

// Filter an existing map too: it can predate a change of settings or an
// upgrade. Keep the owner's introduction intact, drop the entire private
// entry including its section hints and pins.
export async function workerMap(text: string, allowed: ReturnType<typeof workerAccess>) {
  const lines = text.split('\n')
  const { start, end } = mapBounds(lines)
  if (end < 0) return text
  let hidden = false,
    always = false
  const kept = lines.slice(0, start + 1)
  // Drop empty folder headings and knowledge groups left by hidden records.
  let knowledgeStart = -1
  let groupStart = -1
  for (const line of lines.slice(start + 1, end)) {
    if (line.startsWith('## ')) always = line.trimEnd() === '## Always'
    if (always) continue
    if (line.trim() && !line.startsWith(' ')) {
      const key = mapEntryPath(/^- `([^`]+)`/.exec(line)?.[1], knowledgeStart >= 0)
      hidden = !!key && !(await allowed(key))
      if (line.startsWith('### ') || line.trimEnd() === '## Knowledge' || line === 'Nothing to list:') {
        if (groupStart >= 0) kept.length = groupStart
        groupStart = line.startsWith('### ') ? kept.length : -1
        if (line.trimEnd() === '## Knowledge') knowledgeStart = kept.length
      }
      if (key && !hidden) groupStart = -1
    }
    if (!hidden) kept.push(line)
  }
  if (groupStart >= 0) kept.length = groupStart
  if (knowledgeStart >= 0 && !kept.slice(knowledgeStart).some(line => line.startsWith('- `'))) kept.length = knowledgeStart
  return [...kept, ...lines.slice(end)].join('\n')
}

// Replace the generated block in the reader's copy only.
export const MAP_START = `<!-- ${MOD}:docs — Shadow Docs -->`

export const MAP_END = `<!-- /${MOD}:docs -->`

export type Doc = { path: string; description: string | null; archived?: boolean; sections: MappedSection[]; pins: Pin[] }

function documentHeader(doc: Doc) {
  const description = (doc.archived ? '[archived] ' : '') + (doc.description ?? '')
  return '- `' + doc.path + '`' + (description ? ' — ' + description.trimEnd() : '')
}

// Each active entry keeps its sections regardless of the size of its siblings.
export function renderMap(
  docs: readonly Doc[],
  settings: DocsSettings,
  _missing: readonly string[],
  knowledge = '',
  scope?: string,
): string {
  const start = MAP_START
  const end = [...(knowledge ? ['', '## Knowledge', '', knowledge] : []), '', MAP_END]
  if (!settings.sources.length) return [start, ...end].join('\n')
  if (docs.length === 0) return [start, '', '## Documents', '', scope ?? 'none:', ...end].join('\n')
  const folders = new Map<string, Doc[]>()
  for (const doc of docs) {
    const folder = dirname(doc.path)
    folders.set(folder, [...(folders.get(folder) ?? []), doc])
  }
  // A folder before the folders inside it.
  const sorted = [...folders].sort(([a], [b]) => a.localeCompare(b))
  const body = sorted.map(([folder, inside]) =>
    [
      `### ${folder}/`,
      '',
      inside
        .map(doc =>
          [
            documentHeader(doc),
            ...mapSectionRows(doc.archived ? [] : doc.sections),
            ...(!doc.archived && doc.sections.length && doc.pins.length ? [''] : []),
            ...pinRows(doc.pins),
          ].join('\n'),
        )
        .join('\n\n'),
    ].join('\n'),
  )
  const pins = pinnedOver(docs, settings)

  return [
    start,
    '',
    `## Documents`,
    '',
    'Open a document for numbers, commands and names: the map only points.',
    ...(pins === null ? [] : ['', pins]),
    '',
    body.join('\n\n'),
    ...end,
  ].join('\n')
}

// Map rules with its map block replaced, or added at the end; a new file starts with a heading and a line on what it is.
export function withMap(shift: string | null, map: string): string {
  if (shift === null) {
    return `# Shift\n\nHow this project keeps its knowledge. The rules are written on the user's word; the map below is the mod's.\n\n${map}\n`
  }
  const lines = shift.split('\n')
  const { start, end } = mapBounds(lines)
  if (end === -1) return `${shift.trimEnd()}\n\n${map}\n`

  return [...lines.slice(0, start), map, ...lines.slice(end + 1)].join('\n')
}

export function mapBounds(lines: readonly string[]) {
  // The markers on lines of their own, outside code fences: a sentence or an example that names them is the owner's.
  // The opener as any version of the mod wrote it: one comment, the whole line, that starts as the mod's does.
  const opener = `${MAP_START.slice(0, MAP_START.indexOf(' — '))} — `
  const start = lineOutside(lines, line => {
    const trimmed = line.trim()
    return trimmed.startsWith(opener) && trimmed.indexOf('-->') === trimmed.length - 3
  })
  const end = start === -1 ? -1 : lineOutside(lines, line => line.trim() === MAP_END, start + 1)
  return { start, end }
}

// Match generated headings without changing line endings in the owner's text.
export function mapHeading(lines: string[], heading: string, start: number, end: number) {
  for (let i = start + 1; i < end; i++) if (lines[i]!.trimEnd() === heading) return i
  return -1
}

// Group the rendered map by its actual entries, including the sections and pins under each.
// Older maps can contain folder entries. Rules and map-level notices can be refreshed by path.
export function mapParts(text: string) {
  const lines = text.split('\n')
  const { start, end } = mapBounds(lines)
  const entries = new Map<string, string>()
  if (end < 0) return { other: '', entries }
  const other: string[] = []
  let key: string | undefined
  let folder = ''
  let knowledge = false
  for (const line of lines.slice(start + 1, end)) {
    if (!line.trim()) {
      if (key) entries.set(key, `${entries.get(key)}\n`)
      continue
    }
    if (!line.startsWith(' ')) {
      if (line.startsWith('### ')) folder = line.endsWith('/') && line !== '### ./' ? line.slice(4) : ''
      const match = /^- (?:([0-9]+) )?`([^`]+)`/.exec(line)
      if (line.startsWith('## ')) {
        knowledge = line.trimEnd() === '## Knowledge'
        folder = ''
      }
      key = mapEntryPath(match?.[2], knowledge)
      if (key && match?.[1] && !key.includes('/')) key = folder + key
    }
    if (!key) {
      if (!line.startsWith('### ')) other.push(line)
    } else entries.set(key, entries.has(key) ? `${entries.get(key)}\n${line}` : line)
  }
  for (const [path, entry] of entries) entries.set(path, entry.replace(/\n+$/, ''))
  return { other: other.join('\n'), entries }
}

// Keep each quotation with its path for the size breakdown and workspace.
export function startupPins(lines: string[], start: number, end: number) {
  const rows: { path: string; section?: string; index: number; text: string }[] = []
  let pinned = false
  for (let i = start + 1; i < end; i++) {
    const line = lines[i]!
    if (line.startsWith('## ')) pinned = line === '## Pinned'
    if (!pinned) continue
    const hit = /^- From `([^`]+)`(?: · (.+))?$/.exec(line)
    if (!hit) continue
    const index = i
    while (i + 1 < end && lines[i + 1]!.startsWith('    · ')) i++
    rows.push({ path: hit[1]!, section: hit[2], index, text: lines.slice(index, i + 1).join('\n') })
  }
  return rows
}

// A document's pinned blocks under its entry, each with the section it is in: the label on a line of its own, then
// every line of the block under it starting with " · ", a list item's own marker replaced.
function pinRows(pins: readonly Pin[]): string[] {
  return pins.flatMap(pin => [
    // A virtual pin remains a section link in the map and the reference picker.
    ...(pin.virtual ? [`  - ${pin.section}`, '    pinned:'] : [`  pinned${pin.section === null ? '' : ` (${pin.section})`}:`]),
    ...pin.text
      .split('\n')
      .map(line => (pin.virtual ? line : line.trim().replace(/^[-*+] +/, '')))
      .filter(line => line !== '')
      .map(line => `    · ${line}`),
  ])
}

// The note when the pinned blocks together pass `[docs] max_pinned`; null within it. Never a refusal: they all show.
export function pinnedOver(docs: readonly Doc[], settings: DocsSettings): string | null {
  const size = docs.reduce((sum, doc) => sum + doc.pins.reduce((each, pin) => each + pin.text.length, 0), 0)

  return size <= settings.maxPinned
    ? null
    : `Pinned: ${size} characters, over \`[docs] max_pinned = ${settings.maxPinned}\` in the settings — every block still shows in the full map. Unpin what is not needed in every task, or tell the user to raise the limit.`
}
