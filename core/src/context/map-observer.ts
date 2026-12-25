import { workerAccess } from '../documents/access'
import { addAddresses, type AddressNotices, type AddressWatch } from '../documents/addresses'
import { omitted } from '../documents/exclusions'
import { mapParts, savedHeader } from '../documents/map-format'
import { mapForObservation } from '../documents/map-render'
import { docStamps, shadowIndex, shadowMapIndex } from '../documents/scan'
import { reviewChanges, type ReviewWatch, reviewWatch, shadowPrint, type ShadowShape, shadowShape } from '../documents/shadow'
import { refreshDocs } from '../documents/upkeep'
import { KNOWLEDGE } from '../layout'
import { frontmatter, mappedSections, mapSectionRows, shadowMode, textFingerprint, withoutToc } from '../markdown'
import type { Project } from '../project/load'
import { staleLayout } from '../project/privacy'
import { recordLabel } from '../records/names'
import { documentationSwitch } from '../texts/prompts'
import { noticeHeading } from '../texts/suggestions'
import { changedFormat, contentCheck, describeChange, type MapMode, mapMode, outlinePrint, sameDocumentBody } from './changes'
import { observeLinks } from './link-notices'
import { deliveredMap, type MapCursor } from './map-reads'
import { type ConfirmedEdit, recordFingerprint } from './record-changes'
import { type SessionSnapshot, sessionSnapshot } from './session'
import { changeSuggestions, type DocumentEvents, retainPending, shownReviews, type SuggestionCursor, type Suggestions } from './suggestions'

// Store fingerprints of private text; names identify the parts removed since the last delivery.
type Part = { name: string; hash: string }
type DocumentPrint = ReviewWatch &
  AddressWatch & {
    stamp: string
    edited?: boolean
    navigation?: number
    outline?: ReturnType<typeof outlinePrint>
    archived: boolean
    header: string
    content: string
    intro: string
    sections: Part[]
  }
export type MapPrints = SuggestionCursor & {
  cursor?: MapCursor
  linkIssues?: string[]
  mode?: MapMode
  text: string
  map: Record<string, string>
  notices: string
  documents?: Record<string, DocumentPrint>
}
type Hash = (text: string) => string

// Shadow adds ctime and the annotation revision to the ordinary mtime:size pair.
export function sameSourceStamp(before?: string, after?: string) {
  if (!before || !after) return false
  const source = (stamp: string) => stamp.split('#', 1)[0]?.split(':', 2).join(':')
  return source(before) === source(after)
}

function switchedMode(previous: MapPrints, mode: MapMode) {
  if (previous.mode) return previous.mode !== mode
  return Object.entries(previous.documents ?? {}).some(
    ([path, doc]) => !path.startsWith(`${KNOWLEDGE}/`) && (doc.navigation !== undefined) !== (mode === 'Shadow Docs'),
  )
}

export function sameDocumentStamps(project: Project, previous: MapPrints, stamps: Record<string, string>) {
  const documents = previous.documents
  if (!documents || switchedMode(previous, mapMode(project))) return false
  return (
    Object.keys(stamps).length === Object.keys(documents).length &&
    Object.entries(stamps).every(([path, stamp]) => documents[path]?.stamp === stamp)
  )
}

function shadowParts(shape: ShadowShape, stamp: string, entry: string, fingerprint: Hash) {
  const print: DocumentPrint = {
    stamp,
    navigation: textFingerprint(stamp.split('#')[1] ?? ''),
    archived: false,
    outline: shadowPrint(shape),
    header: fingerprint(entry.split('\n', 1)[0] ?? ''),
    content: String(shape.hash),
    intro: String(shape.intro),
    sections: shape.boundaries.map(([name, , body]) => ({ name, hash: String(body) })),
  }
  const topics = shape.boundaries.map(([title, line]) => ({ title, line, summary: '' }))
  return { print, topics }
}

