import { frontmatter, type Heading, headings, linkTargets, type MappedSection, unfenced } from '../markdown'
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

export function description(text: string): string | null {
  const found = frontmatter(text).get('description') ?? ''

  return found === '' ? null : found
}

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

// How many documents the report after a shift names one by one.
export const REPORT_DOCS = 10

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
