import { activityTotals, cutActivity, seenBoundary, settleActivity, skipActivity, startActivity, trackNote } from './activity.mjs'
import { annotationIndex } from './annotations.mjs'
import { readAbout } from './documents/anchors.mjs'
import { contentID, currentRecords, fixedView, recordKey, workingOperation } from './records.mjs'
import { bindings, sourceIndex } from './sources.mjs'

// History transactions only. An absent database is distinct from an existing
// one without saved shifts. Document and source readers can also run over null.
const read = { readOnly: true, create: false }
const write = { readOnly: false, create: false }
const create = { readOnly: false, create: true }
const initialize = { ...create, initialize: true }

const emptyList = { ...read, empty: () => [] }

function completeShift(r) {
  return r.key && r.about && r.files['letter'] && r.files['board']
}

const access = {
  'map-entries': read,
  'map-entry-prepare': read,
  'map-entry-save': create,
  'annotation-index': read,
  'annotation-report': read,
  'annotation-preview': read,
  'annotation-save': create,

  'source-index': read,
  'source-report': read,
  'source-preview': read,
  'source-save': create,
  'address-view': read,
  'address-save': create,
  'letter-state': { ...read, empty: () => 'missing' },
  'shadow-list': read,
  'shadow-inspect': read,
  'shadow-review': read,
  'shadow-write': create,
  'shadow-annotate': create,
  'shadow-confirm': write,
  'shadow-pin': create,
  'shadow-retire': write,
  'working-list': { ...read, empty: () => ({}) },
  'working-write': initialize,
  page: { ...read, empty: () => ({ entries: [], total: 0 }) },
  list: { ...read, empty: () => ({ entries: [] }) },
  search: emptyList,
  'history-places': emptyList,
  read,
  waiting: read,
  'native-shift': write,
  'window-cut': write,
  'native-current': read,
  'pending-host': { ...read, empty: () => null },
  'native-result': { ...read, empty: () => null },
  begin: initialize,
  finish: write,
  received: write,
  delete: write,
  discard: write,
  take: write,
}

export function historyAccess(r) {
  if (!Object.hasOwn(access, r.action)) throw Error('unknown archive operation')
  if (r.action === 'begin' && !completeShift(r)) return { ...initialize, create: false }
  return access[r.action]
}

export function missingArchive(action) {
  const { empty } = historyAccess({ action })
  if (!empty) throw new Error('no saved shifts')
  return empty()
}

const byteOrder = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))

function initialID(r) {
  const lines = r.about.split('\n')
  const time = lines.findIndex(line => line.startsWith('at: '))
  if (time >= 0) lines[time] = 'at:'
  const stable = lines.join('\n')
  // Match the original Go JSON encoding so a replay across a migration has the same identity.
  const quote = value =>
    JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)
  const files = Object.keys(r.files)
    .sort(byteOrder)
    .map(name => `${quote(name)}:${quote(r.files[name])}`)
    .join(',')
  return contentID(`{"About":${quote(stable)},"Files":{${files}}}`)
}

function publicEntry(entry, files) {
  const {
    key: _key,
    initial: _initial,
    receipt: _receipt,
    letterSource: _source,
    activity: _activity,
    activityKey: _activityKey,
    taken: _taken,
    ordinal: _ordinal,
    completion,
    ...rest
  } = entry
  return { ...rest, ...(completion ? { completion: Number(completion) } : {}), files }
}

function sameRecords(left, right) {
  return Object.keys(left).length === Object.keys(right).length && Object.entries(left).every(([key, value]) => own(right, key) === value)
}

const own = (object, key) => (Object.hasOwn(object, key) ? object[key] : undefined)

// Global chats share working records but see only snapshots of their own letter.
// Keep ids, content references and the owner's unfiltered archive in one database.
function privateHistory(store, session) {
  const channel = contentID(recordKey('letter', session))
  const all = store.shifts
  function belongs(entry) {
    if (entry?.letterSource) return entry.letterSource.channel === channel
    // Restore drops all delivery state. Only a backup with letters keeps the
    // opaque host session in the snapshot's own metadata.
    return entry && entry.key === `restored-${entry.id}` && readAbout(entry.about).session === session
  }
  return {
    ...store,
    allShifts: all,
    shifts: {
      ...all,
      get(id) {
        const entry = all.get(id)
        return belongs(entry) ? entry : undefined
      },
      *entries(reverse) {
        for (const pair of all.entries(reverse)) if (belongs(pair[1])) yield pair
      },
    },
  }
}

