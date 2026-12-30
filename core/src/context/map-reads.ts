import { assetLine } from '../documents/entries'
import { mapBounds, mapParts } from '../documents/map-format'
import { textFingerprint } from '../markdown'
import { dirname } from '../paths'
import { CHAT_NOTICE } from '../records/chat'
import { agentName } from '../records/names'

// The observer tracks file changes. This cursor tracks only map entries returned
// to one history. No source text or former hint bodies go into the checkpoint.
export type MapCursor = {
  hashes: Record<string, number>
  missing: string[]
  compact?: string[]
  unseen?: string[]
  assetRoots?: string[]
}
export type MapUpdate = (change: (current?: MapCursor) => MapCursor | undefined) => Promise<void>

// A manually listed root file can have the same name as a mark or a cursor key.
function pathKey(path: string) {
  return path === '@rules' || path === '@chat' || path === '__proto__' || /^[GC]?#/.test(path) ? 'path:' + path : path
}

// A group count belongs to its folder. Restore the full path of each
// indented exception so targeted and incremental reads can stand alone.
function addSupplement(entries: Map<string, string>, lines: string[]) {
  let folder: string | undefined
  for (const line of lines) {
    if (folder) {
      if (/^  \d+ assets? · /.test(line)) {
        const key = pathKey(folder)
        entries.set(key, entries.get(key)! + '\n' + line)
        continue
      }
      const child = /^  - `([^`]+)`(.*)$/.exec(line)
      if (child) {
        const path = folder + child[1]
        entries.set(pathKey(path), assetLine(path) + child[2])
        continue
      }
    }
    const match = /^- (File|Folder|Path) `([^`]+)`/.exec(line)
    folder = match?.[1] === 'Folder' ? match[2] : undefined
    const id = line === CHAT_NOTICE ? '@chat' : match ? pathKey(match[2]!) : /^- ([GC]?#\d+)\b/.exec(line)?.[1]
    if (id) entries.set(id, line)
  }
}

function parts(text: string, fullDocs?: string) {
  const { entries } = mapParts(text)
  const lines = text.split('\n')
  const { start, end } = mapBounds(lines)
  if (end < 0) return new Map([['@rules', text.trim()]])
  const metadata = [...lines.slice(0, start), ...lines.slice(end + 1)]
  const body = lines.slice(start, end)
  addSupplement(entries, body)
  // Always files are outside the budget. Compare scope and pin warnings
  // against the full snapshot even if startup only showed a short hint.
  for (const line of body) if (/^(?:\* `|<!-- shift:docs)/.test(line)) metadata.push(line)
  for (const line of fullDocs?.split('\n') ?? body)
    if (/^(?:Pinned:|off:|none:|Sources:|Shadow Docs maps |Some document sources|No visible document sources)/.test(line))
      metadata.push(line)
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
export function deliveredMap(
  text: string,
  fullDocs?: string,
  fullAnnotations?: string,
  assetRoots?: string[],
  folded?: string[],
): MapCursor {
  const shown = parts(text, fullDocs)
  const all = new Map(shown)
  const omitted = new Set(folded)
  const compact = new Set<string>()
  if (fullDocs) {
    // Folded groups can use different folder labels. Only the full projection
    // determines the keys used for comparing later reads.
    for (const key of all.keys())
      if (!key.startsWith('.shift/annotations/') && !/^[GC]?#/.test(key) && key !== '@rules' && key !== '@chat') all.delete(key)
    const full = mapParts('<!-- shift:docs — Shadow Docs -->\n' + fullDocs + '\n<!-- /shift:docs -->')
    for (const [key, row] of full.entries) {
      all.set(key, row)
      // A one-line entry is complete by design. Keep the outline fingerprint
      // without advertising every omitted heading as a gap on each refresh.
      if (folded && !omitted.has(key) && shown.has(key) && shown.get(key) !== row) compact.add(key)
    }
  }
  if (fullAnnotations) addSupplement(all, fullAnnotations.split('\n'))
  return {
    ...(assetRoots?.length ? { assetRoots } : {}),
    ...(compact.size ? { compact: [...compact] } : {}),
    unseen: [...all.keys()].filter(key => !shown.has(key)),
    hashes: Object.fromEntries(
      [...all].map(([key, row]) => [
        key,
        shown.get(key) === row ? textFingerprint(row) : foldedHash(row, !/^- \d+ /.test(shown.get(key) ?? '')),
      ]),
    ),
    missing: [...all].flatMap(([key, row]) => (shown.get(key) === row || compact.has(key) ? [] : [key])),
  }
}

const display = (key: string) =>
  key === '@chat' ? 'global chat sharing' : key.startsWith('.shift/annotations/') ? agentName(key.slice(7)) : key.replace(/^path:/, '')
function describe(key: string, entry: string) {
  if (key === '@rules') return entry || 'Map rules cleared.'
  if (key === '@chat' || /^[GC]?#/.test(key)) return entry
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
    const compact = new Set(previous?.compact)
    return [...rows]
      .flatMap(([key, row]) => {
        if (missing && !matches(key, missing)) return []
        if (
          previous?.hashes[key] ===
            (gaps.has(key) || compact.has(key) ? foldedHash(row, (previous?.hashes[key] ?? 0) < 0) : textFingerprint(row)) &&
          !(missing && gaps.has(key))
        )
          return []
        return [row]
      })
      .join('\n')
  }
}

// A summary acknowledges a change in membership. Only a named row
// counts as delivery of the file itself.
function collectionChanges(
  collections: ReadonlyMap<string, string> | undefined,
  entries: Map<string, string>,
  before: Record<string, number>,
  unseen: Set<string>,
  previousRoots?: string[],
) {
  const groups = new Map<string, { added: string[]; removed: number }>()
  function group(folder: string) {
    let row = groups.get(folder)
    if (!row) {
      row = { added: [], removed: 0 }
      groups.set(folder, row)
    }
    return row
  }
  // Plain folder counts cover only direct children. Keep just the roots
  // which also covered nested assets, never a second copy of their members.
  const roots = new Set<string>()
  for (const [path, folder] of collections ?? []) {
    if (path.indexOf('/', folder.length) >= 0) roots.add(folder)
    const key = pathKey(path)
    if (!Object.hasOwn(before, key) && entries.has(key)) group(folder).added.push(path)
  }
  // Removed paths no longer occur in the live inventory. Recognize a plain
  // asset by its original fingerprint and look up its former folder in the
  // same checkpoint. Never disclose a previously hidden path on removal.
  const priorRoots = new Set(previousRoots)
  let unnamed = 0
  for (const key of unseen) {
    if (entries.has(key)) continue
    const path = display(key)
    if (before[key] !== textFingerprint(assetLine(path))) continue
    // A loose folder vanishes from the map when only one member remains.
    // That unseen member can disappear on a later refresh.
    let owner: string | undefined
    const parent = dirname(path)
    for (let dir = parent; dir !== '.' && dir !== '/'; dir = dirname(dir)) {
      const folder = dir + '/'
      if (dir !== parent && !priorRoots.has(folder)) continue
      const prior = pathKey(folder)
      if (!Object.hasOwn(before, prior)) continue
      if (!unseen.has(prior)) owner = folder
      break
    }
    if (owner) group(owner).removed++
    else unnamed++
  }
  const folded = new Set<string>()
  const summaries: string[] = []
  for (const [folder, { added, removed }] of groups) {
    const root = 'Assets `' + folder + '`'
    const lost = removed ? ' -' + removed : ''
    if (added.length > 1) {
      let common = dirname(added[0]!) + '/'
      let listLength = 0
      for (const path of added) {
        while (common.length > folder.length && !path.startsWith(common)) common = dirname(common.slice(0, -1)) + '/'
        if (listLength) listLength += '\n\n'.length
        listLength += 'Added\n'.length + entries.get(pathKey(path))!.length
      }
      const summary = root + ' +' + added.length + lost + ' · names folded. Use missing=' + JSON.stringify(common) + ' or an exact path.'
      if (summary.length < listLength) {
        summaries.push(summary)
        for (const path of added) folded.add(pathKey(path))
        continue
      }
    }
    if (removed) summaries.push(root + lost + ' unseen')
  }
  if (unnamed) summaries.push('Assets -' + unnamed + ' unseen')
  return { folded, summaries, assetRoots: [...roots] }
}

export async function readMap(
  text: string,
  update: MapUpdate | undefined,
  full: boolean,
  missing?: string,
  locations?: Map<string, string[]>,
  collections?: ReadonlyMap<string, string>,
) {
  const entries = parts(text)
  const current = hashes(entries)
  const requested = (key: string) =>
    !missing ||
    missing === '*' ||
    (key !== '@rules' && key !== '@chat' && !/^[GC]?#\d+$/.test(key) && matches(key, missing)) ||
    !!locations?.get(key)?.some(path => matches(path, missing))
  let result = missing ? select(entries, requested) : text || 'No map entries.'
  if (!update) return result
  await update(previous => {
    if (full || (!previous && !missing)) return { hashes: current, missing: [] }
    const before = previous?.hashes ?? {}
    const gaps = new Set(previous?.missing ?? [])
    const compact = new Set(previous?.compact)
    const unseen = new Set(previous?.unseen ?? [])
    if (missing) {
      const saved = { ...before }
      const rows = []
      for (const [key, row] of entries) {
        if (!requested(key) || (!gaps.has(key) && before[key] === (compact.has(key) ? foldedHash(row, false) : current[key]))) continue
        compact.delete(key)
        rows.push(describe(key, row))
        saved[key] = current[key]!
        gaps.delete(key)
        unseen.delete(key)
      }
      result = rows.join('\n\n') || 'No missing entries for this selection.'
      return rows.length ? { ...previous, compact: [...compact], hashes: saved, missing: [...gaps], unseen: [...unseen] } : previous
    }
    const { folded, summaries, assetRoots } = collectionChanges(collections, entries, before, unseen, previous?.assetRoots)
    const lines = []
    for (const [key, row] of entries) {
      if (folded.has(key)) {
        gaps.add(key)
        unseen.add(key)
        continue
      }
      if ((compact.has(key) || gaps.has(key)) && before[key] === foldedHash(row, (before[key] ?? 0) < 0)) {
        current[key] = before[key]!
        continue
      }
      compact.delete(key)
      if (!gaps.has(key) && Object.hasOwn(before, key) && before[key] === current[key]) continue
      lines.push((!unseen.delete(key) && Object.hasOwn(before, key) ? 'Updated' : 'Added') + '\n' + describe(key, row))
      gaps.delete(key)
    }
    for (const key of Object.keys(before))
      if (!Object.hasOwn(current, key)) {
        compact.delete(key)
        gaps.delete(key)
        if (!unseen.delete(key)) lines.push('Removed from map: ' + display(key))
      }
    for (const summary of summaries) lines.push(summary)
    result = lines.join('\n\n') || 'Map is up to date.'
    if (gaps.size) result += '\n' + gaps.size + ' folded entries. Use missing with a path, folder/ or "*".'
    if (!lines.length && previous && gaps.size === previous.missing.length) return previous
    return {
      ...(compact.size ? { compact: [...compact] } : {}),
      hashes: current,
      missing: [...gaps],
      unseen: [...unseen],
      ...(assetRoots.length ? { assetRoots } : {}),
    }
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
