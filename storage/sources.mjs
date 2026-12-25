// Private evidence for one claim. A short map address is never a proof.
// Keep only selectors and fingerprints. Even a moved line must still match
// its context before the old confirmation can be used.
import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { anchorIndex, GLOSSARY, NAMES, parseSettings, projectGlossarySettings, SETTINGS, shadowMode } from './documents/anchors.mjs'
import { checkSettings, glossaryText, replaceFile } from './documents/files.mjs'
import { contentID } from './records.mjs'
import { openStore } from './store.mjs'

const key = 'meta:sources'
const conflict = 'Sources or record changed. Inspect again and repeat the verification.'
const hash = value => contentID(JSON.stringify(value))
const lineLabel = (first, after) => String(first) + (after === first + 1 ? '' : '-' + (after - 1))
const plain = value => typeof value === 'string' && value.trim() && !/[\p{Cc}]/u.test(value)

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
    const index = (file.anchors ??= anchorIndex(text, /\.mdx?$/.test(path) ? shadowMode(path) : 'txt'))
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
  return (store?.proof(key) ?? []).map(({ id, path, section, sources, revision }) => ({ id, path, section, sources, revision }))
}

// Rebind existing proofs under the source writer lock. The copy is already
// on disk. Never resample dependencies or certify the copy during export.
export function selectGlossary(db, store, request) {
  const { settings, source, bindings, selected, repair } = request
  const root = realpathSync(dirname(dirname(db)))
  const config = checkSettings(root, settings, conflict)
  const parsed = parseSettings(settings ?? '')
  const file = NAMES.glossary
  if (typeof parsed === 'string' || (repair ? parsed.settings.files.glossary !== file : parsed.set.has('files.glossary')))
    throw Error(conflict)
  const stored = !parsed.settings.commit && store.working.get(file)
  const text = stored ? stored.text : glossaryText(db, GLOSSARY)
  if (!text || text !== source || glossaryText(db, file) !== source) throw Error(conflict)
  const rows = store.proof(key) ?? []
  const current = rows.filter(row => row.path === GLOSSARY || row.path === file).map(row => [row.id, row.revision])
  if (JSON.stringify(current) !== JSON.stringify(bindings)) throw Error(conflict)
  const ids = new Set(rows.map(row => row.id))
  const move = new Set(selected)
  const updated = rows.map(row => {
    if (row.path !== GLOSSARY || !move.delete(row.id)) return row
    const id = hash([file, row.section])
    if (ids.has(id)) throw Error('Resolve the conflicting glossary checks before export.')
    ids.add(id)
    return { ...row, id, path: file, revision: randomUUID() }
  })
  if (move.size) throw Error(conflict)
  if (selected.length) store.setProof(key, updated)
  // If interrupted after replacing settings, the private bindings are
  // still recoverable by previewing the already selected file again.
  if (!repair && replaceFile(root, SETTINGS, config, settings, projectGlossarySettings(settings ?? ''), settings === null, false))
    throw Error(conflict)
  return { selected: file, changed: true, transferred: selected.length }
}

function record(store, db, path, section, internal, read) {
  if (path.startsWith('case:')) return caseText(db, path, section)
  if (internal) {
    if (!path.startsWith('.shift/') || internal !== path.slice(7)) throw Error('Invalid record')
    return store?.working.get(internal)
  }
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
  const selected = new Map(request.selected.map(item => [item.id, item]))
  const result = []
  for (const item of store?.proof(key) ?? []) {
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
      const point = target.focus ? hash([item.revision, i]) : undefined
      const capture =
        point && request.point === point
          ? text => {
              snippet = text
            }
          : undefined
      return { ...target, point, ...compare(measure, read(target.path), target, proof.targets[i], capture) }
    })
    const local = tree === contentID(realpathSync(dirname(dirname(db))))
    const state = !local ? 'unverified' : isCurrent(owner) && targets.every(isCurrent) ? 'match' : 'review'
    const excerpt =
      state === 'match' && snippet !== undefined ? { point: request.point, snippet, explanation: explanation ?? subject.text } : undefined
    result.push({ id: item.id, path, section, state, owner, sources: targets, reason, at, excerpt })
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
  const previous = store?.proof(key)?.find(row => row.id === id)
  const remove = sources.length === 0
  if (remove && !previous) throw Error('No binding to remove.')
  if (!remove && (!plain(reason) || reason.length > 1000)) throw Error('Explain why the sources support the claim in one line.')
  const tree = contentID(root)
  const measure = measurements()
  const bodies = new Map()
  function read(path) {
    if (!bodies.has(path)) bodies.set(path, glossaryText(db, path))
    const text = bodies.get(path)
    if (text == null) throw Error('Missing, linked or unreadable source.')
    return text
  }
  const subject = remove ? null : record(store, db, path, section, internal, read)
  if (request.mechanism && request.mechanism !== subject?.text) throw Error(conflict)
  if (!remove && !subject?.text) throw Error('Missing record.')
  const proof = remove
    ? null
    : {
        owner: measure(subject.text, claim(path, section)),
        targets: sources.map(target => measure(read(selector(target).path), target)),
      }
  const snapshot = [...bodies].map(([p, text]) => [p, contentID(text)])
  const token = 's-' + hash([tree, id, previous?.revision, settings, reason, sources, subject?.revision, snapshot, proof])
  const preview = {
    path,
    section,
    reason,
    remove,
    sources: sources.map((target, i) => ({ ...target, currentLines: proof.targets[i].lines })),
    revision: token,
  }
  function publish(writer) {
    const rows = writer.proof(key) ?? []
    if (request.revision !== token || rows.find(item => item.id === id)?.revision !== previous?.revision) throw Error(conflict)
    checkSettings(root, settings, conflict)
    if (subject && (internal || path.startsWith('case:'))) {
      const now = record(writer, db, path, section, internal, read)
      if (now?.revision !== subject.revision || now.text !== subject.text) throw Error(conflict)
    }
    for (const [p, digest] of snapshot) {
      const text = glossaryText(db, p)
      if (text == null || contentID(text) !== digest) throw Error(conflict)
    }
    const next = rows.filter(item => item.id !== id)
    const at = new Date().toISOString()
    if (!remove) next.push({ id, path, section, reason, sources, tree, proof, at, revision: randomUUID() })
    writer.setProof(key, next)
    return { path, section, removed: remove, at }
  }
  return { preview, publish }
}
