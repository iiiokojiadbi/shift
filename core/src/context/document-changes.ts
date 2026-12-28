import type { AddressWatch } from '../documents/addresses'
import type { ShadowEntry } from '../documents/scan'
import { type OutlinePrint, reviewChanges, type ReviewWatch } from '../documents/shadow'
import { textFingerprint } from '../markdown'
import type { Project } from '../project/load'
import { noticeHeading } from '../texts/suggestions'
import { type DocumentEvent, shownReviews } from './suggestions'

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

export function mapMode({ settings: { docs } }: Project) {
  return docs.sources.length ? 'Shadow Docs' : 'No sources'
}
export type MapMode = ReturnType<typeof mapMode>

export type DocumentWatch = ReviewWatch &
  AddressWatch & {
    stamp: string
    navigation?: number
    edited?: boolean
    retryReview?: boolean
  }

export const navigationStamp = (stamp: string) => textFingerprint(stamp.split('#')[1] ?? '')

type SectionChange = { name: string; status: 'changed' | 'new' | 'deleted'; moved?: boolean }

// Keep identical occurrences paired before matching changed headings by
// name. Removing one duplicate must not reclassify its surviving neighbor.
function sectionChanges(before: OutlinePrint, after: OutlinePrint) {
  const previous = before.sections ?? []
  const current = after.sections ?? []
  const exact = new Map<string, number[]>()
  const byName = new Map<string, number[]>()
  function push(map: Map<string, number[]>, key: string, index: number) {
    const values = map.get(key)
    if (values) values.push(index)
    else map.set(key, [index])
  }
  for (let i = previous.length - 1; i >= 0; i--) {
    const [name, hash] = previous[i]!
    push(exact, hash + ':' + name, i)
    push(byName, name, i)
  }
  const matches = current.map(([name, hash]) => exact.get(hash + ':' + name)?.pop())
  const used = new Set(matches)
  const changes: SectionChange[] = []
  let last = -1
  for (const [i, [name]] of current.entries()) {
    let old = matches[i]
    if (old === undefined) {
      const candidates = byName.get(name)
      do {
        old = candidates?.pop()
      } while (old !== undefined && used.has(old))
      changes.push({ name, status: old === undefined ? 'new' : 'changed' })
    } else if (old < last) changes.push({ name, status: 'changed', moved: true })
    if (old !== undefined) {
      used.add(old)
      last = Math.max(old, last)
    }
  }
  for (const [i, [name]] of previous.entries()) if (!used.has(i)) changes.push({ name, status: 'deleted' })
  return changes
}

function lineChange(old: OutlinePrint, now: OutlinePrint) {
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

function detail(old: OutlinePrint, now: OutlinePrint, sections: SectionChange[]) {
  const names = new Set(sections.filter(change => !change.moved).map(change => change.name))
  return names.size ? [...names].filter(Boolean).map(noticeHeading).join(' · ') : lineChange(old, now)
}

export function describeChange(old: OutlinePrint, now: OutlinePrint) {
  return detail(old, now, sectionChanges(old, now))
}

// Map checkpoints also track presentation. A worker stores only shared
// files. Compare the same outline and review state before choosing wording.
type Observed = DocumentWatch & ({ outline: OutlinePrint } | { print: OutlinePrint })
const outline = (file: Observed) => ('outline' in file ? file.outline : file.print)

export function documentChanges(before: Observed | undefined, after: Observed | undefined, source?: ShadowEntry) {
  const prior = before && outline(before)
  const current = after && outline(after)
  const changed = !!prior && !!current && prior.hash !== current.hash
  const navigation = before?.navigation !== undefined && before.navigation !== after?.navigation
  const reviews = before && source?.shape ? reviewChanges(before, source.hints) : []
  const titles = before && source?.shape ? shownReviews(before.pending, after?.pending) : undefined
  let event: DocumentEvent | 'status' | undefined
  if (source?.shape && after) {
    if (!before) event = 'added'
    else if (titles?.length || (before.retryReview && after.pending?.length)) event = 'review'
    else if (before.edited || changed) event = 'edited'
    else if (reviews.length) event = 'status'
  }
  const sections = changed ? sectionChanges(prior, current) : []
  return {
    changed,
    navigation,
    reviews,
    titles,
    event,
    sections,
    detail: () => (prior && current ? detail(prior, current, sections) : ''),
    previous: { sections: prior?.sections, annotations: before?.annotations, addressVersion: before?.addressVersion },
  }
}
