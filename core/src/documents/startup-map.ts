import { basename, dirname } from '../paths'
import type { DocumentSizes } from './shadow'

export type MapItem = {
  path: string
  entry: string
  id?: string
  headings: number
  virtual: number
  description: 'current' | 'review' | 'missing'
  sizes?: DocumentSizes
}
export type MapBudget = {
  byDescription?: boolean
  complete?: string
  full: string
  limit: number
  items: MapItem[]
  linkTag?: string
  pending?: boolean
  contextOnly?: boolean
}
export type StartupMap = {
  text: string
  tokens: number
  fullTokens: number
  folded: string[]
  overflow: string[]
  reserveUsed: number
  estimated?: boolean
}

type Count = (text: string) => number
export const PATH_RESERVE = 1000
export const describedHeading = '## Documents with descriptions'
export const unsignedHeading = '## Documents without descriptions'
const header = '## Documents'
const directions =
  'Use doc_outline(path) for a file or folder, shift_read for the full map. (N) counts headings without a description. File and outline sizes are chars/tokens.'

function compact(item: MapItem, contextOnly: boolean) {
  const { path, entry, virtual, headings, sizes, description } = item
  const [first, ...lines] = entry.split('\n')
  const selection = lines.find(line => line.startsWith('  selective · '))
  const status = description === 'current' ? '' : description === 'review' ? ' · description needs review' : ' · no description'
  const file = sizes
    ? ` · file ${sizes.file.characters}/${sizes.file.tokens} · outline ${sizes.outline.characters}/${sizes.outline.tokens}`
    : ''
  const counts = `  ${headings} headings${virtual ? ` + ${virtual} virtual` : ''}${file}${status}${contextOnly ? '' : ' · doc_outline'}`
  // Keep a linked heading with its target. Never output a summary on its own.
  const groups: string[][] = []
  for (const line of lines) {
    if (!line || line === selection) continue
    if (!groups.length || /^  (?:- |pinned|↳)/.test(line) || (item.id && /^ +- /.test(line))) groups.push([])
    groups.at(-1)!.push(line)
  }
  const pinned = (group: string[]) => group[0]?.startsWith('  pinned') || (group[1] === '    pinned:' && group[2]?.startsWith('    · '))
  // A shortened heading only makes sense under its original parents.
  // Keep the parent rows when a budget tier drops their other children.
  function withParents(kept: string[][]) {
    if (!item.id || !kept.length) return kept
    const visible = new Set(kept)
    const parents: string[][] = []
    for (const group of groups) {
      const indent = /^ +(?=- )/.exec(group[0]!)?.[0].length
      if (!indent) continue
      parents.length = indent / 2 - 1
      if (visible.has(group)) for (const parent of parents) visible.add(parent)
      parents.push(group)
    }
    return groups.filter(group => visible.has(group))
  }
  const pins = withParents(groups.filter(pinned))
  const linked = (group: string[]) => pinned(group) || group.some(line => line.trimStart().startsWith('↳ '))
  const selected = groups.filter(group => linked(group) || selection || (group[0]?.endsWith('\\') && group.length > 1))
  const priority = pins.length ? 3 : groups.some(linked) ? 2 : description !== 'missing' || selected.length || virtual ? 1 : 0
  function title(kept: string[][]) {
    if (!selection) return first!
    const visible = kept.filter(group => /^ +- /.test(group[0]!)).length
    const hidden = Math.max(0, headings + virtual - visible)
    return first + '\n' + selection.replace(/\d+ hidden/, hidden + ' hidden')
  }
  const fold = (groups: string[][]) => {
    const kept = withParents(groups)
    return [title(kept), counts, ...kept.flat()].join('\n')
  }
  const brief = fold(selected)
  // A tiny unannotated entry can cost less than its detailed counters.
  const index = !priority && headings < 10 && (sizes?.file.tokens ?? 0) < 5000 ? `${first} (${headings})` : brief
  const bare = '- ' + (item.id ? item.id + ' ' : '') + '`' + path + '`'
  return {
    path,
    folder: item.id ? dirname(path) : undefined,
    describedFile: description === 'current',
    priority,
    original: entry,
    text: entry,
    brief,
    index,
    linked: fold(selected.filter(linked)),
    short: fold(pins),
    plain: priority ? entry : bare,
    // Prefer keeping the cost of opening a book over a small heading count.
    book: index === brief,
    described: [title(pins), ...pins.flat()].join('\n'),
    minimal: [bare, ...pins.flat()].join('\n'),
    bare,
  }
}

