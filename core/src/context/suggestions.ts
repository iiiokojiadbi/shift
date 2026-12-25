import { type AddressSource, reviewAddresses } from '../documents/addresses'
import type { ShadowIndex } from '../documents/scan'
import { textFingerprint } from '../markdown'
import type { Project } from '../project/load'
import { staleLayout } from '../project/privacy'
import { documentAdvice, noticeHeading, reviewList } from '../texts/suggestions'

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
export type DocumentEvent = 'added' | 'edited' | 'review'
// A status-only transition (verified or removed) needs a version for
// delayed delivery, but must never prompt a navigation question.
export type DocumentEvents = Map<string, DocumentEvent | 'status'>
// A receipt outlives the review, not its titles. Forget a cleared title
// even if the same section returns to review before the next delivery.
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
      targets.push(`${id ? id + ' ' : ''}${path}${title ? ' → ' + noticeHeading(title) : ' (description)'}`)
      if (targets.length === 5) return reviewList(total, targets)
    }
  }
  return reviewList(total, targets)
}

function reminder(row: ShadowIndex[string] | undefined, event: DocumentEvent, previous?: number[]) {
  if (!row?.shape) return
  const hints = row.hints
  const pending = hints?.reviews?.map(row => textFingerprint(row.title)) ?? []
  if (event === 'review' && !pending.length) return
  // Cleared titles are retired separately, so a later recurrence is new.
  if (previous && pending.every(title => previous.includes(title))) return
  return pending
}

// The ordinary change notice carries new review titles and addresses. Add
// advice there, not another warning. Rebuild missing rows on a cancelled offer.
function claim(cursor: SuggestionCursor, index: ShadowIndex, events: DocumentEvents, covered?: Suggestions) {
  const prior = cursor.suggested
  const groups: Record<DocumentEvent, string[]> = { added: [], edited: [], review: [] }
  const targets: string[] = []
  let next: Suggestions | undefined
  for (const [path, event] of events) {
    if (event === 'status') continue
    const pending = reminder(index[path], event, prior?.[path])
    if (!pending) continue
    if (pending.length && (event !== 'review' || pending.some(title => !covered?.[path]?.includes(title)))) targets.push(path)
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
