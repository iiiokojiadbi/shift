import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
// Private evidence for one claim. A short map address is never a proof.
// Keep only selectors and fingerprints. Even a moved line must still match
// its context before the old confirmation can be used.
import { trackNote } from './activity.mjs'
import { agentName } from './documents/anchors.mjs'
import { checkSettings, glossaryText } from './documents/files.mjs'
import { compare, isCurrent, lostEvidence, measurements, placeColumns, preparePlaces, selectedBytes } from './places.mjs'
import { contentID, writeMarkdown } from './records.mjs'
import { openStore } from './store.mjs'

export const bindings = (store, owner) => (store ? Array.from(store.bindings.entries(false, owner), ([, row]) => row) : [])
export const bindingKey = (path, section = '') => hash([path, section])
export const noteFile = id => '.shift/annotations/' + id.slice(1) + '.md'
export function noteId(path) {
  return /^\.shift\/annotations\/[1-9]\d*\.md$/.test(path) ? agentName(path.slice(7)) : undefined
}

const conflict = 'Sources or record changed. Inspect again and repeat the verification.'
const hash = value => contentID(JSON.stringify(value))
const plain = value => typeof value === 'string' && value.trim() && !/[\p{Cc}]/u.test(value)

// The case store is optional and only opened by an explicit CLI request.
// A move between columns or a new comment does not rewrite the decision.
function caseText(db, path, field) {
  const dir = join(dirname(db), 'cases')
  if (!lstatSync(dir).isDirectory() || !/^case:[A-Z][A-Z0-9]*-[1-9]\d*$/.test(path)) throw Error('Invalid case')
  if (!['description', 'decision', 'criteria', 'summary', 'title'].includes(field)) throw Error('Select a case field.')
  const cases = openStore(dir, true)
  try {
    const row = cases.get('case/' + path.slice(5))
    const text = row?.[field]
    if (!text?.trim()) throw Error('Missing case field')
    return { text, revision: row.revision }
  } finally {
    cases.close()
  }
}

export function sourceIndex(store, rows = bindings(store)) {
  return rows.map(({ id, path, section, sources, revision, reason }) => ({
    id,
    path,
    section,
    sources,
    revision,
    reason,
  }))
}

function record(store, db, path, section, internal, read) {
  if (path.startsWith('case:')) return caseText(db, path, section)
  if (internal) {
    if (!path.startsWith('.shift/') || internal !== agentName(path.slice(7))) throw Error('Invalid record')
    return store?.working.get(internal)
  }
  if (path.startsWith('.shift/')) return undefined
  return { text: read(path) }
}

function claim(path, section) {
  return !path.startsWith('case:') && section ? { path, section } : { path }
}

