import { KNOWLEDGE } from '../layout'
import { type ShadowHints, shadowMode, textFingerprint } from '../markdown'
import { dirname } from '../paths'
import { archiveCall } from '../project/archive'
import type { Project } from '../project/load'
import { canCacheDocuments } from '../project/privacy'
import { noticeHeading } from '../texts/suggestions'
import { hintPrint, type ShadowShape, shadowShape } from './shadow'

export class StaleAddressSource extends Error {}
export const unavailableID = 'Address unavailable. Refresh the map or doc_outline.'
export type AddressSource = { shape: ShadowShape; hints?: ShadowHints; stamp?: string }
export function addressSource(path: string, text: string, hints?: ShadowHints): AddressSource {
  return { shape: shadowShape(text, false, shadowMode(path)), ...(hints ? { hints } : {}) }
}
export type AddressWatch = { addressVersion?: [file: number, epoch: number] }
type Slot = { since: number; title: string; virtual: boolean; binding?: string; generation: number; retired?: number }
type Row = { path: string; number: number; epoch: number; structure: number; slots: (Slot | null)[]; deleted?: boolean }
type Registry = { revision: number; high: number; rows: Row[]; absent?: [string, number][] }
export type Target = { path: string; id: string; title?: string; virtual?: boolean }

export function letters(index: number): string {
  let code = ''
  for (let i = index + 1; i > 0; i = Math.floor((i - 1) / 26)) code = String.fromCharCode(97 + ((i - 1) % 26)) + code
  return code
}

function suffix(index: number, slot: Slot) {
  return letters(index) + (slot.generation === 1 ? '' : slot.generation)
}

// Never bind a bare title to a different kind of section. A pending virtual
// section can regain its address after review, but cannot be read while pending.
export function sectionKeys({ shape, hints }: AddressSource) {
  const keys = new Map<string, Pick<Slot, 'virtual' | 'binding'> | null>()
  function add(name: string, virtual: boolean, binding?: string) {
    if (name) keys.set(name, keys.has(name) ? null : { virtual, binding })
  }
  const literal = new Map(shape.literalChains)
  for (const [name] of shape.boundaries) add(name, false, JSON.stringify(literal.get(name)))
  for (const row of hints?.sections ?? []) if (row.first !== undefined) add(row.title, true, row.binding ?? '')
  for (const row of hints?.reviews ?? []) if (row.virtual) add(row.title, true, row.binding ?? '')
  return keys
}

export class FileAddresses {
  private original: Row | undefined
  private row: Row
  private keys: ReturnType<typeof sectionKeys>
  private active = new Map<string, number>()
  private pendingReview: Set<string>
  private pending = new Map<number, Slot>()
  private free: number[] = []
  private next = 0
  private used = new Set<number>()
  private shown = false
  private changed = false
  constructor(path: string, source: AddressSource, number: number, prior?: Row) {
    this.original = prior
    this.keys = sectionKeys(source)
    this.pendingReview = new Set(source.hints?.reviews?.filter(row => row.virtual).map(row => row.title))
    const structure = textFingerprint(JSON.stringify([...this.keys]))
    const epoch = prior ? prior.epoch + Number(structure !== prior.structure) : 1
    this.row = { path, number, epoch, structure, slots: prior?.slots.slice() ?? [] }
    this.changed = !!prior && epoch !== prior.epoch
    this.row.slots.forEach((slot, i) => {
      if (!slot) return
      const key = this.keys.get(slot.title)
      if (slot.retired !== undefined) {
        if (epoch - slot.retired >= 2) this.free.push(i)
      } else if (key?.virtual === slot.virtual && key.binding === slot.binding) this.active.set(slot.title, i)
      else {
        this.row.slots[i] = { ...slot, retired: epoch }
        this.changed = true
      }
    })
    this.free.sort((a, b) => this.row.slots[b]!.retired! - this.row.slots[a]!.retired!)
  }
  get id() {
    return String(this.row.number)
  }
  show() {
    this.shown = true
    return this.id
  }
  // Previewing a folded map may propose thousands of letters. Publish only
  // those actually present in the final, measured response.
  code(title: string, show = true) {
    const binding = this.keys.get(title)
    if (binding == null || this.pendingReview.has(title)) return ''
    let index = this.active.get(title)
    if (index === undefined) {
      while (this.row.slots[this.next]) this.next++
      index = this.next >= 26 && this.free.length ? this.free.pop()! : this.next++
      this.pending.set(index, {
        title,
        since: this.row.epoch,
        ...binding,
        generation: (this.row.slots[index]?.generation ?? 0) + 1,
      })
      this.active.set(title, index)
    }
    if (show) {
      this.shown = true
      this.used.add(index)
    }
    return suffix(index, this.pending.get(index) ?? this.row.slots[index]!)
  }
  retain(codes: Set<string>) {
    this.shown = true
    for (const [i, slot] of this.pending) if (codes.has(suffix(i, slot))) this.used.add(i)
  }
  matches(target: Target) {
    return (
      this.id === target.id ||
      (!!target.title &&
        this.active.has(target.title) &&
        !this.pending.has(this.active.get(target.title)!) &&
        this.id + this.code(target.title, false) === target.id)
    )
  }
  get delivered() {
    return this.shown
  }
  get version(): [number, number] {
    return [this.row.number, this.row.epoch]
  }
  // A different reader may have retired several bindings with this title.
  // If the original slot was recycled, report the name without guessing an ID.
  previous(version: AddressWatch['addressVersion'], direct: boolean) {
    const codes = new Map<string, string>()
    const epoch = version?.[0] === this.row.number ? version[1] : direct ? this.original?.epoch : undefined
    if (epoch !== undefined) {
      this.original?.slots.forEach((slot, i) => {
        if (slot && slot.since <= epoch && (slot.retired === undefined || epoch < slot.retired))
          codes.set(slot.title, this.id + suffix(i, slot))
      })
    }
    return codes
  }
  update(publish: boolean) {
    if (!this.original && (!publish || !this.shown)) return
    for (const [index, slot] of this.pending)
      if (publish && this.used.has(index)) {
        this.row.slots[index] = slot
        this.changed = true
      }
    if (!this.original || this.changed) return this.row
  }
}

