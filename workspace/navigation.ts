import { mapBounds, startupPins } from '../core/src/documents/map-format'
import { type ShadowIndex } from '../core/src/documents/scan'
import { sectionTrail, shadowSections } from '../core/src/documents/shadow'
import { DIR } from '../core/src/layout'
import { type HeadingMode, headings, shadowBoundaries, type ShadowHints, type ShadowReview, type ShadowSection } from '../core/src/markdown'
import { knowledgeFile } from '../core/src/records/names'

// Local labels never replace link targets. Store an explicit path only when the rendered text is ambiguous.
export type MapLabels = Record<number, { depth: number; label: string; section?: string }>

interface MapRow {
  line: string
  path?: string
  section?: string
  address?: string
  topic?: string
  label?: string
  knowledge?: boolean
  always?: boolean
}

export type RelatedRows = Record<number, { path: string; section: string; link?: string }>

// Resolve only the document rows that survived role filtering and folding.
// The same basename or local heading can appear in several branches.
export function sessionTargets(text: string, snapshot: ShadowIndex) {
  const files = new Map<string, string>()
  for (const [path, entry] of Object.entries(snapshot)) {
    if (entry.addressVersion) files.set(String(entry.addressVersion[0]), path)
  }
  const targets: Record<number, Omit<MapRow, 'line'>> = {}
  const lines = text.split('\n')
  const { start, end } = mapBounds(lines)
  for (let i = start + 1; i < end; i++) {
    const file = /^- (\d+) `([^`]+)`/.exec(lines[i]!)
    if (!file) continue
    const path = files.get(file[1]!)
    if (path) targets[i] = { path, label: file[2], address: file[1] }
  }
  for (const { index, path, section } of startupPins(lines, start, end)) {
    const source = snapshot[path]
    if (!source) continue
    const named = source.hints?.pins?.some(pin => pin.section === section)
    const heading =
      section &&
      source.shape?.pins?.some(pin => pin.section === section) &&
      source.shape.boundaries.filter(([name]) => name === section || name.endsWith(' → ' + section)).length === 1
    targets[index] = { path, label: path, ...(named || heading ? { section } : {}) }
  }
  return targets
}

export function mapLinks(
  text: string,
  labels: MapLabels = {},
  related?: RelatedRows,
  targets?: Awaited<ReturnType<typeof sessionTargets>>,
): MapRow[] {
  const lines = text.split('\n')
  const { start, end } = mapBounds(lines)
  let path: string | undefined
  let knowledge = false
  let number: string | undefined
  let indent = ''
  return lines.map((line, i) => {
    if (i <= start || i >= end) return { line }
    if (line.startsWith('## ')) knowledge = line.trimEnd() === '## Knowledge'
    const always = line.startsWith('* ')
    // The size preview uses the agent's knowledge names and optional short addresses.
    const file = /^[-*] (?:(\d+) )?`([^`]+)`/.exec(line)
    const named = knowledge && file && knowledgeFile(file[2]!)
    if (file?.[1] && !named) {
      path = undefined
      return { line, ...targets?.[i] }
    }
    if (targets?.[i]) return { line, ...targets[i] }
    if (file) {
      path = named ? `${DIR}/${named}` : file[2]
      number = named ? file[1] : undefined
    } else if (line.trim() && !line.startsWith(' ')) path = undefined
    const row = labels[i]
    const bullet = path && line.startsWith('  - ') && line.trimEnd().slice(4)
    const summary = bullet && bullet.length > 1 && bullet.endsWith('\\') && lines[i + 1]?.startsWith('    ') && !related?.[i + 1]
    const title = bullet ? bullet.slice(0, summary ? -1 : undefined) : undefined
    const code = number && title ? /^([a-z]+\d*|·) /.exec(title) : null
    const section = row?.section ?? (code ? title!.slice(code[0].length) : title)
    // A dot means only the section code is unavailable. A fallback H2
    // still belongs to the numbered file, never to a later replacement.
    const coded = code && code[1] !== '·'
    if (!line.startsWith('    ')) indent = ''
    if (section && row) {
      indent = '  '.repeat(row.depth)
      line = line.replace(section, () => row.label)
    }
    return file || section
      ? {
          line: indent + line,
          path,
          section,
          address: coded ? number! + code[1] : number,
          topic: knowledge ? section : undefined,
          label: row?.label ?? (named ? file[2] : title),
          knowledge,
          ...(always ? { always } : {}),
        }
      : { line: indent + line }
  })
}

