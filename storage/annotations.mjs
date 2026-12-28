// One Markdown record owns its connections. The index, reverse lookup and
// notices read the very same bindings used for evidence checks.
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import { GLOSSARY } from './documents/anchors.mjs'
import { checkSettings } from './documents/files.mjs'
import { contentID, writeMarkdown } from './records.mjs'
import { bindingKey, bindings, identify, measurements, noteFile, noteId, selectedBytes, selector, sourceReport } from './sources.mjs'

const conflict = 'Annotation or evidence changed.'
const rejected = () => Object.assign(Error(conflict), { code: 'ANNOTATION_CONFLICT' })
const digest = value => contentID(JSON.stringify(value))
const tree = db => realpathSync(dirname(dirname(db)))
const isNote = id => /^#[1-9]\d*$/.test(id)
const ownerRows = (store, id) => bindings(store).filter(row => row.path === noteFile(id))

export function annotationIndex(store, query) {
  if (!store) return []
  const groups = new Map()
  for (const row of bindings(store)) {
    const id = noteId(row.path)
    if (!id) continue
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id).push(row)
  }
  const entries = []
  for (const id of store.working.keys()) {
    if (!isNote(id) || (query?.annotation && query.annotation !== id)) continue
    const rows = groups.get(id) ?? []
    if (query?.place && !rows.some(row => row.keys.some(key => key.placeId === query.place))) continue
    const paths = [...new Set(rows.flatMap(row => row.sources.map(s => s.path)))]
    if (query?.path && !paths.includes(query.path)) continue
    // A graph read fences the complete set of places without opening the article.
    const revision = query
      ? digest([String(store.proof('sequence:working')), rows.map(row => [row.id, row.revision])])
      : store.working.get(id).revision
    entries.push({ id, revision, paths })
  }
  return entries
}

export function annotationReport(db, store, request) {
  const chosen = new Map(request.selected.map(item => [item.id, item.revision]))
  if (request.graph) {
    const revisions = new Map(annotationIndex(store, request.graph).map(row => [row.id, row.revision]))
    for (const [id, revision] of chosen) if (!revisions.has(id) || revisions.get(id) !== revision) throw Error(conflict)
  }
  const rows = bindings(store).filter(row => chosen.has(noteId(row.path)))
  const reports = sourceReport(db, store, {
    settings: request.settings,
    skills: request.skills,
    selected: rows.map(row => ({ id: row.id, revision: row.revision, internal: noteId(row.path) })),
  })
  const places = new Map()
  for (const row of reports) {
    const id = noteId(row.path)
    if (!places.has(id)) places.set(id, [])
    for (const source of row.sources) {
      places.get(id).push({ ...source, claim: row.section, check: row.state, ownerState: row.owner.state, reason: row.reason })
    }
  }
  const result = []
  for (const [id, revision] of chosen) {
    if (!isNote(id)) throw Error(conflict)
    if (request.graph) {
      result.push({ id, places: places.get(id) ?? [] })
      continue
    }
    const record = store?.working.get(id)
    if (!record || record.revision !== revision) throw Error(conflict)
    result.push({ id, ...record, places: places.get(id) ?? [] })
  }
  return result
}

function creationReceipt(store, operation) {
  const receipt = store?.proof('creation:' + operation)
  if (!receipt) return
  if (store.working.get(receipt.id)?.revision !== receipt.revision)
    throw Object.assign(Error('This creation already succeeded. The mark was edited or removed.'), { code: 'ANNOTATION_REJECTED' })
  return receipt
}

function selection(input) {
  const { claim = '', note, routeOnly, focus, ...where } = input
  if (typeof claim !== 'string' || (claim && (!claim.trim() || /\p{Cc}/u.test(claim)))) throw Error('Choose an exact annotation heading.')
  if (note !== undefined && (typeof note !== 'string' || !note.trim() || note.length > 500 || /\p{Cc}/u.test(note)))
    throw Error('Choose a short one-line note.')
  if (routeOnly !== undefined && typeof routeOnly !== 'boolean') throw Error('Expected a boolean for routeOnly.')
  selector({ ...where, path: where.path === GLOSSARY ? 'glossary.md' : where.path, ...(focus !== undefined && { focus }) })
  return { claim, target: { ...where, note, routeOnly, focus } }
}

