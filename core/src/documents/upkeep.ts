import { DIR, KNOWLEDGE } from '../layout'
import { type MappedSection, mappedSections, pinned } from '../markdown'
import { type Project } from '../project/load'
import { keepRecordsOut } from '../project/privacy'
import { docRoots } from '../project/settings'
import { readKnowledge } from '../project/store'
import { agentName, recordLabel } from '../records/names'
import { isMechanism, knowledgeMap } from '../records/validation'
import { excludedDoc, isDoc, isFile, trimDir } from './access'
import { brokenLinks, docRemarks, missingSummaryRows, NO_DESCRIPTION, REPORT_DOCS, shadowRemarks, withToc } from './checks'
import { knowledgeLinks, linkablePath, linkProblem, type LinkTarget, linkTarget } from './links'
import { type Doc, pinnedOver, readDoc, renderMap, withMap } from './map-format'
import { docPaths, type ShadowIndex, shadowMapIndex } from './scan'
import { shadowTarget } from './shadow'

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
          `- ${row.id}: ${issue} — ${recordLabel(row.file, settings.files)} → ${row.topic} / ${recordLabel(row.document, settings.files)} ${row.section}. Check sft links ${row.id}.`,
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
      if (project.previewDocuments) project.previewDocuments.set(path, next)
      else await store.write(`${root}/${path}`, next, text)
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
  if (map !== current) {
    if (project.previewDocuments) project.previewDocuments.set(project.settings.files.shift, map)
    else if (!('deny' in (await keepRecordsOut(project)))) await store.write(shift, map, current)
  }

  return docs
}
