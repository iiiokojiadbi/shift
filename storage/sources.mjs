// Private evidence for one claim. A short map address is never a proof.
// Keep only selectors and fingerprints. Even a moved line must still match
// its context before the old confirmation can be used.
import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { agentName, anchorIndex, GLOSSARY, shadowMode } from './documents/anchors.mjs'
import { checkSettings, contents, glossaryText, physical } from './documents/files.mjs'
import { contentID, writeMarkdown } from './records.mjs'
import { skillFile } from './skills.mjs'
import { openStore } from './store.mjs'

export const bindings = store => (store ? Array.from(store.bindings.entries(), ([, row]) => row) : [])
export const bindingKey = (path, section = '') => hash([path, section])
export const noteFile = id => '.shift/annotations/' + id.slice(1) + '.md'
export function noteId(path) {
  return /^\.shift\/annotations\/[1-9]\d*\.md$/.test(path) ? agentName(path.slice(7)) : undefined
}

// A location can support several explanations, each with its own evidence.
// Keep identities across an explicit recheck, even for a moved range.
export function identify(target, proof, prior) {
  if (prior) return prior
  const address = location(target)
  if (target.lines) {
    const { hash: body, before, next } = proof.anchor
    address[1] = [body, before, next, proof.context]
  }
  return { placeId: hash(address), edgeId: randomUUID() }
}

export function selectedBytes(db, store, target, skills) {
  const path = target.path
  if (path.startsWith('@skills/')) {
    const file = skillFile(path, skills)
    return file && contents(file, undefined, !(target.section || target.lines || target.symbol || target.pointer))
  }
  if (path === GLOSSARY) return store?.working.get('glossary')?.text ?? null
  if (!target.section && !target.lines && !target.symbol && !target.pointer) {
    const file = physical(realpathSync(dirname(dirname(db))), path, false)
    return file && contents(file, undefined, true)
  }
  return glossaryText(db, path)
}

const conflict = 'Sources or record changed. Inspect again and repeat the verification.'
const hash = value => contentID(JSON.stringify(value))
const lineLabel = (first, after) => String(first) + (after === first + 1 ? '' : '-' + (after - 1))
const plain = value => typeof value === 'string' && value.trim() && !/[\p{Cc}]/u.test(value)

function canonicalLines(lines) {
  if (typeof lines !== 'string') return lines
  const parts = lines.split('-')
  return parts[0] === parts[1] ? parts[0] : lines
}

function location({ path, lines, section, symbol, pointer }) {
  return [path, canonicalLines(lines), section, symbol, pointer]
}

function declaration(target) {
  const { note, routeOnly, ...place } = target
  if (note !== undefined && (!plain(note) || note.length > 500)) throw Error('Use a one-line note of at most 500 characters.')
  if (routeOnly !== undefined && typeof routeOnly !== 'boolean') throw Error('Use a boolean for routeOnly.')
  selector(place.path === GLOSSARY ? { ...place, path: 'glossary.md' } : place)
}

export function selector(target) {
  const { path, lines, section, symbol, pointer } = target
  if (!plain(path) || /[\\:]/.test(path) || path.split('/').some(part => !part || /^\.(?:\.|git|shift)?$/i.test(part)))
    throw Error('Use a project-relative source outside .git and .shift.')
  const keys = Object.keys(target).filter(k => k !== 'path' && k !== 'focus')
  if (target.focus !== undefined && (typeof target.focus !== 'boolean' || (target.focus && !keys.length)))
    throw Error('Set focus to true only on a precise selection.')
  if (keys.length > 1 || keys.some(k => !['lines', 'section', 'symbol', 'pointer'].includes(k) || !plain(target[k])))
    throw Error('Select a file or one of lines, section, symbol or pointer.')
  if (pointer && (!pointer.startsWith('/') || /~(?![01])/.test(pointer))) throw Error('Expected a JSON Pointer such as /omp/extensions.')
  if (symbol && !/\.[cm]?[jt]sx?$/.test(path)) throw Error('Select a JS or TS declaration.')
  if (section && !/\.mdx?$/.test(path)) throw Error('Select a Markdown or MDX heading.')
  if (lines && !/^[1-9]\d*(?:-[1-9]\d*)?$/.test(lines)) throw Error('Use one-based inclusive lines.')
  return target
}

