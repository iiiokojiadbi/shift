import { workerAccess } from '../documents/access'
import { addAddresses, type AddressNotices, addressSource, type AddressWatch, hasAddresses, knowledgePath } from '../documents/addresses'
import { withMap } from '../documents/map-format'
import { docStamps, type ShadowIndex, shadowMapIndex } from '../documents/scan'
import { type OutlinePrint, outlinePrint, reviewWatch, shadowPrint } from '../documents/shadow'
import { DECISIONS, GLOSSARY, KNOWLEDGE, MAP } from '../layout'
import { type ShadowHints, shadowMode, textFingerprint } from '../markdown'
import type { Project } from '../project/load'
import { recordLabel } from '../records/names'
import { observeSources, type SourceWatch } from '../records/sources'
import { sourceOf } from '../records/working'
import { documentationSwitch } from '../texts/prompts'
import type { SessionFile } from '../types'
import { contentCheck, documentChanges, type DocumentWatch, type MapMode, mapMode, navigationStamp } from './document-changes'
import type { WorkerProfile } from './instructions'
import type { MapCursor } from './map-reads'
import { changeSuggestions, type DocumentEvents, retainPending, type SuggestionCursor, type Suggestions } from './suggestions'

export type NavigationReceipt = AddressWatch & ({ previous: number; next: number; hints: ShadowHints } | { previous?: undefined })
export type WorkerWatch = SuggestionCursor & {
  cursor?: MapCursor
  root: string
  replaced?: true
  mode?: MapMode
  sources?: SourceWatch
  files: Record<string, DocumentWatch & { print: OutlinePrint; descriptionHash?: number }>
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
    const stamp = key ? ((await project.working?.headers())?.[key]?.revision ?? '') : ''
    files[path] = { stamp, print: outlinePrint(path === MAP ? withMap(text || null, '').trim() : text) }
  }
  // A worker may see the generated map before a main session has published it.
  // Only changes to the owner's rules should surface as a shared record edit.
  const generated = textFingerprint(withMap(null, '').trim())
  for (const [path, stamp] of Object.entries(stamps)) {
    if (!(await allowed(path))) continue
    const prior = old?.[path]
    const shadow = snapshot && !path.startsWith(`${KNOWLEDGE}/`)
    const navigation = shadow ? navigationStamp(stamp) : undefined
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
    const article = knowledgePath(path) ? await project.working?.outline(path) : undefined
    const text = shadow || article ? null : await project.store.read(`${project.root}/${path}`)
    const print =
      article ?? (shape ? shadowPrint(shape) : text === null ? null : outlinePrint(text, hasAddresses(project) && knowledgePath(path)))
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
    await project.working?.preload(Object.keys(files).filter(path => knowledgePath(path) && old[path]?.stamp !== files[path]?.stamp))
    const switched = previous?.mode !== undefined && previous.mode !== mode
    if (switched) rows.push(documentationSwitch(mode, profile !== 'context'))
    for (const [path, entry] of Object.entries(files)) {
      const prior = old[path]
      const index = rows.length
      if (!prior && path === MAP && entry.print.hash === generated) continue
      const delta = documentChanges(prior, entry, snapshot?.[path])
      const { reviews } = delta
      if (
        prior?.descriptionHash !== undefined &&
        entry.descriptionHash !== undefined &&
        prior.descriptionHash !== entry.descriptionHash &&
        !prior.pending?.includes('') &&
        !entry.pending?.includes('')
      )
        reviews.push('description (changed)')
      if (!prior) rows.push(`+ ${recordLabel(path)}${await sourceOf(project, path, '', entry.stamp)}`)
      else if (delta.changed || (knowledgePath(path) && !!project.working && prior.stamp !== entry.stamp)) {
        const detail = delta.detail()
        rows.push(`~ ${recordLabel(path)}${await sourceOf(project, path, prior.stamp, entry.stamp)}${detail ? ` — ${detail}` : ''}`)
      } else if ((!reviews.length || prior.descriptionHash === undefined) && delta.navigation)
        rows.push(`~ ${recordLabel(path)} — navigation changed`)
      if (profile === 'edit' && !switched && delta.event && delta.event !== 'status') {
        events.set(path, delta.event)
        if (delta.titles?.length) (shown ??= {})[path] = delta.titles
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
            before: delta.previous,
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
  const watch: WorkerWatch = { root: project.root, files, mode }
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