function getShift(store, id) {
  const entry = store.shifts.get(id)
  if (!entry) throw new Error('unknown shift')
  return entry
}

function readContent(store, name, digest) {
  const body = digest === undefined ? undefined : store.contents.get(digest)
  if (body === undefined || contentID(body) !== digest) throw new Error(`damaged content for ${name}`)
  return body
}

function save(store, entry, files) {
  const digests = Object.entries(files).map(([name, body]) => {
    const digest = contentID(body)
    if (!store.contents.has(digest)) store.contents.set(digest, body)
    return [name, digest]
  })
  entry.files = { ...entry.files, ...Object.fromEntries(digests) }
  if (Object.keys(files).some(name => name.startsWith('#'))) {
    const paths = new Map(annotationIndex(store).map(row => [row.id, row.paths]))
    entry.places = Object.fromEntries(
      Object.keys(files)
        .filter(name => paths.has(name))
        .map(name => [name, paths.get(name)]),
    )
  }
  store.shifts.set(entry.id, entry)
}

function explicitWait(entry) {
  return readAbout(entry.about).after === 'wait'
}

const retiredKey = session => `meta:retired:${contentID(session)}`
const graceKey = 'meta:wait-grace'
const countKey = 'meta:completion-count'

// Count completed shifts, not elapsed time, receipts, or the shared ID sequence.
// Existing installations get one whole window before the first expiration.
function advanceGrace(store, limit) {
  const left = store.proof(graceKey) ?? limit
  if (left > 0) store.setProof(graceKey, left - 1)
  return left <= 1
}

function release(store, session, id, reason) {
  if (store.waiting.get(session) !== id) return
  store.waiting.delete(session)
  store.setProof(retiredKey(session), { id, reason })
}

function expiredEntries(store, limit, releaseSession = '', expireWait = false) {
  const held = new Set([...store.waiting.entries()].filter(([session]) => session !== releaseSession).map(([, id]) => id))
  const completed = [...store.shifts.entries()]
    .map(([, entry]) => entry)
    .filter(entry => entry.state === 'complete')
    .sort((a, b) => Number(a.completion > b.completion) - Number(a.completion < b.completion))
  // Manual deletion must not extend an undelivered letter's lifetime.
  // The preview already subtracts the reserved completion from limit.
  const count = store.proof?.(countKey) ?? 0
  return completed.filter((entry, index) => {
    const outside = index < completed.length - limit
    if (!held.has(entry.id)) return outside
    return expireWait && explicitWait(entry) && (outside || (!store.allShifts && count - (entry.ordinal ?? 0) >= limit))
  })
}

function rotate(store, limit, expireWait = false) {
  const expired = expiredEntries(store, limit, '', expireWait)
  if (expireWait && expired.length) {
    const ids = new Set(expired.map(entry => entry.id))
    const waiting = [...store.waiting.entries()]
    for (const [session, id] of waiting) {
      if (ids.has(id)) release(store, session, id, 'expired')
    }
  }
  for (const entry of expired) store.shifts.delete(entry.id)
  // Content may still be referenced by a different conversation.
  const referenced = new Set()
  for (const [, entry] of (store.allShifts ?? store.shifts).entries()) {
    for (const digest of Object.values(entry.files)) referenced.add(digest)
  }
  // Materialize the keys before deleting from the same transaction.
  const contents = [...store.contents.keys()]
  for (const digest of contents) {
    if (!referenced.has(digest)) store.contents.delete(digest)
  }
}

// The letter's channel can outlive several delivery keys. Keep one baseline per private
// working letter, independent of retained history. Never sample live text at acknowledgement.
function privateLetter(store, session) {
  if (!session) return
  const key = recordKey('letter', session)
  const record = store.working.get(key)
  if (record) return { channel: contentID(key), revision: record.revision, digest: contentID(record.text) }
}

