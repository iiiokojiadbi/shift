import type { Pin } from '../markdown'
import { basename, dirname } from '../paths'

export type MapItem = {
  path: string
  entry: string
  id?: string
  description: 'current' | 'review' | 'missing'
  pins?: Pin[]
  review?: boolean
}
type MapRows = { annotations: string[]; paths: string[]; described: string[]; missing: string[] }
export type MapBudget = {
  extra?: MapRows
  empty?: string
  full: string
  limit: number
  items: MapItem[]
  pending?: boolean
  contextOnly?: boolean
}
export type StartupMap = {
  text: string
  tokens: number
  fullTokens: number
  folded: string[]
  omittedRows: number
  overflow: string[]
  reserveUsed: number
  estimated?: boolean
}

// Keep the order and spacing identical for measurement and delivery.
export function mapSections(documents: string, extra: MapRows) {
  const sections = new Map<string, string[]>()
  let heading = ''
  for (const line of documents.split('\n')) {
    if (line.startsWith('## ')) heading = line.trimEnd()
    else {
      if (!sections.has(heading)) sections.set(heading, [])
      sections.get(heading)!.push(line)
    }
  }
  const output: string[] = []
  function emit(name: string, tail = '') {
    const body = sections.get(name)?.join('\n').trimEnd()
    sections.delete(name)
    const combined = [body, tail].filter(Boolean).join('\n\n')
    // Preserve the measured spacing after a compact document heading.
    if (combined) output.push(name + (body ? '\n' : '\n\n') + combined)
  }
  emit('## Always')
  emit('## Annotations', extra.annotations.join('\n'))
  emit('## Pinned')
  emit(describedHeading, extra.paths.length ? '### Manual entries (labels only)\n\n' + extra.paths.join('\n') : '')
  emit('## Assets with descriptions', extra.described.join('\n'))
  emit(unsignedHeading)
  for (const key of sections.keys()) emit(key)
  emit('## Assets without descriptions', extra.missing.join('\n'))
  return output.join('\n\n')
}

type Count = (text: string) => number
export const PATH_RESERVE = 1000
export const describedHeading = '## Documents with descriptions'
export const unsignedHeading = '## Documents without descriptions'
const header = '## Documents'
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

// Each token covers at least one UTF-8 byte. A bound can accept the
// complete list, but must never decide which descriptions or pins to drop.
export function utf8Bytes(text: string) {
  let bytes = 0
  for (const char of text) {
    const code = char.codePointAt(0)!
    bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4
  }
  return bytes
}

export function fittingList(budget: MapBudget): StartupMap | undefined {
  const plan = fitDocuments({ ...budget, limit: Infinity }, utf8Bytes)
  if (plan.tokens <= budget.limit) return { ...plan, estimated: true }
}

