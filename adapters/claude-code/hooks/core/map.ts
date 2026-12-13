// Generated from core/src by scripts/sync-core.ts — edit the source, not this copy.
import { contentCheck, describeChange, outlinePrint } from './changes'
import { docStamps, mapParts, refreshDocs, savedHeader, TOC_END, TOC_START } from './docs'
import { type ConfirmedEdit, recordFingerprint, staleLayout } from './flows'
import { KNOWLEDGE } from './layout'
import { frontmatter, lineOutside, mappedSections, mapSectionRows, textFingerprint } from './markdown'
import type { Project } from './project'
import type { SessionFile } from './types'

// Store fingerprints of private text; names identify the parts removed since the last delivery.
type Part = { name: string; hash: string }
type DocumentPrint = {
  stamp: string
  outline?: ReturnType<typeof outlinePrint>
  archived: boolean
  header: string
  content: string
  intro: string
  sections: Part[]
}
export type MapPrints = {
  text: string
  map: Record<string, string>
  notices: string
  documents?: Record<string, DocumentPrint>
}
type Hash = (text: string) => string

export function sameDocumentStamps(documents: Record<string, DocumentPrint>, stamps: Record<string, string>) {
  return (
    Object.keys(stamps).length === Object.keys(documents).length &&
    Object.entries(stamps).every(([path, stamp]) => documents[path]?.stamp === stamp)
  )
}

function documentParts(project: Project, path: string, text: string, stamp: string, entry: string, fingerprint: Hash) {
  const lines = text.split('\n')
  const start = lineOutside(lines, line => line.trim() === TOC_START)
  const end = start < 0 ? -1 : lineOutside(lines, line => line.trim() === TOC_END, start + 1)
  if (end >= 0) {
    // withToc inserts a blank line before a new block. Exclude that separator as well.
    const from = start > 0 && !lines[start - 1]?.trim() ? start - 1 : start
    lines.splice(from, end - from + 1)
  }
  const source = lines.join('\n')
  const archived = frontmatter(source).get('archived') === 'true'
  const topics = archived ? [] : mappedSections(source)
  const front = lines[0]?.trimEnd() === '---' ? lines.findIndex((line, i) => i > 0 && line.trimEnd() === '---') : -1
  const intro = lines.slice(front + 1, (topics[0]?.line ?? lines.length + 1) - 1)
  const sections = topics.map((topic, i) => ({
    name: topic.title,
    hash: fingerprint(
      lines
        .slice(topic.line, (topics[i + 1]?.line ?? lines.length + 1) - 1)
        .join('\n')
        .trim(),
    ),
  }))
  const print: DocumentPrint = {
    stamp,
    archived,
    outline: outlinePrint(text),
    header: fingerprint(entry.split('\n', 1)[0] ?? ''),
    content: recordFingerprint(project, path, text),
    intro: fingerprint(intro.join('\n').trim()),
    sections,
  }
  return { print, topics }
}

// A successful edit is itself an observation. An empty stamp forces the next
// scan to compare against the saved sections, even when a writer restored the old file.
export function savedDocument(project: Project, path: string, text: string, fingerprint: Hash = value => String(textFingerprint(value))) {
  return documentParts(project, path, text, '', savedHeader(path, text), fingerprint).print
}

// Entry-only checkpoints from older releases hashed the compact section line without blank lines.
function legacyEntry(entry: string, current: ReturnType<typeof documentParts>): string {
  const lines = entry.split('\n')
  const sections = mapSectionRows(current.topics)
  if (sections.length && lines[1] === '' && lines[2]?.startsWith('  - ')) {
    lines.splice(1, sections.length, `  sections: ${current.topics.map(topic => topic.title).join(' · ')}`)
  }
  return lines.filter(line => line.trim()).join('\n')
}

// Match unchanged occurrences first: removing the first of two pins under the same heading
// must not reprint the second as a replacement. Then pair the remaining occurrences by name.
function compareParts(before: Part[], after: Part[]) {
  const used = new Set<number>()
  const matches = after.map(part => {
    const index = before.findIndex((p, i) => p.name === part.name && p.hash === part.hash && !used.has(i))
    if (index >= 0) used.add(index)
    return index
  })
  let last = -1
  const changes: { name: string; status: string; index: number }[] = []
  for (const [index, part] of after.entries()) {
    const match = matches[index] ?? -1
    const old = match >= 0 ? match : before.findIndex((p, i) => p.name === part.name && !used.has(i))
    const status = old < 0 ? 'new' : before[old]?.hash !== part.hash || old < last ? 'changed' : ''
    if (old >= 0) {
      used.add(old)
      last = Math.max(old, last)
    }
    if (status) changes.push({ name: part.name, status, index })
  }
  for (const [i, part] of before.entries()) if (!used.has(i)) changes.push({ name: part.name, status: 'deleted', index: -1 })
  return changes
}

function documentDelta(label: string, old: DocumentPrint, current: ReturnType<typeof documentParts>) {
  const next = current.print
  const detail: string[] = []
  if (old.header !== next.header) detail.push('  description (changed)')
  if (old.archived === next.archived && old.intro !== next.intro) {
    const span = old.outline && next.outline && !next.archived && !next.sections.length ? describeChange(old.outline, next.outline) : ''
    detail.push(next.sections.length ? '  Introduction (changed)' : `  Text (changed)${span ? ` — ${span}` : ''}`)
  }
  for (const section of next.archived ? [] : compareParts(old.sections, next.sections))
    detail.push(`  - ${section.name} (${section.status})`)
  if (!detail.length && old.outline && old.outline.hash !== next.outline?.hash) detail.push('  Text (changed)')
  return detail.length ? `${label} (changed)\n${detail.join('\n')}` : ''
}

