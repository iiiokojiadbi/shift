import { type AddressSource, reviewAddresses } from './addresses'
import { excludedDoc, isDoc, type ShadowIndex, shadowMapIndex } from './docs'
import { staleLayout } from './flows'
import { textFingerprint } from './markdown'
import { fromRoot, isInside } from './paths'
import type { Project } from './project'
import { documentAdvice, reviewList } from './texts/suggestions'

// Keep only the reminder receipt and fingerprints of flagged targets. A
// shorter list of pending titles does not constitute a new warning.
export type Suggestions = Record<string, number[]>

export function mergeClaims(suggested: Suggestions | undefined, claims: Suggestions) {
  if (!suggested) return claims
  const merged = { ...suggested }
  for (const [path, titles] of Object.entries(claims)) {
    const prior = merged[path]
    merged[path] = prior?.length ? [...new Set([...prior, ...titles])] : titles
  }
  return merged
}

// Only newly flagged titles appear in the ordinary change rows.
export function shownReviews(previous?: string[], current?: string[]) {
  return current?.filter(title => !previous?.includes(title)).map(title => textFingerprint(title))
}

// An in-flight prompt can reserve paths without delivering its introduction.
export type SuggestionCursor = { suggested?: Suggestions; introPending?: boolean }
export type DocumentEvent = 'added' | 'edited' | 'review' | 'read'
// A status-only transition (verified or removed) needs a version for
// delayed delivery, but must never prompt a navigation question.
export type DocumentEvents = Map<string, DocumentEvent | 'status'>
export type ReadReceipt = (project: Project, paths: string[]) => Promise<string>

// Standalone editor sessions have a worker watch instead of main's Looks.
// Settle nested reads with their parent and parallel reads with the last result.
export class WorkerBatch {
  private active = new Set<string>()
  private paths: string[] = []
  begin(id: string) {
    this.active.add(id)
  }
  defer(paths: string[]) {
    if (!this.active.size) return false
    this.paths.push(...paths)
    return true
  }
  end(id: string, file?: string) {
    if (file) this.paths.push(file)
    this.active.delete(id)
    return !this.active.size
  }
  // Prompt preparation can repeat before a host accepts the input.
  pending() {
    if (this.paths.length && !this.active.size) return this.paths
  }
  take() {
    const paths = this.pending()
    if (paths) this.paths = []
    return paths
  }
}

// A receipt outlives the review, not its titles. Forget a cleared title
// even if the same section returns to review before the next read.
export function retainPending(suggested: Suggestions | undefined, files: Record<string, { pending?: string[] }> | undefined) {
  if (!suggested || !files) return suggested
  let next = suggested
  for (const path in suggested) {
    const titles = suggested[path]
    if (!titles?.length || !files[path]) continue
    const pending = files[path].pending
    const hashes = pending?.length ? new Set(pending.map(title => textFingerprint(title))) : undefined
    if (hashes && titles.every(hash => hashes.has(hash))) continue
    if (next === suggested) next = { ...suggested }
    next[path] = hashes ? titles.filter(hash => hashes.has(hash)) : []
  }
  return next
}

export async function reviewTargets(p: Project, index: ShadowIndex, paths: string[], previous?: Suggestions) {
  const sources = new Map<string, AddressSource>()
  let total = 0
  for (const path of paths) {
    const row = index[path]
    if (!row?.shape || !row.hints?.reviews?.length) continue
    const prior = previous?.[path]
    const hints = prior?.length
      ? { ...row.hints, reviews: row.hints.reviews.filter(review => !prior.includes(textFingerprint(review.title))) }
      : row.hints
    if (!hints.reviews?.length) continue
    total += hints.reviews.length
    if (sources.size < 5) sources.set(path, { shape: row.shape, hints })
  }
  if (!total) return ''
  const codes = await reviewAddresses(p, sources).catch(() => undefined)
  const targets: string[] = []
  for (const [path, source] of sources) {
    for (const { title } of source.hints!.reviews!) {
      const id = codes?.get(path)?.get(title)
      targets.push(`${id ? id + ' ' : ''}${path}${title ? ' → ' + title : ' (description)'}`)
      if (targets.length === 5) return reviewList(total, targets)
    }
  }
  return reviewList(total, targets)
}