// Knowledge maps list only H2 topics. An H1 or nested entry with the same
// title does not make a topic ambiguous, but a second H2 does.
export function knowledgeTopicRange(text: string, topic: string) {
  const outline = headings(text)
  const matches = outline.filter(row => row.level === 2 && row.title === topic)
  if (matches.length !== 1) throw Error('Missing or ambiguous knowledge topic')
  const first = matches[0]!.line - 1
  const next = outline.find(row => row.line > first + 1 && row.level <= 2)
  return { first, after: next ? next.line - 1 : undefined }
}

export function mapLabels(text: string, snapshot: ShadowIndex, related?: RelatedRows) {
  const labels: MapLabels = {}
  let sections: ReturnType<typeof shadowSections> = []
  let position = 0
  let trail = sectionTrail()
  for (const [i, { line, path, section }] of mapLinks(text, {}, related).entries()) {
    if (!path) continue
    if (!section) {
      const row = snapshot[path]
      sections = row?.shape && !row.shape.archived ? shadowSections(row.shape, row.hints).filter(item => !item.pin) : []
      position = 0
      trail = sectionTrail(row?.shape, row?.hints)
    } else {
      const topic = sections[position++]
      if (!topic || line.slice(4) !== topic.title + (topic.summary ? '\\' : '')) continue
      const local = trail(topic.title)
      if (section !== topic.title) labels[i] = { ...local, section: topic.title }
      else if (local.depth) labels[i] = local
    }
  }
  return labels
}

export interface MarginNote {
  label: string
  parents: string[]
  depth: number
  headings: string[]
  hint?: ShadowSection
  review?: ShadowReview
  first?: number
  after?: number
}

// Keep file coordinates even for an excerpt. A candidate is never a jump target.
export function marginNotes(text: string, mode: HeadingMode, hints: ShadowHints, part?: { first: number; after?: number }) {
  const rows: MarginNote[] = []
  for (const hint of hints.sections) {
    const { first, after } = hint
    if (first === undefined || after === undefined || (part && (first < part.first || after > (part.after ?? Infinity)))) continue
    rows.push({ label: hint.title, first, after, hint, depth: 0, parents: [], headings: [] })
  }
  // Group ranges by their current heading chain. A literal arrow in a
  // passage name carries no structural meaning.
  rows.sort((a, b) => a.first! - b.first!)
  const headings = shadowBoundaries(text, mode)
  const title = headings[0]?.level === 1 && headings.findLast(h => h.level === 1) === headings[0] ? headings[0] : undefined
  const chain: typeof headings = []
  let previous: typeof headings = []
  let index = 0
  for (const row of rows) {
    while (index < headings.length && headings[index]!.line <= row.first! + 1) {
      const next = headings[index++]!
      while (chain.length && chain.at(-1)!.level >= next.level) chain.pop()
      if (next.title) chain.push(next)
    }
    const parents = chain.filter(h => h.line <= row.first!)
    const branch = parents.filter(h => h !== title)
    row.parents = parents.map(h => h.title)
    row.depth = branch.length
    row.headings = branch.filter((h, i) => h !== previous[i]).map(h => h.title)
    previous = branch
  }
  // A pending location cannot safely be attached to a heading or excerpt.
  if (!part)
    for (const review of hints.reviews ?? [])
      if (review.title && review.virtual) rows.push({ label: review.title, review, depth: 0, parents: [], headings: [] })
  return rows
}

// Markdown parsing and heading discovery use different grammars. Match source
// spans, never rendered heading text or the ordinal of an h2 in the DOM.
export function noteOffsets(text: string, first: number, after?: number) {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1)
  // Excerpts omit trailing whitespace. A verified range can end in those
  // omitted lines, but must still begin in the displayed text.
  const limit = after ?? first + starts.length
  return (row: MarginNote, purpose: 'jump' | 'preview' = 'jump') => {
    const range = purpose === 'preview' ? row.review?.candidate : row.hint && row
    if (!range || range.first === undefined || range.after === undefined || range.after <= range.first) return
    const start = starts[range.first - first]
    if (start === undefined || range.after > limit) return
    const end = starts[range.after - first]
    return { start, end: end === undefined ? text.length : end - (text[end - 2] === '\r' ? 2 : 1) }
  }
}