export function sourceReport(db, store, request, { rows, records = new Map() } = {}) {
  const measure = measurements()
  const bodies = new Map()
  function read(path) {
    if (!bodies.has(path)) {
      try {
        bodies.set(path, glossaryText(db, path))
      } catch {
        bodies.set(path, null)
      }
    }
    return bodies.get(path)
  }
  const root = realpathSync(dirname(dirname(db)))
  checkSettings(root, request.settings, conflict)
  const localTree = contentID(root)
  function safeSelection(target) {
    try {
      const address = hash([target.path, !!(target.symbol || target.lines || target.section || target.pointer)])
      if (!bodies.has(address)) bodies.set(address, selectedBytes(db, store, target, request.skills))
      return bodies.get(address)
    } catch {
      return null
    }
  }
  const expected = new Map(request.expected)
  const selected = new Map(request.selected.map(item => [item.id, item]))
  const result = []
  // A standalone report already knows the exact binding keys. Annotation
  // reports share the owner rows they just checked in this transaction.
  const claims = rows ?? [...selected.keys()].map(id => store?.bindings.get(id))
  for (const item of claims) {
    const input = item && selected.get(item.id)
    if (!input) throw Error(conflict)
    if (item.revision !== input.revision) throw Error(conflict)
    const { path, section, reason, sources, proof, at, tree } = item
    let subject
    try {
      subject = input.internal && records.get(input.internal)
      if (!subject) {
        subject = record(store, db, path, section, input.internal, read)
        if (input.internal && subject) records.set(input.internal, subject)
      }
    } catch {
      /* unavailable case */
    }
    if (expected.has(path) && expected.get(path) !== subject?.text) throw Error(conflict)
    // Use the same bytes for comparison and display. Never persist an excerpt
    // or resolve a browser-supplied path or line range.
    let explanation, snippet
    const owner = compare(
      measure,
      subject?.text,
      claim(path, section),
      proof.owner,
      request.point && section
        ? text => {
            explanation = text
          }
        : undefined,
    )
    const targets = sources.map((target, i) => {
      target = { ...target, ...item.keys[i] }
      const open = request.open === i && !target.routeOnly && (target.lines || target.section || target.symbol || target.pointer)
      const point = target.focus || open ? hash([item.revision, i]) : undefined
      const capture =
        !target.routeOnly && point && (open || request.point === point)
          ? text => {
              snippet = text
            }
          : undefined
      const text = safeSelection(target)
      if (target.routeOnly) {
        if (text == null) return { ...target, point, state: 'unavailable' }
        try {
          // A named route can survive a rewrite. A line route needs its original anchor.
          const current = measure(text, target, target.lines ? proof.targets[i] : undefined)
          if (!current.problem) return { ...target, point, state: 'route', currentLines: current.lines }
        } catch {
          // A broken route is separate from a failed evidence check.
        }
        return { ...target, point, state: 'unresolved' }
      }
      return { ...target, point, ...compare(measure, text, target, proof.targets[i], capture) }
    })
    const local = tree === localTree
    const evidence = targets.filter(target => !target.routeOnly)
    // An empty annotation can be a bookmark. Its routes can break, but
    // there is no text to verify. Never infer this for a written claim.
    const bookmark = !evidence.length && !item.unverified && !section && noteId(path) && subject && !subject.text.trim()
    const state = bookmark
      ? 'route'
      : !local || !evidence.length || item.unverified
        ? 'unverified'
        : isCurrent(owner) && evidence.every(isCurrent)
          ? 'match'
          : 'review'
    const excerpt =
      state === 'match' && snippet !== undefined
        ? { point: request.point ?? targets[request.open]?.point, snippet, explanation: explanation ?? subject.text }
        : undefined
    result.push({
      id: item.id,
      revision: item.revision,
      path,
      section,
      state,
      owner,
      sources: targets,
      reason,
      at,
      provenance: item.provenance,
      excerpt,
    })
  }
  if (result.length !== selected.size) throw Error(conflict)
  return result
}

