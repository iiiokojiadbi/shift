// Only hashes and positions cross the archive boundary. Never trust a fuzzy
// match as the source of a section read or as evidence for a navigation hint.
import { createHash } from 'node:crypto'
import { codeBlocks, frontmatter, managedSections, pinned, shadowBoundaries } from '../../core/src/markdown.ts'
import { shadowToc } from '../../core/src/shadow.ts'
import { comparePassages, tokenPattern, windowSize as window } from './comparison.mjs'

export { parseSettings, shadowSettings } from '../../core/src/settings.ts'
export { documentFile } from '../../core/src/paths.ts'
export { shadowMode, textFingerprint } from '../../core/src/markdown.ts'
export { shadowShape, outlineText, characterCount } from '../../core/src/shadow.ts'

const digest = value => createHash('sha256').update(value).digest('hex')
const maxLines = 4096
const maxMatches = 32
const maxTokens = 120000
// Resolve nested and multiline definitions with the workspace renderer’s parser.
// A parser failure or an oversized source falls back to whole-document validity.
function references(text) {
  if (!text.includes('[')) return new Map()
  if (text.length > 256 * 1024 || text.includes('[^')) return null
  try {
    const { markdownSource } = require('../../workspace/markdown-source.ts')
    const root = markdownSource.parse(text)
    const definitions = new Map()
    const used = new Map()
    const walk = node => {
      const { identifier, position } = node
      if (identifier) {
        if (['definition', 'footnoteDefinition'].includes(node.type)) {
          if (!definitions.has(identifier)) definitions.set(identifier, digest(text.slice(position.start.offset, position.end.offset)))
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
        ids.map(id => [id, definitions.get(id)]),
      )
    return used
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
  const rows = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')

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

  let refs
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
    if (refs === undefined) refs = references(text.replace(/\r\n/g, '\n'))
    if (!refs) return digest(text)
    const used = []
    const code = []
    for (let i = first; i < after; i++) {
      if (inside.has(i)) code.push(i - first)
      else if (mdx?.has(i)) code.push(['mdx', i - first])
      if (refs.has(i)) used.push(refs.get(i))
    }
    return digest(JSON.stringify([context(first), code, used]))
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
    const { first, after } = range(title, lines)
    if (after - first > maxLines || body(first, after).length > 256 * 1024) throw Error('Choose a smaller section.')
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
    const neighbor = (at, hash) => hash && rows[at] !== undefined && hash === digest(rows[at])
    const short = virtual && body(first, after).trim().length < 24
    const displaced = short
      ? anchor.before
        ? !neighbor(first - 1, anchor.before)
        : anchor.next
          ? !neighbor(after, anchor.next)
          : !(anchor.alone && first === 0 && after === rows.length)
      : moved && (anchor.before || anchor.next) && !neighbor(first - 1, anchor.before) && !neighbor(after, anchor.next)
    return { ...hit, location: moved ? 'moved' : 'exact', verified: !displaced && dependencies(first, after) === anchor.dependencies }
  }
  return {
    capture,
    locate,
    unique: title => names.get(title)?.address === title,
    compare: before => comparePassages(before, { text, rows, mode, dependencies, maxLines }),
  }
}

// For destructive cleanup also require two standalone blocks in the renderer.
// The lightweight Managed scanner alone can see headings inside raw HTML.
function removable(text, rows) {
  if (!rows.length || /\r(?!\n)/.test(text)) return []
  const { markdownSource } = require('../../workspace/markdown-source.ts')
  const blocks = markdownSource.parse(text).children
  const comments = new Map()
  for (const [i, node] of blocks.entries()) {
    const prev = blocks[i - 1]
    if (node.type !== 'html' || prev?.type !== 'heading' || prev.depth !== 2) continue
    if (node.position.start.line !== node.position.end.line || node.value.indexOf('<!--', 4) >= 0) continue
    const next = blocks[i + 1]
    if (next?.type === 'html' && next.value.trimStart().startsWith('<!-- shift:summary')) continue
    comments.set(prev.position.start.line, node.position.start.line)
  }
  const lines = text.split('\n')
  let toc = false
  const inside = codeBlocks(lines, true).inside
  for (const [i, line] of lines.entries()) {
    if (inside.has(i)) continue
    if (line.trim() === '<!-- toc -->') toc = true
    if (toc) comments.delete(i + 1)
    if (line.trim() === '<!-- /toc -->') toc = false
  }
  return rows.filter(row => comments.get(row.line) === row.commentLine)
}

// A pair inside an HTML example or a nested block cannot authorize a rewrite.
export function editableToc(text, remove) {
  const plan = shadowToc(text)
  if (!plan || plan.state === 'manual') return plan
  const { markdownSource } = require('../../workspace/markdown-source.ts')
  const blocks = markdownSource.parse(text).children
  const standalone = at =>
    blocks.some(node => node.type === 'html' && node.position.start.line === at + 1 && node.position.end.line === at + 1)
  if (!standalone(plan.first) || !standalone(plan.end)) return { state: 'manual' }
  if (remove) {
    // Removing the separators can merge adjacent paragraphs, change reference
    // definitions or join two lists. Only positions may change outside the block.
    const rows = text.split(/(?<=\n)/)
    rows.splice(plan.first, plan.end - plan.first + 1)
    const outside = blocks.filter(node => node.position.end.line <= plan.first || node.position.start.line > plan.end + 1)
    const structure = nodes => JSON.stringify(nodes, (key, value) => (key === 'position' ? undefined : value))
    if (structure(outside) !== structure(markdownSource.parse(rows.join('')).children)) return { state: 'manual' }
  }
  return plan
}

export function managedNavigation(text, clean = false) {
  const source = clean ? text.replace(/^\uFEFF/, '') : text
  const meta = frontmatter(source.replace(/^\uFEFF/, ''))
  const archived = meta.get('archived') === 'true'
  const headings = new Map(shadowBoundaries(source).map(h => [h.line, h.address]))
  const rows = archived ? [] : managedSections(source).filter(row => row.summary)
  const sections = (clean ? removable(source, rows).filter(row => headings.get(row.line)) : rows).map(row => ({
    title: headings.get(row.line),
    summary: row.summary,
    ...(clean ? { line: row.commentLine } : {}),
  }))
  const report = { description: meta.get('description') ?? '', sections, archived, pins: pinned(source).length }
  if (clean) {
    const lines = source.split('\n')
    report.markers = lines.flatMap((line, i) => (line.includes('<!-- shift:summary') ? [i + 1] : []))
    report.toc = lines.some(line => line.trim() === '<!-- toc -->')
  }
  return report
}
