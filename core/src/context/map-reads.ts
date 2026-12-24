import { mapBounds, mapParts } from '../documents/map-format'
import { textFingerprint } from '../markdown'
import { agentName } from '../records/names'

// The observer tracks file changes. This cursor tracks only map entries returned
// to one history. No source text or former hint bodies go into the checkpoint.
export type MapCursor = { hashes: Record<string, number>; missing: string[]; unseen?: string[] }
export type MapUpdate = (change: (current?: MapCursor) => MapCursor | undefined) => Promise<void>

function supplementKey(line: string) {
  const path = /^- (?:File|Folder|Path) `([^`]+)`/.exec(line)?.[1]
  // A manually listed root file can have the same name as a mark or a cursor key.
  if (path) return path === '@rules' || path === '__proto__' || path.startsWith('#') ? 'path:' + path : path
  return /^- (#\d+)\b/.exec(line)?.[1]
}

function parts(text: string) {
  const { entries } = mapParts(text)
  const lines = text.split('\n')
  const { start, end } = mapBounds(lines)
  if (end < 0) return new Map([['@rules', text.trim()]])
  const metadata = [...lines.slice(0, start), ...lines.slice(end + 1)]
  for (const line of lines.slice(start, end)) {
    const id = supplementKey(line)
    if (id) entries.set(id, line)
    if (
      /^(?:\* `|Pinned:|off:|none:|Sources:|Shadow Docs maps |Some document sources|No visible document sources|<!-- shift:docs)/.test(line)
    )
      metadata.push(line)
  }
  entries.set('@rules', metadata.join('\n').trim())
  return entries
}

const hashes = (entries: Map<string, string>) => Object.fromEntries([...entries].map(([key, row]) => [key, textFingerprint(row)]))

// An outline query can publish a later heading before earlier headings.
// For incomplete entries compare the words independently of provisional
// codes. A negative fingerprint also omits an unissued file number.
function foldedHash(row: string, numberHidden: boolean) {
  if (!/^- \d+ `/.test(row)) return textFingerprint(row)
  const body = row.replace(/^( +- )[a-z]+\d* /gm, '$1')
  return numberHidden ? -1 - textFingerprint(body.replace(/^- \d+ /, '- ')) : textFingerprint(body)
}
export function deliveredMap(text: string, fullDocs?: string, fullAnnotations?: string): MapCursor {
  const shown = parts(text)
  const all = new Map(shown)
  if (fullDocs) {
    // Folded groups can use different folder labels. Only the full projection
    // determines the keys used for comparing later reads.
    for (const key of all.keys()) if (!key.startsWith('.shift/knowledge/') && !key.startsWith('#') && key !== '@rules') all.delete(key)
    const full = mapParts('<!-- shift:docs — Shadow Docs -->\n' + fullDocs + '\n<!-- /shift:docs -->')
    for (const [key, row] of full.entries) all.set(key, row)
  }
  for (const line of fullAnnotations?.split('\n') ?? []) {
    const id = supplementKey(line)
    if (id) all.set(id, line)
  }
  return {
    unseen: [...all.keys()].filter(key => !shown.has(key)),
    hashes: Object.fromEntries(
      [...all].map(([key, row]) => [
        key,
        shown.get(key) === row ? textFingerprint(row) : foldedHash(row, !/^- \d+ /.test(shown.get(key) ?? '')),
      ]),
    ),
    missing: [...all].flatMap(([key, row]) => (shown.get(key) === row ? [] : [key])),
  }
}

const display = (key: string) => (key.startsWith('.shift/knowledge/') ? agentName(key.slice(7)) : key.replace(/^path:/, ''))
function describe(key: string, entry: string) {
  if (key === '@rules') return entry || 'Map rules cleared.'
  if (key.startsWith('#')) return entry
  const name = display(key)
  return entry.replace(/^(- (?:\d+ )?)`[^`]+`/, (_, prefix) => prefix + '`' + name + '`')
}

// Address allocation runs before publication. Inspect the cursor without
// advancing it, so a no-op refresh cannot allocate the omitted addresses.
export function addressRows(update: MapUpdate | undefined, missing?: string) {
  return async (text: string) => {
    let previous: MapCursor | undefined
    await update?.(cursor => {
      previous = cursor
      return cursor
    })
    const rows = mapParts(text).entries
    const gaps = new Set(previous?.missing)
    return [...rows]
      .flatMap(([key, row]) => {
        if (missing && !matches(key, missing)) return []
        if (
          previous?.hashes[key] === (gaps.has(key) ? foldedHash(row, (previous?.hashes[key] ?? 0) < 0) : textFingerprint(row)) &&
          !(missing && gaps.has(key))
        )
          return []
        return [row]
      })
      .join('\n')
  }
}

export async function readMap(
  text: string,
  update: MapUpdate | undefined,
  full: boolean,
  missing?: string,
  locations?: Map<string, string[]>,
) {
  const entries = parts(text)
  const current = hashes(entries)
  const requested = (key: string) =>
    !missing ||
    missing === '*' ||
    (key !== '@rules' && !/^#\d+$/.test(key) && matches(key, missing)) ||
    !!locations?.get(key)?.some(path => matches(path, missing))
  let result = missing ? select(entries, requested) : text || 'No map entries.'
  if (!update) return result
  await update(previous => {
    if (full || (!previous && !missing)) return { hashes: current, missing: [] }
    const before = previous?.hashes ?? {}
    const gaps = new Set(previous?.missing ?? [])
    const unseen = new Set(previous?.unseen ?? [])
    if (missing) {
      const saved = { ...before }
      const rows = []
      for (const [key, row] of entries) {
        if (!requested(key) || (!gaps.has(key) && before[key] === current[key])) continue
        rows.push(describe(key, row))
        saved[key] = current[key]!
        gaps.delete(key)
        unseen.delete(key)
      }
      result = rows.join('\n\n') || 'No missing entries for this selection.'
      return rows.length ? { hashes: saved, missing: [...gaps], unseen: [...unseen] } : previous
    }
    const lines = []
    for (const [key, row] of entries) {
      if (gaps.has(key) && before[key] === foldedHash(row, (before[key] ?? 0) < 0)) {
        current[key] = before[key]!
        continue
      }
      if (!gaps.has(key) && Object.hasOwn(before, key) && before[key] === current[key]) continue
      lines.push((!unseen.delete(key) && Object.hasOwn(before, key) ? 'Updated' : 'Added') + '\n' + describe(key, row))
      gaps.delete(key)
    }
    for (const key of Object.keys(before))
      if (!Object.hasOwn(current, key)) {
        gaps.delete(key)
        if (!unseen.delete(key)) lines.push('Removed from map: ' + display(key))
      }
    result = lines.join('\n\n') || 'Map is up to date.'
    if (gaps.size) result += '\n' + gaps.size + ' folded entries. Use missing with a path, folder/ or "*".'
    if (!lines.length && previous && gaps.size === previous.missing.length) return previous
    return { hashes: current, missing: [...gaps], unseen: [...unseen] }
  })
  return result
}

function matches(key: string, filter: string) {
  return filter === '*' || (filter.endsWith('/') ? display(key).startsWith(filter) : display(key) === filter)
}

function select(entries: Map<string, string>, requested: (key: string) => boolean) {
  const selected = [...entries].flatMap(([key, row]) => (requested(key) ? [describe(key, row)] : []))
  if (!selected.length) throw Error('No visible map entries for this selection.')
  return selected.join('\n\n')
}
