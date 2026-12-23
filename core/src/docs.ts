import { addressedEntry, addressSources, retainAddresses } from './address-map'
import {
  type AddressSource,
  addressSource,
  type AddressWatch,
  type FileAddresses,
  hasAddresses,
  knowledgePath,
  observeAddressSource,
  StaleAddressSource,
  type Target,
  unavailableID,
  withAddresses,
} from './addresses'
import { omitted } from './doc-exclusions'
import {
  BOARD,
  BOARD_KEY,
  decisionPaths,
  DIR,
  DOCS_MAX_DEPTH,
  GLOSSARY,
  KNOWLEDGE,
  LEGACY_USER,
  LETTER,
  MOD,
  NAMES,
  OWNER,
  SETTINGS,
  SHIFT_FILE,
} from './layout'
import { annotateMap, type KnowledgeLink, knowledgeLinks, linkablePath, linkProblem, type LinkTarget, linkTarget } from './links'
import {
  frontmatter,
  type Heading,
  headings,
  lineCount,
  lineOutside,
  linkTargets,
  type MappedSection,
  mappedSections,
  mapSectionRows,
  type Pin,
  pinned,
  sectionRange,
  shadowBoundaries,
  type ShadowHints,
  shadowMode,
  TOC_END,
  TOC_START,
  unfenced,
} from './markdown'
import { basename, dirname, documentFile, fromRoot, isInside, normalize, resolvePath } from './paths'
import { canCacheDocuments, keepRecordsOut } from './privacy'
import type { Project } from './project'
import { agentName, knowledgeFile, recordLabel } from './record-names'
import { isMechanism, knowledgeMap, ownerForSession } from './records'
import { archiveCall } from './saved'
import { docRoots, type DocsSettings, type Settings } from './settings'
import { characterCount, type DocumentSizes, outlineRows, shadowSections, type ShadowShape, shadowShape, shadowTarget } from './shadow'
import { fitDocuments, type MapItem, type StartupMap, visibleMapText } from './startup-map'
import { readKnowledge, type Store } from './store'
import type { KnowledgeFile } from './types'

// The project's documents the mod keeps, the ones `[docs] dirs` names — folders, or a single document such as
// AGENTS.md at the root: a map of them in SHIFT.md, a toc inside each, checks after the agent writes a file, a
// document's sections with line numbers, and the documents that mention a file. With none named the mod touches no
// document. Every document is read by one reader: its description and its headings outside code fences.

export { TOC_START, TOC_END } from './markdown'
export const SHADOW_PATH_ERROR = 'Choose a visible Shadow Docs path.'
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

export function isDoc(path: string, dirs: readonly string[], maxDepth = DOCS_MAX_DEPTH, shadow = false): boolean {
  return (
    dirname(path) !== KNOWLEDGE &&
    documentFile(path, shadow) &&
    dirs.map(trimDir).some(entry => {
      if (documentFile(entry, shadow)) return path === entry
      if (!path.startsWith(`${entry}/`)) return false
      const parts = path.slice(entry.length + 1).split('/')
      return parts.length - 1 <= maxDepth && !parts.slice(0, -1).some(folder => folder.startsWith('.'))
    })
  )
}

// Working records must not become ordinary documents (or receive a generated
// toc) when a project maps their directory.
function recordPaths({ files }: Settings) {
  return [
    BOARD,
    `${DIR}/${BOARD_KEY}`,
    LETTER,
    SETTINGS,
    OWNER,
    LEGACY_USER,
    GLOSSARY,
    SHIFT_FILE,
    files.owner,
    files.glossary,
    files.shift,
    files.legacyMap,
  ].filter((path): path is string => !!path)
}

function internalFile(settings: Settings, path: string) {
  return recordPaths(settings).some(file => file.toLowerCase() === path.toLowerCase()) || /^\.shift\/(drafts|sessions)\//i.test(path)
}

// Extras are main-only working files. They have no map addresses or annotations.
export function alwaysPath({ settings, working }: Project, path: string, session = false) {
  return (
    settings.files.always.includes(path) &&
    isInside(path) &&
    normalize(path) === path &&
    !/[\\:\0\r\n\x60]/.test(path) &&
    !path.split('/').some(part => /^\.git$/i.test(part) || (!session && /^\.shift$/i.test(part))) &&
    (!internalFile(settings, path) ||
      (session &&
        path.toLowerCase() === OWNER.toLowerCase() &&
        settings.files.owner.toLowerCase() !== path.toLowerCase() &&
        settings.files.glossary.toLowerCase() !== path.toLowerCase())) &&
    !working?.key(path)
  )
}

export async function alwaysFiles(project: Project, only?: string, session = false) {
  const paths = [...new Set(project.settings.files.always)].filter(
    path => (only === undefined || only === path) && alwaysPath(project, path, session),
  )
  const files = new Map<string, string>()
  if (!paths.length) return files
  if (project.store.nativeRecords) {
    const entries = await archiveCall<Record<string, string>>(project, { action: 'always-list', paths })
    for (const path of paths) if (Object.hasOwn(entries, path)) files.set(path, entries[path]!)
  } else
    for (const path of paths) {
      const file = project.root + '/' + path
      const real = project.store.realPath
      if (real && (await real(file)) !== (await real(project.root)) + '/' + path) continue
      const text = await project.store.read(file)
      if (text !== null) files.set(path, text)
    }
  return files
}

export function excludedDoc(settings: Settings, path: string, directory = false): boolean {
  path = normalize(path) ?? path
  return (
    dirname(path) === KNOWLEDGE ||
    internalFile(settings, path) ||
    settings.files.always.some(file => file.toLowerCase() === path.toLowerCase()) ||
    omitted(settings.docs.exclude, path, directory)
  )
}

// A mapped directory can overlap private files. Check both the configured
// name and, where available, the target of a filesystem alias.
export function projectFileAccess({ settings, store, root }: Project) {
  const { files, docs } = settings
  const resolved = store.realPath
  const physicalRoot = resolved?.(root)
  // A private setting can itself point through a link to a mapped file.
  // Resolve both sides once per observation, keeping the configured shared name usable.
  const privatePaths = new Set([
    ...recordPaths(settings),
    ...files.always,
    ...(docs.shadow.length ? docs.exclude.filter(rule => !rule.includes('*')) : []),
  ])
  const physical = (path: string) => (path === OWNER ? (store.userPath ?? path) : path === BOARD ? (store.boardPath ?? path) : path)
  const targets =
    resolved && Promise.all([...privatePaths].map(async path => ({ path: physical(path), target: await resolved(`${root}/${path}`) })))
  return async (path: string, mode: 'shadow' | 'mapped' | 'source') => {
    if (!resolved) return true
    const base = await physicalRoot
    const target = await resolved(`${root}/${path}`)
    if (!target) return true // Logical records can live entirely in the archive.
    if ((await targets)?.some(entry => entry.target === target && entry.path !== physical(path))) return false
    // The archive never follows source links. Keep their original name
    // available for an unavailable result unless a private alias hides it.
    if (mode === 'source') return true
    if (!base || !target.startsWith(`${base}/`)) return false
    const actual = target.slice(base.length + 1)
    if (actual !== physical(path) && (mode === 'shadow' || excludedDoc(settings, actual))) return false
    return true
  }
}