// Only paths that would otherwise disappear can draw on the fixed reserve.
// Prefer naming each file, then group by folder, then fall back to the root.
function overflowNotes(paths: string[], contextOnly: boolean) {
  const action = contextOnly
    ? 'Ask the main agent for missing paths.'
    : 'Use doc_outline(path, filter, page) on a folder or "./". Flag noisy roots and suggest concise descriptions for useful entry points.'
  const prompt = `### Outside the startup budget

${paths.length} document paths did not fit. ${action}`
  const folders = new Map<string, number>()
  for (const path of paths) folders.set(dirname(path), (folders.get(dirname(path)) ?? 0) + 1)
  const list = (lines: string[]) => prompt + '\n' + lines.join('\n')
  return [list(paths.map(path => '- `' + path + '`')), list([...folders].map(([path, n]) => `- ${path}/ — ${n} documents`)), prompt]
}

// Only a workspace preview tags generated arrows. Preserve their identity
// through filtering and folding, but charge exactly the model-facing text.
export function visibleMapText(text: string, tag: string, visit?: (id: number) => void) {
  return text.replace(/^( +↳ )(↳+)(\d+):/gm, (match, prefix, stamp, id) => {
    if (stamp !== tag) return match
    visit?.(Number(id))
    return prefix
  })
}