const at = ({ path, lines, section, symbol, pointer }) => [path, lines, section, symbol, pointer]
export function prepareAnnotation(db, store, request) {
  const root = tree(db)
  checkSettings(root, request.settings, rejected())
  const { id, previous, places, detach, replacement, remove } = request
  const create = id === 'new'
  if (!Array.isArray(places) || !Array.isArray(detach) || (!create && !isNote(id))) throw rejected()
  const origin = contentID(root)
  let nonce, operation
  if (create) {
    if (remove || previous !== undefined) throw rejected()
    if (request.action === 'annotation-preview') nonce = randomUUID()
    else {
      nonce = /^n-([0-9a-f-]{36}):[0-9a-f]{64}$/.exec(request.revision)?.[1]
      if (!nonce) throw rejected()
      operation = digest([request.settings, request.revision, replacement ?? '', places, detach, request.origin])
      const receipt = creationReceipt(store, operation)
      if (receipt) return { receipt }
    }
  }
  const old = create ? undefined : store?.working.get(id)
  if (!create && (!old || old.revision !== previous)) throw rejected()
  const text = replacement ?? old?.text ?? ''
  if (typeof text !== 'string' || text.includes('\0') || !text.isWellFormed()) throw Error('Expected Markdown text.')
  const prior = create ? [] : ownerRows(store, id)
  const count = prior.reduce((n, row) => n + row.sources.length, 0)
  if (new Set(detach).size !== detach.length || detach.some(n => !Number.isSafeInteger(n) || n < 1 || n > count))
    throw Error('Use the one-based place numbers from this annotation.')
  const groups = new Map()
  const detached = []
  let index = 0
  for (const row of prior) {
    const kept = []
    for (const [i, target] of row.sources.entries()) {
      const item = { target, key: row.keys[i], proof: row.proof.targets[i] }
      if (detach.includes(++index)) detached.push({ ...item, claim: row.section })
      else kept.push(item)
    }
    if (kept.length) groups.set(row.section, { kept, prior: row })
  }
  const added = [],
    evidence = []
  const measure = measurements()
  for (const input of places) {
    const { claim, target } = selection(input)
    if (!groups.has(claim)) groups.set(claim, { kept: [] })
    const group = groups.get(claim)
    if (group.kept.some(item => digest(at(item.target)) === digest(at(target))))
      throw Error('Place already selected. To recheck or replace it, detach its number in the same edit.')
    const source = selectedBytes(db, store, target, request.skills)
    if (source == null) throw Error('Missing, linked or unreadable place.')
    let excerpt
    const proof = measure(source, target, undefined, value => {
      excerpt = value
    })
    if (!group.prior) group.owner = measure(text, claim ? { path: 'annotation.md', section: claim } : { path: 'annotation.md' })
    const matched = detached.filter(
      old =>
        old.claim === claim &&
        old.target.path === target.path &&
        (target.lines
          ? old.target.lines && measure(source, old.target, old.proof).lines === proof.lines
          : digest(at(old.target)) === digest(at(target))),
    )
    const same = matched.length === 1 ? matched[0] : undefined
    if (same) detached.splice(detached.indexOf(same), 1)
    group.kept.push({ target, proof, key: same?.key, added: true })
    if (group.kept.filter(p => p.target.focus).length > 3) throw Error('Choose at most three starting points per claim.')
    evidence.push([target, contentID(source)])
    added.push({ ...input, currentLines: proof.lines, excerpt: excerpt?.slice(0, 2000), truncated: excerpt?.length > 2000 || undefined })
  }
  const next = [...groups].flatMap(([claim, g]) => g.kept.map(p => ({ ...p.target, ...(claim && { claim }) })))
  if (!remove && !text.trim() && !next.length) throw Error('Supply text or at least one place. Use delete to remove a mark.')
  const proof = digest([origin, request.settings, nonce ?? id, previous, text, next, detach, evidence, request.origin, request.skill])
  const revision = create ? 'n-' + nonce + ':' + proof : 'n-' + proof
  const preview = { id, text, detached: detach, places: next, added, revision }
  function publish(writer) {
    if (create) {
      const saved = creationReceipt(writer, operation)
      if (saved) return saved
    }
    checkSettings(root, request.settings, rejected())
    if (!create && writer.working.get(id)?.revision !== previous) throw rejected()
    if (request.revision !== (remove ? previous : revision)) throw rejected()
    for (const [target, signature] of evidence) {
      const value = selectedBytes(db, writer, target, request.skills)
      if (value == null || contentID(value) !== signature) throw rejected()
    }
    const number = create ? '#' + writer.next('annotation') : id
    for (const row of prior) writer.bindings.delete(row.id)
    if (remove) {
      writer.next('working')
      writer.working.delete(number)
      return { id: number, removed: true }
    }
    const path = noteFile(number)
    for (const [section, group] of groups) {
      const before = group.prior
      const rowId = bindingKey(path, section)
      const sources = group.kept.map(item => item.target)
      const keys = group.kept.map(item => identify(item.target, item.proof, item.key))
      const targets = group.kept.map(item => item.proof)
      writer.bindings.set(rowId, {
        id: rowId,
        path,
        section,
        sources,
        keys,
        revision: before && before.keys.length === keys.length && group.kept.every(x => !x.added) ? before.revision : randomUUID(),
        reason: before?.reason ?? '',
        tree: before?.tree ?? origin,
        at: before?.at ?? new Date().toISOString(),
        proof: { owner: before?.proof.owner ?? group.owner, targets },
      })
    }
    const current = writeMarkdown(writer, number, text, request.origin, old)
    const receipt = { id: number, revision: current.revision, places: next.length }
    if (create) writer.setProof('creation:' + operation, receipt)
    return receipt
  }
  return { preview, publish }
}
