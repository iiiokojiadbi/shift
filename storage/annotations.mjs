// One Markdown record owns its connections. The index, reverse lookup and
// notices read the very same bindings used for evidence checks.
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import { trackNote } from './activity.mjs'
import { annotationCaption, outlinePrint, relatedText } from './documents/anchors.mjs'
import { checkSettings } from './documents/files.mjs'
import { lostEvidence, placeColumns, preparePlaces, savedPlaces } from './places.mjs'
import { contentID, writeMarkdown } from './records.mjs'
import { bindingKey, bindings, noteFile, noteId, sourceReport } from './sources.mjs'

const conflict = 'Annotation or evidence changed.'
const rejected = () => Object.assign(Error(conflict), { code: 'ANNOTATION_CONFLICT' })
const digest = value => contentID(JSON.stringify(value))
const tree = db => realpathSync(dirname(dirname(db)))
const isNote = id => /^#[1-9]\d*$/.test(id)
const ownerRows = (store, id) => bindings(store, noteFile(id))

export function annotationIndex(store, query, filter, claims) {
  if (!store) return []
  const one = query?.annotation ?? filter?.annotation
  const requested = filter?.paths && new Set(filter.paths)
  if (one !== undefined && !isNote(one)) return []
  const groups = new Map()
  for (const row of claims ?? (one ? ownerRows(store, one) : bindings(store))) {
    const id = noteId(row.path)
    if (!id) continue
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id).push(row)
  }
  const entries = []
  const sequence = query && String(store.proof('sequence:working'))
  for (const id of one === undefined ? store.working.keys() : [one]) {
    if (!isNote(id) || (one !== undefined && !store.working.has(id))) continue
    const rows = groups.get(id) ?? []
    if (query?.place && !rows.some(row => row.keys.some(key => key.placeId === query.place))) continue
    const paths = [...new Set(rows.flatMap(row => row.sources.map(s => s.path)))]
    const path = query?.path ?? filter?.path
    if (path !== undefined && !paths.includes(path)) continue
    if (requested && !paths.some(path => requested.has(path))) continue
    // A graph read fences the complete set of places without opening the article.
    const revision = query ? digest([sequence, rows.map(row => [row.id, row.revision])]) : store.recordRevision(id)
    entries.push({ id, revision, paths })
  }
  return entries
}