// One parse per selected file and format in this request. Keep the JS parser
// out of ordinary archive operations, including sessions with no bindings.
export function measurements() {
  const indexes = new Map()
  return function measure(text, target, prior, capture) {
    const { path, lines, section, symbol, pointer } = target
    if (!indexes.has(path)) indexes.set(path, {})
    const file = indexes.get(path)
    const code = () => (file.code ??= require('./selectors.mjs').codeSelector(text, path))
    if (pointer || symbol) {
      const { first, after, value, snippet } = pointer
        ? (file.json ??= require('./selectors.mjs').jsonSelector(text))(pointer)
        : code().symbol(symbol)
      capture?.(snippet ?? value)
      return { hash: contentID(value), lines: lineLabel(first, after) }
    }
    if (!section && !lines) return { hash: contentID(text) }
    const index = (file.anchors ??= anchorIndex(text, path === GLOSSARY || /\.mdx?$/.test(path) ? shadowMode(path) : 'txt'))
    if (section && !index.unique(section)) throw Error('Missing or ambiguous heading path')
    const anchor = prior?.anchor ?? index.capture(section ?? '', lines)
    const hit = index.locate({ title: section ?? '', anchor, virtual: !!lines })
    if (!prior && !hit.verified) throw Error('Include more surrounding lines to identify the passage.')
    if (prior) {
      if (!hit.verified) return { problem: hit.location === 'exact' || hit.location === 'moved' ? 'context changed' : hit.location }
    }
    const context = lines && /\.[cm]?[jt]sx?$/.test(path) ? contentID(code().context(hit.first, hit.after)) : undefined
    if (prior && context !== prior.context) return { problem: 'context changed' }
    if (capture) capture(text.split('\n').slice(hit.first, hit.after).join('\n'))
    return { anchor, context, lines: lineLabel(hit.first + 1, hit.after + 1) }
  }
}

export function compare(measure, text, target, prior, capture) {
  if (text == null) return { state: 'unavailable' }
  try {
    const current = measure(text, target, prior, capture)
    const state = current.problem ?? (current.hash !== prior.hash ? 'changed' : current.lines !== prior.lines ? 'moved' : 'match')
    return { state, ...(current.lines && { currentLines: current.lines }) }
  } catch {
    return { state: 'unresolved' }
  }
}

const isCurrent = item => item.state === 'match' || item.state === 'moved'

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

