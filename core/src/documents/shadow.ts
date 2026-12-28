// The archive and the in-memory store produce the same compact projection.
// Keep unnamed boundaries for change detection, but never offer them as links.
import {
  codeBlocks,
  frontmatter,
  type HeadingMode,
  headings,
  lineCount,
  pinned,
  reviewLabel,
  shadowBoundaries,
  type ShadowHints,
  textFingerprint,
  TOC_END,
  TOC_START,
} from '../markdown'
import { noticeHeading } from '../texts/suggestions'

// Only an existing pair of standalone markers can be maintained in Shadow Docs.
// Preserve the delimiters and use their line ending for generated rows.
export function shadowToc(text: string, mode: HeadingMode = true) {
  if (mode === 'txt' || !text.includes('toc -->')) return
  const lines = text.split('\n')
  const { inside, code, unclosed } = codeBlocks(lines, mode)
  const marks = lines.flatMap((line, i) => (!inside.has(i) && !code?.has(i) && [TOC_START, TOC_END].includes(line.trim()) ? [i] : []))
  if (!marks.length) return
  const [first = -1, end = -1] = marks
  const before = lines.slice(first + 1, end).map(line => line.replace(/\r$/, ''))
  // A bullet can define a reference used outside the contents list.
  const unsafeRow = (line: string) => !/^(?:  )?- \S.*$/.test(line) || line.includes('<!--') || line.includes(']:')
  const unsafe =
    unclosed ||
    marks.length !== 2 ||
    /\r(?!\n)/.test(text) ||
    lines[first]?.trimEnd() !== TOC_START ||
    lines[end]?.trimEnd() !== TOC_END ||
    before.some(unsafeRow)
  if (unsafe) return { state: 'manual' as const }
  const rows = headings(text, mode)
    .filter(h => h.level === 2 || h.level === 3)
    .map(h => (h.level === 3 ? '  - ' : '- ') + h.title + (h.note ? ' - ' + h.note : ''))
  if (rows.some(unsafeRow)) return { state: 'manual' as const }
  const state = before.length === rows.length && before.every((row, i) => row === rows[i]) ? 'current' : 'stale'
  return { state, first, end, before, rows } as const
}

type Boundary = [address: string, line: number, body: number, alias?: string]

