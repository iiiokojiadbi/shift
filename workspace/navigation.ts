import { mapBounds, type ShadowIndex } from '../core/src/docs'
import { type HeadingMode, shadowHeadings, type ShadowHints, type ShadowReview, type ShadowSection } from '../core/src/markdown'
import { sectionTrail, shadowSections } from '../core/src/shadow'

// Local labels never replace link targets. Store an explicit path only when the rendered text is ambiguous.
export type MapLabels = Record<number, { depth: number; label: string; section?: string }>

interface MapRow {
  line: string
  path?: string
  section?: string
  label?: string
  knowledge?: boolean
  always?: boolean
}

export function mapLinks(text: string, labels: MapLabels = {}): MapRow[] {
  const lines = text.split('\n')
  const { start, end } = mapBounds(lines)
  let path: string | undefined
  let knowledge = false
  let indent = ''
  return lines.map((line, i) => {
    if (i <= start || i >= end) return { line }
    if (line.trimEnd() === '## Knowledge') knowledge = true
    if (line.trimEnd() === '## Documents') knowledge = false
    const always = line.startsWith('* ')
    const file = /^[-*] `([^`]+)`/.exec(line)
    if (file) path = file[1]
    else if (line.trim() && !line.startsWith(' ')) path = undefined
    const row = labels[i]
    const bullet = path && line.startsWith('  - ') && line.trimEnd().slice(4)
    const summary = bullet && bullet.length > 1 && bullet.endsWith('\\') && lines[i + 1]?.startsWith('    ')
    const section = row?.section ?? (bullet ? bullet.slice(0, summary ? -1 : undefined) : undefined)
    if (!line.startsWith('    ')) indent = ''
    if (section && row) {
      indent = '  '.repeat(row.depth)
      line = line.replace(section, () => row.label)
    }
    return file || section
      ? { line: indent + line, path, section, label: row?.label ?? section, knowledge, ...(always ? { always } : {}) }
      : { line: indent + line }
  })
}

export function mapLabels(text: string, snapshot: ShadowIndex) {
  const labels: MapLabels = {}
  let sections: ReturnType<typeof shadowSections> = []
  let position = 0
  let trail = sectionTrail()
  for (const [i, { line, path, section }] of mapLinks(text).entries()) {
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

export interface HintNode {
  label: string
  line?: number
  hint?: ShadowSection
  review?: ShadowReview
  children: HintNode[]
}

// Hints are saved in edit order. Walk the document instead, keeping only
// branches with advice. A virtual or missing title has no inferred parents.
export function hintTree(text: string, mode: HeadingMode, hints: ShadowHints) {
  const roots: HintNode[] = []
  const stack: HintNode[] = []
  const pending = new Map<string, HintNode>()
  for (const hint of hints.sections) pending.set(hint.title, { label: hint.title, hint, children: [] })
  for (const review of hints.reviews ?? []) if (review.title) pending.set(review.title, { label: review.title, review, children: [] })
  const headings = shadowHeadings(text, mode)
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const { address } of headings) {
    if (seen.has(address)) duplicates.add(address)
    seen.add(address)
  }
  for (const { address, chain, title, line } of headings) {
    const item = pending.get(address)
    const real = item && item.hint?.first === undefined && !item.review?.virtual && !duplicates.has(address)
    const node: HintNode = real ? item : { label: title, children: [] }
    node.label = title
    if (real) node.line = line - 1
    stack.length = chain.length - 1
    stack.push(node)
    if (!real) continue
    pending.delete(address)
    let children = roots
    for (const parent of stack) {
      if (children.at(-1) !== parent) children.push(parent)
      children = parent.children
    }
  }
  return roots.concat([...pending.values()])
}

export interface MarginNote {
  label: string
  parents: string[]
  hint?: ShadowSection
  review?: ShadowReview
  first?: number
  after?: number
}

// Keep file coordinates even for an excerpt. A candidate is never a jump target.
export function marginNotes(text: string, mode: HeadingMode, hints: ShadowHints, part?: { first: number; after?: number }) {
  const rows: MarginNote[] = []
  function collect(nodes: HintNode[], parents: string[]) {
    for (const node of nodes) {
      const { label, hint, review } = node
      const first = hint?.first ?? node.line
      const after = hint?.after ?? (first === undefined ? undefined : first + 1)
      if (hint || review) {
        const inView = first !== undefined && first >= (part?.first ?? 0) && (after ?? Infinity) <= (part?.after ?? Infinity)
        if (!part || inView) rows.push({ label, parents, hint, review, first, after })
      }
      collect(node.children, [...parents, label])
    }
  }
  collect(hintTree(text, mode, hints), [])
  return rows.sort((a, b) => (a.first ?? Infinity) - (b.first ?? Infinity))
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
