// Only hashes and positions cross the archive boundary. Never trust a fuzzy
// match as the source of a section read or as evidence for a navigation hint.
import { createHash } from 'node:crypto'
import { codeBlocks, shadowBoundaries } from '../../core/src/markdown.ts'
import { comparePassages, tokenPattern, windowSize as window } from './comparison.mjs'

export { GLOSSARY, NAMES, SETTINGS } from '../../core/src/layout.ts'
export { annotationCaption, canonicalLines, relatedText } from '../../core/src/records/places.ts'
export { agentName, knowledgeFile } from '../../core/src/records/names.ts'
export { parseSettings } from '../../core/src/project/settings.ts'
export { documentFile } from '../../core/src/paths.ts'
export { shadowMode, textFingerprint } from '../../core/src/markdown.ts'
export { shadowShape, outlineText, characterCount, outlinePrint } from '../../core/src/documents/shadow.ts'

const digest = value => createHash('sha256').update(value).digest('hex')
const maxLines = 4096
const maxUnits = 256 * 1024
const maxMatches = 32
const maxTokens = 120000
// Resolve nested and multiline definitions with the workspace renderer’s parser.
// A parser failure or an oversized source falls back to whole-document validity.
function references(text, parse) {
  if (!text.includes('[')) return { used: new Map() }
  if (text.includes('[^')) return null
  try {
    const root = parse()
    if (!root) return null
    const definitions = new Map()
    const used = new Map()
    const walk = node => {
      const { identifier, position } = node
      if (identifier) {
        if (['definition', 'footnoteDefinition'].includes(node.type)) {
          const prior = definitions.get(identifier)
          if (prior) prior.duplicate = true
          else
            definitions.set(identifier, {
              hash: digest(text.slice(position.start.offset, position.end.offset)),
              first: position.start.line - 1,
              after: position.end.line,
            })
        } else {
          for (let i = position.start.line - 1; i < position.end.line; i++) {
            const list = used.get(i) ?? []
            list.push(identifier)
            used.set(i, list)
          }
        }
      }
      node.children?.forEach(walk)
    }
    walk(root)
    for (const [line, ids] of used)
      used.set(
        line,
        ids.map(id => [id, definitions.get(id)?.hash]),
      )
    return { used, definitions }
  } catch {
    return null
  }
}

// Keep punctuation, numbers and negations. Limit the cost of the secondary
// search independently of the file and the number of authored sections.
function tokenIndex(rows) {
  const words = []
  const starts = []
  const unique = new Map()
  const keys = []
  for (const line of rows) {
    starts.push(words.length)
    for (const [word] of line.matchAll(tokenPattern)) {
      if (words.length === maxTokens) return null
      words.push(Bun.hash.xxHash32(word))
    }
  }
  starts.push(words.length)
  for (let i = 0; i + window <= words.length; i++) {
    let key = 0
    for (let j = i; j < i + window; j++) key = Math.imul(key, 16777619) ^ words[j]
    keys.push(key)
    unique.set(key, unique.has(key) ? -1 : i)
  }
  function seeds(first, after) {
    const start = starts[first]
    const length = starts[after] - start
    const samples = []
    for (let i = start; i + window <= start + length; i++) {
      if (unique.get(keys[i]) !== i) continue
      samples.push([i - start, keys[i]])
      i += Math.max(window, Math.ceil(length / 32)) - 1
    }
    const last = starts[after] - window
    if (length >= window * 2 && unique.get(keys[last]) === last && samples.at(-1)?.[0] !== length - window)
      samples.push([length - window, keys[last]])
    return { length, samples }
  }
  function row(at) {
    let lo = 0
    let hi = rows.length
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1
      if (starts[mid] <= at) lo = mid
      else hi = mid
    }
    return lo
  }
  function candidate({ samples, length }) {
    // A surviving rare phrase near each end must agree on the displacement.
    const hits = []
    for (const [offset, key] of samples) {
      const at = unique.get(key)
      if (at >= 0) hits.push([offset, at - offset])
    }
    if (hits.length < Math.max(2, samples.length / 2)) return
    const [left, start] = hits[0]
    const [right, end] = hits.at(-1)
    if (right + window - left < length / 2 || start < 0 || end + length > words.length) return
    for (let i = 1; i < hits.length; i++) {
      const [offset, shift] = hits[i]
      const [prev, delta] = hits[i - 1]
      if (offset + shift <= prev + delta || Math.abs(shift - start) > 16) return
    }
    return { first: row(start), after: row(end + length - 1) + 1 }
  }
  return { seeds, candidate }
}

