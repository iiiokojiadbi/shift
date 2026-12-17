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
  for (const { address, chain, title } of headings) {
    const item = pending.get(address)
    const real = item && item.hint?.first === undefined && !item.review?.virtual && !duplicates.has(address)
    const node: HintNode = real ? item : { label: title, children: [] }
    node.label = title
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
