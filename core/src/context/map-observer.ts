import { workerAccess } from '../documents/access'
import { addAddresses, type AddressNotices } from '../documents/addresses'
import { omitted } from '../documents/exclusions'
import { mapParts } from '../documents/map-format'
import { mapForObservation } from '../documents/map-render'
import { docStamps, shadowIndex, shadowMapIndex } from '../documents/scan'
import { type OutlinePrint, outlinePrint, reviewWatch, shadowPrint, type ShadowShape, shadowShape } from '../documents/shadow'
import { DECISIONS, GLOSSARY, KNOWLEDGE, MAP } from '../layout'
import { shadowMode, textFingerprint } from '../markdown'
import type { Project } from '../project/load'
import { staleLayout } from '../project/privacy'
import { recordLabel } from '../records/names'
import { documentationSwitch } from '../texts/prompts'
import { noticeHeading } from '../texts/suggestions'
import { contentCheck, documentChanges, type DocumentWatch, type MapMode, mapMode, navigationStamp } from './document-changes'
import { deliveredMap, type MapCursor } from './map-reads'
import { type ConfirmedEdit } from './record-changes'
import { type SessionSnapshot, sessionSnapshot } from './session'
import { changeSuggestions, type DocumentEvents, retainPending, type SuggestionCursor, type Suggestions } from './suggestions'

// Store fingerprints of private text; names identify the parts removed since the last delivery.
type DocumentPrint = DocumentWatch & {
  outline: OutlinePrint
  header: string
  content: string
  intro: string
}
export type MapPrints = SuggestionCursor & {
  cursor?: MapCursor
  mode?: MapMode
  text: string
  map: Record<string, string>
  notices: string
  documents?: Record<string, DocumentPrint>
}
type Hash = (text: string) => string

function switchedMode(previous: MapPrints, mode: MapMode) {
  return previous.mode !== undefined && previous.mode !== mode
}

function sameDocumentStamps(project: Project, previous: MapPrints, stamps: Record<string, string>) {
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
    navigation: navigationStamp(stamp),
    outline: shadowPrint(shape),
    header: fingerprint(entry.split('\n', 1)[0] ?? ''),
    content: String(shape.hash),
    intro: String(shape.intro),
  }
  return print
}

export function savedDocument(path: string, text: string, fingerprint: Hash = value => String(textFingerprint(value))) {
  return shadowParts(shadowShape(text, false, shadowMode(path)), '', '- `' + path + '`', fingerprint)
}

function documentDelta(label: string, old: DocumentPrint, next: DocumentPrint, delta: ReturnType<typeof documentChanges>) {
  const { reviews } = delta
  const detail = reviews.map(line => '  ' + line)
  if (old.header !== next.header && !reviews.some(line => line.startsWith('File description —'))) detail.push('  description (changed)')
  if (old.intro !== next.intro) {
    const span = next.outline.sections?.length ? '' : delta.detail()
    detail.push(next.outline.sections?.length ? '  Introduction (changed)' : `  Text (changed)${span ? ` — ${span}` : ''}`)
  }
  for (const section of delta.sections)
    detail.push(section.name ? `  - ${noticeHeading(section.name)} (${section.status})` : '  Text (changed)')
  if (!detail.length && delta.changed) detail.push('  Text (changed)')
  return detail.length ? `${label} (changed)\n${detail.join('\n')}` : ''
}

// Working records (including local knowledge) already have their own observer.
function recordPath(project: Project, path: string) {
  const files = project.settings.files
  return path.startsWith(`${KNOWLEDGE}/`) || [MAP, DECISIONS, GLOSSARY, ...files.always].includes(path)
}

