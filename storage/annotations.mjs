// A mark has an identity independent of every place it refers to. Reads
// locate places against their own baselines, never against another mark.
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import { checkSettings, contents, glossaryText, physical } from './documents/files.mjs'
import { contentID } from './records.mjs'
import { compare, measurements, selector } from './sources.mjs'

const key = 'meta:annotations'
const creations = 'meta:annotation-creations'
const glossaryKey = '.shift/GLOSSARY.md'
const conflict = 'Annotation or evidence changed.'
const rejected = () => Object.assign(Error(conflict), { code: 'ANNOTATION_CONFLICT' })
const records = store => store?.proof(key) ?? { sequence: 0, rows: [] }
const digest = value => contentID(JSON.stringify(value))
const tree = db => realpathSync(dirname(dirname(db)))

export function annotationIndex(store) {
  return records(store).rows.map(({ id, revision, places }) => ({ id, revision, paths: places.map(item => item.target.path) }))
}

function snapshot(db, store, { working, glossary }, preview = new Map()) {
  const files = new Map()
  return (path, whole = false) => {
    const cacheKey = JSON.stringify([path, whole])
    if (!files.has(cacheKey)) {
      let text = null
      try {
        const term = path === glossaryKey
        const filePath = term ? glossary?.path : path
        const archived = term ? glossary?.working : working && path.startsWith('.shift/knowledge/')
        const internal = archived && store?.working.get(path.slice(7))
        if (preview.has(path)) text = whole ? contentID(preview.get(path)) : preview.get(path)
        else if (internal) text = whole ? contentID(internal.text) : internal.text
        else if (whole) {
          const file = physical(tree(db), filePath, false)
          if (file) text = contents(file, undefined, true)
        } else text = glossaryText(db, filePath)
      } catch {
        // Preserve unresolved selectors even when a file becomes unreadable.
      }
      files.set(cacheKey, text)
    }
    return files.get(cacheKey)
  }
}

const wholeFile = target => Object.keys(target).length === 1

export function annotationReport(db, store, request) {
  checkSettings(tree(db), request.settings, conflict)
  const read = snapshot(db, store, request, new Map(request.preview))
  const measure = measurements()
  const root = contentID(tree(db))
  const selected = new Map(request.selected.map(item => [item.id, item.revision]))
  const result = []
  for (const { id, revision, text, places } of records(store).rows) {
    if (!selected.has(id)) continue
    if (selected.get(id) !== revision) throw Error(conflict)
    result.push({
      id,
      revision,
      text,
      places: places.map(({ target, proof, origin }) => ({
        ...target,
        ...(root === origin ? compare(measure, read(target.path, wholeFile(target)), target, proof) : { state: 'unverified' }),
      })),
    })
  }
  if (result.length !== selected.size) throw Error(conflict)
  return result
}

// A retry identifies one prepared creation, even if the evidence later
// changed. An edit or deletion retires the receipt without reusing its ID.
function creationReceipt(store, operation) {
  const receipt = store?.proof(creations)?.[operation]
  if (!receipt) return
  const row = records(store).rows.find(item => item.id === receipt.id)
  if (!row || row.revision !== receipt.revision)
    throw Object.assign(Error('This creation already succeeded. The mark was edited or removed.'), { code: 'ANNOTATION_REJECTED' })
  return { id: row.id, revision: row.revision, places: row.places.length }
}

// Only additions or explicitly reselected places receive a fresh proof.
// A change to the common text must never certify other, possibly lost places.
export function prepareAnnotation(db, store, request) {
  const root = tree(db)
  checkSettings(root, request.settings, rejected())
  const { rows } = records(store)
  const { id, previous, places, detach, replacement, remove } = request
  const create = id === 'new'
  const origin = contentID(root)
  let nonce, operation
  if (create) {
    if (remove || previous !== undefined) throw rejected()
    if (request.action === 'annotation-preview') nonce = randomUUID()
    else {
      nonce = /^n-([0-9a-f-]{36}):[0-9a-f]{64}$/.exec(request.revision)?.[1]
      if (!nonce) throw rejected()
      operation = digest([origin, request.settings, request.revision, replacement ?? '', places, detach])
      const receipt = creationReceipt(store, operation)
      if (receipt) return { receipt }
    }
  }
  const old = rows.find(row => row.id === id)
  if (!create && (!old || old.revision !== previous)) throw rejected()
  const text = replacement ?? old?.text ?? ''
  if (typeof text !== 'string' || /[\p{Cc}]/u.test(text) || text.length > 1000) throw Error('Write one line of at most 1000 characters.')
  const before = old?.places ?? []
  if (!Array.isArray(places) || !Array.isArray(detach) || detach.some(n => !Number.isSafeInteger(n) || n < 1 || n > before.length))
    throw Error('Use the one-based place numbers from this annotation.')
  const next = before.filter((_, i) => !detach.includes(i + 1))
  const read = snapshot(db, store, request)
  const measure = measurements()
  const evidence = []
  const added = []
  for (const target of places) {
    const { path } = target
    const knowledge = /^\.shift\/knowledge\/[^/\\]+\.md$/.test(path)
    selector(knowledge || path === glossaryKey ? { ...target, path: path.slice(7) } : target)
    const whole = wholeFile(target)
    const source = read(path, whole)
    if (source == null) throw Error('Missing, linked or unreadable place.')
    let excerpt
    const proof = measure(source, target, undefined, value => {
      excerpt = value
    })
    // A former line number may now identify another place. Never use it
    // as identity. Only an explicit, previewed detach can replace a place.
    if (next.some(item => digest(item.target) === digest(target)))
      throw Error('Place already selected. To recheck or replace it, detach its number in the same edit.')
    next.push({ target, origin, proof })
    evidence.push([path, contentID(source), whole])
    added.push({ ...target, currentLines: proof.lines, excerpt: excerpt?.slice(0, 2000), truncated: excerpt?.length > 2000 || undefined })
  }
  if (!remove && !text.trim() && !next.length) throw Error('Supply text or at least one place. Use delete to remove a mark.')
  const proof = digest([origin, request.settings, nonce ?? id, previous, text, next, detach, evidence])
  const revision = create ? 'n-' + nonce + ':' + proof : 'n-' + proof
  const preview = { id, text, detached: detach.map(n => before[n - 1].target), places: next.map(item => item.target), added, revision }
  function publish(writer) {
    const latest = records(writer)
    const current = latest.rows.find(row => row.id === id)
    checkSettings(root, request.settings, rejected())
    if (!create && (!current || current.revision !== previous)) throw rejected()
    if (create) {
      // Another writer may have committed this same request since the read.
      const receipt = creationReceipt(writer, operation)
      if (receipt) return receipt
    }
    if (remove ? create || request.revision !== previous : request.revision !== revision) throw rejected()
    const reread = snapshot(db, writer, request)
    for (const [path, signature, whole] of evidence) {
      const source = reread(path, whole)
      if (source == null || contentID(source) !== signature) throw rejected()
    }
    const number = create ? '#' + (latest.sequence + 1) : id
    const updated = { id: number, text: text.trim(), places: next, revision: 'n-' + randomUUID() }
    const remaining = latest.rows.filter(row => row.id !== id)
    if (!remove) remaining.push(updated)
    writer.setProof(key, { sequence: latest.sequence + Number(create), rows: remaining })
    if (create) {
      const saved = writer.proof(creations) ?? {}
      saved[operation] = { id: number, revision: updated.revision }
      writer.setProof(creations, saved)
    }
    return remove ? { id, removed: true } : { id: number, revision: updated.revision, places: next.length }
  }
  return { preview, publish }
}