// The startup list answers which file to open. Keep headings in the full
// projection and quote only explicitly pinned passages, once, outside it.
export function fitDocuments({ full, limit, items, pending, contextOnly = false, extra, empty }: MapBudget, count: Count): StartupMap {
  const fullTokens = count(full)
  const total = extra ? extra.annotations.length + extra.paths.length + extra.described.length + extra.missing.length : 0
  let visible = total
  let scope = empty ?? full
  const shortScope = header + '\n\n' + (contextOnly ? 'Ask main for sources.' : 'See full map for sources.')
  const rows = items
    .map(item => {
      const { path, id, description } = item
      const bare = '- ' + (id ? id + ' ' : '') + '`' + path + '`'
      const title = item.entry.split('\n', 1)[0]!
      const pins =
        item.pins
          ?.map(pin =>
            ['- From `' + path + '`' + (pin.section ? ' · ' + pin.section : ''), ...pin.text.split('\n').map(line => '    · ' + line)].join(
              '\n',
            ),
          )
          .join('\n') ?? ''
      return {
        path,
        review: item.review,
        id,
        described: description === 'current',
        folder: id ? dirname(path) : undefined,
        bare,
        title,
        text: title,
        pins,
        pinned: !!pins,
      }
    })
    .sort((a, b) => Number(b.described) - Number(a.described))
  const over = /^Pinned: /m.test(full)
  let omitted = false
  let flat = false
  let showReviewFiles = !contextOnly
  let compactWarnings = false
  const flags = () => [over && 'max_pinned!', omitted && 'Pins omitted.', pending && 'Review hints.'].filter(Boolean).join(' ')
  function documents() {
    if (!items.length) return scope
    const pins = rows.flatMap(row => (row.pins ? [row.pins] : []))
    const review = rows
      .filter(row => row.review && row.text)
      .slice(0, 3)
      .map(row => row.id ?? row.path)
    const notes = compactWarnings
      ? flags()
      : [
          over && 'Over max_pinned.',
          omitted && (contextOnly ? 'Pins omitted. Ask main.' : 'Pins omitted. Read map.'),
          pending &&
            'Review hints' +
              (showReviewFiles && review.length ? ' for ' + review.join(', ') : '') +
              (contextOnly ? '. Tell main.' : '. See full map.'),
        ]
          .filter(Boolean)
          .join(' ')
    const lines: string[] = []
    if (pins.length) lines.push('## Pinned', '', ...pins, '')
    let group: boolean | undefined
    let folder: string | undefined
    for (const row of rows) {
      if (!row.text) continue
      if (group !== row.described) {
        if (group !== undefined) lines.push('')
        lines.push(row.described ? describedHeading : unsignedHeading)
        if (group === undefined && notes) lines.push(notes)
        group = row.described
        folder = undefined
      }
      if (flat) {
        lines.push(row.text)
        continue
      }
      if (row.folder && folder !== row.folder) lines.push('### ' + row.folder + '/')
      folder = row.folder
      lines.push(folder ? row.text.replace('`' + row.path + '`', () => '`' + basename(row.path) + '`') : row.text)
    }
    if (group === undefined) {
      lines.push(header, notes)
      if (count(lines.join('\n')) > limit) {
        // Even the byte estimate must fit the smallest base allowance.
        return [header, flags()].join('\n')
      }
    }
    return lines.join('\n').trimEnd()
  }
  // Only trim the tail. This preserves review order and keeps a relative
  // asset name with its folder. Measure headings and the omission hint too.
  function render() {
    const body = documents()
    if (!extra || !total) return body
    let left = visible
    function take(group: string[]) {
      const kept = group.slice(0, left)
      left -= kept.length
      return kept
    }
    const text = mapSections(body, {
      annotations: take(extra.annotations),
      paths: take(extra.paths),
      described: take(extra.described),
      missing: take(extra.missing),
    })
    if (visible === total) return text
    const hint = contextOnly ? 'Ask the main agent.' : 'Use shift_read(name="map", missing="*").'
    const result = [text, total - visible + ' more. ' + hint].filter(Boolean).join('\n\n')
    if (count(result) <= limit) return result
    const brief = contextOnly ? 'More: ask main.' : 'More: missing="*"'
    const compact = [text, brief].filter(Boolean).join('\n')
    if (visible || count(compact) <= limit || rows.some(row => row.text) || !items.length) return compact
    return [flags(), brief].filter(Boolean).join('\n')
  }
  let text = render()
  let tokens = count(text)
  const result = (): StartupMap => ({
    text,
    tokens,
    fullTokens,
    folded: rows.filter(r => r.text !== r.title || (r.pinned && !r.pins)).map(r => r.path),
    omittedRows: total - visible,
    overflow: rows.filter(r => !r.text).map(r => r.path),
    reserveUsed: 0,
  })
  if (tokens <= limit) return result()

  // Prefer every path over optional descriptions. Estimate a batch of
  // savings, then measure the actual joined text before accepting it.
  function reduce(field: 'text' | 'pins', bare = false) {
    const candidates = rows
      .map(row => ({ row, gain: count(row[field]) - (bare ? count(row.bare) : 0) }))
      .filter(item => item.gain > 0)
      .sort((a, b) => (!bare && field === 'text' ? Number(a.row.described) - Number(b.row.described) : 0) || b.gain - a.gain)
    let i = 0
    while (i < candidates.length && tokens > limit) {
      let estimate = tokens
      do {
        const { row, gain } = candidates[i++]!
        row[field] = bare ? row.bare : ''
        if (field === 'pins') {
          omitted = true
          compactWarnings = true
        }
        estimate -= gain
      } while (i < candidates.length && estimate > limit)
      text = render()
      tokens = count(text)
    }
  }
  // Directory headings can cost more than the paths they abbreviate.
  // Try full paths before dropping any description, quotation or file ID.
  flat = true
  const plain = render()
  const plainTokens = count(plain)
  if (plainTokens < tokens) {
    text = plain
    tokens = plainTokens
  } else flat = false
  if (tokens > limit && pending && showReviewFiles) {
    showReviewFiles = false
    text = render()
    tokens = count(text)
  }
  if (tokens > limit && total && (pending || over)) {
    compactWarnings = true
    text = render()
    tokens = count(text)
  }
  if (tokens > limit && total) {
    visible = 0
    text = render()
    tokens = count(text)
  }
  if (tokens > limit && !items.length && scope) {
    scope = shortScope
    text = render()
    tokens = count(text)
  }
  if (tokens > limit) reduce('text', true)
  if (tokens > limit) reduce('pins')
  if (tokens > limit) reduce('text')
  // A large description can free room for many short entries when folded.
  // Try the complete list first since it needs no omission hint.
  if (visible < total) {
    let low = 0
    let high = total
    while (low < high) {
      visible = high === total ? total : Math.ceil((low + high) / 2)
      const candidate = render()
      const size = count(candidate)
      if (size > limit) high = visible - 1
      else {
        text = candidate
        tokens = size
        low = visible
      }
    }
    visible = low
  }
  const plan = result()
  if (!plan.overflow.length) return plan
  for (const note of overflowNotes(plan.overflow, contextOnly)) {
    const combined = text + '\n\n' + note
    const total = count(combined)
    if (total - tokens <= PATH_RESERVE) return { ...plan, text: combined, tokens: total, reserveUsed: total - tokens }
  }
  throw Error('Invalid document budget')
}
