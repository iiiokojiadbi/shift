import { mechanismOperation } from './mechanisms.mjs'
import { contentID, currentRecords, recordKey, workingOperation } from './records.mjs'

export const readActions = new Set([
  'letter-state',
  'mechanism-status',
  'page',
  'links-list',
  'working-list',
  'list',
  'read',
  'waiting',
  'search',
])

export function missingArchive(action) {
  if (action === 'letter-state') return 'missing'
  if (action === 'mechanism-status') return { state: 'unverified' }
  if (action === 'links-list' || action === 'search') return []
  if (action === 'working-list') return {}
  if (action === 'page') return { entries: [], total: 0 }
  if (action === 'list') return []
  throw new Error('no saved shifts')
}

export function mayCreate(r) {
  return (
    r.action === 'mechanism-confirm' ||
    r.action === 'link-add' ||
    r.action === 'working-write' ||
    (r.action === 'begin' && r.key && r.about && r.files['letter.md'] && r.files['board.md'])
  )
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
  const { key: _key, initial: _initial, receipt: _receipt, letterSource: _source, completion, ...rest } = entry
  return { ...rest, ...(completion ? { completion: Number(completion) } : {}), files }
}

function sameRecords(left, right) {
  return Object.keys(left).length === Object.keys(right).length && Object.entries(left).every(([key, value]) => own(right, key) === value)
}

const own = (object, key) => (Object.hasOwn(object, key) ? object[key] : undefined)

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
  store.shifts.set(entry.id, entry)
}

function expiredEntries(store, limit, releaseSession = '') {
  const held = new Set([...store.waiting.entries()].filter(([session]) => session !== releaseSession).map(([, id]) => id))
  const completed = [...store.shifts.entries()]
    .map(([, entry]) => entry)
    .filter(entry => entry.state === 'complete')
    .sort((a, b) => Number(a.completion > b.completion) - Number(a.completion < b.completion))
  return completed.slice(0, Math.max(0, completed.length - limit)).filter(entry => !held.has(entry.id))
}

function rotate(store, limit) {
  for (const entry of expiredEntries(store, limit)) store.shifts.delete(entry.id)
  const referenced = new Set()
  for (const [, entry] of store.shifts.entries()) {
    for (const digest of Object.values(entry.files)) referenced.add(digest)
  }
  // Materialize the keys before deleting from the same transaction.
  for (const digest of [...store.contents.keys()]) {
    if (!referenced.has(digest)) store.contents.delete(digest)
  }
}