// Compute the expensive projections outside the writer. Fence the exact
// source bytes and working revision again immediately before publication.
export function prepareSource(db, store, request) {
  const { path, section = '', reason, sources } = request.binding
  const { internal, settings } = request
  const root = realpathSync(dirname(dirname(db)))
  if (!plain(path) || typeof section !== 'string' || (section && !plain(section)) || !Array.isArray(sources))
    throw Error('Supply a record path, optional section and sources.')
  const id = bindingKey(path, section)
  const previous = store?.bindings.get(id)
  if (previous?.revision !== request.previous) throw Error(conflict)
  // Fence the owner in the same snapshot as the preview, including
  // removals and changes confined to another section of this annotation.
  const name = noteId(path)
  if (name && (internal !== name || !request.ownerRevision || store?.recordRevision(name) !== request.ownerRevision)) throw Error(conflict)
  const plan = preparePlaces(db, store, request.skills)
  const bodies = new Map()
  function read(path) {
    if (!bodies.has(path)) bodies.set(path, glossaryText(db, path))
    const text = bodies.get(path)
    if (text == null) throw Error('Missing, linked or unreadable source.')
    return text
  }
  const { places, navigation } = plan.bind(previous, request, conflict)
  const remove = sources.length === 0
  if (remove && !previous) throw Error('No binding to remove.')
  const inheritedReason = previous && reason === '' && previous.reason === '' && (request.label !== undefined || request.recheck)
  if (!remove && !inheritedReason && (!plain(reason) || reason.length > 1000))
    throw Error('Explain why the sources support the claim in one line.')
  checkSettings(root, settings, conflict)
  const tree = contentID(root)
  if (navigation) return prepareNavigation(request, previous, root, places)
  const subject = remove ? null : record(store, db, path, section, internal, read)
  if (!remove && (!subject || (!subject.text && !noteId(path)))) throw Error('Missing record.')
  const proof = remove
    ? null
    : {
        owner: plan.measure(subject.text, claim(path, section)),
        targets: places.map(item => item.proof),
      }
  const snapshot = [...bodies].map(([p, text]) => [p, contentID(text)])
  const token =
    's-' +
    hash([
      tree,
      id,
      previous?.revision,
      settings,
      reason,
      sources,
      subject?.revision,
      snapshot,
      [...plan.samples.values()],
      proof,
      request.ownerRevision,
      request.recheck,
    ])
  const preview = {
    path,
    section,
    reason,
    remove,
    sources: sources.map((target, i) => ({ ...target, currentLines: target.routeOnly ? undefined : proof.targets[i].lines })),
    revision: token,
  }
  if (request.action === 'source-preview' && previous && sources.every(source => source.routeOnly)) {
    let current = subject
    if (remove) {
      // A missing owner must not prevent removing its orphaned binding.
      try {
        current = record(store, db, path, section, internal, read)
      } catch {
        current = null
      }
    }
    preview.lostEvidence = lostEvidence([previous], () => places, current?.text)
  }
  function publish(writer) {
    if (request.revision !== token || writer.bindings.get(id)?.revision !== previous?.revision) throw Error(conflict)
    checkSettings(root, settings, conflict)
    if (subject && (internal || path.startsWith('case:'))) {
      const now = record(writer, db, path, section, internal, read)
      if (now?.revision !== subject.revision || now.text !== subject.text) throw Error(conflict)
    }
    for (const [p, digest] of snapshot) {
      const text = glossaryText(db, p)
      if (text == null || contentID(text) !== digest) throw Error(conflict)
    }
    plan.verify(writer, Error(conflict))
    const at = new Date().toISOString()
    if (remove) writer.bindings.delete(id)
    else writer.bindings.set(id, { id, path, section, reason, tree, ...placeColumns(places, proof.owner), at, revision: randomUUID() })
    touchNote(writer, path, request)
    if (name && sources.some(source => !source.routeOnly)) trackNote(writer, request, name, 'confirmed')
    return { path, section, removed: remove, at }
  }
  return { preview, publish }
}

function touchNote(writer, path, request) {
  const name = noteId(path)
  if (!name) return
  const current = writer.working.get(name)
  if (!current || current.revision !== request.ownerRevision) throw Error(conflict)
  if (!current.text.trim() && !bindings(writer, path).length)
    throw Error('Keep at least one place for a bookmark or delete the annotation.')
  return writeMarkdown(writer, name, current.text, request.origin, current)
}

// Reordering or renaming routes never confirms changed evidence.
function prepareNavigation(request, previous, root, places) {
  const { binding, settings, label } = request
  const { path, section = '', sources } = binding
  const next = { ...previous, ...placeColumns(places, previous.proof.owner) }
  const token = 's-' + hash([root, settings, next, request.ownerRevision, label])
  const preview = { path, section, revision: token, navigationOnly: true, sources: label === undefined ? sources : [sources[label]] }
  function publish(writer) {
    if (request.revision !== token || writer.bindings.get(previous.id)?.revision !== previous.revision) throw Error(conflict)
    checkSettings(root, settings, conflict)
    writer.bindings.set(previous.id, { ...next, revision: randomUUID() })
    touchNote(writer, path, request)
    return { path, section, navigationOnly: true }
  }
  return { preview, publish }
}
