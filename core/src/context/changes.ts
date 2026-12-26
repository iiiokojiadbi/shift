import { workerAccess } from '../documents/access'
import { addAddresses, type AddressNotices, addressSource, type AddressWatch, hasAddresses, knowledgePath } from '../documents/addresses'
import { withMap } from '../documents/map-format'
import { docStamps, type ShadowIndex, shadowMapIndex } from '../documents/scan'
import { reviewChanges, type ReviewWatch, reviewWatch, shadowPrint, shadowShape } from '../documents/shadow'
import { DECISIONS, GLOSSARY, KNOWLEDGE, MAP } from '../layout'
import { type HeadingMode, mappedSections, type ShadowHints, shadowMode, textFingerprint } from '../markdown'
import type { Project } from '../project/load'
import { recordLabel } from '../records/names'
import { observeSources, type SourceWatch } from '../records/sources'
import { sourceOf } from '../records/working'
import { documentationSwitch } from '../texts/prompts'
import { noticeHeading } from '../texts/suggestions'
import type { SessionFile } from '../types'
import type { WorkerProfile } from './instructions'
import { observeLinks } from './link-notices'
import type { MapCursor } from './map-reads'
import { changeSuggestions, type DocumentEvents, retainPending, shownReviews, type SuggestionCursor, type Suggestions } from './suggestions'