export function annotationReport(db, store, request) {
  const chosen = new Map(request.selected.map(item => [item.id, item.revision]))
  const records = new Map()
  const current = (id, revision) => {
    const row = isNote(id) && (records.get(id) ?? store?.working.get(id))
    if (!row || row.revision !== revision) throw Error(conflict)
    return row
  }
  if (request.projection === 'records' || request.projection === 'outlines') {
    checkSettings(tree(db), request.settings, rejected())
    const items = []
    for (const [id, revision] of chosen) {
      const record = current(id, revision)
      items.push([id, request.projection === 'records' ? record : outlinePrint(record.text, request.shadow)])
    }
    return Object.fromEntries(items)
  }
  const one = chosen.size === 1 ? chosen.keys().next().value : undefined
  const rows = one && isNote(one) ? ownerRows(store, one) : bindings(store).filter(row => chosen.has(noteId(row.path)))
  if (request.graph) {
    const revisions = new Map(annotationIndex(store, request.graph, { annotation: one }, rows).map(row => [row.id, row.revision]))
    for (const [id, revision] of chosen) if (!revisions.has(id) || revisions.get(id) !== revision) throw Error(conflict)
  }
  const reports = sourceReport(
    db,
    store,
    {
      settings: request.settings,
      skills: request.skills,
      selected: rows.map(row => ({ id: row.id, revision: row.revision, internal: noteId(row.path) })),
    },
    { rows, records },
  )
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
    if (request.projection === 'graph') {
      if (!request.graph) current(id, revision)
      result.push({ id, places: places.get(id) ?? [] })
      continue
    }
    const record = current(id, revision)
    const links = places.get(id) ?? []
    if (request.projection === 'summary') {
      const { text, ...meta } = record
      result.push({
        id,
        ...meta,
        caption: annotationCaption(text),
        ...(request.match && relatedText(text) === request.match ? { sameText: true } : {}),
        places: links.map(({ path, state, check, ownerState, routeOnly, lines, currentLines, section, symbol, pointer, note }) => ({
          path,
          ...(links.length === 1 && routeOnly && note && !text.trim() ? { note: annotationCaption(note) } : {}),
          state,
          check,
          ownerState,
          routeOnly,
          lines,
          currentLines,
          section,
          symbol,
          pointer,
        })),
      })
    } else result.push({ id, ...record, places: links })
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
  const plan = preparePlaces(db, store, request.skills)
  const detached = new Map()
  let index = 0
  for (const row of prior) {
    const removed = [],
      kept = []
    for (const item of savedPlaces(row)) (detach.includes(++index) ? removed : kept).push(item)
    detached.set(row.section, removed)
    if (kept.length) groups.set(row.section, { kept, prior: row })
  }
  const added = []
  for (const input of places) {
    const { claim = '', ...target } = input
    if (typeof claim !== 'string' || (claim && (!claim.trim() || /\p{Cc}/u.test(claim)))) throw Error('Choose an exact annotation heading.')
    if (!groups.has(claim)) groups.set(claim, { kept: [] })
    const group = groups.get(claim)
    group.selection ??= plan.claim(detached.get(claim) ?? [], [...group.kept])
    let excerpt
    const item = group.selection.add(target, {
      capture: value => {
        excerpt = value
      },
    })
    if (!group.prior) group.owner ??= plan.measure(text, claim ? { path: 'annotation.md', section: claim } : { path: 'annotation.md' })
    group.kept.push(item)
    added.push({
      ...input,
      currentLines: item.proof.lines,
      excerpt: excerpt?.slice(0, 2000),
      truncated: excerpt?.length > 2000 || undefined,
    })
  }
  const next = [...groups].flatMap(([claim, g]) => g.kept.map(p => ({ ...p.target, ...(claim && { claim }) })))
  if (!remove && !text.trim() && !next.length) throw Error('Supply text or at least one place. Use delete to remove a mark.')
  const proof = digest([
    origin,
    request.settings,
    nonce ?? id,
    previous,
    text,
    next,
    detach,
    [...plan.samples],
    request.origin,
    request.skill,
  ])
  const revision = create ? 'n-' + nonce + ':' + proof : 'n-' + proof
  const preview = { id, text, detached: detach, places: next, added, revision }
  if (request.action === 'annotation-preview' && detach.length)
    preview.lostEvidence = lostEvidence(prior, section => groups.get(section)?.kept, text)
  function publish(writer) {
    if (create) {
      const saved = creationReceipt(writer, operation)
      if (saved) return saved
    }
    checkSettings(root, request.settings, rejected())
    if (!create && writer.working.get(id)?.revision !== previous) throw rejected()
    if (request.revision !== (remove ? previous : revision)) throw rejected()
    plan.verify(writer, rejected())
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
      writer.bindings.set(rowId, {
        id: rowId,
        path,
        section,
        ...placeColumns(group.kept, before?.proof.owner ?? group.owner),
        revision: before && before.keys.length === group.kept.length && !group.selection ? before.revision : randomUUID(),
        ...(before?.unverified && { unverified: true }),
        reason: before?.reason ?? '',
        tree: before?.tree ?? origin,
        at: before?.at ?? new Date().toISOString(),
      })
    }
    const current = writeMarkdown(writer, number, text, request.origin, old)
    if (create || old.text !== text || detach.length || places.length) trackNote(writer, request, number, create ? 'created' : 'edited')
    const receipt = { id: number, revision: current.revision, places: next.length }
    if (create) writer.setProof('creation:' + operation, receipt)
    return receipt
  }
  return { preview, publish }
}