export function workerAccess(project: Project) {
  const { settings } = project
  const access = projectFileAccess(project)
  const { files, docs } = settings
  const shared = [files.shift, files.owner, files.glossary]
  const extra = new Set(files.always.map(path => path.toLowerCase()))
  const checked = new Map<string, Promise<boolean>>()
  const privateFile = (path: string) => internalFile(settings, path) || extra.has(path.toLowerCase())
  const visible = async (path: string, document: boolean) => {
    if (!isInside(path) || normalize(path) !== path || /[\\:\0]/.test(path)) return false
    const shadow = !!docs.shadow.length && !shared.includes(path) && dirname(path) !== KNOWLEDGE
    if (shadow && (!linkablePath(path, true) || path.split('/').some(part => /^\.(git|shift)$/i.test(part)))) return false
    if (shared.includes(path)) {
      if (project.problem || extra.has(path.toLowerCase())) return false
      if (
        path === files.glossary &&
        [...decisionPaths(files), files.shift, SHIFT_FILE].some(other => other.toLowerCase() === path.toLowerCase())
      )
        return false
      if (document || [BOARD, LETTER, SETTINGS].some(name => name.toLowerCase() === path.toLowerCase())) return false
      if (/^\.shift\/(drafts|sessions)\//i.test(path)) return false
    } else {
      if (privateFile(path)) return false
      if (dirname(path) !== KNOWLEDGE && (!isDoc(path, docRoots(docs), docs.maxDepth, shadow) || omitted(docs.exclude, path))) return false
    }
    if (!documentFile(path, shadow) && !shared.includes(path)) return false
    return access(path, shadow ? 'shadow' : 'mapped')
  }
  return (path: string, document = true) => {
    const key = (document ? 'doc:' : 'shared:') + path
    const result = checked.get(key) ?? visible(path, document)
    checked.set(key, result)
    return result
  }
}

function mapEntryPath(label: string | undefined, knowledge: boolean) {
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

function description(text: string): string | null {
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

function shadowRemarks(index: ShadowIndex, docs: DocsSettings, overview = false) {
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
    if (toc) reasons.push(toc === 'stale' ? 'stale toc — preview with sft shadow-toc' : 'check toc markers and contents manually')
    if (reasons.length) issues.push('- ' + path + ' — ' + reasons.join(', '))
  }
  const shown = issues.slice(0, REPORT_DOCS)
  if (issues.length > shown.length) shown.push('- ' + (issues.length - shown.length) + ' more documents with warnings. Run sft docs check.')
  if (overview && missing) shown.push('Without a file description — ' + missing + '.')
  if (overview && review) shown.push('Hints needing review — ' + review + '. Run sft docs review.')
  return shown
}

// After the agent wrote a file: a document puts the map in step at once; the file itself is settled by `settleDocs`
// once the run is over. The file's path from the root, or null when the docs do not follow it.
export async function followWrite(project: Project, file: string): Promise<string | null> {
  const { root, settings } = project
  if (!settings.enabled || !docRoots(settings.docs).length || !file.startsWith(`${root}/`)) return null
  const path = file.slice(root.length + 1)
  if (path.startsWith(`${DIR}/`) || excludedDoc(settings, path)) return null
  if (isDoc(path, docRoots(settings.docs), settings.docs.maxDepth, !!settings.docs.shadow.length))
    await refreshDocs(project, { tocs: false })

  return path
}

// The files written in a run, once it is over: each document's toc, and the remarks — a document's own, any file's
// links still not there — as lines of one note. Not after each write: a document written before the one it links to
// has no remark to make, and a toc written mid-run would make the agent read the file again before each next edit.
// The tocs are written by `write`, once the note went: a note that did not go finds them still to write. None when all
// is well: a check that speaks on every run is noise.
export async function settleDocs(project: Project, paths: readonly string[]): Promise<{ lines: string[]; write: () => Promise<string[]> }> {
  const { store, root, settings } = project
  const docs = settings.docs
  const read = new Map<string, string>()
  const tocs = new Map<string, string>()
  // A file changed since it was read keeps its change and is settled again with the next prompt: its toc is not written
  // over it, and its remarks are of the text before. The files skipped come back.
  const write = async () => {
    const skipped: string[] = []
    for (const [path, was] of read) {
      const next = tocs.get(path)
      if ((await store.read(`${root}/${path}`)) !== was) skipped.push(path)
      else if (next !== undefined) await store.write(`${root}/${path}`, next, was)
    }

    return skipped
  }
  if (!project.problem && settings.enabled && docs.shadow.length) {
    const lines =
      paths.length && (docs.toc || docs.maxLines || docs.maxDescription)
        ? shadowRemarks(await shadowMapIndex(project, [...new Set(paths)]), docs)
        : []
    return { lines, write }
  }
  if (project.problem || !settings.enabled || docs.dirs.length === 0) return { lines: [], write }
  const remarked: string[] = []
  let pins = false
  for (const path of paths) {
    if (excludedDoc(settings, path)) continue
    let text = await store.read(`${root}/${path}`)
    if (text === null) continue
    read.set(path, text)
    const doc = isDoc(path, docs.dirs, docs.maxDepth)
    if (doc && docs.toc) {
      const next = withToc(text)
      if (next !== null && next !== text) {
        tocs.set(path, next)
        text = next
      }
    }
    if (doc && pinned(text).length > 0) pins = true
    const remarks = [
      ...(doc ? docRemarks(text, docs) : []),
      ...(await brokenLinks(store, root, path, text, docs.dirs)).map(link => `a link to \`${link}\` that is not there`),
    ]
    if (remarks.length > 0) remarked.push(`\`${path}\`: ${remarks.join('; ')}.`)
  }
  const rewritten = [...tocs.keys()]
  const named = rewritten.map(path => `\`${path}\``).join(', ')
  // Pinned blocks past the limit are told when a document written has some: the write may be what passed it.
  const over = pins ? pinnedOver(await refreshDocs(project, { tocs: false }), docs) : null
  const lines = [
    ...(rewritten.length === 0
      ? []
      : [
          rewritten.length === 1
            ? `The mod wrote the toc of ${named}: read the file before editing it again.`
            : `The mod wrote the tocs of ${named}: read each before editing it again.`,
        ]),
    ...(over === null ? [] : [over]),
    ...remarked,
  ]

  return { lines, write }
}

// The documents with remarks and the root's Markdown files with a broken link, short enough to read after a shift:
// documents without a description as one line with a count, the other remarks for the first few documents and a count
// of the rest. Null when there are none.
export async function docsReport(
  project: Project,
  scope: 'shift' | 'setup' | 'migration' = 'shift',
  preview?: ShadowIndex,
): Promise<string | null> {
  const { store, root, settings } = project
  const docs = settings.docs
  const docsOff = !docRoots(docs).length
  const shadow = !!docs.shadow.length
  const offNote = 'Off: `[docs] dirs = []`, the mod leaves the documents alone.'
  if (!settings.enabled) return docsOff && scope === 'setup' ? offNote : null
  if ((docsOff || (shadow && !docs.toc && !docs.maxDescription && !docs.maxLines)) && scope === 'shift') return null
  const index = shadow && scope !== 'migration' ? (preview ?? (await shadowMapIndex(project).catch(() => null))) : {}
  if (!index) return 'Shadow Docs checks unavailable. Retry with sft docs check.'
  const checks = shadowRemarks(index, docs, scope === 'setup')
  if (shadow && scope === 'shift') return checks.join('\n') || null
  const rootFiles = docsOff || shadow ? [] : (await store.list(root, 'file')).filter(name => name.endsWith('.md'))
  const paths = new Set([...(await docPaths(store, root, docs.dirs, docs.maxDepth, docs.exclude)), ...rootFiles])
  const undescribed: string[] = []
  const lines: string[] = []
  const kept: Doc[] = []
  const links = scope === 'setup' ? await knowledgeLinks(project) : []
  const targets: LinkTarget[] = []
  if (shadow && links.length) {
    for (const [path, { shape }] of Object.entries(index)) {
      if (shape && !shape.archived && links.some(link => link.document === path)) targets.push(shadowTarget(path, shape))
    }
  }
  for (const path of paths) {
    if (excludedDoc(settings, path) || path === settings.files.shift) continue
    const text = (await store.read(`${root}/${path}`)) ?? ''
    if (isDoc(path, docs.dirs, docs.maxDepth)) {
      const record = readDoc(path, text)
      kept.push(record)
      if (links.length && !record.archived && linkablePath(path)) targets.push(linkTarget(path, text))
    }
    const own = isDoc(path, docs.dirs, docs.maxDepth) ? docRemarks(text, docs) : []
    if (own.includes(NO_DESCRIPTION)) undescribed.push(path)
    const remarks = [
      ...own.filter(remark => remark !== NO_DESCRIPTION),
      ...(await brokenLinks(store, root, path, text, docs.dirs)).map(link => `a link to \`${link}\` that is not there`),
    ]
    if (remarks.length > 0) lines.push(`- \`${path}\`: ${remarks.join('; ')}`)
  }
  const shown = lines.slice(0, REPORT_DOCS)
  const pins = pinnedOver(kept, docs)
  const gaps: string[] = []
  const unresolved: string[] = []
  if (scope === 'setup') {
    for (const doc of kept) {
      if (!doc.archived) gaps.push(...missingSummaryRows(doc.path, doc.sections))
    }
    for (const { name, text } of await readKnowledge(project)) {
      if (isMechanism(`${KNOWLEDGE}/${name}`)) continue
      gaps.push(...missingSummaryRows(agentName(`knowledge/${name}`), mappedSections(text)))
      if (links.length && linkablePath(`${KNOWLEDGE}/${name}`)) targets.push(linkTarget(`${KNOWLEDGE}/${name}`, text))
    }
    for (const row of links) {
      const issue = linkProblem(row, targets)
      if (issue)
        unresolved.push(
          `- ${row.id}: ${issue} — ${recordLabel(row.file, settings.files)} → ${row.topic} / ${recordLabel(row.document, settings.files)} ${row.section}. Check sft links.`,
        )
    }
  }
  if (scope === 'migration') {
    const count = (topics: readonly MappedSection[]) => topics.filter(topic => !topic.summary).length
    const inDocs = kept.reduce((n, doc) => n + (doc.archived ? 0 : count(doc.sections)), 0)
    const inKnowledge = (await readKnowledge(project)).reduce(
      (n, file) => n + (isMechanism(`${KNOWLEDGE}/${file.name}`) ? 0 : count(mappedSections(file.text))),
      0,
    )
    return inDocs || inKnowledge || undescribed.length || lines.length || pins
      ? `Missing summaries: ${inDocs} in documents, ${inKnowledge} in knowledge. Missing descriptions: ${undescribed.length}. See shift_setup for details. Update touched sections as you work.`
      : null
  }
  const report = [
    ...checks,
    ...(docsOff ? [offNote] : []),
    ...(pins === null ? [] : [`- ${pins}`]),
    ...(undescribed.length === 0
      ? []
      : [
          `- ${undescribed.length} ${undescribed.length === 1 ? 'document' : 'documents'} without \`description:\`: ${undescribed
            .slice(0, 3)
            .map(path => `\`${path}\``)
            .join(', ')}${undescribed.length > 3 ? ' and the rest the map marks' : ''}`,
        ]),
    ...shown,
    ...(lines.length > shown.length
      ? [`- and ${lines.length - shown.length} more documents with remarks: each comes after its next edit`]
      : []),
    ...(unresolved.length ? ['Unresolved knowledge links:', ...unresolved] : []),
    ...(gaps.length ? ['Sections missing a map summary:', ...gaps] : []),
  ]

  return report.length === 0 ? null : report.join('\n')
}

function missingSummaryRows(path: string, sections: readonly MappedSection[]): string[] {
  const missing = sections.filter(section => !section.summary).map(section => section.title)
  return missing.length ? [`- \`${path}\` — ${missing.join(' · ')}`] : []
}

const NO_DESCRIPTION = 'no `description:` in its frontmatter'

// How many documents the report after a shift names one by one.
const REPORT_DOCS = 10

const OUTLINE_PAGE = 50

function pageRows(rows: string[], page: number, format?: (row: string, i: number) => string) {
  const total = Math.max(1, Math.ceil(rows.length / OUTLINE_PAGE))
  if (page > total) throw Error('Choose a page from 1 to ' + total + '.')
  const first = (page - 1) * OUTLINE_PAGE
  const visible = rows.slice(first, first + OUTLINE_PAGE)
  return [`${rows.length} results · page ${page}/${total}`, ...(format ? visible.map((row, i) => format(row, i + first)) : visible)].join(
    '\n',
  )
}

// A file keeps its full outline by default. Folders list only visible descendants.
export async function docOutline(
  project: Project,
  file: string,
  worker = false,
  options: { section?: string; page?: number; filter?: string; target?: Target } = {},
): Promise<string> {
  const { store, root } = project
  const path = fromRoot(root, file)
  const { page, section, filter } = options
  if (page !== undefined && (!Number.isSafeInteger(page) || page < 1)) throw Error('Use a positive page number.')
  if (project.settings.docs.shadow.length) {
    if (!documentFile(path, true)) {
      const folder = file === './' || file === '.' ? '' : path.replace(/\/+$/, '')
      if ((folder === '' && file !== '.' && file !== './') || (folder && (!isInside(folder) || normalize(folder) !== folder)))
        throw Error(SHADOW_PATH_ERROR)
      const visible = Object.entries(await shadowMapIndex(project)).filter(([name]) => !folder || name.startsWith(folder + '/'))
      const allowed = workerAccess(project)
      const inFolder = async (name: string) => (!folder || name.startsWith(folder + '/')) && !knowledgePath(name) && (await allowed(name))
      const needle = filter?.toLowerCase()
      const filtered = visible.filter(
        ([name, row]) => !needle || name.toLowerCase().includes(needle) || row.hints?.description.toLowerCase().includes(needle),
      )
      const matches = filtered.map(([name, row]) =>
        [name, row.hints?.description, row.shape ? row.shape.boundaries.filter(([title]) => title).length + ' headings' : 'unavailable']
          .filter(Boolean)
          .join(' — '),
      )
      function renderFolder(files?: Map<string, FileAddresses>) {
        if (!visible.length) throw Error(SHADOW_PATH_ERROR)
        if (section) throw Error('Choose a document before selecting a section.')
        return pageRows(matches, page ?? 1, (line, i) => {
          const file = files?.get(filtered[i]![0])
          return file ? file.show() + ' ' + line : line
        })
      }
      if (!hasAddresses(project)) return renderFolder()
      const first = ((page ?? 1) - 1) * OUTLINE_PAGE
      const paths = new Set(filtered.slice(first, first + OUTLINE_PAGE).map(([name]) => name))
      for (const [name] of visible) paths.add(name)
      const sources = addressSources(paths, Object.fromEntries(visible), [])
      return withAddresses(project, sources, renderFolder, inFolder).catch(() => renderFolder())
    }
    if (filter) throw Error('Use filter with a folder.')
    const source = await liveAddressSource(project, path, worker ? 'worker' : 'main')
    const { text, hints, shape } = source
    const target = options.target
    function render(file?: FileAddresses) {
      const range = target?.title ? exactRange(source, target) : section ? sectionRange(text, section, shadowMode(path), hints) : undefined
      const [title, ...details] = outlineRows(recordLabel(path, project.settings.files), shape, hints, range)
      const rows = details.map(row => row.text)
      function decorate(line: string, index: number) {
        const name = details[index]!.name
        const code = name && file?.code(name)
        return file && code ? file.id + code + '  ' + line : line
      }
      return [
        (file ? file.show() + ' ' : '') + title!.text,
        ...(page === undefined ? rows.map(decorate) : [pageRows(rows, page, decorate)]),
      ].join('\n')
    }
    if (!hasAddresses(project)) return render()
    const result = await withAddresses(project, new Map([[path, source]]), files => {
      const file = files.get(path)!
      if (target && !file.matches(target)) return null
      return render(file)
    }).catch(error => {
      if (target) throw error
      return render()
    })
    if (result === null) throw Error(unavailableID)
    return result
  }
  if (page !== undefined || section || filter) throw Error('Outline options require Shadow Docs.')
  const canonical = normalize(path) ?? path
  const map = canonical === project.settings.files.shift
  if (!map && dirname(canonical) !== KNOWLEDGE && omitted(project.settings.docs.exclude, canonical))
    throw Error('Choose a document from the project map.')
  const text =
    map || worker
      ? await readMapped(project, map ? canonical : path, undefined, worker ? 'worker' : 'main')
      : await store.read(resolvePath(root, path))
  if (text === null) return knowledgePath(path) ? `Record missing: ${recordLabel(path, project.settings.files)}.` : `No file at ${path}.`
  const rows = outline(text).map(
    heading =>
      `${'  '.repeat(heading.level - 2)}${String(heading.line).padStart(5)}  ${heading.title}${heading.note === '' ? '' : ` - ${heading.note}`}`,
  )

  return [
    `${recordLabel(path, project.settings.files)} — ${lineCount(text)} lines`,
    `  ${description(text) ?? 'no description'}`,
    ...rows,
  ].join('\n')
}

// A logical knowledge name is shorthand for the path printed in the session map.
export function readingPath(input: string, dirs: readonly string[], maxDepth = DOCS_MAX_DEPTH): string {
  if (input.startsWith(`${NAMES.knowledge}/`) && !isDoc(input, dirs, maxDepth, true)) return `${DIR}/${input}`
  return input.replace(/^\.\//, '')
}

// Legacy names can contain characters forbidden in project paths. Accept
// only the exact round-tripping archive key, never a disk fallback.
export async function archivedKnowledge(project: Project, path: string) {
  const working = project.working
  if (!working || !knowledgePath(path)) return
  const key = working.key(path)
  if (!key || working.path(key) !== path || knowledgeFile(agentName(key)) !== key) return
  return (await working.all())[key]
}

export async function mappedSource(project: Project, input: string, role?: 'main' | 'worker') {
  const requested = input.replace(/^\.\//, '')
  if (role !== 'worker' && alwaysPath(project, requested)) {
    const text = (await alwaysFiles(project, requested)).get(requested)
    if (text === undefined) throw Error('Unavailable project file.')
    return { text, shadow: documentFile(requested, true) ? shadowMode(requested) : ('txt' as const), hints: undefined }
  }
  const path = readingPath(input, docRoots(project.settings.docs), project.settings.docs.maxDepth)
  const map = path === project.settings.files.shift
  const allowed = role === 'worker' ? workerAccess(project) : undefined
  const shared =
    (role === 'worker' && path === project.settings.files.owner) ||
    (path === project.settings.files.glossary && !!role && (await workerAccess(project)(path, false)))
  const knowledge = dirname(path) === KNOWLEDGE
  if (knowledge && role !== 'worker' && path.includes(':')) {
    const record = await archivedKnowledge(project, path)
    await observeAddressSource(project, path, record?.text ?? null)
    if (!record) throw Error(unavailableID)
    return { text: record.text, shadow: false as const, hints: undefined }
  }
  const { docs } = project.settings
  const doc = !excludedDoc(project.settings, path) && isDoc(path, docRoots(docs), docs.maxDepth, !!docs.shadow.length)
  if (
    !isInside(path) ||
    /[\\:]/.test(path) ||
    path.includes('\0') ||
    !documentFile(path, doc && !!docs.shadow.length) ||
    (allowed && !(await allowed(path, false))) ||
    (!map && !knowledge && !doc && !shared)
  ) {
    if (docs.shadow.length) throw Error(SHADOW_PATH_ERROR)
    throw new Error(`Choose a Shift name or a document path from the project map.`)
  }
  const shadow = doc && project.settings.docs.shadow.length ? await shadowIndex(project, [path]) : undefined
  const source = shadow
    ? (shadow[path]?.text ?? null)
    : ((await project.store.read(`${project.root}/${path}`)) ??
      (map && (project.settings.docs.shadow.length || (!allowed && project.settings.files.always.length)) ? '' : null))
  if (shadow || knowledge) await observeAddressSource(project, path, source, shadow?.[path]?.hints, shadow?.[path]?.stamp)
  if (source === null) throw new Error(shadow ? SHADOW_PATH_ERROR : `Not found: ${recordLabel(path, project.settings.files)}.`)
  const text = map
    ? (await presentedMap(project, source, { allowed, agent: true })).text
    : role && path === project.settings.files.owner
      ? ownerForSession(source, role)
      : source
  return { text, shadow: shadow ? shadowMode(path) : (false as const), hints: shadow?.[path]?.hints }
}

export async function readMapped(project: Project, input: string, section?: string, role?: 'main' | 'worker'): Promise<string> {
  const { text, shadow, hints } = await mappedSource(project, input, role)
  if (section === undefined) return text
  const { first, after } = sectionRange(text, section, shadow, hints)
  return text.split('\n').slice(first, after).join('\n').trimEnd()
}

// Return each matching document once, without echoing the list of changed files.
export async function docsMentioning(project: Project, file: string | readonly string[], worker = false): Promise<string> {
  const { store, root, settings } = project
  const allowed = worker ? workerAccess(project) : undefined
  const dirs = docRoots(settings.docs)
  if (dirs.length === 0) return 'The user turned the docs off: `[docs] dirs = []`.'
  const batch = typeof file !== 'string'
  const queries = new Map<string, { pattern: RegExp; skip: string | null }>()
  for (const input of batch ? file : [file]) {
    const relative = fromRoot(root, input)
    const path = relative.startsWith('/') ? relative : (normalize(relative) ?? relative)
    const name = basename(input)
    if (!name) return 'Name a file.'
    const prior = queries.get(name)
    // A document cannot mention itself, but it can mention a namesake in another folder.
    if (!prior) queries.set(name, { pattern: new RegExp(`(?<![\\w-])${escapeRegExp(name)}(?![\\w-])`), skip: path })
    else if (prior.skip !== path) prior.skip = null
  }
  const found: string[] = []
  const shadow = settings.docs.shadow.length ? await shadowIndex(project) : null
  const candidates = shadow
    ? Object.keys(shadow)
    : await docCandidates(store, root, dirs, settings.docs.maxDepth, { exclude: settings.docs.exclude })
  for (const path of candidates) {
    if (
      (excludedDoc(settings, path) && !(settings.docs.dirs.length && !worker && alwaysPath(project, path))) ||
      (allowed && !(await allowed(path)))
    )
      continue
    const body = shadow
      ? shadow[path]?.text
      : alwaysPath(project, path)
        ? (await alwaysFiles(project, path)).get(path)
        : await store.read(`${root}/${path}`)
    if (!body) continue
    for (const { pattern, skip } of queries.values()) {
      if (path === skip || !pattern.test(body)) continue
      found.push(path)
      break
    }
  }
  if (batch) return found.join('\n') || 'No matches.'
  const name = basename(file)
  if (worker && !found.length) return `No shared document mentions \`${name}\`.`
  const where =
    dirs
      .map(trimDir)
      .filter(dir => !omitted(settings.docs.exclude, dir, !documentFile(dir, !!shadow)))
      .map(entryName)
      .join(', ') || 'the map'

  return found.length === 0
    ? `No document in ${where} mentions \`${name}\`.`
    : [`\`${name}\` is mentioned in:`, ...found.map(path => `- ${path}`)].join('\n')
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// The map in SHIFT.md: per folder, each document's path, its `description:` and its `##` sections, so the agent knows
// what the docs hold without opening one. Built from the files every time, so it cannot go stale; the mod rewrites only
// the block between its markers.

export const MAP_START = `<!-- ${MOD}:docs — generated from document descriptions, ## headings and shift:summary comments -->`
export const MAP_END = `<!-- /${MOD}:docs -->`

export type Doc = { path: string; description: string | null; archived?: boolean; sections: MappedSection[]; pins: Pin[] }

// A directory link can lead back to an ancestor. Track physical paths on this branch
// so an independently listed alias can still appear under its configured name.
async function walkDocDirs(
  store: Store,
  root: string,
  dir: string,
  remaining: number,
  visit: (dir: string) => Promise<void>,
  exclude: readonly string[],
  physicalRoot?: string,
  strict = false,
  ancestors = new Set<string>(),
): Promise<void> {
  if (omitted(exclude, dir, true)) return
  const path = `${root}/${dir}`
  if (physicalRoot) {
    const actual = await store.realPath?.(path)
    if (strict && !actual) await checkDirectory(store, path)
    if (actual !== `${physicalRoot}/${dir}`) return
  }
  const identity = store.directoryIdentity ? await store.directoryIdentity(path) : path
  if (strict && identity === null) await checkDirectory(store, path)
  if (identity === null || ancestors.has(identity)) return
  ancestors.add(identity)
  await visit(dir)
  if (remaining > 0) {
    for (const name of await store.list(path, 'dir')) {
      if (!name.startsWith('.'))
        await walkDocDirs(store, root, `${dir}/${name}`, remaining - 1, visit, exclude, physicalRoot, strict, ancestors)
    }
  }
  ancestors.delete(identity)
}

// A best-effort map may skip a directory. An explicit review must not
// report it as empty, even when resolution failed before the first listing.
async function checkDirectory(store: Store, path: string) {
  if ((await store.listing?.(path)) === 'denied') throw Error('Document directory unavailable.')
}

// Every document the settings name, from the project's root, sorted: each .md file under a folder — a missing folder
// has none, a hidden one is skipped — and a named document that is there.
export async function docPaths(
  store: Store,
  root: string,
  dirs: readonly string[],
  maxDepth = DOCS_MAX_DEPTH,
  exclude: readonly string[] = [],
  strict = false,
): Promise<string[]> {
  return docCandidates(store, root, dirs, maxDepth, {
    exclude,
    strict,
    exists: async entry => {
      const path = `${root}/${entry}`
      if ((await store.read(path)) !== null) return true
      if (strict && (await store.exists(path, 'checked'))) throw Error('Document unavailable.')
      return false
    },
  })
}

// A caller that reads the contents itself can check named documents in the same pass.
async function docCandidates(
  store: Store,
  root: string,
  dirs: readonly string[],
  maxDepth: number,
  {
    exists,
    physicalRoot,
    shadow = false,
    strict = false,
    exclude,
  }: {
    exists?: (entry: string) => Promise<boolean>
    physicalRoot?: string | undefined
    shadow?: boolean
    strict?: boolean
    exclude: readonly string[]
  },
): Promise<string[]> {
  const paths = new Set<string>()
  const visit = async (dir: string): Promise<void> => {
    const names = await store.list(`${root}/${dir}`, 'file')
    if (strict && !names.length) await checkDirectory(store, `${root}/${dir}`)
    for (const name of names) if (documentFile(name, shadow) && !omitted(exclude, `${dir}/${name}`)) paths.add(`${dir}/${name}`)
  }
  for (const entry of dirs.map(trimDir)) {
    if (!documentFile(entry, shadow)) await walkDocDirs(store, root, entry, maxDepth, visit, exclude, physicalRoot, strict)
    else if (!omitted(exclude, entry) && (!exists || (await exists(entry)))) paths.add(entry)
  }

  return [...paths].sort((a, b) => a.localeCompare(b))
}

// Apply the same visibility ceiling to every Shadow Docs consumer, including main.
// Real stores verify independent regular files together, without a process per path.
export async function shadowIndex(
  project: Project,
  selection?: string[],
  mode: 'source' | 'stamps' | 'map' | 'review' | 'observe' = 'source',
) {
  const stampsOnly = mode === 'stamps'
  const metadata = mode === 'map' || mode === 'review' || mode === 'observe'
  const {
    root,
    store,
    settings: { docs },
  } = project
  const base = await store.realPath?.(root)
  if (store.realPath && !base) throw Error('Cannot resolve the project root.')
  const dirs = docs.shadow.filter(dir => !dir.split('/').some(part => /^\.(git|shift)$/i.test(part)))
  const candidates =
    selection ??
    (await docCandidates(store, root, dirs, docs.maxDepth, {
      physicalRoot: base ?? undefined,
      shadow: true,
      exclude: docs.exclude,
      strict: mode === 'review',
    }))
  const allowed = workerAccess(project)
  const paths: string[] = []
  for (const path of candidates) {
    if (isDoc(path, dirs, docs.maxDepth, true) && !excludedDoc(project.settings, path) && (await allowed(path))) paths.push(path)
  }
  const entries: Record<string, ShadowEntry> = Object.create(null)
  if (store.nativeRecords) {
    const cache = metadata && paths.length > 0 && (await canCacheDocuments(project).catch(() => false))
    // Only a complete observation can propose retirements. A fresh session
    // may have no previous watch, no issued addresses and no remaining files.
    const scan = mode === 'observe' && !selection && project.started && !project.problem && project.settings.enabled
    let missing: [string, string][] | undefined
    let start = 0
    while (start < paths.length || (scan && !start)) {
      const batch = await archiveCall<{ entries: ShadowIndex; next?: number; missing?: [string, string][] }>(project, {
        action: 'shadow-list',
        paths: start ? paths.slice(start) : paths,
        stampsOnly,
        metadata,
        cache,
        scan: scan && !start,
        observe: scan,
      })
      Object.assign(entries, batch.entries)
      if (scan && batch.missing?.length) (missing ??= []).push(...batch.missing)
      if (!batch.next) break
      start += batch.next
    }
    if (missing && (await canCacheDocuments(project, 'history.db').catch(() => false))) {
      const confirmed = []
      for (const item of missing) {
        const [path] = item
        if (entries[path] || excludedDoc(project.settings, path) || !(await allowed(path))) continue
        if (!(await store.exists(`${root}/${path}`, 'checked').catch(() => true))) confirmed.push(item)
      }
      if (confirmed.length)
        await archiveCall(project, {
          action: 'shadow-retire',
          missing: confirmed,
          expected: { settings: project.settingsText },
        }).catch(() => undefined)
    }
    return entries
  }
  for (const path of paths) {
    const folder = dirname(path)
    const stamp = (await store.stamps(folder === '.' ? root : `${root}/${folder}`))[basename(path)]
    if (stamp !== undefined) {
      const text = stampsOnly ? null : await store.read(`${root}/${path}`)
      entries[path] = text === null ? { stamp } : { stamp, text }
    }
  }
  return entries
}
type ShadowEntry = AddressWatch & { stamp: string; text?: string; hints?: ShadowHints; shape?: ShadowShape; sizes?: DocumentSizes }

export async function shadowMapIndex(project: Project, selection?: string[], mode: 'map' | 'review' | 'observe' = 'map') {
  const snapshot = await shadowIndex(project, selection, mode)
  for (const [path, row] of Object.entries(snapshot)) {
    if (!row.shape && row.text !== undefined) row.shape = shadowShape(row.text, row.hints?.managed, shadowMode(path))
  }
  return snapshot
}

export type ShadowIndex = Record<string, ShadowEntry>

function shadowDocs(snapshot: ShadowIndex, targets: LinkTarget[]) {
  const docs: Doc[] = []
  for (const [path, { hints, shape }] of Object.entries(snapshot)) {
    if (!shape) {
      docs.push({ path, description: 'unavailable', sections: [], pins: [] })
      continue
    }
    if (!shape.archived) targets.push(shadowTarget(path, shape))
    const sections = shadowSections(shape, hints).filter(row => !row.pin)
    const pins = [...(shape.pins ?? []), ...(hints?.pins ?? [])]
    docs.push({ path, description: hints?.description || null, sections, pins, archived: !!shape.archived })
  }
  return docs
}

// Every document the settings name with its stamp, from one listing per folder and no reads: what the next prompt
// compares to find the documents a script changed, which no Edit or Write told the mod of. The map is the mod's own.
export async function docStamps(project: Project, snapshot?: Record<string, ShadowEntry>): Promise<Record<string, string>> {
  const { store, root, settings } = project
  const found: Record<string, string> = {}
  if (!settings.enabled) return found
  if (settings.docs.shadow.length) {
    for (const [path, { stamp }] of Object.entries(snapshot ?? (await shadowIndex(project, undefined, 'stamps')))) found[path] = stamp
  }
  const visit = async (dir: string): Promise<void> => {
    for (const [name, stamp] of Object.entries(await store.stamps(`${root}/${dir}`)))
      if (name.endsWith('.md') && `${dir}/${name}` !== settings.files.shift) found[`${dir}/${name}`] = stamp
  }
  for (const entry of settings.docs.dirs.map(trimDir)) {
    if (!isFile(entry)) await walkDocDirs(store, root, entry, settings.docs.maxDepth, visit, settings.docs.exclude)
    else if (!excludedDoc(settings, entry)) {
      const folder = dirname(entry)
      const stamp = (await store.stamps(folder === '.' ? root : `${root}/${folder}`))[basename(entry)]
      if (stamp !== undefined && entry !== settings.files.shift) found[entry] = stamp
    }
  }

  for (const path of Object.keys(found)) if (excludedDoc(settings, path)) delete found[path]
  for (const [name, stamp] of Object.entries(await store.stamps(`${root}/${KNOWLEDGE}`))) {
    if (name.endsWith('.md')) found[`${KNOWLEDGE}/${name}`] = stamp
  }
  return found
}

// An entry of `[docs] dirs` as paths from the root are written: `./docs/` is `docs`.
export function trimDir(dir: string): string {
  return dir.replace(/^(\.\/)+/, '').replace(/\/+$/, '')
}

// An entry of `[docs] dirs` that names one document rather than a folder.
function isFile(entry: string): boolean {
  return entry.endsWith('.md')
}

// An entry as the mod names it to the agent: a folder with its slash, a document as it is.
function entryName(entry: string): string {
  return isFile(entry) ? `\`${entry}\`` : `\`${entry}/\``
}

function documentHeader(doc: Doc, shadow = false) {
  if (shadow && !doc.description) return `- \`${doc.path}\`${doc.archived ? ' — [archived]' : ''}`
  return `- \`${doc.path}\` — ${doc.archived ? '[archived] ' : ''}${doc.description ?? 'no description: add `description:` to its frontmatter'}`
}

export function savedHeader(path: string, text: string) {
  return documentHeader(readDoc(path, text))
}

// A missing configured root is useful in a new project. An inaccessible
// directory or a file omitted by the physical checks is not an empty root.
async function emptyShadowScope(project: Project) {
  const { root, store, settings } = project
  const access = projectFileAccess(project)
  const names: string[] = []
  let unavailable = false
  for (const path of new Set(settings.docs.shadow.map(trimDir))) {
    const file = documentFile(path, true)
    if (
      !isInside(path) ||
      normalize(path) !== path ||
      /[\\:\p{Cc}`]/u.test(path) ||
      path.split('/').some(part => /^\.(git|shift)$/i.test(part)) ||
      excludedDoc(settings, path, !file)
    )
      continue
    try {
      // A missing leaf can have a linked or unreadable parent.
      let part = path
      while (part !== '.' && !(await store.exists(`${root}/${part}`, 'checked'))) part = dirname(part)
      if (part !== '.' && (!(await access(part, 'shadow')) || (store.realPath && !(await store.realPath(`${root}/${part}`))))) {
        unavailable = true
        continue
      }
      if ((file && part === path) || (part !== '.' && store.listing && (await store.listing(`${root}/${part}`)) !== 'ok')) {
        unavailable = true
        continue
      }
      names.push('`' + path + (file ? '`' : '/`'))
    } catch {
      unavailable = true
    }
  }
  const scope = names.length ? `Shadow Docs maps ${names.join(', ')}. ` : ''
  if (unavailable) return scope + 'Some document sources are unavailable.'
  return scope ? scope + 'No documents yet.' : 'No visible document sources.'
}

// Each active entry keeps its sections regardless of the size of its siblings.
export function renderMap(
  docs: readonly Doc[],
  settings: DocsSettings,
  missing: readonly string[],
  knowledge = '',
  scope?: string,
): string {
  const start = settings.shadow.length ? `<!-- ${MOD}:docs — Shadow Docs -->` : MAP_START
  const dirs = docRoots(settings)
  const end = [...(knowledge ? ['', '## Knowledge', '', knowledge] : []), '', MAP_END]
  if (dirs.length === 0) {
    const off =
      'off: the user set `[docs] dirs = []` in the settings. Native documentation. Use project tools and conventions. No document map or Shift formatting.'

    return [MAP_START, '', `## Documents`, '', off, ...end].join('\n')
  }
  const empty = settings.shadow.length
    ? []
    : dirs
        .map(trimDir)
        .filter(
          entry =>
            entry !== KNOWLEDGE &&
            dirname(entry) !== KNOWLEDGE &&
            !omitted(settings.exclude, entry, !isFile(entry)) &&
            !docs.some(doc => isDoc(doc.path, [entry], settings.maxDepth)),
        )
        .map(
          entry =>
            `- ${entryName(entry)} — ${isFile(entry) ? 'no such file' : missing.includes(entry) ? 'no such folder' : 'no documents'}`,
        )
  if (docs.length === 0) return [start, '', `## Documents`, '', scope ?? 'none:', ...empty, ...end].join('\n')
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
            documentHeader(doc, !!settings.shadow.length),
            ...mapSectionRows(doc.archived ? [] : doc.sections),
            ...(!doc.archived && doc.sections.length && doc.pins.length ? [''] : []),
            ...pinRows(doc.pins),
          ].join('\n'),
        )
        .join('\n\n'),
    ].join('\n'),
  )
  const nothing = empty.length === 0 ? [] : ['', 'Nothing to list:', ...empty]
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
    ...nothing,
    ...end,
  ].join('\n')
}

// SHIFT.md with its map block replaced, or added at the end; a new file starts with a heading and a line on what it is.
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
function mapHeading(lines: string[], heading: string, start: number, end: number) {
  for (let i = start + 1; i < end; i++) if (lines[i]!.trimEnd() === heading) return i
  return -1
}

// Keep the complete projection for the initial checkpoint and the size report.
// Neither the full projection nor the index belongs in the persisted session.
export type ShadowPresentation = { source: string; full: string; plan: StartupMap }
type MapView = { text: string; presentation?: ShadowPresentation }

function mainKnowledge(project: Project, path: string) {
  return knowledgePath(path) && (path.includes(':') ? !!project.working?.key(path) : alwaysPath(project, path, true))
}

async function startupDocuments(
  project: Project,
  { source, display, worker }: { source: string; display: string; worker: boolean },
  snapshot: ShadowIndex,
  knowledgeFiles: KnowledgeFile[],
  session: boolean,
  linkTag?: string,
): Promise<MapView> {
  // Charge the labels the reader will see. The observer still needs canonical paths and link text.
  const entries = mapParts(display).entries
  const sources = addressSources(entries.keys(), snapshot, knowledgeFiles)
  if (hasAddresses(project)) {
    const shared = workerAccess(project)
    try {
      const rendered = await withAddresses(
        project,
        sources,
        async files => {
          const view = await projectDocuments(project, source, snapshot, entries, sources, files, session, linkTag)
          const lines = view.text.split('\n')
          const { start, end } = mapBounds(lines)
          retainAddresses(lines.slice(start + 1, end).join('\n'), files)
          return { view, files }
        },
        // A deletion observed on the main map also retires main-only addresses.
        async path => (!worker && mainKnowledge(project, path)) || shared(path),
      )
      for (const [path, file] of rendered.files) {
        const entry = snapshot[path]
        if (entry && file.delivered) entry.addressVersion = file.version
      }
      return rendered.view
    } catch {
      // Read-only projects and older archive runtimes keep path navigation.
    }
  }
  return session ? projectDocuments(project, source, snapshot, entries, sources, new Map(), true, linkTag) : { text: source }
}

async function projectDocuments(
  project: Project,
  source: string,
  snapshot: ShadowIndex,
  entries: Map<string, string>,
  sources: Map<string, AddressSource>,
  files: Map<string, FileAddresses>,
  session: boolean,
  linkTag?: string,
): Promise<MapView> {
  const lines = source.split('\n')
  const { start, end } = mapBounds(lines)
  if (end < 0) return { text: source }
  const first = mapHeading(lines, '## Documents', start, end)
  if (first < 0) return { text: source }
  const knowledge = mapHeading(lines, '## Knowledge', first, end)
  const after = knowledge >= 0 ? knowledge : end
  const formatted = new Map<string, string>()
  const selected = new Map<string, string>()
  const items: MapItem[] = []
  for (const [path, original] of entries) {
    const file = files.get(path)
    const info = sources.get(path)
    const chosen = session && info?.hints?.selection ? addressedEntry(path, original, info, file, true) : undefined
    const whole = file && info ? addressedEntry(path, original, info, file, false) : original
    formatted.set(path, whole)
    const entry = chosen ?? whole
    selected.set(path, entry)
    const row = snapshot[path]
    if (!row) continue
    items.push({
      path,
      entry: file ? entry.replace('`' + basename(path) + '`', () => '`' + path + '`') : entry,
      ...(file ? { id: file.id } : {}),
      headings: row.shape?.boundaries.filter(([title]) => title).length ?? 0,
      virtual: row.hints?.sections.filter(h => h.first !== undefined).length ?? 0,
      description: row.hints?.description ? 'current' : row.hints?.reviews?.some(h => !h.title) ? 'review' : 'missing',
      sizes: row.sizes,
    })
  }
  function projectRows(from: number, to: number, rows: Map<string, string>) {
    const out: string[] = []
    for (let i = from; i < to; i++) {
      const line = lines[i]!
      const path = mapEntryPath(/^- `([^`]+)`/.exec(line)?.[1], from === knowledge)
      if (path && rows.has(path)) {
        out.push(rows.get(path)!)
        i += entries.get(path)!.split('\n').length - 1
      } else out.push(line)
    }
    return out.join('\n').trimEnd()
  }
  const full = projectRows(first, after, formatted)
  const tail = projectRows(after, end, formatted)
  const joined = (body: string) => [...lines.slice(0, first), body, '', ...(tail ? [tail, ''] : []), ...lines.slice(end)].join('\n')
  if (!session) return { text: joined(full) }
  const startup = projectRows(first, after, selected)
  const budget = {
    full: startup,
    ...(full !== startup ? { complete: full } : {}),
    items,
    limit: project.settings.docs.startupTokens,
    linkTag,
  }
  let plan = await archiveCall<StartupMap>(project, { action: 'startup-map', budget }).catch(() => null)
  if (!plan || typeof plan.text !== 'string') {
    // Byte fallback is an upper bound even for non-Latin text.
    plan = {
      ...fitDocuments(budget, text => {
        let bytes = 0
        for (const char of text) {
          const code = char.codePointAt(0)!
          bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4
        }
        return bytes
      }),
      estimated: true,
    }
  }
  return { text: joined(plan.text), presentation: { source, full, plan } }
}

// Stored Managed entries can predate a rule change, even after a refresh
// if the map could not be published. Keep knowledge independent of the rules.
function managedFilter(settings: Settings) {
  if (!settings.docs.dirs.length || (!settings.docs.exclude.length && !settings.files.always.length)) return undefined
  return async (path: string) => dirname(path) === KNOWLEDGE || !excludedDoc(settings, path.replace(/\/$/, ''), path.endsWith('/'))
}

// An old Managed header can contain both a valid shorter path and the
// actual key. Rebuild the generated group before filtering or assigning IDs.
async function managedKnowledge(project: Project, raw: string) {
  if (!/^- `\.shift\/knowledge\/[^`\n]*(?:$|`[^\n]*\.md`)/m.test(raw)) return raw
  const lines = raw.split('\n')
  const { start, end } = mapBounds(lines)
  const at = mapHeading(lines, '## Knowledge', start, end)
  if (at < 0) return raw
  const knowledge = knowledgeMap(await readKnowledge(project))
  return [...lines.slice(0, at), ...(knowledge ? ['## Knowledge', '', knowledge, ''] : []), ...lines.slice(end)].join('\n')
}

export async function mapForObservation(project: Project, snapshot?: ShadowIndex) {
  const raw = await project.store.read(`${project.root}/${project.settings.files.shift}`)
  if (project.settings.docs.shadow.length) return (await presentedMap(project, raw ?? '', { snapshot, extras: new Map() })).text
  if (!raw) return raw
  const text = await managedKnowledge(project, raw)
  const allowed = managedFilter(project.settings)
  return allowed ? workerMap(text, allowed) : text
}

type MapOptions = {
  allowed?: ReturnType<typeof workerAccess>
  session?: boolean
  snapshot?: ShadowIndex
  agent?: boolean
  extras?: Map<string, string>
  arrow?: (index: number, link: KnowledgeLink) => void
}
export async function presentedMap(
  project: Project,
  raw: string,
  { allowed, session = false, snapshot, agent = false, extras, arrow }: MapOptions = {},
): Promise<MapView> {
  let knowledgeFiles: KnowledgeFile[] = []
  const targets: LinkTarget[] = []
  // A worker or the workspace may open the previous map before the next main refresh.
  if (project.settings.docs.shadow.length) {
    snapshot ??= await shadowMapIndex(project)
    const docs = shadowDocs(snapshot, targets)
    knowledgeFiles = await readKnowledge(project)
    const knowledge = knowledgeMap(knowledgeFiles)
    const scope = docs.length ? undefined : await emptyShadowScope(project)
    raw = withMap(raw || null, renderMap(docs, project.settings.docs, [], knowledge, scope))
  } else raw = await managedKnowledge(project, raw)
  if (!project.settings.docs.shadow.length && !project.settings.docs.dirs.length) {
    const lines = raw.split('\n')
    const { start, end } = mapBounds(lines)
    if (end >= 0) {
      const at = mapHeading(lines, '## Knowledge', start, end)
      const knowledge =
        at < 0
          ? ''
          : lines
              .slice(at + 1, end)
              .join('\n')
              .trim()
      raw = [...lines.slice(0, start), renderMap([], project.settings.docs, [], knowledge), ...lines.slice(end + 1)].join('\n')
    }
  }
  const worker = !!allowed
  allowed ??= managedFilter(project.settings)
  const text = allowed ? await workerMap(raw, allowed) : raw
  const linked = await addMapLinks(project, text, targets, allowed)
  // An authored summary can be identical to a link. Mark only generated
  // rows with a prefix absent from the input; never infer origins by count.
  const links = arrow && linked ? ([] as KnowledgeLink[]) : undefined
  let linkTag: string | undefined
  if (links) {
    linkTag = '↳'
    while (text.includes('↳ ' + linkTag)) linkTag += linkTag
  }
  const display = linked?.(session || agent, links ? row => `${linkTag}${links.push(row) - 1}:` : undefined) ?? text
  let presentation: ShadowPresentation | undefined
  let result = display
  if ((session || agent) && snapshot) {
    const source = session && linked ? linked(false) : display
    const view = await startupDocuments(project, { source, display, worker }, snapshot, knowledgeFiles, session, linkTag)
    result = view.text
    presentation = view.presentation
  }
  if (session || agent) result = agentMap(result)
  if (!worker && project.settings.files.always.length) {
    const files = extras ? [...extras.keys()].filter(path => alwaysPath(project, path)) : [...(await alwaysFiles(project)).keys()]
    if (files.length) {
      if (mapBounds(result.split('\n')).end < 0) result = withMap(result || null, renderMap([], project.settings.docs, []))
      const lines = result.split('\n')
      const { start } = mapBounds(lines)
      lines.splice(start + 1, 0, '', '## Always', '', ...files.map(file => '* \x60' + file + '\x60'))
      result = lines.join('\n')
    }
  }
  if (!arrow || !links?.length || !linkTag) return { text: result, presentation }
  const lines = result.split('\n')
  for (const [i, line] of lines.entries()) {
    if (/^ +↳ /.test(line)) lines[i] = visibleMapText(line, linkTag, id => arrow(i, links[id]!))
  }
  return { text: lines.join('\n'), presentation }
}

// Only generated headers change. Preserve the authored rules outside the map.
function agentMap(text: string) {
  if (!text.includes(KNOWLEDGE + '/')) return text
  const lines = text.split('\n')
  const { start, end } = mapBounds(lines)
  for (let i = start + 1; i < end; i++) {
    const line = lines[i]!
    if (line.startsWith('- '))
      lines[i] = line.replace(
        /^(- (?:\d+ )?`)\.shift\/(knowledge\/[^/`]+\.md)`(?= — |\s*$)/,
        (_, prefix, file) => prefix + agentName(file) + '`',
      )
  }
  return lines.join('\n')
}

async function addMapLinks(project: Project, text: string, targets: LinkTarget[], allowed?: ReturnType<typeof workerAccess>) {
  if (!text.includes('## Knowledge')) return
  const links = await knowledgeLinks(project)
  if (!links.length) return
  const lines = text.split('\n')
  const { start, end } = mapBounds(lines)
  if (end < 0) return
  // A displayed ## can become ambiguous through a nested heading, invisible in the
  // map. Recheck just the linked paths, once each, before suggesting a section.
  for (const path of new Set(links.flatMap(row => [row.file, row.document]))) {
    if (allowed && !(await allowed(path))) continue
    if (path === project.settings.files.shift || !linkablePath(path)) continue
    const knowledge = dirname(path) === KNOWLEDGE
    const { maxDepth } = project.settings.docs
    const dirs = docRoots(project.settings.docs)
    if (!knowledge && project.settings.docs.shadow.length) continue
    if (!knowledge && (excludedDoc(project.settings, path) || !isDoc(path, dirs, maxDepth))) continue
    const source = await project.store.read(`${project.root}/${path}`)
    if (source !== null && (knowledge || frontmatter(source).get('archived') !== 'true')) targets.push(linkTarget(path, source))
  }
  return annotateMap(
    lines,
    start,
    end,
    links
      .filter(row => !linkProblem(row, targets))
      .map(row => {
        const address = targets.find(target => target.path === row.document)?.addresses?.get(row.section)
        return address ? { ...row, section: address } : row
      }),
  )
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
      if (line.startsWith('## ')) knowledge = line.trimEnd() === '## Knowledge'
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

// Every document read once: its toc rewritten when the settings ask for one, then the map in SHIFT.md written when it
// changed — nothing when there are no documents and no SHIFT.md yet. At the session's start and a shift; after a write
// mid-run only the map, `tocs: false`: a toc the agent is not told of would fail its next edit.
export async function refreshDocs(project: Project, { tocs = true }: { tocs?: boolean } = {}): Promise<Doc[]> {
  const { store, root } = project
  const settings = project.settings.docs
  const docs: Doc[] = []
  if (project.problem) return docs
  if (settings.shadow.length) return docs
  for (const path of await docPaths(store, root, settings.dirs, settings.maxDepth, settings.exclude)) {
    if (path === project.settings.files.shift || excludedDoc(project.settings, path)) continue
    let text = (await store.read(`${root}/${path}`)) ?? ''
    const next = tocs && settings.toc ? withToc(text) : null
    if (next !== null && next !== text) {
      await store.write(`${root}/${path}`, next, text)
      text = next
    }
    docs.push(readDoc(path, text))
  }
  const missing: string[] = []
  for (const entry of settings.dirs.map(trimDir)) {
    if (!excludedDoc(project.settings, entry, !isFile(entry)) && !(await store.exists(`${root}/${entry}`))) missing.push(entry)
  }
  const shift = `${root}/${project.settings.files.shift}`
  const current = await store.read(shift)
  // A file there that cannot be read is not written over: the owner's text in it would be lost.
  const knowledge = knowledgeMap(await readKnowledge(project))
  if (current === null && (await store.exists(shift))) return docs
  // Only session initialization publishes a legacy import. An ordinary refresh
  // must not promote a staged or newly selected external map between retries.
  const legacy = project.settings.files.legacyMap
  if (legacy && current === null && (await store.exists(`${root}/${legacy}`, 'checked').catch(() => true))) return docs
  if (current === null && !docs.length && !knowledge) return docs
  const map = withMap(current, renderMap(docs, settings, missing, knowledge))
  if (map !== current && !('deny' in (await keepRecordsOut(project)))) await store.write(shift, map, current)

  return docs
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

// What the map shows of a document.
function readDoc(path: string, text: string): Doc {
  const meta = frontmatter(text)
  return {
    path,
    description: meta.get('description') || null,
    archived: meta.get('archived') === 'true',
    sections: mappedSections(text),
    pins: pinned(text),
  }
}

async function liveAddressSource(project: Project, path: string, role: 'main' | 'worker') {
  const knowledge = knowledgePath(path)
  const privateKnowledge = role === 'main' && mainKnowledge(project, path)
  if (!privateKnowledge && !(await workerAccess(project)(path))) throw Error(SHADOW_PATH_ERROR)
  if (knowledge) {
    const text = !privateKnowledge
      ? await project.store.read(project.root + '/' + path)
      : path.includes(':')
        ? (await archivedKnowledge(project, path))?.text
        : (await alwaysFiles(project, path, true)).get(path)
    if (text != null) return { ...addressSource(path, text), text, path }
  }
  const entry = knowledge ? undefined : (await shadowIndex(project, [path]))[path]
  if (entry?.text === undefined) {
    if (!entry && hasAddresses(project)) await withAddresses(project, new Map([[path, null]]), () => {}).catch(() => {})
    throw Error(SHADOW_PATH_ERROR)
  }
  return { ...addressSource(path, entry.text, entry.hints), text: entry.text, path, stamp: entry.stamp }
}

type LiveSource = Awaited<ReturnType<typeof liveAddressSource>>

// A short address never uses suffix matching. The canonical parent can have
// disappeared while a heading of the same name survives under another parent.
function exactRange(source: LiveSource, target: Target) {
  const { text, hints, path } = source
  if (target.virtual) {
    const section = hints?.sections.find(row => row.title === target.title && row.first !== undefined)
    if (section) return { first: section.first!, after: section.after }
  } else if (target.title) return exactHeadingRange(text, path, target.title)
  throw Error(unavailableID)
}

export function exactHeadingRange(text: string, path: string, title: string) {
  const outline = shadowBoundaries(text, shadowMode(path))
  const matches = outline.filter(row => row.address === title)
  if (matches.length !== 1) throw Error(unavailableID)
  const heading = matches[0]!
  const next = outline.find(row => row.line > heading.line && row.level <= heading.level)
  return { first: heading.line - 1, after: next ? next.line - 1 : undefined }
}

export async function addressedReads(
  project: Project,
  targets: Target[],
  { role, partial, checkRead }: { role: 'main' | 'worker'; partial?: boolean; checkRead?: (path: string) => Promise<void> },
) {
  const sources = new Map<string, LiveSource>()
  for (const path of new Set(targets.map(row => row.path))) {
    try {
      if (checkRead) await checkRead(path)
      sources.set(path, await liveAddressSource(project, path, role))
    } catch {
      // Report inaccessible paths just like missing or retired addresses.
    }
  }
  const resolve = (group: Map<string, LiveSource>) =>
    withAddresses(project, group, files => targets.filter(target => files.get(target.path)?.matches(target)))
  const valid = await resolve(sources).catch(async error => {
    if (!partial || sources.size < 2 || !(error instanceof StaleAddressSource)) throw error
    // A stale file can invalidate the whole registry proposal. Recheck each
    // original snapshot independently, without rereading a newer target.
    const matches: Target[] = []
    for (const entry of sources) matches.push(...(await resolve(new Map([entry])).catch(() => [])))
    return matches
  })
  if (!partial && valid.length !== targets.length) throw Error(unavailableID)
  return valid.map(target => {
    const { path, title, id } = target
    const source = sources.get(path)!
    const lines = source.text.split('\n')
    const { first, after } = title ? exactRange(source, target) : { first: 0, after: undefined }
    const label = [id + ' ' + recordLabel(path, project.settings.files), title, `lines ${first + 1}-${after ?? source.shape.lines}`]
      .filter(Boolean)
      .join(' — ')
    return {
      id,
      label,
      path,
      fullText: source.text,
      range: title ? { first, after } : undefined,
      text: title ? lines.slice(first, after).join('\n').trimEnd() : source.text,
      ...(title ? { heading: title } : {}),
    }
  })
}