export function sourceIndex(store) {
  return bindings(store).map(({ id, path, section, sources, revision, reason }) => ({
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

export function sourceReport(db, store, request) {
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
  checkSettings(realpathSync(dirname(dirname(db))), request.settings, conflict)
  function safeSelection(target) {
    try {
      const address = hash([target.path, !!(target.symbol || target.lines || target.section || target.pointer)])
      if (!bodies.has(address)) bodies.set(address, selectedBytes(db, store, target, request.skills))
      return bodies.get(address)
    } catch {
      return null
    }
  }
  const selected = new Map(request.selected.map(item => [item.id, item]))
  const result = []
  for (const item of bindings(store)) {
    const input = selected.get(item.id)
    if (!input) continue
    if (item.revision !== input.revision) throw Error(conflict)
    const { path, section, reason, sources, proof, at, tree } = item
    let subject
    try {
      subject = record(store, db, path, section, input.internal, read)
    } catch {
      /* unavailable case */
    }
    if (request.expectedText !== undefined && request.expectedText !== subject?.text) throw Error(conflict)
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
    const local = tree === contentID(realpathSync(dirname(dirname(db))))
    const evidence = targets.filter(target => !target.routeOnly)
    const state =
      !local || !evidence.length || item.unverified ? 'unverified' : isCurrent(owner) && evidence.every(isCurrent) ? 'match' : 'review'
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
  if (sources.filter(s => s.focus).length > 3) throw Error('Choose at most three starting points per claim.')
  const id = hash([path, section])
  const previous = store?.bindings.get(id)
  if (previous?.revision !== request.previous) throw Error(conflict)
  const measure = measurements()
  const bodies = new Map()
  function read(path) {
    if (!bodies.has(path)) bodies.set(path, glossaryText(db, path))
    const text = bodies.get(path)
    if (text == null) throw Error('Missing, linked or unreadable source.')
    return text
  }
  // Pair repeated selections already on disk by occurrence. Keep each proof
  // with its own place while refusing any new duplicate.
  const positions = new Map()
  previous?.sources.forEach((source, i) => {
    const key = JSON.stringify(location(source))
    if (!positions.has(key)) positions.set(key, [])
    positions.get(key).push(i)
  })
  const seen = new Set()
  if (request.recheck && (previous?.sources.length !== sources.length || previous.reason !== reason)) throw Error(conflict)
  const navigationOnly =
    previous &&
    reason === previous.reason &&
    sources.length === previous.sources.length &&
    sources.every(target =>
      previous.sources.some(
        old => JSON.stringify(location(old)) === JSON.stringify(location(target)) && !!target.routeOnly === !!old.routeOnly,
      ),
    ) &&
    sources.some(
      (target, i) =>
        JSON.stringify(location(target)) !== JSON.stringify(location(previous.sources[i])) ||
        target.note !== previous.sources[i].note ||
        !!target.focus !== !!previous.sources[i].focus,
    )
  const order = sources.map((source, index) => {
    declaration(source)
    if (request.recheck) {
      // A recheck has the original order, even when today's L5 was a
      // different place yesterday. Fence every moved line by its own anchor.
      const old = previous.sources[index]
      if (!!old.routeOnly !== !!source.routeOnly || !!old.focus !== !!source.focus || old.note !== source.note) throw Error(conflict)
      if (old.lines && !old.routeOnly) {
        const current = compare(measure, selectedBytes(db, store, old, request.skills), old, previous.proof.targets[index])
        if (!isCurrent(current) || current.currentLines !== canonicalLines(source.lines) || old.path !== source.path) throw Error(conflict)
      } else if (JSON.stringify(location(old)) !== JSON.stringify(location(source))) throw Error(conflict)
      return index
    }
    const address = JSON.stringify(location(source))
    let i
    if (source.lines && previous && !navigationOnly) {
      // A moved selection may be rebound at its current line. Carry only
      // the key of an unambiguous match to that exact former selection.
      const moved = []
      for (const entries of positions.values())
        for (const index of entries) {
          const old = previous.sources[index]
          if (!old.lines || old.path !== source.path) continue
          const found = compare(measure, selectedBytes(db, store, old, request.skills), old, previous.proof.targets[index])
          if (isCurrent(found) && found.currentLines === canonicalLines(source.lines)) moved.push({ entries, index })
        }
      if (moved.length === 1) {
        i = moved[0].index
        const group = moved[0].entries
        group.splice(group.indexOf(i), 1)
      }
    } else i = positions.get(address)?.shift()
    if (seen.has(address) && i === undefined) throw Error('Use each source selection once. Combine its note and evidence.')
    seen.add(address)
    return i
  })
  const remove = sources.length === 0
  if (remove && !previous) throw Error('No binding to remove.')
  const inheritedReason = previous && reason === '' && previous.reason === '' && (request.label !== undefined || request.recheck)
  if (!remove && !inheritedReason && (!plain(reason) || reason.length > 1000))
    throw Error('Explain why the sources support the claim in one line.')
  checkSettings(root, settings, conflict)
  const tree = contentID(root)
  const sameEvidence =
    previous &&
    reason === previous.reason &&
    sources.length === previous.sources.length &&
    sources.every((s, i) => order[i] !== undefined && !!s.routeOnly === !!previous.sources[order[i]].routeOnly)
  const metadata =
    sameEvidence &&
    sources.some((s, i) => order[i] !== i || s.note !== previous.sources[i].note || !!s.focus !== !!previous.sources[i].focus)
  if (metadata || request.label !== undefined) {
    if (previous && !sameEvidence) throw Error(conflict)
    if (!metadata) throw Error('Choose a different note or focus for this selection.')
    return prepareNavigation(request, previous, root, order)
  }
  const samples = new Map()
  function readTarget(target) {
    const text = selectedBytes(db, store, target, request.skills)
    if (text == null) throw Error('Missing, linked or unreadable source.')
    samples.set(target, contentID(text))
    return text
  }
  const subject = remove ? null : record(store, db, path, section, internal, read)
  if (!remove && (!subject || (!subject.text && !noteId(path)))) throw Error('Missing record.')
  const proof = remove
    ? null
    : {
        owner: measure(subject.text, claim(path, section)),
        targets: sources.map((target, i) => {
          // Rechecking the claim does not retarget a lost navigation line.
          const old = previous?.sources[order[i]]
          if (target.routeOnly && old?.routeOnly) return previous.proof.targets[order[i]]
          return measure(readTarget(target), target)
        }),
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
      [...samples.values()],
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
    for (const [target, digest] of samples) {
      const actual = selectedBytes(db, writer, target, request.skills)
      if (actual == null || contentID(actual) !== digest) throw Error(conflict)
    }
    const at = new Date().toISOString()
    if (remove) writer.bindings.delete(id)
    else {
      const keys = sources.map((source, i) => identify(source, proof.targets[i], previous?.keys[order[i]]))
      writer.bindings.set(id, { id, path, section, reason, sources, tree, proof, keys, at, revision: randomUUID() })
    }
    touchNote(writer, path, request)
    return { path, section, removed: remove, at }
  }
  return { preview, publish }
}

function touchNote(writer, path, request) {
  const name = noteId(path)
  if (!name) return
  const current = writer.working.get(name)
  if (!current || current.revision !== request.ownerRevision) throw Error(conflict)
  if (!current.text.trim() && !bindings(writer).some(item => item.path === path))
    throw Error('Keep at least one place for a bookmark or delete the annotation.')
  return writeMarkdown(writer, name, current.text, request.origin, current)
}

// Reordering or renaming routes never confirms changed evidence.
function prepareNavigation(request, previous, root, order) {
  const { binding, settings, label } = request
  const { path, section = '', sources } = binding
  const proof = { ...previous.proof, targets: order.map(i => previous.proof.targets[i]) }
  const next = { ...previous, sources, proof, keys: order.map(i => previous.keys[i]) }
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