export function shadowShape(text: string, managed = false, mode: HeadingMode = true) {
  const lines = text.split('\n')
  const topics = shadowBoundaries(text, mode)
  const counts = new Map<string, number>()
  // Only literal arrows need extra data to recover the exact heading chain.
  const literalChains: [string, string[]][] = []
  for (const { chain } of topics) {
    for (let i = 0; i < chain.length; i++) {
      const name = chain.slice(i).join(' → ')
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
  }
  const boundaries = topics.map(({ address, title, line, level, chain }, i): Boundary => {
    const end = (topics[i + 1]?.line ?? lines.length + 1) - 1
    const contents = lines.slice(line, end).join('\n').trim()
    const literal = chain.some(part => part.includes('→'))
    if (literal) literalChains.push([address, chain])
    const body = textFingerprint(literal ? JSON.stringify(chain) + '\0' + contents : contents)
    const row: Boundary = [address, line, body]
    if (level === 2 && counts.get(address) === 1) row.push(counts.get(title) === 1 ? title : '')
    return row
  })
  return {
    toc: shadowToc(text, mode)?.state ?? null,
    lines: lineCount(text),
    hash: textFingerprint(text),
    intro: textFingerprint(
      lines
        .slice(0, (topics[0]?.line ?? lines.length + 1) - 1)
        .join('\n')
        .trim(),
    ),
    boundaries,
    ...(literalChains.length ? { literalChains } : {}),
    ...(!topics.length && lines.length <= 512 ? { rows: lines.map(textFingerprint) } : {}),
    ...(managed ? { archived: frontmatter(text.replace(/^\uFEFF/, '')).get('archived') === 'true', pins: pinned(text, topics, mode) } : {}),
  }
}
export type ShadowShape = ReturnType<typeof shadowShape>

export function shadowTarget(path: string, shape: ShadowShape) {
  const addresses = new Map<string, string>()
  const sections: string[] = []
  for (const [name, , , alias] of shape.boundaries) {
    if (alias === undefined) continue
    if (alias) addresses.set(alias, name)
    sections.push(name)
  }
  return { path, sections, addresses }
}

// A session remembers only fingerprints and section names, never a second copy
// of a document. Small unsectioned files can also identify a changed span.
export type OutlinePrint = { hash: number; sections?: [string, number][]; rows?: number[] }
export function outlinePrint(text: string, shadow: HeadingMode = false): OutlinePrint {
  if (shadow) return shadowPrint(shadowShape(text, false, shadow))
  const body = text
  const lines = body.split('\n')
  const hash = textFingerprint(body)
  const base = { hash }
  const topics = headings(body).filter(heading => heading.level === 2)
  if (!topics.length) return lines.length <= 512 ? { hash, rows: lines.map(textFingerprint) } : base
  const sections: [string, number][] = topics.map((heading, i) => [
    heading.title,
    textFingerprint(
      lines
        .slice(heading.line, (topics[i + 1]?.line ?? lines.length + 1) - 1)
        .join('\n')
        .trim(),
    ),
  ])
  return { ...base, sections }
}

export function shadowPrint(shape: ShadowShape) {
  const { hash, boundaries, rows } = shape
  const base = { hash }
  if (!boundaries.length) return rows ? { ...base, rows } : base
  return { ...base, sections: boundaries.map(([name, , part]): [string, number] => [name, part]) }
}

// Indent only under a visible ancestor. A literal arrow in a heading is text.
export function sectionTrail(shape?: ShadowShape, hints?: ShadowHints) {
  const literal = new Map(shape?.literalChains)
  const passages = new Map(hints?.sections.map(row => [row.title, row.first]))
  const boundaries = shape?.boundaries ?? []
  const parents: string[] = []
  let cursor = 0
  return (name: string) => {
    const first = passages.get(name)
    if (first !== undefined) {
      // Passages arrive in document order. A hidden or unnamed heading can
      // end the visible branch before the passage starts.
      while (cursor < boundaries.length && boundaries[cursor]![1] <= first + 1) cursor++
      if (parents.at(-1) !== boundaries[cursor - 1]?.[0]) parents.length = 0
      return { depth: parents.length, label: name }
    }
    const chain = literal.get(name)
    while (parents.length) {
      const last = parents.at(-1)!
      if (chain ? chain.some((_, i) => i > 0 && chain.slice(0, i).join(' → ') === last) : name.startsWith(last + ' → ')) break
      parents.pop()
    }
    const depth = parents.length
    const label = depth ? name.slice(parents.at(-1)!.length + 3) : name
    parents.push(name)
    return { depth, label }
  }
}

export function shadowSections(shape: ShadowShape, hints?: ShadowHints) {
  const real: { title: string; line: number; summary: string; pin?: boolean }[] = shape.boundaries
    .filter(([name]) => name)
    .map(([title, line]) => ({ title, line, summary: '' }))
  const virtual = hints?.sections.filter(row => row.first !== undefined) ?? []
  return virtual.length ? real.concat(virtual.map(row => ({ ...row, line: row.first! + 1 }))).sort((a, b) => a.line - b.line) : real
}

export type ReviewWatch = { pending?: string[]; annotations?: [string, number][] }
export function hintPrint(hint: ShadowHints['sections'][number]) {
  return textFingerprint(JSON.stringify([hint.summary, hint.pin, hint.binding ?? hint.first !== undefined]))
}

export function reviewWatch(hints?: ShadowHints): ReviewWatch {
  return {
    ...(hints?.reviews?.length ? { pending: hints.reviews.map(row => row.title) } : {}),
    ...(hints?.sections.length ? { annotations: hints.sections.map(row => [row.title, hintPrint(row)] as [string, number]) } : {}),
  }
}

// Only transitions into or out of review matter. A moved candidate alone
// must not repeat a notice, and a deleted annotation is not a confirmation.
export function reviewChanges(prior: ReviewWatch, hints?: ShadowHints) {
  const pending = new Set(prior.pending)
  const changes: string[] = []
  for (const review of hints?.reviews ?? []) {
    if (!pending.delete(review.title)) changes.push(reviewLabel({ ...review, title: noticeHeading(review.title) }))
  }
  for (const title of pending) {
    const active = title ? hints?.sections.some(row => row.title === title) : hints?.description
    changes.push(`${noticeHeading(title) || 'File description'} — ${active ? 'verified' : 'annotation removed'}`)
  }
  return changes
}

export type TextSize = { characters: number; tokens: number }
export type DocumentSizes = { file: TextSize; outline: TextSize }
export function characterCount(text: string) {
  let count = 0
  for (const _char of text) count++
  return count
}

export function outlineRows(
  path: string,
  shape: ShadowShape,
  hints?: ShadowHints,
  range?: { first: number; after?: number },
  { filter }: { filter?: string } = {},
) {
  const description = hints?.description
  const needle = filter?.toLowerCase()
  const rows = shadowSections(shape, hints)
    .filter(row => !range || (row.line > range.first && (range.after === undefined || row.line <= range.after)))
    .filter(row => !needle || row.title.toLowerCase().includes(needle) || row.summary.toLowerCase().includes(needle))
  const titles = range ? new Set(rows.map(row => row.title)) : undefined
  // In search results keep a warning on the same page as its heading.
  const pending = needle ? new Map(hints?.reviews?.map(review => [review.title, reviewLabel(review)])) : undefined
  const reviews = hints?.reviews?.filter(
    review =>
      !review.title ||
      (!needle &&
        (!range ||
          titles?.has(review.title) ||
          (review.candidate &&
            review.candidate.first >= range.first &&
            (range.after === undefined || review.candidate.after <= range.after)))),
  )
  return [
    `${path} — ${shape.lines} lines`,
    needle
      ? ''
      : description || (!hints?.reviews?.some(h => !h.title) && (shape.lines >= 200 || rows.length >= 30) ? 'No file description.' : ''),
    ...(reviews?.map(reviewLabel) ?? []),
  ]
    .filter(Boolean)
    .map(text => ({ text, name: '' }))
    .concat(
      rows.map(h => ({
        text: [`${h.line}  ${pending?.get(h.title) ?? h.title}`, h.pin ? 'pinned' : '', h.summary].filter(Boolean).join(' — '),
        name: h.title,
      })),
    )
}

export function outlineText(path: string, shape: ShadowShape, hints?: ShadowHints, range?: { first: number; after?: number }) {
  return outlineRows(path, shape, hints, range)
    .map(row => row.text)
    .join('\n')
}