// Keep the deadline with the live observation only. A cold hook or restored
// checkpoint verifies the content once, without persisting a heartbeat.
const verified = new WeakMap<object, number>()
export function contentCheck(previous?: object | null) {
  const now = Date.now()
  const last = previous && verified.get(previous)
  const due = !last || now < last || now - last >= 20_000
  return {
    due,
    finish(next: object) {
      verified.set(next, due ? now : last)
    },
  }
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
  const topics = mappedSections(body)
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

export function describeChange(old: OutlinePrint, now: OutlinePrint) {
  const names: string[] = []
  const before = old.sections ?? []
  const after = now.sections ?? []
  const missing = before.slice()
  for (const [name, hash] of after) {
    const same = missing.findIndex(p => p[0] === name && p[1] === hash)
    if (same >= 0) missing.splice(same, 1)
    else names.push(name)
  }
  for (const [name] of missing) if (!names.includes(name)) names.push(name)
  if (names.length) return [...new Set(names)].filter(Boolean).map(noticeHeading).join(' · ')
  const a = old.rows
  const b = now.rows
  if (!a || !b) return ''
  let first = 0
  while (first < a.length && a[first] === b[first]) first++
  let last = b.length
  let end = a.length
  while (end > first && last > first && a[end - 1] === b[last - 1]) {
    end--
    last--
  }
  if (last <= first) return `removed from line ${first + 1}`
  return last === first + 1 ? `line ${last}` : `lines ${first + 1}-${last}`
}

export function mapMode({ settings: { docs } }: Project) {
  return docs.sources.length ? 'Shadow Docs' : 'No sources'
}
export type MapMode = ReturnType<typeof mapMode>

export type NavigationReceipt = AddressWatch & ({ previous: number; next: number; hints: ShadowHints } | { previous?: undefined })
export type WorkerWatch = SuggestionCursor & {
  cursor?: MapCursor
  linkIssues?: string[]
  root: string
  replaced?: true
  mode?: MapMode
  sources?: SourceWatch
  files: Record<
    string,
    ReviewWatch &
      AddressWatch & {
        stamp: string
        print: OutlinePrint
        navigation?: number
        descriptionHash?: number
        edited?: boolean
        retryReview?: boolean
      }
  >
}

// Discard the previous history's map and observations, not the session's
// reminder receipts. A new project or a new session starts without either.
export function replacedWatch(watch?: WorkerWatch): WorkerWatch | undefined {
  return watch?.suggested ? { root: watch.root, files: {}, replaced: true, suggested: watch.suggested } : undefined
}

// A successful write advances only the matching file in the writer's watch.
// Leave a pending external edit visible if the writer had not seen its base.
export function acknowledgeWorkerWrite(
  watch: WorkerWatch | undefined,
  project: Project,
  path: string,
  before: string | null,
  after: string | null,
  _budget?: unknown,
  navigation?: NavigationReceipt,
) {
  if (!watch || watch.root !== project.root || after === null) return watch
  const old = watch.files[path]
  const shadow =
    (old ? old.navigation !== undefined : !!project.settings.docs.sources.length) &&
    !path.startsWith(`${KNOWLEDGE}/`) &&
    path !== GLOSSARY &&
    shadowMode(path)
  if (before === null ? !!old : old?.print.hash !== outlinePrint(before, shadow).hash) return watch
  if (navigation?.previous !== undefined && old?.navigation !== navigation.previous) return watch
  const key = project.working?.key(path)
  const stamp = key ? (project.working?.saved.get(key) ?? '') : ''
  return {
    ...watch,
    ...(navigation?.previous !== undefined && watch.suggested
      ? { suggested: retainPending(watch.suggested, { [path]: reviewWatch(navigation.hints) }) }
      : {}),
    files: {
      ...watch.files,
      [path]: {
        ...old,
        stamp,
        ...(shadow && before !== after ? { edited: true } : {}),
        print: outlinePrint(after, shadow || (hasAddresses(project) && knowledgePath(path))),
        addressVersion: navigation?.addressVersion,
        ...(navigation?.previous !== undefined
          ? {
              navigation: navigation.next,
              descriptionHash: textFingerprint(navigation.hints.description ?? ''),
              annotations: undefined,
              ...reviewWatch(navigation.hints),
              pending: navigation.hints.reviews?.map(row => row.title),
            }
          : {}),
      },
    },
  }
}

// Each worker has an independent cursor. Its shared inputs have already been
// filtered for this role. Never consult the parent's working letter or board.
export async function workerChanges(
  project: Project,
  shared: SessionFile[],
  previous?: WorkerWatch,
  allowed = workerAccess(project),
  current?: ShadowIndex,
  profile: WorkerProfile = 'read',
) {
  const sameProject = previous?.root === project.root
  const old = sameProject && !previous.replaced ? previous.files : undefined
  const files: WorkerWatch['files'] = Object.create(null)
  const check = contentCheck(old)
  const snapshot = project.settings.docs.sources.length ? (current ?? (await shadowMapIndex(project, undefined, 'observe'))) : undefined
  const stamps = await docStamps(project, snapshot)
  for (const path of [DECISIONS, GLOSSARY, MAP]) delete stamps[path]
  for (const { path, text } of shared) {
    const key = project.working?.key(path)
    const stamp = key ? ((await project.working?.all())?.[key]?.revision ?? '') : ''
    files[path] = { stamp, print: outlinePrint(path === MAP ? withMap(text || null, '').trim() : text) }
  }
  // A worker may see the generated map before a main session has published it.
  // Only changes to the owner's rules should surface as a shared record edit.
  const generated = textFingerprint(withMap(null, '').trim())
  for (const [path, stamp] of Object.entries(stamps)) {
    if (!(await allowed(path))) continue
    const prior = old?.[path]
    const shadow = snapshot && !path.startsWith(`${KNOWLEDGE}/`)
    const navigation = shadow ? textFingerprint(stamp.split('#')[1] ?? '') : undefined
    const shape = snapshot?.[path]?.shape
    if (
      (!check.due || shape) &&
      prior?.stamp === stamp &&
      !prior.retryReview &&
      prior.navigation === navigation &&
      (navigation === undefined || prior.descriptionHash !== undefined) &&
      (!shape || prior.print.hash === shape.hash)
    ) {
      files[path] = prior
      continue
    }
    const text = shadow ? null : await project.store.read(`${project.root}/${path}`)
    const print = shape ? shadowPrint(shape) : text === null ? null : outlinePrint(text, hasAddresses(project) && knowledgePath(path))
    if (print) {
      const version = prior?.addressVersion ?? snapshot?.[path]?.addressVersion
      files[path] = {
        stamp,
        print,
        ...reviewWatch(snapshot?.[path]?.hints),
        ...(navigation === undefined ? {} : { navigation, descriptionHash: textFingerprint(snapshot?.[path]?.hints?.description ?? '') }),
        ...(version ? { addressVersion: version } : {}),
      }
    } else if (prior) files[path] = prior
  }
  const mode = mapMode(project)
  const rows: string[] = []
  const addresses: AddressNotices = []
  const events: DocumentEvents = new Map()
  let shown: Suggestions | undefined
  if (old) {
    const switched = previous?.mode !== undefined && previous.mode !== mode
    if (switched) rows.push(documentationSwitch(mode, profile !== 'context'))
    for (const [path, entry] of Object.entries(files)) {
      const prior = old[path]
      const index = rows.length
      if (!prior && path === MAP && entry.print.hash === generated) continue
      const reviews = prior && snapshot?.[path]?.shape ? reviewChanges(prior, snapshot[path]?.hints) : []
      if (
        prior?.descriptionHash !== undefined &&
        entry.descriptionHash !== undefined &&
        prior.descriptionHash !== entry.descriptionHash &&
        !prior.pending?.includes('') &&
        !entry.pending?.includes('')
      )
        reviews.push('description (changed)')
      if (!prior) rows.push(`+ ${recordLabel(path)}${await sourceOf(project, path, '', entry.stamp)}`)
      else if (prior.print.hash !== entry.print.hash) {
        const detail = describeChange(prior.print, entry.print)
        rows.push(`~ ${recordLabel(path)}${await sourceOf(project, path, prior.stamp, entry.stamp)}${detail ? ` — ${detail}` : ''}`)
      } else if (
        (!reviews.length || prior.descriptionHash === undefined) &&
        prior.navigation !== undefined &&
        prior.navigation !== entry.navigation
      )
        rows.push(`~ ${recordLabel(path)} — navigation changed`)
      if (profile === 'edit' && !switched && snapshot?.[path]?.shape) {
        const titles = prior && shownReviews(prior.pending, entry.pending)
        if (titles?.length) {
          events.set(path, 'review')
          ;(shown ??= {})[path] = titles
        } else if (!prior) events.set(path, 'added')
        else if (prior.retryReview && entry.pending?.length) events.set(path, 'review')
        else if (prior.edited || prior.print.hash !== entry.print.hash) events.set(path, 'edited')
      }
      if (reviews.length) {
        const detail = reviews.join(' · ')
        if (rows.length > index) rows[index] += ' · ' + detail
        else rows.push(`~ ${recordLabel(path)} — ${detail}`)
      }
      if (index < rows.length && snapshot && hasAddresses(project)) {
        const row = snapshot[path]
        const body = knowledgePath(path) ? await project.store.read(project.root + '/' + path) : null
        const source = row?.shape ? { ...row, shape: row.shape } : body !== null ? addressSource(path, body) : undefined
        if (source)
          addresses.push({
            index,
            path,
            source,
            before: { sections: prior?.print.sections, annotations: prior?.annotations, addressVersion: prior?.addressVersion },
            after: entry,
          })
      }
    }
    for (const path of Object.keys(old)) {
      if (Object.hasOwn(files, path) || !(await allowed(path, false))) continue
      if (path === MAP && old[path]?.print.hash === generated) continue
      if (
        (await project.store.exists(`${project.root}/${path}`, 'checked').catch(() => true)) &&
        ![DECISIONS, GLOSSARY, MAP].includes(path)
      ) {
        const prior = old[path]
        if (prior) files[path] = prior
      } else {
        if (snapshot && (old[path]?.navigation !== undefined || knowledgePath(path)))
          addresses.push({ index: rows.length, path, source: null, before: {} })
        rows.push(`- ${recordLabel(path)}`)
      }
    }
  }
  await addAddresses(project, rows, addresses, profile === 'context' ? 'Ask the main agent for current addresses.' : undefined)
  const reread = rows.length > 0
  const links = await observeLinks(project, snapshot, old ? previous?.linkIssues : undefined, true)
  rows.push(...links.lines)
  const watch: WorkerWatch = { root: project.root, files, mode, linkIssues: links.issues }
  if (old && previous?.cursor) watch.cursor = previous.cursor
  if (sameProject && previous.suggested) watch.suggested = retainPending(previous.suggested, files)
  if (sameProject && previous.introPending) watch.introPending = true
  const advice = snapshot && events.size ? await changeSuggestions(project, watch, snapshot, events, shown) : ''
  const priorSources = old ? previous?.sources : undefined
  const observation = check.due
    ? await observeSources(project, old ? (priorSources ?? {}) : undefined, rows, profile === 'context' ? 'context' : 'worker')
    : undefined
  const sources = observation?.watch ?? priorSources
  check.finish(files)
  // An unchanged rewrite only updates the fast path in memory. A previously
  // visible path that became private must still be retired from the checkpoint.
  const persistWatch =
    !!advice ||
    JSON.stringify(previous?.linkIssues) !== JSON.stringify(links.issues) ||
    watch.suggested !== previous?.suggested ||
    !old ||
    rows.length > 0 ||
    JSON.stringify(priorSources ?? {}) !== JSON.stringify(sources ?? {}) ||
    Object.entries(files).some(
      ([path, file]) =>
        (file.stamp.startsWith('r-') && file.stamp !== old[path]?.stamp) ||
        (file.descriptionHash !== undefined && old[path]?.descriptionHash === undefined),
    ) ||
    Object.keys(old).length !== Object.keys(files).length
  if (old && !persistWatch && Object.keys(files).every(path => old[path]?.stamp === files[path]?.stamp)) {
    check.finish(old)
    return { watch: previous, notice: '', persistWatch }
  }
  const notice = [reread && 'Project knowledge updated. Reread affected sections before acting.', ...rows, advice, observation?.recovery]
    .filter(Boolean)
    .join('\n')
  if (sources && Object.keys(sources).length) watch.sources = sources
  return { watch, notice, persistWatch }
}