// The letter's channel can outlive several delivery keys. Keep one baseline per private
// working letter, independent of retained history. Never sample live text at acknowledgement.
function privateLetter(store, session) {
  if (!session) return
  const key = recordKey('letter.md', session)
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

function receipt(store, r) {
  if (!r.session) throw new Error('session is required')
  const current = store.waiting.get(r.session)
  if (r.action === 'received' && current !== undefined && current === r.id) {
    if (!r.deferRotation && r.limit < 1) throw new Error('missing retention limit')
    const entry = getShift(store, current)
    markDelivered(store, entry)
    store.shifts.set(current, { ...entry, receipt: { session: r.session, at: new Date().toISOString() } })
    store.waiting.delete(r.session)
    if (!r.deferRotation) rotate(store, r.limit)
  }
  return current ?? ''
}

// A running adapter can still send the previous format after its archive CLI was updated on disk.
// Only strip the field between the two metadata lines that surrounded it in that format.
function withoutDigestCount(about) {
  return about.replace(/(\ntokens: [^\n]*\n)summary_chars: (?:unknown|\d+)\n(?=session: )/, '$1')
}

function begin(store, r) {
  if (!mayCreate(r)) throw new Error('missing shift records')
  const initial = initialID(r)
  const channel = r.session && contentID(recordKey('letter.md', r.session))
  const about = withoutDigestCount(r.about)
  // The same pending request may be retried by either version, even with another request key.
  let alternate
  for (const [, entry] of store.shifts.entries(true)) {
    if (entry.key !== r.key && entry.state !== 'pending') continue
    if (entry.letterSource && entry.letterSource.channel !== channel) {
      if (entry.key === r.key) throw Error('shift request key already used by another letter channel')
      continue
    }
    if (entry.initial === initial) return entry.id
    if (about.includes('\ntokens: unknown\nsession: ')) {
      alternate ??= initialID({
        ...r,
        about: about === r.about ? about.replace('\ntokens: unknown\n', '\ntokens: unknown\nsummary_chars: unknown\n') : about,
      })
      if (entry.initial === alternate) return entry.id
    }
    if (entry.key === r.key) throw new Error('shift request key already used for different records')
  }
  if (r.expected !== undefined) {
    const revisions = Object.fromEntries(Object.entries(currentRecords(store, r.session)).map(([name, record]) => [name, record.revision]))
    if (!sameRecords(revisions, r.expected))
      throw new Error('working records changed before saving. Reread the records in full and reassess the shift before trying again.')
  }
  const prior = store.shifts.get(r.compare)
  if (prior && (!prior.letterSource || prior.letterSource.channel === channel)) {
    const original = { ...prior.files }
    delete original['summary.md']
    const current = Object.fromEntries(Object.entries(r.files).map(([name, body]) => [name, contentID(body)]))
    if (sameRecords(original, current)) return ''
  }
  const id = `s-${store.next('shifts').toString(16).padStart(16, '0')}`
  const source = r.file === 'letter.md' && r.expected ? privateLetter(store, r.session) : undefined
  const letterSource = source && source.digest === contentID(r.files['letter.md']) ? source : undefined
  save(store, { id, key: r.key, initial, state: 'pending', about, files: {}, ...(letterSource ? { letterSource } : {}) }, r.files)
  return id
}

function finish(store, r) {
  if ((!r.deferRotation && r.limit < 1) || !['complete', 'failed', 'unsettled'].includes(r.state) || !r.about) {
    throw new Error('invalid shift outcome')
  }
  const entry = getShift(store, r.id)
  // Keep the original equality check for outcomes actually written by older runtimes.
  if (entry.state === 'pending' || entry.state === 'unsettled' || withoutDigestCount(entry.about) === entry.about) {
    const about = withoutDigestCount(r.about)
    if (about !== r.about) {
      const files = { ...r.files }
      if (r.state === 'complete') delete files['summary.md']
      r = { ...r, about, files }
    }
  }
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
  if (entry.state === 'unsettled' && r.state === 'failed') throw new Error('cannot discard an unsettled letter')
  if (Object.keys(r.files).length) throw new Error('snapshot files are fixed at acceptance')

  entry.state = r.state
  entry.about = r.about
  if (r.state === 'complete') entry.completion = store.next('shifts')
  store.shifts.set(entry.id, entry)
  if (r.state === 'complete') {
    if (r.session) {
      if (r.wait) store.waiting.set(r.session, entry.id)
      else {
        markDelivered(store, entry)
        store.waiting.delete(r.session)
      }
    }
    if (!r.deferRotation) rotate(store, r.limit)
  }
  return entry.id
}

function list(store, r) {
  let skip = new Set()
  if (r.limit > 0 && (r.id || r.upcoming)) {
    const current = store.shifts.get(r.id)
    const reserve = r.upcoming || current?.state === 'pending' || current?.state === 'unsettled'
    const held = current && store.waiting.get(r.session) === current.id
    if (reserve || held) skip = new Set(expiredEntries(store, r.limit - Number(reserve), r.session).map(entry => entry.id))
  }
  const entries = []
  for (const [id, entry] of store.shifts.entries(true)) {
    if (skip.has(id) || (r.before && byteOrder(id, r.before) >= 0) || (r.completedOnly && entry.state !== 'complete')) continue
    const files = entries.length < r.letters ? { 'letter.md': readContent(store, 'letter.md', own(entry.files, 'letter.md')) } : null
    entries.push(publicEntry(entry, files))
  }
  return entries.reverse()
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
  const matches = []
  for (const [, entry] of store.shifts.entries(true)) {
    for (const name of ['about.md', ...Object.keys(entry.files)].sort(byteOrder)) {
      const body = name === 'about.md' ? entry.about : store.contents.get(entry.files[name])
      if (body === undefined) throw new Error(`missing content for ${name}`)
      if (lower(body).includes(query)) matches.push(`${entry.id} · ${name}`)
      if (matches.length === r.limit) return matches
    }
  }
  return matches
}

// Only metadata changes here. Link IDs are immutable and never reused, even after unlink/relink.
function updateLinks(store, r) {
  const rows = store.links()
  if (r.action === 'link-remove') {
    if (!rows.some(row => row.id === r.id)) throw Error('Revision conflict: link removed. Read the links again.')
    store.setLinks(rows.filter(row => row.id !== r.id))
    return { id: r.id, deleted: true }
  }
  const { file, topic, document, section } = r
  if (!file || !topic || !document || [file, topic, document, section].some(field => /[\r\n\0]/.test(field)))
    throw Error('Invalid knowledge link')
  const existing = rows.find(row => row.file === file && row.topic === topic && row.document === document && row.section === section)
  if (existing) return existing
  const row = { id: `k-${store.next('knowledge-links').toString(16)}`, file, topic, document, section }
  store.setLinks([...rows, row])
  return row
}

export function transact(store, r) {
  if (r.action === 'letter-state') return letterState(store, r)
  if (r.action === 'mechanism-status' || r.action === 'mechanism-confirm') return mechanismOperation(store, r)
  if (r.action === 'links-list') return store.links?.() ?? []
  if (r.action === 'link-add' || r.action === 'link-remove') return updateLinks(store, r)
  if (r.action === 'working-list' && r.key) {
    const converted = store.proof?.('meta:upgrade-review') === true
    const upgrade = store.legacy === true || converted
    if (r.key === 'upgrade') return upgrade
    if (r.key === 'with-links')
      return { records: currentRecords(store, r.session), links: store.links?.() ?? [], ...(upgrade ? { upgrade } : {}) }
    if (r.key === 'migration') {
      // Match the shared import view. Never expose a session's private working letter.
      return {
        format: store.legacy ? 'bbolt' : 'LMDB',
        converted,
        records: currentRecords(store, ''),
        waiting: [...store.waiting.entries()].length,
        pending: [...store.shifts.entries()].filter(([, entry]) => entry.state === 'pending' || entry.state === 'unsettled').length,
      }
    }
  }
  if (r.action === 'waiting' || r.action === 'received') return receipt(store, r)
  if (!store.initialized) {
    if (r.action === 'working-list' || r.action === 'page' || r.action === 'list' || r.action === 'search') return missingArchive(r.action)
    if (r.action !== 'begin' && r.action !== 'working-write') throw new Error('no saved shift')
    store.initialize()
  }
  switch (r.action) {
    case 'working-list':
    case 'working-write':
    case 'working-delete':
      return workingOperation(store, r)
    case 'begin':
      return begin(store, r)
    case 'finish':
      return finish(store, r)
    case 'list':
      return list(store, r)
    case 'page':
      return page(store, r)
    case 'search':
      return search(store, r)
    case 'read': {
      const entry = getShift(store, r.id)
      const files = Object.fromEntries(
        Object.entries(entry.files)
          .filter(([name]) => !r.file || r.file === name)
          .map(([name, digest]) => [name, readContent(store, name, digest)]),
      )
      const { letterSource: _source, ...publicData } = entry
      return { ...publicData, ...(entry.completion ? { completion: Number(entry.completion) } : {}), files }
    }
    case 'delete': {
      const entry = getShift(store, r.id)
      for (const [, id] of store.waiting.entries()) {
        if (id === entry.id) throw new Error('the waiting letter is protected')
      }
      if (entry.state === 'pending' || entry.state === 'unsettled') throw new Error('the pending letter is protected')
      store.shifts.delete(r.id)
      rotate(store, Infinity)
      return r.id
    }
    default:
      throw new Error('unknown archive operation')
  }
}
