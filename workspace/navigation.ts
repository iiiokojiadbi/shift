import type { Target } from '../core/src/documents/addresses'
import { mapBounds } from '../core/src/documents/map-format'
import { type ShadowIndex } from '../core/src/documents/scan'
import { sectionTrail, shadowSections } from '../core/src/documents/shadow'
import { DIR } from '../core/src/layout'
import { type HeadingMode, headings, shadowHeadings, type ShadowHints, type ShadowReview, type ShadowSection } from '../core/src/markdown'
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

export type RelatedRows = Record<number, { path: string; section: string }>

// Resolve only the document rows that survived role filtering and folding.
// The same basename or local heading can appear in several branches.
export async function sessionTargets(
  text: string,
  snapshot: ShadowIndex,
  resolve: (ids: string[]) => Promise<Target[]>,
  folded: string[] = [],
  linkOwners: ReadonlyMap<number, string> = new Map(),
) {
  const compact = new Set(folded)
  const files = new Map<string, string>()
  for (const [path, entry] of Object.entries(snapshot)) {
    if (entry.addressVersion) files.set(String(entry.addressVersion[0]), path)
  }
  const targets: Record<number, Omit<MapRow, 'line'>> = {}
  const lines = text.split('\n')
  const { start, end } = mapBounds(lines)
  const headings = new Map<number, { path: string; address: string; label: string }>()
  let path: string | undefined
  let number: string | undefined
  for (let i = start + 1; i < end; i++) {
    const line = lines[i]!
    if (line.trimEnd() === '## Knowledge') break
    if (line && !line.startsWith(' ')) {
      const file = /^- (\d+) `([^`]+)`/.exec(line)
      number = file?.[1]
      path = number && files.get(number)
      if (path && file) targets[i] = { path, label: file[2], address: number }
      continue
    }
    if (!path || !number) continue
    const item = /^ +- (([a-z]+\d*) .+)/.exec(line)
    if (item) headings.set(i, { path, address: number + item[2], label: item[1]! })
  }
  if (!headings.size) return targets
  const addresses = await resolve([...headings.values()].map(row => row.address))
  const sections = new Map(addresses.map(target => [target.id, target]))
  for (const [i, row] of headings) {
    const target = sections.get(row.address)
    if (!target?.title || target.path !== row.path) continue
    // A heading can end in a literal backslash and the next line can
    // look exactly like another section's hint. Only skip this code's hint.
    const hint = row.label.endsWith('\\') && snapshot[row.path]?.hints?.sections.find(h => h.title === target.title)?.summary
    // Compaction can drop a bullet-like hint but retain the matching
    // child as the parent of a deeper topic. Its code still names that child.
    if (hint && lines[i + 1] === '    ' + hint) {
      const child = headings.get(i + 1)
      const title = child && sections.get(child.address)?.title
      // A virtual descendant uses a standalone address. Its indentation
      // in the delivered tree identifies the branch that survived folding.
      const nested = /^ {6,}- /.test(lines[i + 2] ?? '')
      // A link on the parent can keep its bullet-like hint even when
      // the actual child was folded away. Use the generated link's owner.
      const owner = linkOwners.get(i + 2)
      const retained = compact.has(row.path) && title && (owner === title || nested)
      if (!retained) headings.delete(i + 1)
    }
    const label = hint ? row.label.slice(0, -1) : row.label
    targets[i] = { ...row, label, section: target.title }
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
    if (line.trimEnd() === '## Knowledge') knowledge = true
    if (line.trimEnd() === '## Documents') knowledge = false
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

export interface HintNode {
  label: string
  fileTitle?: boolean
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
  // Identify the document title before filtering out branches without notes.
  const first = headings[0]
  const titleLine = first?.level === 1 && headings.findLast(h => h.level === 1) === first ? first.line : undefined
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
    else if (line === titleLine) node.fileTitle = true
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
  depth: number
  headings: string[]
  hint?: ShadowSection
  review?: ShadowReview
  first?: number
  after?: number
}

// Keep file coordinates even for an excerpt. A candidate is never a jump target.
export function marginNotes(text: string, mode: HeadingMode, hints: ShadowHints, part?: { first: number; after?: number }) {
  const rows: { node: HintNode; parents: HintNode[]; first?: number; after?: number }[] = []
  function collect(nodes: HintNode[], parents: HintNode[]) {
    for (const node of nodes) {
      const first = node.hint?.first ?? node.line
      const after = node.hint?.after ?? (first === undefined ? undefined : first + 1)
      const inView = !part || (first !== undefined && first >= part.first && (after ?? Infinity) <= (part.after ?? Infinity))
      if ((node.hint || node.review) && inView) rows.push({ node, parents, first, after })
      collect(node.children, [...parents, node])
    }
  }
  collect(hintTree(text, mode, hints), [])
  rows.sort((a, b) => (a.first ?? Infinity) - (b.first ?? Infinity))
  // Only a contiguous run of cards can share a heading. An inserted passage
  // breaks the run, and an excerpt can omit a parent's own card.
  let previous: HintNode[] = []
  return rows.map(({ node, parents, first, after }): MarginNote => {
    const branch = parents.filter(parent => !parent.fileTitle)
    const headings = branch.filter((parent, i) => parent !== previous[i]).map(parent => parent.label)
    previous = [...branch, node]
    const { label, hint, review } = node
    return { label, parents: parents.map(parent => parent.label), depth: branch.length, headings, hint, review, first, after }
  })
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