// Select from the visible Documents section after adding links. Entry costs
// rank candidates. Only a count of the joined text can admit a plan.
export function fitDocuments(
  { full, limit, items, complete: unfiltered, linkTag, pending, byDescription, contextOnly = false }: MapBudget,
  measure: Count,
): StartupMap {
  const count = linkTag ? (text: string) => measure(visibleMapText(text, linkTag)) : measure
  const tokens = count(full)
  const fullTokens = unfiltered ? count(unfiltered) : tokens
  const complete = { text: full, tokens, fullTokens, folded: [], overflow: [], reserveUsed: 0 }
  if (tokens <= limit) return complete
  if (!items.length) {
    const text = `${header}\n\nSee full map for sources.`
    return { ...complete, text, tokens: count(text) }
  }
  const rows = items.map(item => compact(item, contextOnly))
  if (byDescription) rows.sort((a, b) => Number(b.describedFile) - Number(a.describedFile))
  const over = /^Pinned: /m.test(full) ? 'Over max_pinned. ' : ''
  // Consecutive addressed entries share one folder prefix even after folding.
  // Singletons and the final bare list keep a full path when that costs less.
  function grouped() {
    const lines: string[] = []
    const visible = rows.filter(row => row.text)
    let previous: string | undefined
    for (const [i, row] of visible.entries()) {
      if (byDescription && visible[i - 1]?.describedFile !== row.describedFile) {
        lines.push(row.describedFile ? describedHeading : unsignedHeading)
        previous = undefined
      }
      const folder = row.folder
      if (
        folder &&
        (previous === folder ||
          (visible[i + 1]?.folder === folder && (!byDescription || visible[i + 1]?.describedFile === row.describedFile)))
      ) {
        if (previous !== folder) lines.push('### ' + folder + '/')
        lines.push(row.text.replace('`' + row.path + '`', () => '`' + basename(row.path) + '`'))
      } else lines.push(row.text)
      previous = folder
    }
    return lines
  }
  // Bare paths and overflow groups omit individual review counts.
  const reviews = pending ? 'Hints to review: shift_read(name="map", full=true). ' : ''
  const guidance = contextOnly ? (pending ? 'Hints to review. ' : '') + 'Ask the main agent for missing details.' : reviews + directions
  function layout(direction: string, spacing: string) {
    const body = grouped()
    const title = byDescription && body.length ? body.shift()! : header
    // Asset rows can separate the two groups in the final projection.
    // Count the same blank line between groups even in the bare list.
    if (byDescription && spacing === '\n') {
      const split = body.indexOf(unsignedHeading)
      if (split >= 0) body.splice(split, 0, '')
    }
    return [title, direction, ...body].join(spacing)
  }
  const join = () => layout(over + guidance, '\n\n')
  const folded = () => rows.filter(r => r.text !== r.original).map(r => r.path)
  let cost = 0
  function check() {
    const text = join()
    cost = count(text)
    return cost <= limit ? { ...complete, text, tokens: cost, folded: folded() } : undefined
  }
  let ready = check()
  if (ready) return ready
  // Avoid encoding identical candidates at successive levels.
  const costs = new Map<string, number>()
  function weight(text: string) {
    if (!costs.has(text)) costs.set(text, count(text))
    return costs.get(text)!
  }
  for (const level of ['brief', 'index', 'plain', 'linked', 'short', 'described', 'minimal'] as const) {
    const savings = rows
      .filter(row => row.text !== row[level])
      .map(row => ({ row, gain: weight(row.text) - weight(row[level]) }))
      .filter(x => x.gain > 0)
      .sort((a, b) => {
        if (level === 'plain' && a.row.book !== b.row.book) return a.row.book ? 1 : -1
        if (level === 'minimal' && a.row.priority !== b.row.priority) return a.row.priority - b.row.priority
        return b.gain - a.gain
      })
    let i = 0
    while (i < savings.length) {
      do {
        const { row, gain } = savings[i++]!
        cost -= gain
        row.text = row[level]
      } while (cost > limit && i < savings.length)
      ready = check()
      if (ready) return ready
    }
  }
  // Before using the reserve, try all paths with just a directory pointer.
  // Removing one complete row at a time must never add counters or headings.
  // The entire prefix must fit even at the 64-byte fallback limit.
  function shortDirections(omitPins: boolean) {
    if (omitPins) {
      if (contextOnly) return pending ? 'Pins omitted. Review hints: main.' : 'Pins omitted. Ask main.'
      return pending ? 'Pins omitted. Review hints: map.' : 'Pins omitted. Read map.'
    }
    if (contextOnly) return pending ? 'Review hints: ask main.' : 'Ask main for details.'
    if (pending) return 'Review hints: read map.'
    return over ? 'Use doc_outline(path).' : 'Use doc_outline(path) for files and folders.'
  }
  let direction = over + shortDirections(false)
  const list = () => {
    if (byDescription && rows.some(row => row.text)) return layout(direction, '\n')
    const prefix = [header, '', direction]
    const flat = [...prefix, ...rows.map(row => row.text).filter(Boolean)].join('\n')
    if (!items.some(item => item.id)) return flat
    const short = [...prefix, ...grouped()].join('\n')
    return count(short) < count(flat) ? short : flat
  }
  // Keep passages until even the paths and pins alone would overflow.
  // Announce any loss inside the base budget, never in the path reserve.
  const pinned = rows.filter(row => row.priority === 3)
  if (pinned.length && count(list()) > limit) {
    direction = over + shortDirections(true)
    const order = pinned.map(row => ({ row, gain: weight(row.text) - weight(row.bare) })).sort((a, b) => b.gain - a.gain)
    let remaining = count(list())
    for (const { row, gain } of order) {
      row.text = row.bare
      remaining -= gain
      if (remaining <= limit) {
        remaining = count(list())
        if (remaining <= limit) break
      }
    }
  }
  const byFolder = new Map<string, number>()
  for (const row of rows) {
    const folder = dirname(row.path)
    byFolder.set(folder, (byFolder.get(folder) ?? 0) + weight(row.text))
  }
  const ranked = [...rows].sort((a, b) => a.priority - b.priority || byFolder.get(dirname(b.path))! - byFolder.get(dirname(a.path))!)
  let base = list()
  let costLeft = count(base)
  let next = 0
  while (costLeft > limit && next < ranked.length) {
    do {
      const row = ranked[next++]!
      costLeft -= weight(row.text + '\n')
      row.text = ''
    } while (costLeft > limit && next < ranked.length)
    base = list()
    costLeft = count(base)
  }
  const paths = rows.filter(row => !row.text).map(row => row.path)
  const baseTokens = count(base)
  if (!paths.length) return { ...complete, text: base, tokens: baseTokens, folded: folded() }
  for (const note of overflowNotes(paths, contextOnly)) {
    const text = base + '\n\n' + note
    if (count('\n\n' + note) > PATH_RESERVE) continue
    const tokens = count(text)
    const reserveUsed = tokens - baseTokens
    if (reserveUsed <= PATH_RESERVE) return { text, tokens, fullTokens, folded: folded(), overflow: paths, reserveUsed }
  }
  throw Error('Invalid document budget')
}