export function hasAddresses(p: Project) {
  return !!p.settings.docs.sources.length && !!p.store.nativeRecords && !p.problem
}

// The tokenizer runs outside the SQLite transaction. A competing allocation
// invalidates the proposal, so render again with the committed numbers.
export async function withAddresses<T>(
  p: Project,
  sources: Map<string, AddressSource | null>,
  render: (files: Map<string, FileAddresses>) => T | Promise<T>,
  visible?: (path: string) => Promise<boolean>,
): Promise<T> {
  if (!(await canCacheDocuments(p, 'history.db'))) throw Error(unavailableID)
  const paths = [...sources.keys()]
  const retire = new Map<string, number>()
  for (let attempt = 0; attempt < 5; attempt++) {
    const view = await archiveCall<Registry>(p, {
      action: 'address-view',
      paths,
      scan: !!visible,
    })
    const old = new Map(view.rows.map(row => [row.path, row]))
    const files = new Map<string, FileAddresses>()
    const rows: (Row & { stamp?: string; record?: string })[] = []
    if (!attempt) {
      for (const [path, number] of view.absent ?? []) if (await visible?.(path)) retire.set(path, number)
      for (const [path, source] of sources) {
        const prior = old.get(path)
        if (!source && prior && !prior.deleted) retire.set(path, prior.number)
      }
    }
    for (const [path, number] of retire) rows.push({ path, number, deleted: true, slots: [], structure: 0, epoch: 0 })
    let high = view.high
    for (const [path, source] of sources) {
      const prior = old.get(path)
      if (!source) continue
      const current = prior?.deleted ? undefined : prior
      files.set(path, new FileAddresses(path, source, current?.number ?? ++high, current))
    }
    // A rejected section or page still observed the file. Retire stale
    // bindings, but never issue proposed codes from a failed response.
    const result = await Promise.resolve()
      .then(() => render(files))
      .then(
        value => ({ value }),
        (error: unknown) => ({ error }),
      )
    for (const [path, file] of files) {
      const row = file.update('value' in result)
      if (!row) continue
      const source = sources.get(path)!
      if (knowledgePath(path)) {
        const key = p.working?.key(path)
        const saved = key ? await p.working?.get(key) : undefined
        if (saved && textFingerprint(saved.text) !== source.shape.hash) throw new StaleAddressSource(unavailableID)
        rows.push({ ...row, record: saved?.revision })
      } else rows.push({ ...row, stamp: source.stamp })
    }
    if (rows.length) {
      const status = await archiveCall<string>(p, {
        action: 'address-save',
        revision: view.revision,
        rows,
      })
      if (status === 'retry') continue
      if (status === 'stale') throw new StaleAddressSource(unavailableID)
      if (status !== 'saved') break
    }
    if ('error' in result) throw result.error
    return result.value
  }
  throw Error('Map changed during address assignment. Refresh the map.')
}

// A path read can observe a deletion or an ambiguous heading before any
// observer runs. Never allocate a code or turn path fallback into a failure.
export type AddressBatch = Map<string, AddressSource | null>
export async function observeAddressSource(
  project: Project,
  path: string,
  text: string | null,
  hints?: ShadowHints,
  stamp?: string,
  batch?: AddressBatch,
) {
  if (!hasAddresses(project)) return
  if (batch?.has(path)) return
  const source = text === null ? null : { ...addressSource(path, text, hints), stamp }
  if (batch) batch.set(path, source)
  else await observeAddresses(project, new Map([[path, source]]))
}

export async function observeAddresses(project: Project, sources: AddressBatch) {
  if (!sources.size) return
  try {
    await withAddresses(project, sources, () => {})
  } catch (error) {
    if (error instanceof StaleAddressSource && sources.size > 1)
      for (const entry of sources) await observeAddresses(project, new Map([entry]))
  }
}

export function validAddress(id: unknown): id is string {
  return typeof id === 'string' && /^[1-9]\d*(?:[a-z]+(?:[1-9]\d*)?)?$/.test(id) && Number.isSafeInteger(parseInt(id, 10))
}