export function anchorIndex(text, mode = true) {
  const normalized = text.replace(/\r\n/g, '\n')
  const rows = normalized.replace(/\n$/, '').split('\n')

  const { inside, code: mdx } = codeBlocks(rows, mode)
  const outline = shadowBoundaries(text, mode)
  const names = new Map()
  const paths = []
  const levels = []
  for (const h of outline) {
    while (levels.length && levels.at(-1).level >= h.level) levels.pop().after = h.line - 1
    h.after = rows.length
    levels.push(h)
    paths.push([h.line - 1, JSON.stringify(levels.map(p => [p.level, p.title]))])
    for (let i = 0; i < h.chain.length; i++) {
      const name = h.chain.slice(i).join(' → ')
      names.set(name, names.has(name) ? null : h)
    }
  }
  function context(first) {
    let lo = 0
    let hi = paths.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (paths[mid][0] <= first) lo = mid + 1
      else hi = mid
    }
    return paths[lo - 1]?.[1] ?? ''
  }

  let parsed, refs, fallbackDigest
  function parse() {
    if (parsed === undefined) {
      parsed = null
      if (normalized.length <= 256 * 1024) {
        try {
          parsed = require('../../workspace/markdown-source.ts').markdownSource.parse(normalized)
        } catch {
          // No structural evidence. References fall back to whole-file validity.
        }
      }
    }
    return parsed
  }
  const occurrences = new Map()
  for (const [i, line] of rows.entries()) {
    const key = Bun.hash.xxHash32(line)
    const list = occurrences.get(key) ?? []
    if (list.length <= maxMatches) list.push(i)
    occurrences.set(key, list)
  }
  let tokens
  function index() {
    if (tokens === undefined) tokens = text.length <= 1024 * 1024 ? tokenIndex(rows) : null
    return tokens
  }
  function body(first, after) {
    return rows.slice(first, after).join('\n')
  }
  function dependencies(first, after) {
    if (mode === 'txt') return ''
    if (refs === undefined) refs = references(normalized, parse)
    if (!refs) return (fallbackDigest ??= digest(text))
    const used = []
    const code = []
    for (let i = first; i < after; i++) {
      if (inside.has(i)) code.push(i - first)
      else if (mdx?.has(i)) code.push(['mdx', i - first])
      if (refs.used.has(i)) used.push(refs.used.get(i))
    }
    return digest(JSON.stringify([context(first), code, used]))
  }
  // Show at most one unambiguous definition as context, never as an
  // additional writable range. Keep source positions out of the digest.
  function outsideDefinition(positions, ranges) {
    if (!refs?.definitions || mode !== true || normalized.includes('\r')) return
    // A sibling in the same preparation may use a completely unrelated link.
    let target
    for (const position of positions) {
      if (position.checks?.dependencies !== 'changed' || !ranges.some(r => r.first <= position.first && position.after <= r.after)) continue
      if (target || position.checks.text !== 'match') return
      target = position
    }
    if (!target) return
    let found
    for (let i = target.first; i < target.after; i++) {
      const used = refs.used.get(i)
      if (!used) continue
      for (const [id] of used) {
        const row = refs.definitions.get(id)
        if (!row || row.duplicate || (found && found !== row)) return
        found = row
      }
    }
    if (!found || ranges.some(r => r.first <= found.first && found.after <= r.after)) return
    const { first, after } = found
    return { first, after, ...(units(first, after) <= 512 ? { text: body(first, after) } : {}) }
  }
  function units(first, after) {
    let length = after - first - 1
    for (let i = first; i < after; i++) length += rows[i].length
    return length
  }
  function sizeProblem({ first, after }) {
    const count = after - first
    if (count > maxLines) return `${count} lines (limit ${maxLines})`
    const length = units(first, after)
    if (length > maxUnits) return `${length} UTF-16 units (limit ${maxUnits})`
  }
  function range(title, lines) {
    if (!lines) {
      const h = names.get(title)
      if (!h || names.get(h.address) !== h) throw Error('Section missing or ambiguous. Use a unique heading path.')
      let after = h.after
      while (after > h.line && !rows[after - 1].trim()) after--
      return { first: h.line - 1, after }
    }
    const match = /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(lines)
    if (!match || names.has(title)) throw Error('Use a unique virtual title and lines like "7" or "7-12".')
    const first = Number(match[1]) - 1
    const after = Number(match[2] ?? match[1])
    if (after <= first || after > rows.length || !body(first, after).trim()) throw Error('Select a nonempty range in the current document.')
    return { first, after }
  }
  function capture(title, lines) {
    const target = range(title, lines)
    const problem = sizeProblem(target)
    if (problem) throw Error(`Choose a smaller section. This one has ${problem}.`)
    const { first, after } = target
    const anchor = { first, after, hash: digest(body(first, after)), dependencies: dependencies(first, after) }
    if (lines) {
      let pivot = first
      const frequency = i => occurrences.get(Bun.hash.xxHash32(rows[i])).length
      for (let i = first + 1; i < after; i++) if (frequency(i) < frequency(pivot)) pivot = i
      Object.assign(anchor, {
        key: Bun.hash.xxHash32(rows[pivot]),
        offset: pivot - first,
        before: rows[first - 1]?.trim() ? digest(rows[first - 1]) : undefined,
        next: rows[after]?.trim() ? digest(rows[after]) : undefined,
        alone: first === 0 && after === rows.length,
        search: index()?.seeds(first, after),
      })
      if (exact(anchor).length !== 1) throw Error('Ambiguous text. Include more distinguishing lines.')
    }
    return anchor
  }
  function exact(anchor) {
    const positions = occurrences.get(anchor.key) ?? []
    if (positions.length > maxMatches) return [null, null]
    const found = []
    for (const pos of positions) {
      const first = pos - anchor.offset
      const after = first + anchor.after - anchor.first
      if (first < 0 || after > rows.length || digest(body(first, after)) !== anchor.hash) continue
      found.push({ first, after })
      if (found.length > 1) break
    }
    return found
  }
  function locate({ title, anchor, virtual }) {
    if (!anchor) return { location: 'missing' }
    let hit
    if (virtual) {
      if (names.has(title)) return { location: 'ambiguous' }
      const hits = exact(anchor)
      if (hits.length > 1) return { location: 'ambiguous' }
      hit = hits[0]
      if (!hit) {
        const candidate = anchor.search && index()?.candidate(anchor.search)
        return candidate ? { location: 'changed', candidate } : { location: 'missing' }
      }
    } else {
      if (!names.has(title)) return { location: 'missing' }
      const h = names.get(title)
      if (!h || h.address !== title) return { location: 'ambiguous' }
      hit = range(title)
      if (digest(body(hit.first, hit.after)) !== anchor.hash) return { location: 'changed', candidate: hit }
    }
    const { first, after } = hit
    const moved = first !== anchor.first
    return {
      ...hit,
      location: moved ? 'moved' : 'exact',
      verified: !displaced(anchor, hit, virtual) && dependencies(first, after) === anchor.dependencies,
    }
  }
  function displaced(anchor, { first, after }, virtual) {
    const neighbor = (at, hash) => hash && rows[at] !== undefined && hash === digest(rows[at])
    // An edited original and a surviving copy look just like a move
    // when neither adjacent line was available at capture.
    if (virtual && first !== anchor.first && !anchor.before && !anchor.next) return true
    const short = virtual && body(first, after).trim().length < 24
    return short
      ? anchor.before
        ? !neighbor(first - 1, anchor.before)
        : anchor.next
          ? !neighbor(after, anchor.next)
          : !(anchor.alone && first === 0 && after === rows.length)
      : first !== anchor.first && (anchor.before || anchor.next) && !neighbor(first - 1, anchor.before) && !neighbor(after, anchor.next)
  }
  // Only named ranges can carry private advice. A fuzzy candidate is
  // useful for manual inspection but cannot identify the original text.
  function explain({ anchor, pending }, match) {
    if (!anchor) return { baseline: 'unknown' }
    const checks = pending ? { pending: true } : {}
    if (match.first === undefined) return { ...checks, text: 'unknown', dependencies: 'unknown' }
    checks.text = 'match'
    checks.dependencies = dependencies(match.first, match.after) === anchor.dependencies ? 'match' : 'changed'
    if (displaced(anchor, match, true)) checks.neighbors = anchor.before || anchor.next || anchor.alone ? 'changed' : 'unknown'
    return checks
  }
  return {
    capture,
    locate,
    range,
    sizeProblem,
    outsideDefinition,
    address: title => names.get(title)?.address,
    explain,
    unique: title => names.get(title)?.address === title,
    compare: before => comparePassages(before, { text, rows, dependencies }),
  }
}