export function mappedReads(p: Project, files: string[]) {
  const { docs } = p.settings
  if (!docs.shadow.length || !p.started || !p.settings.enabled || p.problem) return []
  const paths = new Set<string>()
  for (const file of files) {
    const path = fromRoot(p.root, file)
    if (isInside(path) && isDoc(path, docs.shadow, docs.maxDepth, true) && !excludedDoc(p.settings, path)) paths.add(path)
  }
  return [...paths]
}

function reminder(row: ShadowIndex[string] | undefined, event: DocumentEvent, previous?: number[]) {
  if (!row?.shape) return
  const hints = row.hints
  const pending = hints?.reviews?.map(row => textFingerprint(row.title)) ?? []
  if (event === 'review' && !pending.length) return
  if (event === 'read' && !pending.length && (hints?.description || hints?.sections.length || hints?.pins?.length)) return
  // A live read can discover the new review before the map comparison.
  // Cleared titles are retired separately, so a later recurrence is new.
  if (previous && pending.every(title => previous.includes(title))) return
  return pending
}

// The ordinary change notice carries new review titles and addresses. Add
// advice there, not another warning. A first read can also find an issue
// that was already pending when this observer took its initial snapshot.
function claim(cursor: SuggestionCursor, index: ShadowIndex, events: DocumentEvents, covered?: Suggestions) {
  const prior = cursor.suggested
  const groups: Record<DocumentEvent, string[]> = { added: [], edited: [], read: [], review: [] }
  const targets: string[] = []
  let next: Suggestions | undefined
  for (const [path, event] of events) {
    if (event === 'status') continue
    const pending = reminder(index[path], event, prior?.[path])
    if (!pending) continue
    if (pending.length && (event !== 'review' || (covered && pending.some(title => !covered[path]?.includes(title))))) targets.push(path)
    else groups[event].push(path)
    next ??= { ...prior }
    next[path] = pending
  }
  if (!next) return
  const first = !prior || !!cursor.introPending
  return {
    suggested: next,
    render: async (p: Project) => documentAdvice(groups, await reviewTargets(p, index, targets, covered ?? prior), first),
  }
}

export async function changeSuggestions(
  p: Project,
  cursor: SuggestionCursor,
  index: ShadowIndex,
  events: DocumentEvents,
  shown?: Suggestions,
) {
  if (p.problem || !p.started || !p.settings.enabled || !events.size || (await staleLayout(p))) return ''
  const offered = claim(cursor, index, events, shown && mergeClaims(cursor.suggested, shown))
  if (!offered) return ''
  cursor.suggested = offered.suggested
  return offered.render(p)
}

async function readBatch(p: Project, files: string[]) {
  const paths = mappedReads(p, files)
  if (!paths.length || (await staleLayout(p))) return
  return { paths, index: await shadowMapIndex(p, paths) }
}

// Some hosts append checkpoints to history. Persist only undelivered
// reminders, not the inputs of a batch whose last tool was blocked.
export async function pendingReadEvents(p: Project, files: string[]) {
  const batch = await readBatch(p, files)
  if (!batch) return
  return (cursor: SuggestionCursor) => {
    const events: [string, DocumentEvent][] = []
    for (const path of batch.paths) if (reminder(batch.index[path], 'read', cursor.suggested?.[path])) events.push([path, 'read'])
    return events
  }
}

// Resolve only successful, in-scope reads. Recheck physical visibility even
// when the path was present in an older map. Commit against the live cursor.
export type ReadUpdate = (change: <T extends SuggestionCursor>(cursor: T) => T) => Promise<void>
export async function readSuggestions(p: Project, files: string[], update: ReadUpdate) {
  const batch = await readBatch(p, files)
  if (!batch) return ''
  const { paths, index } = batch
  const events: DocumentEvents = new Map(paths.map(path => [path, 'read']))
  let offered: ReturnType<typeof claim>
  await update(cursor => {
    offered = claim(cursor, index, events)
    return offered ? { ...cursor, suggested: offered.suggested } : cursor
  })
  return offered ? offered.render(p) : ''
}
