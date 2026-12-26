// Every record and document is read by these: a heading is a `#` line outside code fences, so a `## ` inside a
// fenced command or example — in the letter's Hold, a runbook entry, a document — never cuts what it is in.

import { mdxCode } from './mdx'

export type HeadingMode = boolean | 'txt' | 'mdx'
export function shadowMode(path: string): HeadingMode {
  return path.endsWith('.txt') ? 'txt' : path.endsWith('.mdx') ? 'mdx' : true
}

export type Heading = { level: number; title: string; line: number; note: string }

const HEADING = /^ {0,3}(#{1,6}) +(.+?)\s*$/
// In project Markdown even an unnamed ATX heading ends the preceding section.
const SHADOW_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*\r?$/
const FENCE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?$/

// The text with its fenced lines left out: a check over raw text never reads an example as the record.
export function unfenced(text: string): string {
  const lines = text.split('\n')
  const inside = fenced(lines)

  return lines.filter((_, at) => !inside.has(at)).join('\n')
}

// The lines inside code fences, the fences included: an opener of three or more backticks or tildes, closed by a line
// of the same character at least as long with nothing else on it. A backtick opener with a backtick after it is
// inline code, and an opener never closed is no fence, so a stray one never hides the rest of a record. A leading
// frontmatter is fenced too: a `# ` comment in it is no title.
export function fenced(lines: readonly string[], throughEnd = false): Set<number> {
  return codeBlocks(lines, throughEnd).inside
}

// The outer construct wins. A fence in a JSX comment is source text, just
// as a JSX comment in a Markdown example cannot hide the next heading.
export function codeBlocks(lines: readonly string[], mode: HeadingMode) {
  const inside = new Set<number>()
  let unclosed: number | undefined
  if (mode === 'txt') return { inside, code: undefined, unclosed }
  const front =
    lines[0]?.replace(/^\uFEFF/, '').trimEnd() === '---' ? lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---') : -1
  for (let index = 0; index <= front; index++) inside.add(index)
  function skip(at: number) {
    if (inside.has(at)) return true
    const [, mark = '', info = ''] = FENCE.exec(at === 0 ? lines[0]!.replace(/^\uFEFF/, '') : lines[at]!) ?? []
    if (mark === '' || (mark.startsWith('`') && info.includes('`'))) return false
    const closer = new RegExp(`^ {0,3}${mark.startsWith('`') ? '`' : '~'}{${mark.length},}\\s*$`)
    let close = at + 1
    while (close < lines.length && !closer.test(lines[close] ?? '')) close++
    if (close === lines.length) unclosed = at + 1
    if (close === lines.length && !mode) return false
    for (let index = at; index <= close; index++) inside.add(index)
    return true
  }
  if (mode === 'mdx') return { inside, code: mdxCode(lines, skip), unclosed }
  for (let at = front + 1; at < lines.length; at++) skip(at)
  return { inside, code: undefined, unclosed }
}

// The first line at or after `from` outside code fences that `matches`; -1 when there is none. A marker the mod
// writes is found only on a line of its own, never in an example or a sentence that names it.
export function lineOutside(lines: readonly string[], matches: (line: string) => boolean, from = 0): number {
  const inside = fenced(lines)

  return lines.findIndex((line, index) => index >= from && !inside.has(index) && matches(line))
}

export const TOC_START = '<!-- toc -->'
export const TOC_END = '<!-- /toc -->'

// The targets of a text's Markdown links outside code fences — inline, in `<…>` or bare, with or without a title, and
// reference definitions — each as written, without its `?query` and `#fragment`, and as the file is named:
// `my%20guide.md` is `my guide.md`, `a%23b.md` is `a#b.md`; null when it does not decode.
export function linkTargets(text: string): { link: string; file: string | null }[] {
  const bare = unfenced(text)
  const found = [
    ...bare.matchAll(/\]\(<([^<>\n]+)>(?:\s[^)]*)?\)/g),
    ...bare.matchAll(/\]\(([^)\s<>]+)(?:\s[^)]*)?\)/g),
    ...bare.matchAll(/^ {0,3}\[[^\]]+\]:[ \t]*<([^<>\n]+)>/gm),
    ...bare.matchAll(/^ {0,3}\[[^\]]+\]:[ \t]*([^\s<>]+)/gm),
  ]

  return found.map(match => {
    const link = (match[1] ?? '').replace(/[?#].*$/, '')
    try {
      return { link, file: decodeURIComponent(link) }
    } catch {
      return { link, file: null }
    }
  })
}

// Every heading outside code fences: its level, its title, its line from 1, and the `> ` line right under it.
export function headings(text: string, shadow: HeadingMode = false): Heading[] {
  const lines = text.split('\n')
  if (shadow === 'txt') return []
  if (shadow && lines[0]) lines[0] = lines[0].replace(/^\uFEFF/, '')
  const { inside, code } = codeBlocks(lines, shadow)
  const pattern = shadow ? SHADOW_HEADING : HEADING
  const found: Heading[] = []
  for (const [index, line] of lines.entries()) {
    const match = inside.has(index) || code?.has(index) ? null : pattern.exec(line)
    if (match === null) continue
    const under = lines[index + 1] ?? ''
    found.push({
      level: match[1]?.length ?? 1,
      title: shadow ? (match[2] ?? '').replace(/(?:^|[ \t]+)#+$/, '') : (match[2] ?? ''),
      line: index + 1,
      note: under.startsWith('> ') ? under.slice(2).trim() : '',
    })
  }

  return found
}

export type MappedSection = { title: string; summary: string }

export type ShadowSection = MappedSection & { binding?: string; first?: number; after?: number; pin?: boolean }
export type ShadowReview = {
  title: string
  binding?: string
  virtual?: boolean
  reason: string
  candidate?: { first: number; after: number }
}
export type ShadowHints = {
  managed?: boolean
  pins?: Pin[]
  description: string
  sections: ShadowSection[]
  reviews?: ShadowReview[]
}

export function reviewLabel(row: ShadowReview) {
  const { candidate } = row
  const where = candidate
    ? candidate.first + 1 === candidate.after
      ? `, candidate line ${candidate.after}`
      : `, candidate lines ${candidate.first + 1}-${candidate.after}`
    : ''
  return `${row.title || 'File description'} — needs review (${row.reason}${where})`
}

export function managedSections(text: string) {
  const lines = text.split('\n')
  return headings(text)
    .filter(heading => heading.level === 2)
    .map(heading => {
      let at = heading.line
      while (at < lines.length && !lines[at]?.trim()) at++
      const comment = /^ {0,3}<!-- shift:summary[ \t]+((?:(?!-->).)*?)[ \t]*-->[ \t\r]*$/.exec(lines[at] ?? '')
      return { title: heading.title, line: heading.line, summary: comment?.[1]?.trim() ?? '', commentLine: at + 1 }
    })
}

export function mappedSections(text: string): (MappedSection & Pick<Heading, 'line'>)[] {
  return managedSections(text).map(({ title, line, summary }) => ({ title, line, summary }))
}

export function mapSectionRows(sections: readonly MappedSection[]): string[] {
  return sections.length === 0
    ? []
    : ['', ...sections.flatMap(({ title, summary }) => (summary ? [`  - ${title}\\`, `    ${summary}`] : [`  - ${title}`]))]
}

// Preserve all heading levels. A suffix is convenient for reading, but annotations
// always bind to the complete chain. Repeated siblings have no unique address.
export function shadowBoundaries(text: string, mode: HeadingMode = true) {
  return headingPaths(headings(text, mode))
}

function headingPaths(outline: Heading[]) {
  const parents: Heading[] = []
  return outline.map(h => {
    while (parents.length && parents[parents.length - 1]!.level >= h.level) parents.pop()
    if (!h.title) return { ...h, chain: [], address: '' }
    parents.push(h)
    const chain = parents.map(p => p.title)
    return { ...h, chain, address: chain.join(' → ') }
  })
}

// Unnamed headings bound edits and change reports but have no navigable address.
export function shadowHeadings(text: string, mode: HeadingMode = true) {
  return shadowBoundaries(text, mode).filter(h => h.address)
}

function matchesHeading(chain: string[], title: string) {
  return chain.some((_, i) => chain.slice(i).join(' → ') === title)
}

export function shadowHeading(text: string, title: string, mode: HeadingMode = true, outline = shadowHeadings(text, mode)) {
  const matches = outline.filter(h => matchesHeading(h.chain, title))
  if (matches.length !== 1 || outline.some(h => h !== matches[0] && h.address === matches[0]?.address))
    throw Error('Section missing or ambiguous. Use a unique heading path from doc_outline or read the whole file.')
  return matches[0]!
}

// A CLI path may retain closing hashes. Use the original spelling on the
// outline's hierarchy so an unnamed or tab-separated parent still ends a branch.
function knowledgeHeading(text: string, title: string, outline: Heading[], literal: Heading[]) {
  const paths = headingPaths(outline)
  if (paths.some(h => matchesHeading(h.chain, title))) return shadowHeading(text, title, true, paths)
  const originals = new Map(literal.map(h => [h.line, h.title]))
  const spelled = outline.map(h => (h.title ? { ...h, title: originals.get(h.line) ?? h.title } : h))
  return shadowHeading(text, title, true, headingPaths(spelled))
}

// Zero-based line bounds including the heading and all nested sections.
export function sectionRange(text: string, title: string, shadow: HeadingMode = false, hints?: ShadowHints, knowledge = false) {
  const virtual = shadow && hints?.sections.find(row => row.first !== undefined && row.title === title)
  if (virtual) return { first: virtual.first!, after: virtual.after }
  const pending = shadow && hints?.reviews?.find(row => row.title === title)
  const literal = headings(text, shadow)
  // A real heading can still be read from disk if only its summary is stale.
  if (pending && (pending.virtual || !pending.candidate))
    throw Error(`${reviewLabel(pending)}. Read the whole file with numbered=true to check the source.`)
  // A knowledge title may contain literal arrows or closing hashes. Prefer
  // that spelling, but use the outline's boundaries for both paths and IDs.
  const matches = shadow ? [shadowHeading(text, title, shadow)] : literal.filter(h => h.title === title)
  const outline = knowledge ? headings(text, true) : literal
  if (knowledge && !matches.length) matches.push(knowledgeHeading(text, title, outline, literal))
  const heading = matches[0]
  if (!heading || matches.length !== 1)
    throw new Error('Section missing or ambiguous. Read the whole file or name a unique parent heading.')
  // An unclosed fence can hide a literal record heading from the outline.
  const bounds = knowledge && !outline.some(h => h.line === heading.line) ? literal : outline
  const next = bounds.find(h => h.line > heading.line && h.level <= heading.level)
  return { first: heading.line - 1, after: next ? next.line - 1 : undefined }
}

const PIN = /^ {0,3}> ?\[!IMPORTANT\]\s*$/
const QUOTED = /^ {0,3}> ?/

// A pinned block: a `> [!IMPORTANT]` quote, as GitHub draws it, outside code fences.
export type Pin = { section: string | null; text: string; virtual?: boolean }

// Use the same boundaries as section reads. An H1 or an unnamed heading
// ends the previous section even though it supplies no label for the quote.
export function pinned(text: string, marks: readonly Heading[], mode: HeadingMode): Pin[] {
  const lines = text.split('\n')
  const { inside, code } = codeBlocks(lines, mode)
  const found: Pin[] = []
  let next = 0
  for (let at = 0; at < lines.length; at++) {
    if (inside.has(at) || code?.has(at) || !PIN.test(lines[at] ?? '')) continue
    while (next < marks.length && marks[next]!.line <= at) next++
    const heading = marks[next - 1]
    let end = at + 1
    while (end < lines.length && !inside.has(end) && QUOTED.test(lines[end] ?? '')) end++
    const body = lines
      .slice(at + 1, end)
      .map(line => line.replace(QUOTED, ''))
      .join('\n')
      .trim()
    if (body !== '') found.push({ section: heading && heading.level > 1 && heading.title ? heading.title : null, text: body })
    at = end - 1
  }

  return found
}

const BLOCK_HTML =
  /^ {0,3}<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|nav|ol|p|pre|script|section|style|summary|table|tbody|td|textarea|tfoot|th|thead|tr|ul)(?:\s|\/?>|$)/i

// The letter opens with prose. A list, quote, heading or fence can start immediately
// after its last sentence. Leading template comments are invisible to the reader.
export function openingParagraph(section: string): string {
  const prose = section.trimStart().replace(/^(?:<!--[\s\S]*?-->\s*)+/, '')
  const lines: string[] = []
  for (const line of prose.split(/\r?\n/)) {
    if (
      !line.trim() ||
      BLOCK_HTML.test(line) ||
      /^ {0,3}(?:#{1,6}(?:\s|$)|>|(?:[-+*]|1[.)])\s|<!--|`{3,}|~{3,}|(?:[-*_]\s*){3,}$|=+\s*$)/.test(line)
    )
      break
    lines.push(line.trim())
  }
  return lines.join(' ').replace(/\s+/g, ' ')
}

// The blocks under the headings of `level`: each title with the text up to the next heading of that level or above.
export function blocks(text: string, level: number): { title: string; body: string }[] {
  const lines = text.split('\n')
  const marks = headings(text).filter(heading => heading.level <= level)

  return marks.flatMap((heading, at) =>
    heading.level === level
      ? [{ title: heading.title, body: lines.slice(heading.line, (marks[at + 1]?.line ?? lines.length + 1) - 1).join('\n') }]
      : [],
  )
}

// `## heading` blocks of a markdown file, trimmed; text before the first heading is dropped.
export function sections(text: string): Map<string, string> {
  return new Map(blocks(text, 2).map(block => [block.title, block.body.trim()]))
}

// The `# ` title; null without one.
export function title(text: string): string | null {
  return headings(text).find(heading => heading.level === 1)?.title ?? null
}

export function lineCount(text: string): number {
  return text.trimEnd().split('\n').length
}

// The refusal for a record over its line limit, with what to do about it; null within it.
export function overLimit(where: string, text: string, max: number, advice: string): string | null {
  const lines = lineCount(text)

  return lines > max ? `${where} is ${lines} lines, the limit is ${max}: ${advice}` : null
}

// The refusal for a date in a record, with why it has none; null without one.
export function dated(where: string, text: string, why: string): string | null {
  const date = findDate(text)

  return date === null ? null : `A date in ${where}: "${date}". ${why} Remove it.`
}

export const quote = (names: readonly string[], separator = ', ') => names.map(name => `"${name}"`).join(separator)

// Whether a value is one of a list of literals, narrowed to it.
export function isOneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return (list as readonly unknown[]).includes(value)
}

export function missingSections(text: string, required: readonly string[], where: string): string | null {
  const found = sections(text)
  const missing = required.filter(name => !found.has(name))
  if (missing.length > 0) return `${where} lacks sections: ${missing.map(m => `"## ${m}"`).join(', ')}.`

  return null
}

// A real day of a real month, in a name or a range too, never part of a version such as 0.32.2026 or v1.2.2026.
const DATES = [
  { pattern: /(?<![\d.])((?:19|20)\d{2})-(\d{2})-(\d{2})(?!\d|\.\d)/g, year: 1, month: 2, day: 3 },
  { pattern: /(?<![\w.])(\d{1,2})\.(\d{1,2})\.((?:19|20)\d{2})(?!\d|\.\d)/g, year: 3, month: 2, day: 1 },
]

export function findDate(text: string): string | null {
  for (const line of text.split('\n')) {
    if (DATES.some(({ pattern, ...at }) => [...line.matchAll(pattern)].some(found => isDay(found, at)))) return line.trim()
  }

  return null
}

function isDay(found: RegExpMatchArray, at: { year: number; month: number; day: number }): boolean {
  const [year, month, day] = [at.year, at.month, at.day].map(index => Number(found[index]))
  const date = new Date(Date.UTC(year ?? 0, (month ?? 0) - 1, day ?? 0))

  return date.getUTCFullYear() === year && date.getUTCMonth() === (month ?? 0) - 1 && date.getUTCDate() === day
}

// Every `- ` line of a text as an item; a line without a `[status]` has an empty one, a track item without `#<id>`
// a null id.
export function formatK(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(0)}K` : String(n)
}

// `key: value` lines between the leading `---` fences.
export function frontmatter(text: string): Map<string, string> {
  const found = new Map<string, string>()
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  for (const line of (match?.[1] ?? '').split(/\r?\n/)) {
    const colon = line.indexOf(':')
    if (colon > 0) found.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim())
  }

  return found
}

export function bullets(body: string | undefined): string[] {
  return (body ?? '')
    .split('\n')
    .filter(line => line.startsWith('- '))
    .map(line => line.slice(2))
}

// FNV-1a over the text: whether a file restamped really changed, without keeping its text.
export function textFingerprint(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)

  return hash >>> 0
}
