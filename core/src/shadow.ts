// The archive and the in-memory store produce the same compact projection.
// Keep unnamed boundaries for change detection, but never offer them as links.
import { frontmatter, pinned, shadowBoundaries, type ShadowHints, textFingerprint } from './markdown'

type Boundary = [address: string, line: number, body: number, alias?: string]

export function shadowShape(text: string, managed = false) {
  const lines = text.split('\n')
  const topics = shadowBoundaries(text)
  const counts = new Map<string, number>()
  for (const { chain } of topics) {
    for (let i = 0; i < chain.length; i++) {
      const name = chain.slice(i).join(' → ')
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
  }
  const boundaries = topics.map(({ address, title, line, level }, i): Boundary => {
    const end = (topics[i + 1]?.line ?? lines.length + 1) - 1
    const body = textFingerprint(lines.slice(line, end).join('\n').trim())
    const row: Boundary = [address, line, body]
    if (level === 2 && counts.get(address) === 1) row.push(counts.get(title) === 1 ? title : '')
    return row
  })
  return {
    hash: textFingerprint(text),
    intro: textFingerprint(
      lines
        .slice(0, (topics[0]?.line ?? lines.length + 1) - 1)
        .join('\n')
        .trim(),
    ),
    boundaries,
    ...(!topics.length && lines.length <= 512 ? { rows: lines.map(textFingerprint) } : {}),
    ...(managed ? { archived: frontmatter(text).get('archived') === 'true', pins: pinned(text) } : {}),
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

export function shadowPrint(shape: ShadowShape) {
  const { hash, boundaries, rows } = shape
  if (!boundaries.length) return rows ? { hash, rows } : { hash }
  return { hash, sections: boundaries.map(([name, , part]): [string, number] => [name, part]) }
}

export function shadowSections(shape: ShadowShape, hints?: ShadowHints) {
  const summaries = new Map(hints?.sections.map(row => [row.title, row.summary]))
  const real = shape.boundaries.filter(([name]) => name).map(([title, line]) => ({ title, line, summary: summaries.get(title) ?? '' }))
  const virtual = hints?.sections.filter(row => row.first !== undefined) ?? []
  return virtual.length ? real.concat(virtual.map(row => ({ ...row, line: row.first! + 1 }))).sort((a, b) => a.line - b.line) : real
}