// Working records (including local knowledge) already have their own observer.
function recordPath(project: Project, path: string) {
  const files = project.settings.files
  return path.startsWith(`${KNOWLEDGE}/`) || [files.shift, files.owner, files.glossary, ...files.always].includes(path)
}

export async function observeMap(
  project: Project,
  previous: MapPrints | undefined,
  files: SessionFile[],
  stamps: Record<string, string>,
  confirmed?: ConfirmedEdit,
  legacyStamps?: Record<string, string>,
  fingerprint: Hash = text => String(textFingerprint(text)),
) {
  const path = project.settings.files.shift
  let source = files.find(file => file.path === path)?.text ?? ''
  const check = contentCheck(previous)
  // An editor can restore the timestamp and size. Detect these edits before
  // reusing an entry, including when only the title or description changed.
  const missed = new Set<string>()
  if (previous?.documents && check.due) {
    for (const [key, old] of Object.entries(previous.documents)) {
      if (old.stamp !== stamps[key]) continue
      const body = await project.store.read(`${project.root}/${key}`)
      if (body !== null && old.outline?.hash !== outlinePrint(body).hash) missed.add(key)
    }
    if (missed.size && !(await staleLayout(project))) {
      await refreshDocs(project, { tocs: false })
      source = (await project.store.read(`${project.root}/${path}`)) ?? source
    }
  }
  const text = fingerprint(source)
  if (!missed.size && previous?.text === text && previous.documents && sameDocumentStamps(previous.documents, stamps)) {
    check.finish(previous)
    return { prints: previous, note: '' }
  }
  const { other, entries } = mapParts(source)
  const documents: Record<string, DocumentPrint> = Object.create(null)
  const changes: string[] = []
  const notices = other
    .split('\n')
    .filter(line => /^(Pinned:|off:)/.test(line))
    .join('\n')
  const prints: MapPrints = { text, map: Object.create(null), notices: fingerprint(notices), documents }
  if (previous && prints.notices !== previous.notices && (previous.documents || fingerprint(other) !== previous.notices)) {
    if (notices) changes.push('Documentation map notices changed.')
    else if (previous.documents) changes.push('Documentation map notices cleared.')
  }
  for (const [key, entry] of entries) {
    const hash = fingerprint(entry)
    prints.map[key] = hash
    const was = previous?.map[key]
    const old = previous?.documents?.[key]
    const stamp = stamps[key]
    if (old && !missed.has(key) && old.stamp === stamp && was === hash) {
      documents[key] = old
      continue
    }
    const body = stamp === undefined ? null : await project.store.read(`${project.root}/${key}`)
    if (stamp !== undefined && body === null) {
      if (old) documents[key] = old
      if (was !== undefined) prints.map[key] = was
      else delete prints.map[key]
      continue
    }
    const current = body === null || stamp === undefined ? undefined : documentParts(project, key, body, stamp, entry, fingerprint)
    if (current) documents[key] = current.print
    if (!previous || recordPath(project, key) || confirmed?.(key, body, old?.content)) continue
    const label = `- \`${key}\``
    if (!current && old) {
      changes.push(`${label} (deleted)`)
      continue
    }
    if (!was || (current && !old && previous.documents)) {
      // Removing the last document already accounts for its newly empty folder.
      if (current) changes.push(`${label} (new)`)
      else if (!entry.endsWith(' — no documents') || !Object.keys(previous.documents ?? {}).some(path => path.startsWith(key)))
        changes.push(entry)
      continue
    }
    if (!old || !current) {
      // An older checkpoint only knows the whole rendered entry and the file stamp.
      const reformatted = current && !previous.documents && was === fingerprint(legacyEntry(entry, current))
      const newSummary = reformatted && current.topics.some(topic => topic.summary) && legacyStamps?.[key] !== stamp
      if ((was !== hash && !reformatted) || newSummary) changes.push(current ? `${label} (changed)` : entry)
      else if (!previous.documents && legacyStamps?.[key] && legacyStamps[key] !== stamp) changes.push(`${label} (changed)`)
      continue
    }
    const delta = documentDelta(label, old, current)
    if (delta) changes.push(delta)
  }
  for (const key of Object.keys(previous?.map ?? {})) {
    if (
      (!previous?.documents || previous.documents[key]) &&
      !recordPath(project, key) &&
      !Object.hasOwn(prints.map, key) &&
      !confirmed?.(key, null, previous?.documents?.[key]?.content)
    )
      changes.push(`- \`${key}\` (deleted)`)
  }
  check.finish(prints)
  return { prints, note: changes.join('\n') }
}

export async function initialMap(project: Project, files: SessionFile[]) {
  return (await observeMap(project, undefined, files, await docStamps(project))).prints
}

export async function currentMap(project: Project, previous: MapPrints, confirmed?: ConfirmedEdit, legacyStamps?: Record<string, string>) {
  const stamps = await docStamps(project)
  const same = previous.documents && sameDocumentStamps(previous.documents, stamps)
  if ((same && !contentCheck(previous).due) || (await staleLayout(project))) return { prints: previous, note: '' }
  if (!same) await refreshDocs(project, { tocs: false })
  const path = project.settings.files.shift
  const text = await project.store.read(`${project.root}/${path}`)
  return observeMap(project, previous, text === null ? [] : [{ path, text }], stamps, confirmed, legacyStamps)
}
