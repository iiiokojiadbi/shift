import {
  frontmatter,
  type Heading,
  headings,
  lineCount,
  lineOutside,
  linkTargets,
  type MappedSection,
  TOC_END,
  TOC_START,
  unfenced,
} from '../markdown'
import { dirname, normalize } from '../paths'
import { type DocsSettings } from '../project/settings'
import { type Store } from '../project/store'
import { isFile, trimDir } from './access'
import { type ShadowEntry, type ShadowIndex } from './scan'
import { characterCount } from './shadow'

// `##` and `###` outside code fences, each with the `> ` line right under it as its note.
export function outline(text: string): Heading[] {
  return headings(text).filter(heading => heading.level === 2 || heading.level === 3)
}

// The text with its toc block written from its headings: in place of the old block — its markers on lines of their own,
// outside code fences — else right under the `# ` title; null when there is neither.
export function withToc(text: string): string | null {
  const rows = outline(text).map(
    heading => `${'  '.repeat(heading.level - 2)}- ${heading.title}${heading.note === '' ? '' : ` - ${heading.note}`}`,
  )
  const lines = text.split('\n')
  const start = lineOutside(lines, line => line.trim() === TOC_START)
  const end = start === -1 ? -1 : lineOutside(lines, line => line.trim() === TOC_END, start + 1)
  const eol = lines[0]?.endsWith('\r') ? '\r' : ''
  const block = [TOC_START, ...rows, TOC_END].map(line => `${line}${eol}`)
  if (end !== -1) return [...lines.slice(0, start), ...block, ...lines.slice(end + 1)].join('\n')
  const title = headings(text).find(heading => heading.level === 1)
  if (title === undefined) return null

  return [...lines.slice(0, title.line), eol, ...block, ...lines.slice(title.line)].join('\n')
}

export function description(text: string): string | null {
  const found = frontmatter(text).get('description') ?? ''

  return found === '' ? null : found
}

// What a document breaks of the settings: its description and its length.
export function docRemarks(text: string, docs: DocsSettings): string[] {
  const remarks: string[] = []
  const about = description(text)
  if (about === null) remarks.push(NO_DESCRIPTION)
  else if (docs.maxDescription !== null && about.length > docs.maxDescription) {
    remarks.push(`a description of ${about.length} characters, over \`[docs] max_description = ${docs.maxDescription}\``)
  }
  const lines = lineCount(text)
  if (docs.maxLines !== null && lines > docs.maxLines) {
    remarks.push(`${lines} lines, over \`[docs] max_lines = ${docs.maxLines}\` — split it by topic`)
  }
  if (docs.toc && withToc(text) === null) remarks.push('no `# ` title line for the toc to go under')

  return remarks
}

// Links to documents that are not there: in a Markdown file, outside code fences, a link — `[text](file.md)` or a
// reference's `[ref]: file.md` — from the file's own folder (from the root with a leading `/`); then a bare
// `<folder>/….md` path anywhere else in the text, from the project's root. A path with `<` or `*` is a pattern, a URL
// is not the project's, and a link's `?query` and `#fragment` are not part of its file.
export async function brokenLinks(store: Store, root: string, path: string, text: string, dirs: readonly string[]): Promise<string[]> {
  const targets = new Map<string, string | null>()
  let bare = text
  if (path.endsWith('.md')) {
    bare = unfenced(text)
    for (const { link, file } of linkTargets(text)) {
      if (!link.endsWith('.md') || /^[a-z][\w+.-]*:|^\/\//i.test(link) || link.includes('*')) continue
      targets.set(link, file === null ? null : normalize(file.startsWith('/') ? file.slice(1) : `${dirname(path)}/${file}`))
    }
    bare = bare.replace(/\]\([^)]*\)/g, ']()').replace(/^ {0,3}\[[^\]]+\]:.*$/gm, '')
  }
  for (const dir of dirs.map(trimDir).filter(entry => !isFile(entry))) {
    const pattern = new RegExp(`(?<![\\w./-])${escapeRegExp(dir)}/[^\\s\`'"()\\[\\],:;»<>*]+?\\.md(?![\\w-])`, 'g')
    for (const found of bare.matchAll(pattern)) if (!targets.has(found[0])) targets.set(found[0], found[0])
  }
  const missing: string[] = []
  for (const [link, target] of targets) {
    if (target === null || !(await store.exists(`${root}/${target}`))) missing.push(link)
  }

  return missing
}

export function shadowChecks({ shape, hints }: ShadowEntry, docs: DocsSettings) {
  const lines = shape?.lines ?? 0
  const descriptionLength = characterCount(hints?.description ?? '')
  const longFile = docs.maxLines !== null && lines > docs.maxLines
  const longDescription = docs.maxDescription !== null && descriptionLength > docs.maxDescription
  const toc = docs.toc && shape?.toc !== 'current' ? shape?.toc : undefined
  const missingDescription = !!shape && !hints?.description && !hints?.reviews?.some(row => !row.title)
  return { lines, descriptionLength, longFile, longDescription, toc, missingDescription }
}

export function shadowRemarks(index: ShadowIndex, docs: DocsSettings, overview = false) {
  const issues: string[] = []
  let missing = 0,
    review = 0
  for (const [path, entry] of Object.entries(index)) {
    const { lines, descriptionLength, longFile, longDescription, toc, missingDescription } = shadowChecks(entry, docs)
    if (missingDescription) missing++
    review += entry.hints?.reviews?.length ?? 0
    const reasons = []
    if (longFile) reasons.push(lines + ' lines, over max_lines = ' + docs.maxLines + ' — consider splitting by topic')
    if (longDescription) reasons.push(descriptionLength + ' description characters, over max_description = ' + docs.maxDescription)
    if (toc)
      reasons.push(toc === 'stale' ? 'stale toc — compare the contents list with the headings' : 'check toc markers and contents manually')
    if (reasons.length) issues.push('- ' + path + ' — ' + reasons.join(', '))
  }
  const shown = issues.slice(0, REPORT_DOCS)
  if (issues.length > shown.length) shown.push('- ' + (issues.length - shown.length) + ' more documents with warnings. Run sft docs check.')
  if (overview && missing) shown.push('Without a file description — ' + missing + '.')
  if (overview && review) shown.push('Hints needing review — ' + review + '. Run sft docs review.')
  return shown
}

export function missingSummaryRows(path: string, sections: readonly MappedSection[]): string[] {
  const missing = sections.filter(section => !section.summary).map(section => section.title)
  return missing.length ? [`- \`${path}\` — ${missing.join(' · ')}`] : []
}

export const NO_DESCRIPTION = 'no `description:` in its frontmatter'

// How many documents the report after a shift names one by one.
export const REPORT_DOCS = 10

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