function documentParts(project: Project, path: string, text: string, stamp: string, entry: string, fingerprint: Hash) {
  if (project.settings.docs.shadow.length) return shadowParts(shadowShape(text, false, shadowMode(path)), stamp, entry, fingerprint)
  const source = withoutToc(text)
  const lines = source.split('\n')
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
  return documentParts(
    project,
    path,
    text,
    '',
    project.settings.docs.shadow.length ? `- \`${path}\`` : savedHeader(path, text),
    fingerprint,
  ).print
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

function documentDelta(label: string, old: DocumentPrint, current: ReturnType<typeof documentParts>, reviews: string[]) {
  const next = current.print
  const detail = reviews.map(line => '  ' + line)
  if (old.header !== next.header && !reviews.some(line => line.startsWith('File description —'))) detail.push('  description (changed)')
  // Some older hosts used SHA-256 for section bodies. Their whole-file
  // and outline fingerprints are still comparable across the upgrade.
  if (old.navigation !== undefined && next.navigation !== undefined && old.intro.length === 64 && next.intro.length !== 64) {
    if (old.content !== next.content) {
      const span = old.outline && next.outline && describeChange(old.outline, next.outline)
      detail.push(span ? `  Text (changed) — ${span}` : '  Text (changed)')
    }
    return detail.length ? `${label} (changed)\n${detail.join('\n')}` : ''
  }
  if (old.archived === next.archived && old.intro !== next.intro) {
    const span = old.outline && next.outline && !next.archived && !next.sections.length ? describeChange(old.outline, next.outline) : ''
    detail.push(next.sections.length ? '  Introduction (changed)' : `  Text (changed)${span ? ` — ${span}` : ''}`)
  }
  for (const section of next.archived ? [] : compareParts(old.sections, next.sections))
    detail.push(section.name ? `  - ${noticeHeading(section.name)} (${section.status})` : '  Text (changed)')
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
  session: SessionSnapshot | undefined,
  stamps: Record<string, string>,
  confirmed?: ConfirmedEdit,
  legacyStamps?: Record<string, string>,
  fingerprint: Hash = text => String(textFingerprint(text)),
  deferred?: DocumentEvents,
): Promise<{ prints: MapPrints; note: string }> {
  const path = project.settings.files.shift
  const snapshot = project.settings.docs.shadow.length
    ? (session?.shadow ?? (await shadowMapIndex(project, undefined, 'observe')))
    : undefined
  if (snapshot) stamps = await docStamps(project, snapshot)
  // Always is a main-only presentation group. Compare the same unadorned
  // Managed map at delivery and at later tool boundaries.
  let source =
    (snapshot
      ? (session?.presentation?.source ?? (await mapForObservation(project, snapshot)))
      : session && !project.settings.files.always.length
        ? (session.observed ?? session.files.find(file => file.path === path)?.text)
        : await mapForObservation(project)) ?? ''
  const mode = mapMode(project)
  const switched = previous && switchedMode(previous, mode)
  const check = contentCheck(previous)
  const shadow = (key: string) => snapshot && !key.startsWith(`${KNOWLEDGE}/`)
  const read = (key: string) => project.store.read(`${project.root}/${key}`)
  // An editor can restore the timestamp and size. Detect these edits before
  // reusing an entry, including when only the title or description changed.
  const missed = new Set<string>()
  if (!switched && previous?.documents && (check.due || snapshot)) {
    for (const [key, old] of Object.entries(previous.documents)) {
      if (old.stamp !== stamps[key]) continue
      if (shadow(key)) {
        const shape = snapshot?.[key]?.shape
        if (shape && old.outline?.hash !== shape.hash) missed.add(key)
        continue
      }
      if (!check.due) continue
      const body = await read(key)
      if (body !== null && old.outline?.hash !== outlinePrint(body, !!project.settings.docs.shadow.length).hash) missed.add(key)
    }
    if (missed.size && !snapshot && !(await staleLayout(project))) {
      await refreshDocs(project, { tocs: false })
      source = (await mapForObservation(project, snapshot)) ?? source
    }
  }
  const text = fingerprint(source)
  const links = await observeLinks(project, snapshot, previous?.linkIssues)
  if (
    JSON.stringify(previous?.linkIssues) === JSON.stringify(links.issues) &&
    !missed.size &&
    previous?.text === text &&
    sameDocumentStamps(project, previous, stamps)
  ) {
    check.finish(previous)
    return { prints: previous, note: '' }
  }
  const { other, entries } = mapParts(source)
  const documents: Record<string, DocumentPrint> = Object.create(null)
  const addresses: AddressNotices = []
  const changes: string[] = [...(switched ? [documentationSwitch(mode)] : []), ...links.lines]
  const notices = other
    .split('\n')
    .filter(line => /^(Pinned:|off:)/.test(line))
    .join('\n')
  const prints: MapPrints = { mode, text, map: Object.create(null), notices: fingerprint(notices), documents }
  if (previous?.cursor) prints.cursor = previous.cursor
  else if (!previous && session)
    prints.cursor = deliveredMap(
      session.files.find(file => file.path === path)?.text ?? '',
      session.presentation?.full,
      session.supplement,
      session.assetRoots,
    )
  if (links.issues) {
    prints.linkIssues = links.issues
    if (!previous && prints.cursor) prints.cursor.initialLinkIssues = links.issues
  }
  const events: DocumentEvents = deferred ?? new Map()
  let shown: Suggestions | undefined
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
    if (old && (old.navigation !== undefined) === !!shadow(key) && !missed.has(key) && old.stamp === stamp && was === hash) {
      documents[key] = old
      continue
    }
    const shape = snapshot?.[key]?.shape
    const body = stamp === undefined || shadow(key) ? null : await read(key)
    if (stamp !== undefined && !shape && body === null) {
      if (old) documents[key] = old
      if (was !== undefined) prints.map[key] = was
      else delete prints.map[key]
      continue
    }
    const current =
      stamp === undefined
        ? undefined
        : shape
          ? shadowParts(shape, stamp, entry, fingerprint)
          : body === null
            ? undefined
            : documentParts(project, key, body, stamp, entry, fingerprint)
    const hints = snapshot?.[key]?.hints
    if (current) {
      documents[key] = Object.assign(current.print, reviewWatch(hints))
      const version = old?.addressVersion ?? snapshot?.[key]?.addressVersion
      if (version) current.print.addressVersion = version
    }
    if (!previous || recordPath(project, key)) continue
    const navigationChanged =
      current?.print.navigation !== undefined && old?.navigation !== undefined && old.navigation !== current.print.navigation
    const legacySwitch = switched && !previous.documents && was !== undefined
    const reviews = shape && (old || legacySwitch) ? reviewChanges(old ?? {}, hints) : []
    // A matched write suppresses the change echo, not the navigation question.
    if (shape && !switched) {
      if (old && hints?.reviews?.some(row => !old.pending?.includes(row.title))) {
        events.set(key, 'review')
        if (!deferred) (shown ??= {})[key] = shownReviews(old.pending, documents[key]?.pending)!
      } else if (!old && previous.documents) events.set(key, 'added')
      else if (old && (old.edited || old.outline?.hash !== shape.hash)) events.set(key, 'edited')
      else if (deferred && reviews.length) events.set(key, 'status')
    }
    if (confirmed && !navigationChanged && !reviews.length) {
      if (!shape) {
        if (confirmed(key, body, old?.content)) continue
      } else if (old?.content !== current?.print.content) {
        // Only an actual text change may need the source to verify edit evidence.
        const source = (await shadowIndex(project, [key]))[key]
        if (
          source?.text !== undefined &&
          source.stamp === stamp &&
          textFingerprint(source.text) === shape.hash &&
          confirmed(key, source.text, old?.content)
        ) {
          addresses.push({ index: -1, path: key, source: { shape, hints, stamp }, before: {}, after: documents[key] })
          continue
        }
      }
    }
    const label = `- \`${recordLabel(key, project.settings.files)}\``
    if (!current && old) {
      changes.push(`${label} (deleted)`)
      continue
    }
    if (!was || (current && !old && previous.documents)) {
      // Removing the last document already accounts for its newly empty folder.
      if (current) {
        if (shape) addresses.push({ index: changes.length, path: key, source: { shape, hints, stamp }, before: {}, after: documents[key] })
        changes.push(`${label} (new)`)
      } else if (!entry.endsWith(' — no documents') || !Object.keys(previous.documents ?? {}).some(path => path.startsWith(key)))
        changes.push(entry)
      continue
    }
    if (current && legacySwitch) {
      // Entry-only checkpoints have no body hash. Compare the common file metadata.
      if (!sameSourceStamp(legacyStamps?.[key], stamp)) changes.push(`${label} (changed)`)
      for (const review of reviews) changes.push(`${label} — ${review}`)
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
    if (changedFormat(old, current.print)) {
      if (!old.outline || !sameDocumentBody(old.outline, current.print.outline!)) changes.push(`${label} (changed)`)
      for (const review of reviews) changes.push(`${label} — ${review}`)
      continue
    }
    const delta = documentDelta(label, old, current, reviews)
    if (shape && (delta || navigationChanged))
      addresses.push({
        index: changes.length,
        path: key,
        source: { shape, hints, stamp },
        before: { sections: old.outline?.sections, annotations: old.annotations, addressVersion: old.addressVersion },
        after: current.print,
      })
    if (delta) changes.push(delta)
    else if (navigationChanged) changes.push(`${label} (navigation changed)`)
  }
  const visible = switched || project.settings.docs.shadow.length ? workerAccess(project) : undefined
  for (const key of Object.keys(previous?.map ?? {})) {
    if (
      (!previous?.documents || previous.documents[key]) &&
      !recordPath(project, key) &&
      !omitted(project.settings.docs.exclude, key) &&
      !Object.hasOwn(prints.map, key) &&
      (!visible || ((await visible(key)) && !(await project.store.exists(`${project.root}/${key}`, 'checked').catch(() => true))))
    ) {
      if (snapshot) addresses.push({ index: -1, path: key, source: null, before: {} })
      if (confirmed?.(key, null, previous?.documents?.[key]?.content)) continue
      changes.push(`- \`${recordLabel(key, project.settings.files)}\` (deleted)`)
    }
  }
  await addAddresses(project, changes, addresses)
  if (previous?.suggested) prints.suggested = retainPending(previous.suggested, documents)
  if (!deferred && snapshot && events.size) {
    const advice = await changeSuggestions(project, prints, snapshot, events, shown)
    if (advice) changes.push(advice)
  }
  check.finish(prints)
  return { prints, note: changes.join('\n') }
}

export async function initialMap(
  project: Project,
  session: SessionSnapshot,
  suggested?: SuggestionCursor['suggested'],
  fingerprint?: Hash,
) {
  const { prints } = await observeMap(
    project,
    undefined,
    session,
    project.settings.docs.shadow.length ? {} : await docStamps(project),
    undefined,
    undefined,
    fingerprint,
  )
  if (suggested) prints.suggested = retainPending(suggested, prints.documents)
  return prints
}

// The host keeps only the delivered files and their compact checkpoint.
export async function initialSession(
  project: Project,
  suggested?: SuggestionCursor['suggested'],
  refresh: true | 'observe' = true,
  fingerprint?: Hash,
) {
  const session = await sessionSnapshot(project, { refresh })
  return { files: session.files, map: await initialMap(project, session, suggested, fingerprint) }
}

// Keep transcript I/O behind the cheap stamp and periodic content checks.
// Hosts may retain an earlier fingerprint format across an upgrade.
type MapCheck = {
  evidence?: () => ConfirmedEdit | undefined | Promise<ConfirmedEdit | undefined>
  legacyStamps?: Record<string, string>
  deferred?: DocumentEvents
  fingerprint?: Hash
}
export async function currentMap(project: Project, previous: MapPrints, { evidence, legacyStamps, deferred, fingerprint }: MapCheck = {}) {
  const stamps = await docStamps(project)
  const same = sameDocumentStamps(project, previous, stamps)
  if ((same && !contentCheck(previous).due) || (await staleLayout(project))) return { prints: previous, note: '' }
  if (!same) await refreshDocs(project, { tocs: false })
  return observeMap(project, previous, undefined, stamps, await evidence?.(), legacyStamps, fingerprint, deferred)
}
