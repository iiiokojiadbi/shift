// Only the main tool dispatcher supplies a channel. Never infer one from
// wall time, the delivery queue, a workspace process or a Git author.
import { contentID, recordKey } from './records.mjs'

const index = 'activity:open'
const keyFor = channel => 'activity:channel:' + contentID(channel)
const empty = () => ({ notes: [], paths: [] })

function write(store, key, value) {
  // A chat may never shift again. Bound abandoned windows without changing
  // retention of letters or completed snapshots.
  const keys = (store.proof(index) ?? []).filter(item => item !== key)
  keys.push(key)
  // Preserve the loss of a baseline even if this chat has no letter yet.
  if (keys.length > 64) store.setProof(keys.shift(), { partial: true })
  store.setProof(index, keys)
  store.setProof(key, value)
}

function current(store, key, session) {
  const saved = store.proof(key)
  if (saved) return saved.notes ? saved : { ...empty(), partial: true }
  return { ...empty(), ...(session && store.recordRevision(recordKey('letter', session)) ? { partial: true } : {}) }
}

function add(data, field, id, initial) {
  const rows = data[field]
  const found = rows.find(row => (row.id ?? row.path) === id)
  if (found) return found
  if (rows.length >= 1024) {
    data.partial = true
    return
  }
  rows.push(initial)
  return initial
}

export function trackNote(store, request, id, action) {
  if (!request.channel || request.origin !== 'Main') return
  const key = keyFor(request.channel)
  const data = current(store, key, request.session)
  const row = add(data, 'notes', id, { id })
  if (row) row[action] = (row[action] ?? 0) + 1
  write(store, key, data)
}

export function trackDescription(store, request, path, updated) {
  if (!request.channel) return
  const key = keyFor(request.channel)
  const data = current(store, key, request.session)
  add(data, 'paths', path, { path, updated })
  write(store, key, data)
}

export function startActivity(store, request) {
  if (!request.channel || request.origin !== 'Main') return
  const key = keyFor(request.channel)
  if (!store.proof(key)?.notes) write(store, key, current(store, key, request.session))
}

// Accepting a snapshot freezes the current counts. While the host works,
// new saves already belong to a different window.
export function cutActivity(store, request, entry) {
  if (!request.channel) return
  const key = keyFor(request.channel)
  const { boundaries, pending, ...activity } = current(store, key, request.session)
  if (pending) activity.partial = true
  entry.activity = activity
  entry.activityKey = key
  write(store, key, { ...empty(), pending: entry.id, boundaries: recent(boundaries, request.boundary) })
}

// A letter revision identifies a snapshot, not a replacement. Some hosts
// notify once per replacement without supplying an event identifier.
function recent(boundaries = [], boundary) {
  return boundary ? [contentID(boundary), ...boundaries.slice(0, 15)] : boundaries
}

export function seenBoundary(store, { channel, boundary }) {
  return !!(channel && boundary && store.proof(keyFor(channel))?.boundaries?.includes(contentID(boundary)))
}

// A confirmed automatic replacement may have no usable letter. Do not
// carry those events forward or reset twice for the same host notification.
export function skipActivity(store, request) {
  if (!request.channel) return
  const key = keyFor(request.channel)
  const data = store.proof(key)
  if (seenBoundary(store, request)) return
  write(store, key, { ...empty(), boundaries: recent(data?.boundaries, request.boundary) })
}

export function settleActivity(store, entry) {
  if (!entry.activityKey || entry.state === 'unsettled') return
  const key = entry.activityKey
  delete entry.activityKey
  const open = store.proof(key)
  const saved = entry.activity
  if (entry.state === 'failed') delete entry.activity
  if (open?.pending !== entry.id) return
  delete open.pending
  if (entry.state === 'failed') {
    // The host did not replace history. Restore the earlier file states,
    // then merge any work committed since acceptance.
    for (const row of open.notes) {
      const target = add(saved, 'notes', row.id, { id: row.id })
      if (target)
        for (const action of ['created', 'edited', 'confirmed']) {
          if (row[action]) target[action] = (target[action] ?? 0) + row[action]
        }
    }
    for (const row of open.paths) add(saved, 'paths', row.path, row)
    if (open.partial) saved.partial = true
    Object.assign(open, saved)
  }
  write(store, key, open)
}

export function activityTotals(entry) {
  const data = entry.activity
  if (!data || entry.state !== 'complete') return
  const total = key => data.notes.reduce((sum, row) => sum + (row[key] ?? 0), 0)
  return {
    touched: data.notes.length,
    created: total('created'),
    edited: total('edited'),
    confirmed: total('confirmed'),
    files: data.paths.length,
    ...(data.partial ? { partial: true } : {}),
  }
}