export async function observeMap(
  project: Project,
  previous: MapPrints | undefined,
  session: SessionSnapshot | undefined,
  confirmed?: ConfirmedEdit,
  fingerprint: Hash = text => String(textFingerprint(text)),
  deferred?: DocumentEvents,
): Promise<{ prints: MapPrints; note: string }> {
  const snapshot = session?.shadow ?? (await shadowMapIndex(project, undefined, 'observe'))
  const stamps = await docStamps(project, snapshot)
  const source = session?.presentation?.source ?? (await mapForObservation(project, snapshot))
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
      if (body !== null && old.outline?.hash !== outlinePrint(body, !!project.settings.docs.sources.length).hash) missed.add(key)
    }
  }
  const text = fingerprint(source)
  if (!missed.size && previous?.text === text && sameDocumentStamps(project, previous, stamps)) {
    check.finish(previous)
    return { prints: previous, note: '' }
  }
  const { other, entries } = mapParts(source)
  const documents: Record<string, DocumentPrint> = Object.create(null)
  const addresses: AddressNotices = []
  const changes: string[] = switched ? [documentationSwitch(mode)] : []
  const notices = other
    .split('\n')
    .filter(line => /^(Pinned:|off:)/.test(line))
    .join('\n')
  const prints: MapPrints = { mode, text, map: Object.create(null), notices: fingerprint(notices), documents }
  if (previous?.cursor) prints.cursor = previous.cursor
  else if (!previous && session)
    prints.cursor = deliveredMap(
      session.files.find(file => file.path === MAP)?.text ?? '',
      session.presentation?.full,
      session.supplement,
      session.assetRoots,
      session.presentation?.plan.folded,
    )
  const events: DocumentEvents = deferred ?? new Map()
  let shown: Suggestions | undefined
  if (previous && prints.notices !== previous.notices) {
    if (notices) changes.push('Documentation map notices changed.')
    else changes.push('Documentation map notices cleared.')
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
            : shadowParts(shadowShape(body, false, shadowMode(key)), stamp, entry, fingerprint)
    const hints = snapshot?.[key]?.hints
    if (current) {
      documents[key] = Object.assign(current, reviewWatch(hints))
      const version = old?.addressVersion ?? snapshot?.[key]?.addressVersion
      if (version) current.addressVersion = version
    }
    if (!previous || recordPath(project, key)) continue
    const delta = documentChanges(old, current, snapshot?.[key])
    const { navigation: navigationChanged, reviews, event, titles } = delta
    // A matched write suppresses the change echo, not the navigation question.
    if (!switched && event && (event !== 'added' || previous.documents) && (event !== 'status' || deferred)) {
      events.set(key, event)
      if (!deferred && titles?.length) (shown ??= {})[key] = titles
    }
    if (confirmed && !navigationChanged && !reviews.length) {
      if (!shape) {
        if (confirmed(key, body, old?.content)) continue
      } else if (old?.content !== current?.content) {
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
    const label = `- \`${recordLabel(key)}\``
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
    if (!old || !current) {
      if (was !== hash) changes.push(current ? `${label} (changed)` : entry)
      continue
    }
    const message = documentDelta(label, old, current, delta)
    if (shape && (message || navigationChanged))
      addresses.push({
        index: changes.length,
        path: key,
        source: { shape, hints, stamp },
        before: delta.previous,
        after: current,
      })
    if (message) changes.push(message)
    else if (navigationChanged) changes.push(`${label} (navigation changed)`)
  }
  const visible = switched || project.settings.docs.sources.length ? workerAccess(project) : undefined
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
      changes.push(`- \`${recordLabel(key)}\` (deleted)`)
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
  const { prints } = await observeMap(project, undefined, session, undefined, fingerprint)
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
type MapCheck = {
  evidence?: () => ConfirmedEdit | undefined | Promise<ConfirmedEdit | undefined>
  deferred?: DocumentEvents
  fingerprint?: Hash
}
export async function currentMap(project: Project, previous: MapPrints, { evidence, deferred, fingerprint }: MapCheck = {}) {
  const stamps = await docStamps(project)
  const same = sameDocumentStamps(project, previous, stamps)
  if ((same && !contentCheck(previous).due) || (await staleLayout(project))) return { prints: previous, note: '' }
  return observeMap(project, previous, undefined, await evidence?.(), fingerprint, deferred)
}