function markDelivered(store, entry) {
  const source = entry.letterSource
  if (!source) return
  const key = `meta:letter:${source.channel}`
  const previous = store.proof(key)
  if (previous && previous.completion >= entry.completion) return
  store.setProof(key, { revision: source.revision, digest: source.digest, completion: entry.completion })
}

function letterState(store, r) {
  if (store.waiting.get(r.key || r.session)) return 'waiting'
  const current = privateLetter(store, r.session)
  if (!current) return 'missing'
  const prior = store.proof?.(`meta:letter:${current.channel}`)
  if (!prior) return 'unknown'
  return current.revision === prior.revision || current.digest === prior.digest ? 'same' : 'changed'
}

const latestKey = 'meta:last-completion'
function author(session) {
  // Branch-aware hosts use [chat, anchor] as their delivery key.
  if (session.startsWith('[')) {
    try {
      const pair = JSON.parse(session)
      if (Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string') return pair[0]
    } catch {}
  }
  return session
}

// Only the last completion can be offered. A later delivery never exposes
// an older chat's unrelated waiting letter as a replacement.
function missed(store, r) {
  if (store.allShifts || !r.session || store.waiting.get(r.session)) return ''
  let latest
  let unfinished
  for (const [, entry] of store.shifts.entries()) {
    if (entry.state === 'complete' && entry.completion && (!latest || entry.completion > latest.completion)) latest = entry
    // IDs sort by acceptance. An interrupted wait has no completion number
    // and can outlive many newer deliveries. Its status is never a take offer.
    if (r.action === 'waiting' && (entry.state === 'pending' || entry.state === 'unsettled') && explicitWait(entry) && !entry.receipt)
      unfinished = { id: entry.id, state: entry.state }
  }
  // A branch may get a new delivery key while the receiving chat stays the same.
  const reader = contentID(r.compare || r.session)
  if (
    !latest ||
    !explicitWait(latest) ||
    latest.receipt ||
    (store.proof(latestKey) ?? latest.completion) > latest.completion ||
    latest.taken?.includes(reader) ||
    ![...store.waiting.entries()].some(([key, id]) => author(key) !== (r.compare || r.session) && id === latest.id)
  )
    return unfinished ?? ''
  if (r.action !== 'take') return latest.id
  if (r.id !== latest.id) return ''
  const letter = readContent(store, 'letter', latest.files['letter'])
  store.shifts.set(latest.id, { ...latest, taken: [...(latest.taken ?? []), reader] })
  return letter
}

function deliveryEntry(store, id) {
  const entry = getShift(store, id)
  checkSnapshot(entry)
  const newer =
    !!entry.completion &&
    explicitWait(entry) &&
    ((!store.allShifts && (store.proof?.(latestKey) ?? 0) > entry.completion) ||
      [...store.shifts.entries()].some(([, other]) => other.state === 'complete' && other.completion > entry.completion))
  return {
    id,
    about: entry.about,
    state: entry.state,
    newer,
    initial: entry.initial,
    files: { letter: readContent(store, 'letter', entry.files['letter']) },
  }
}

function receipt(store, r) {
  if (!r.session) throw new Error('session is required')
  const current = store.waiting.get(r.session)
  const retired = store.proof?.(retiredKey(r.session))
  const discardSeen = () => `meta:discard-seen:${contentID(JSON.stringify([r.session, r.id]))}`
  if (r.action === 'waiting') {
    const cached = r.id && store.shifts.get(r.id)
    const removed = /^s-[a-f0-9]{16}$/.test(r.id) && !cached
    const discarded = removed && store.proof?.(`meta:discard:${r.id}`)
    const notice =
      !current && retired && !retired.seen
        ? retired
        : !current && discarded && !store.proof(discardSeen())
          ? { id: r.id, reason: 'discarded' }
          : undefined
    const resume = r.compare === 'resume'
    const selected =
      r.file === 'letter' &&
      (current || (cached && r.compare === 'cache' && r.id) || (resume && store.shifts.entries(true).next().value?.[0]))
    return {
      id: current ?? '',
      removed,
      ...(resume ? { resolved: true } : {}),
      ...(notice ? { notice } : {}),
      ...(selected ? { saved: deliveryEntry(store, selected) } : {}),
    }
  }
  if (r.action === 'received' && r.key === 'notice') {
    if (store.proof?.(`meta:discard:${r.id}`)) store.setProof(discardSeen(), true)
    if (retired?.id === r.id) store.setProof(retiredKey(r.session), { id: r.id, reason: retired?.reason ?? 'discarded', seen: true })
    return ''
  }
  if (r.action === 'received' && current !== undefined && current === r.id) {
    if (!r.deferRotation && r.limit < 1) throw new Error('missing retention limit')
    const entry = getShift(store, current)
    checkSnapshot(entry)
    markDelivered(store, entry)
    store.shifts.set(current, { ...entry, receipt: { session: r.session, at: new Date().toISOString() } })
    store.waiting.delete(r.session)
    if (!r.deferRotation) rotate(store, r.limit, r.expireWait && store.proof(graceKey) === 0)
  }
  return current ?? ''
}

function checkSnapshot(request) {
  if (Object.hasOwn(request.files, 'summary.md') || readAbout(request.about).after === null)
    throw Error('Outdated shift format. Preserve the original and use the matching Shift version.')
}

// A native replacement is already complete. Save its immutable records and
// rotate once, without claiming or acknowledging any explicit wait.
function nativeShift(store, r) {
  const source = privateLetter(store, r.session)
  if (!source || store.waiting.get(r.delivery) || source.digest !== contentID(r.files.letter)) return ''
  // Rotation can remove this channel's last snapshot while another chat works.
  // Keep the use of a revision distinct from proof of prompt delivery.
  const fence = `meta:snapshot:${source.channel}`
  const prior = store.proof(fence)
  if (prior?.revision === source.revision || prior?.boundary === contentID(r.key)) return ''
  for (const [, entry] of store.shifts.entries(true)) {
    if (entry.key === r.key) return ''
    if (entry.letterSource?.channel !== source.channel) continue
    // A revision is useful for one stretch. A missing completion from an
    // earlier attempt must not block a newly written letter indefinitely.
    if (entry.state === 'pending' || (entry.state !== 'failed' && entry.letterSource.revision === source.revision)) return ''
  }
  const id = begin(store, r)
  if (!id) return ''
  store.setProof(fence, { revision: source.revision, boundary: contentID(r.key) })
  return finish(store, {
    id,
    state: 'complete',
    about: r.about,
    files: {},
    limit: r.limit,
    deferRotation: r.deferRotation,
    expireWait: r.expireWait,
  })
}

function nativeCurrent(store, r) {
  const source = privateLetter(store, r.session)
  if (!source || source.revision !== r.revision || store.waiting.get(r.delivery)) return false
  const board = store.working.get(recordKey('board'))
  if (!board || board.text !== r.board) return false
  for (const [, entry] of store.shifts.entries(true)) {
    if (entry.letterSource?.channel !== source.channel || entry.state === 'failed') continue
    return (
      entry.id === r.id &&
      entry.state === 'complete' &&
      entry.letterSource.revision === source.revision &&
      entry.files.letter === source.digest &&
      entry.files.board === contentID(board.text)
    )
  }
  return false
}

function begin(store, r) {
  if (!completeShift(r)) throw new Error('missing shift records')
  const initial = initialID(r)
  const channel = r.session && contentID(recordKey('letter', r.session))
  const about = r.about
  if (r.exclusive && (!channel || store.waiting.get(r.session))) throw Error('A shift is awaiting delivery in this session.')
  checkSnapshot(r)
  for (const [, entry] of store.shifts.entries(true)) {
    if (entry.key !== r.key && entry.state !== 'pending') continue
    if (entry.letterSource && entry.letterSource.channel !== channel) {
      if (entry.key === r.key) throw Error('shift request key already used by another letter channel')
      continue
    }
    if (r.exclusive && entry.key === r.key && entry.state !== 'pending') throw Error('Shift request already closed.')
    if (entry.initial === initial && (!r.exclusive || entry.key === r.key)) return entry.id
    if (r.exclusive && entry.state === 'pending' && entry.letterSource?.channel === channel)
      throw Error('Another shift is pending in this session.')
    if (entry.key === r.key) throw new Error('shift request key already used for different records')
  }
  if (r.expected !== undefined) {
    const revisions = Object.fromEntries(Object.entries(currentRecords(store, r.session)).map(([name, record]) => [name, record.revision]))
    if (!sameRecords(revisions, r.expected))
      throw new Error('working records changed before saving. Reread the records in full and reassess the shift before trying again.')
  }
  const prior = store.shifts.get(r.compare)
  if (prior && (!prior.letterSource || prior.letterSource.channel === channel)) {
    const current = Object.fromEntries(Object.entries(r.files).map(([name, body]) => [name, contentID(body)]))
    if (sameRecords(prior.files, current)) return ''
  }
  const id = `s-${store.next('shifts').toString(16).padStart(16, '0')}`
  const source = r.file === 'letter' && r.expected ? privateLetter(store, r.session) : undefined
  const letterSource = source && source.digest === contentID(r.files['letter']) ? source : undefined
  const entry = { id, key: r.key, initial, state: 'pending', about, files: {}, ...(letterSource ? { letterSource } : {}) }
  cutActivity(store, r, entry)
  save(store, entry, r.files)
  return id
}

function finish(store, r) {
  if ((!r.deferRotation && r.limit < 1) || !['complete', 'failed', 'unsettled'].includes(r.state) || !r.about) {
    throw new Error('invalid shift outcome')
  }
  const entry = getShift(store, r.id)
  checkSnapshot(r)
  checkSnapshot(entry)
  if (entry.state === 'complete' || entry.state === 'failed') {
    if (
      r.state !== entry.state ||
      r.about !== entry.about ||
      Object.entries(r.files).some(([name, body]) => own(entry.files, name) !== contentID(body))
    ) {
      throw new Error('completed shift is immutable')
    }
    return entry.id
  }
  if (r.exclusive && r.wait && store.waiting.get(r.session)) throw Error('A different shift is awaiting delivery in this session.')
  if (entry.state === 'unsettled' && r.state === 'failed') throw new Error('cannot discard an unsettled letter')
  if (Object.keys(r.files).length) throw new Error('snapshot files are fixed at acceptance')

  entry.state = r.state
  settleActivity(store, entry)
  entry.about = r.about
  if (r.state === 'complete') {
    entry.completion = store.next('shifts')
    store.setProof(latestKey, entry.completion)
    // Even a deferred rotation needs a starting point for this letter's lifetime.
    entry.ordinal = (store.proof(countKey) ?? 0) + 1
    store.setProof(countKey, entry.ordinal)
  }
  store.shifts.set(entry.id, entry)
  if (r.state === 'complete') {
    if (r.session) {
      if (r.wait) store.waiting.set(r.session, entry.id)
      else {
        markDelivered(store, entry)
        store.waiting.delete(r.session)
      }
    }
    if (!r.deferRotation) rotate(store, r.limit, r.expireWait && advanceGrace(store, r.limit))
  }
  return entry.id
}

function list(store, r) {
  let skip = new Set()
  if (r.limit > 0 && (r.id || r.upcoming)) {
    const current = store.shifts.get(r.id)
    const reserve = r.upcoming || current?.state === 'pending' || current?.state === 'unsettled'
    const held = current && store.waiting.get(r.session) === current.id
    if (reserve || held)
      skip = new Set(
        expiredEntries(
          store,
          r.limit - Number(reserve),
          r.session,
          r.expireWait && (store.proof?.(graceKey) ?? r.limit) <= Number(reserve),
        ).map(entry => entry.id),
      )
  }
  const entries = []
  let latest
  const letter = entry => ({ letter: readContent(store, 'letter', own(entry.files, 'letter')) })
  for (const [id, entry] of store.shifts.entries(true)) {
    if (skip.has(id) || (r.before && byteOrder(id, r.before) >= 0) || (r.completedOnly && entry.state !== 'complete')) continue
    if (r.key === 'sizes' && entry.state === 'complete' && (!latest || entry.completion > latest.entry.completion)) {
      latest = { entry, index: entries.length }
    }
    const files = entries.length < r.letters ? letter(entry) : null
    const item = publicEntry(entry, files)
    if (r.key === 'activity') item.stats = activityTotals(entry)
    entries.push(item)
  }
  if (latest) entries[latest.index].files ??= letter(latest.entry)
  entries.reverse()
  if (!r.letterSession || !r.before) return { entries }
  // Compare with the accepted snapshot, even while its receipt is pending.
  // Neither another branch nor a shared fallback establishes a change.
  const source = store.shifts.get(r.before)?.letterSource
  const current = source && privateLetter(store, r.letterSession)
  return { entries, letterChanged: !!current && current.channel === source.channel && current.digest !== source.digest }
}

function page(store, r) {
  if (r.limit < 1 || r.limit > 50) throw new Error('page size must be between 1 and 50')
  const entries = []
  let total = 0
  for (const [id, entry] of store.shifts.entries(true)) {
    if (r.before && byteOrder(id, r.before) >= 0) continue
    total++
    if (entries.length < r.limit) entries.push(publicEntry(entry, null))
  }
  return { entries: entries.reverse(), total }
}

function search(store, r) {
  const lower = value => value.replaceAll('İ', 'i').replaceAll('Σ', 'σ').toLowerCase()
  const query = lower(r.query.trim())
  if (!query || r.limit < 1 || r.limit > 50) throw new Error('pass search text and a limit between 1 and 50')
  const visible = new Set(r.visible)
  const matches = []
  for (const [, entry] of store.shifts.entries(true)) {
    for (const name of ['about', ...Object.keys(entry.files)].sort(byteOrder)) {
      if (name.startsWith('#') && !visible.has(entry.id + '/' + name)) continue
      const body = name === 'about' ? entry.about : store.contents.get(entry.files[name])
      if (body === undefined) throw new Error(`missing content for ${name}`)
      if (lower(body).includes(query)) matches.push(`${entry.id} · ${name}`)
      if (matches.length === r.limit) return matches
    }
  }
  return matches
}

// The owner can explicitly abandon an interrupted operation. Compare the exact
// risk shown in the dialog again inside the same transaction as the deletion.
function cleanupOffer(store, entry) {
  const waiting = [...store.waiting.entries()].find(([, id]) => id === entry.id)
  if (entry.state !== 'pending' && entry.state !== 'unsettled' && !(entry.state === 'complete' && waiting && !explicitWait(entry))) return
  return contentID(JSON.stringify([entry.id, entry.initial, entry.state, entry.about, waiting]))
}

function removeSnapshot(store, entry) {
  // Archives created before the completion watermark may lose their newest
  // completion to explicit cleanup before the next shift is made.
  if (entry.completion && entry.completion > (store.proof(latestKey) ?? 0)) store.setProof(latestKey, entry.completion)
  store.shifts.delete(entry.id)
  rotate(store, Infinity)
  return entry.id
}

function discard(store, r) {
  const entry = getShift(store, r.id)
  if (!r.revision || cleanupOffer(store, entry) !== r.revision)
    throw Error('Revision conflict. Reopen the shift and check its current state.')
  const waiting = [...store.waiting.entries()]
  for (const [session, id] of waiting) {
    if (id === entry.id) release(store, session, id, 'discarded')
  }
  store.setProof(`meta:discard:${r.id}`, true)
  return removeSnapshot(store, entry)
}

export function transact(store, r) {
  if (r.historySession) store = privateHistory(store, r.historySession)
  if (r.action === 'waiting' && r.key === 'discarded') return !!store.proof?.(`meta:discard:${r.id}`)
  if (r.action === 'take' || (r.action === 'waiting' && r.key === 'missed')) return missed(store, r)
  if (r.action === 'discard') return discard(store, r)
  if (r.action === 'letter-state') return letterState(store, r)
  if (r.action === 'working-list' && r.key) {
    if (r.key === 'records') {
      const claims = bindings(store)
      return {
        records: fixedView(store, r.session),
        ...(store.proof('meta:map-entries')?.length ? { hasEntries: true } : {}),
        annotations: annotationIndex(store, undefined, undefined, claims),
        sources: sourceIndex(store, claims),
      }
    }
    if (r.key === 'migration') {
      return {
        format: 'SQLite',
        waiting: [...store.waiting.entries()].length,
        pending: [...(store.allShifts ?? store.shifts).entries()].filter(
          ([, entry]) => entry.state === 'pending' || entry.state === 'unsettled',
        ).length,
      }
    }
  }
  if (r.action === 'waiting' || r.action === 'received') return receipt(store, r)
  if (!store.initialized) {
    const policy = historyAccess(r)
    if (policy.empty) return policy.empty()
    if (!policy.initialize) throw new Error('no saved shift')
    store.initialize()
  }
  switch (r.action) {
    case 'working-list':
      return workingOperation(store, r)
    case 'working-write': {
      if (r.changes.letter) startActivity(store, r)
      const result = workingOperation(store, r)
      for (const [name, change] of Object.entries(r.changes)) {
        if (name.startsWith('#') && result[name].revision !== change.revision) trackNote(store, r, name, 'edited')
      }
      return result
    }
    case 'window-cut':
      skipActivity(store, r)
      return ''
    case 'pending-host': {
      const channel = contentID(recordKey('letter', r.session))
      for (const [, entry] of store.shifts.entries(true)) {
        if (entry.state === 'pending' && entry.letterSource?.channel === channel && entry.key === r.key)
          return { id: entry.id, identity: entry.initial }
      }
      return null
    }
    case 'native-result': {
      // A snapshot can outlive the short activity window. An older revision still proves this boundary ran.
      const key = JSON.stringify(['native', r.session, r.boundary])
      const channel = contentID(recordKey('letter', r.session))
      for (const [, entry] of store.shifts.entries(true)) {
        if (entry.key !== key || entry.state !== 'complete' || entry.letterSource?.channel !== channel) continue
        const source = privateLetter(store, r.session)
        return source?.revision === entry.letterSource.revision ? { snapshot: { id: entry.id, revision: source.revision } } : {}
      }
      return seenBoundary(store, r) ? {} : null
    }
    case 'native-current':
      return nativeCurrent(store, r)
    case 'native-shift': {
      if (seenBoundary(store, r)) return ''
      const id = nativeShift(store, r)
      if (!id) skipActivity(store, r)
      return id
    }
    case 'begin': {
      const id = begin(store, r)
      return r.withIdentity && id ? { id, initial: getShift(store, id).initial } : id
    }
    case 'finish':
      return finish(store, r)
    case 'list':
      return list(store, r)
    case 'page':
      return page(store, r)
    case 'history-places':
      return [...store.shifts.entries()].flatMap(([id, entry]) =>
        Object.entries(entry.places ?? {}).map(([name, paths]) => ({ id, name, paths })),
      )
    case 'search':
      return search(store, r)
    case 'read': {
      if (r.key === 'delivery' && r.file === 'letter') return deliveryEntry(store, r.id)
      const entry = getShift(store, r.id)
      const stats = r.key === 'activity' && activityTotals(entry)
      const targets = new Set(stats ? entry.activity.notes.map(row => row.id) : [])
      const files = Object.fromEntries(
        Object.entries(entry.files)
          .filter(([name]) => !r.file || r.file === name || targets.has(name))
          .map(([name, digest]) => [name, readContent(store, name, digest)]),
      )
      const { letterSource: _source, taken: _taken, ordinal: _ordinal, activity, activityKey: _key, ...publicData } = entry
      if (stats) publicData.activity = { ...activity, ...stats }
      if (r.key === 'cleanup') publicData.cleanup = cleanupOffer(store, entry)
      return { ...publicData, ...(entry.completion ? { completion: Number(entry.completion) } : {}), files }
    }
    case 'delete': {
      const entry = getShift(store, r.id)
      for (const [, id] of store.waiting.entries()) {
        if (id === entry.id) throw new Error('the waiting letter is protected')
      }
      if (entry.state === 'pending' || entry.state === 'unsettled') throw new Error('the pending letter is protected')
      return removeSnapshot(store, entry)
    }
    default:
      throw new Error('unknown archive operation')
  }
}