export async function addressTargets(project: Project, ids: unknown, partial = false): Promise<Target[]> {
  if (!hasAddresses(project) || !Array.isArray(ids) || !ids.length) throw Error(unavailableID)
  const valid: string[] = []
  for (const id of ids) {
    if (validAddress(id)) valid.push(id)
    else if (!partial) throw Error(unavailableID)
  }
  if (!valid.length) return []
  const numbers = [...new Set(valid.map(id => parseInt(id, 10)))]
  const { rows } = await archiveCall<Registry>(project, { action: 'address-view', numbers })
  const byNumber = new Map(rows.map(row => [row.number, row]))
  const targets: Target[] = []
  for (const id of valid) {
    const row = byNumber.get(parseInt(id, 10))
    if (row && !row.deleted) {
      if (String(row.number) === id) {
        targets.push({ path: row.path, id })
        continue
      }
      const hit = row.slots.find((slot, index) => slot && slot.retired === undefined && row.number + suffix(index, slot) === id)
      if (hit) {
        targets.push({ path: row.path, title: hit.title, virtual: hit.virtual, id })
        continue
      }
    }
    if (!partial) throw Error(unavailableID)
  }
  return targets
}

// A review can point to a current address, but must never allocate one or
// revive an old binding just to display a reminder.
export async function reviewAddresses(project: Project, sources: Map<string, AddressSource>) {
  const codes = new Map<string, Map<string, string>>()
  if (!sources.size || !hasAddresses(project) || !(await canCacheDocuments(project, 'history.db'))) return codes
  const view = await archiveCall<Registry>(project, { action: 'address-view', paths: [...sources.keys()] })
  for (const row of view.rows) {
    const source = sources.get(row.path)
    if (!source || row.deleted) continue
    const file = new FileAddresses(row.path, source, row.number, row)
    const ids = new Map([['', file.id]])
    for (const { title } of source.hints?.reviews ?? []) {
      if (!title) continue
      const id = file.id + file.code(title, false)
      if (id !== file.id && file.matches({ path: row.path, id, title })) ids.set(title, id)
    }
    codes.set(row.path, ids)
  }
  return codes
}

export function knowledgePath(path: string) {
  return dirname(path) === KNOWLEDGE
}

export type PriorSections = AddressWatch & { hash?: number; sections?: [string, number][]; annotations?: [string, number][] }
type Notice = {
  index: number
  path: string
  source: AddressSource | null
  before: PriorSections
  after?: AddressWatch
  direct?: boolean
  focus?: string[]
}

// Batch registry access for an observation, including a branch switch. Only
// the observer's own prior fingerprints determine which addresses to send.
export async function addAddresses(
  p: Project,
  lines: string[],
  notices: Notice[],
  fallback = 'Refresh doc_outline for current addresses.',
) {
  if (!hasAddresses(p) || !notices.length) return
  try {
    const additions = await withAddresses(p, new Map(notices.map(n => [n.path, n.source])), files =>
      notices.map(({ path, source, before, focus, index, direct }) => {
        const file = files.get(path)
        if (!file || !source) return
        if (index < 0) return { version: file.version }
        const old = new Map(before.sections)
        const next = new Map(source.shape.boundaries.map(([name, , body]) => [name, body]))
        const annotated = new Map(before.annotations)
        const changed = new Set(focus ?? [])
        if (!focus) {
          for (const [name, body] of next) if (old.get(name) !== body) changed.add(name)
          for (const name of old.keys()) if (!next.has(name)) changed.add(name)
          const prior = new Map(annotated)
          for (const hint of source.hints?.sections ?? []) {
            if (prior.get(hint.title) !== hintPrint(hint)) changed.add(hint.title)
            prior.delete(hint.title)
          }
          for (const title of prior.keys()) changed.add(title)
        }
        const ids = [file.show()]
        const priorCodes = file.previous(before.addressVersion, !!direct)
        for (const name of changed) {
          if (!name) continue
          const code = file.code(name)
          const previous = priorCodes.get(name)
          if (source.hints?.reviews?.some(row => row.title === name && row.virtual)) continue
          if (!code && !previous) continue
          const id = code ? file.id + code : previous
          const sign = !code ? '-' : old.has(name) || annotated.has(name) ? '~' : '+'
          ids.push(sign + id + ' ' + noticeHeading(name))
        }
        return { version: file.version, text: 'IDs ' + ids.join(' · ') }
      }),
    )
    notices.forEach(({ index, after }, i) => {
      const addition = additions[i]
      if (addition && after) after.addressVersion = addition.version
      if (addition?.text) lines[index] += '\n  ' + addition.text
    })
  } catch (error) {
    // A competing edit to one document must not suppress the other
    // receipts or leave unrelated retirements unobserved.
    if (error instanceof StaleAddressSource && notices.length > 1 && notices.every(n => n.direct || n.index < 0)) {
      for (const notice of notices) await addAddresses(p, lines, [notice], fallback)
      return
    }
    // A successful source write must not be reported as a failed edit.
    for (const { index } of notices) if (index >= 0) lines[index] += '\n  ' + fallback
  }
}

export type AddressNotices = Notice[]
