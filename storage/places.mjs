// A claim owns its selections. Both incremental annotation edits and
// complete bindings use the same identity, evidence and publication rules.
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import { anchorIndex, canonicalLines, GLOSSARY, shadowBoundaries, shadowMode } from './documents/anchors.mjs'
import { contents, glossaryText, physical } from './documents/files.mjs'
import { contentID } from './records.mjs'
import { skillFile } from './skills.mjs'

// A location can support several explanations, each with its own evidence.
// Keep identities across an explicit recheck, even for a moved range.
function identify(target, proof, prior) {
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

const hash = value => contentID(JSON.stringify(value))
const lineLabel = (first, after) => String(first) + (after === first + 1 ? '' : '-' + (after - 1))
const plain = value => typeof value === 'string' && value.trim() && !/[\p{Cc}]/u.test(value)

function location({ path, lines, section, symbol, pointer }) {
  return [path, canonicalLines(lines), section, symbol, pointer]
}

function declaration(target) {
  const { note, routeOnly, ...place } = target
  if (note !== undefined && (!plain(note) || note.length > 500)) throw Error('Use a one-line note of at most 500 characters.')
  if (routeOnly !== undefined && typeof routeOnly !== 'boolean') throw Error('Use a boolean for routeOnly.')
  selector(place.path === GLOSSARY ? { ...place, path: 'glossary.md' } : place)
}

function selector(target) {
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

export const isCurrent = item => item.state === 'match' || item.state === 'moved'

const address = target => JSON.stringify(location(target))
const sameRole = (a, b) => !!a.routeOnly === !!b.routeOnly
const relabeled = (a, b) => a.note !== b.note || !!a.focus !== !!b.focus

// One list keeps each selection, its stable identity and its evidence together
// until the transaction writes the three columns of the binding.
export function savedPlaces(row) {
  return row.sources.map((target, i) => ({ target, key: row.keys[i], proof: row.proof.targets[i] }))
}

// Compare the final selection for one claim. A replacement in the same
// edit can keep it covered even when every old place was detached.
export function lostEvidence(previous, remaining, text) {
  if (!text?.trim()) return
  let headings
  const lost = []
  for (const { path, section, sources } of previous) {
    if (!sources.some(source => !source.routeOnly) || remaining(section)?.some(place => !place.target.routeOnly)) continue
    // Case fields already supply the selected text. A heading can still
    // exist even if another path now shares its suffix.
    if (section && !path.startsWith('case:')) {
      headings ??= new Set(shadowBoundaries(text, shadowMode(path)).map(h => h.address))
      if (!headings.has(section)) continue
    }
    lost.push(section)
  }
  return lost.length ? lost : undefined
}

export function placeColumns(places, owner) {
  return {
    sources: places.map(item => item.target),
    keys: places.map(item => identify(item.target, item.proof, item.key)),
    proof: { owner, targets: places.map(item => item.proof) },
  }
}

export function preparePlaces(db, store, skills) {
  const measure = measurements()
  const samples = new Map()
  const files = new Map()
  function read(target) {
    const k = JSON.stringify([target.path, !!(target.lines || target.section || target.symbol || target.pointer)])
    if (!files.has(k)) files.set(k, selectedBytes(db, store, target, skills))
    return files.get(k)
  }
  function verify(writer, conflict) {
    for (const [target, digest] of samples) {
      const text = selectedBytes(db, writer, target, skills)
      if (text == null || contentID(text) !== digest) throw conflict
    }
  }
  function claim(available, kept = []) {
    const prior = new Set(available)
    const seen = new Set(kept.map(item => address(item.target)))
    let focused = kept.filter(item => item.target.focus).length
    const moved = new Map()
    function current(item) {
      if (!moved.has(item)) {
        const hit = compare(measure, read(item.target), item.target, item.proof)
        moved.set(item, isCurrent(hit) ? hit.currentLines : undefined)
      }
      return moved.get(item)
    }
    function matches(item, target) {
      return target.lines
        ? item.target.path === target.path && item.target.lines && current(item) === canonicalLines(target.lines)
        : address(item.target) === address(target)
    }
    function add(target, { original, capture, preserveRoutes = false } = {}) {
      declaration(target)
      const key = address(target)
      // A recheck pairs the original edges by index. A moved range and a
      // retained route may share a stored number while pointing at different lines.
      if (!original && (seen.has(key) || kept.some(item => matches(item, target))))
        throw Error(
          kept.length
            ? 'Place already selected. To recheck or replace it, detach its number in the same edit.'
            : 'Place already selected. Use each source selection once per claim.',
        )
      seen.add(key)
      if (target.focus && ++focused > 3) throw Error('Choose at most three starting points per claim.')
      const matched = original ? [original] : [...prior].filter(item => matches(item, target))
      const old = matched.length === 1 ? matched[0] : undefined
      if (old) prior.delete(old)
      if (preserveRoutes && target.routeOnly && old?.target.routeOnly) return { ...old, target }
      const text = read(target)
      if (text == null) throw Error('Missing, linked or unreadable source.')
      samples.set(target, contentID(text))
      const proof = measure(text, target, undefined, capture)
      return { target, proof, key: old?.key }
    }
    return { add, matches }
  }

  // Reordering or relabeling a complete set carries the existing proofs,
  // including lost routes. Explicit verification uses current anchors.
  function bind(previous, { binding, recheck, label }, conflict) {
    const { sources, reason } = binding
    const old = previous ? savedPlaces(previous) : []
    const sameClaim = previous && reason === previous.reason && sources.length === old.length
    const selection = claim(old)
    if (recheck) {
      if (!sameClaim) throw Error(conflict)
      const places = sources.map((target, i) => {
        const original = old[i],
          from = original.target
        if (!sameRole(from, target) || relabeled(from, target)) throw Error(conflict)
        if (from.routeOnly ? address(from) !== address(target) : !selection.matches(original, target)) throw Error(conflict)
        return selection.add(target, { original, preserveRoutes: true })
      })
      return { places }
    }
    if (sameClaim) {
      // Prefer a permutation of the saved selectors. If the caller followed
      // a move, match by anchor before deciding whether only labels changed.
      for (const match of [(item, t) => address(item.target) === address(t), selection.matches]) {
        const pool = new Set(old)
        const order = sources.map(target => {
          const hits = [...pool].filter(item => sameRole(item.target, target) && match(item, target))
          if (hits.length !== 1) return
          pool.delete(hits[0])
          return hits[0]
        })
        if (pool.size) continue
        if (order.some((item, i) => item !== old[i] || relabeled(item.target, sources[i]))) {
          if (sources.filter(s => s.focus).length > 3) throw Error('Choose at most three starting points per claim.')
          return {
            navigation: true,
            places: sources.map((target, i) => {
              declaration(target)
              return { ...order[i], target }
            }),
          }
        }
        break
      }
    }
    if (label !== undefined) throw Error('Choose a different note or focus for this selection.')
    const places = sources.map(target => selection.add(target, { preserveRoutes: true }))
    return { places }
  }
  return { measure, samples, claim, bind, verify }
}
