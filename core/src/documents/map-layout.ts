import type { Project } from '../project/load'
import { annotationMap } from '../records/annotations'
import { assetEntries, type Listing, mapInventory } from './entries'
import { mapBounds } from './map-format'
import { describedHeading, mapSections, unsignedHeading } from './startup-map'

// The stored map and change observer keep the original grammar. Only the
// final projection puts knowledge ahead of files. Keep authored text outside
// the markers and preserve each entry's headings, pins and related links.
export function documentGroups(body: string, described: (path: string, line: string) => boolean) {
  const [, ...lines] = body.split('\n')
  const groups: [string[], string[]] = [[], []]
  let folder = ''
  const previous = ['', '']
  let active: string[] | undefined
  const intro = []
  for (const line of lines) {
    if (line.startsWith('### ')) {
      folder = line
      continue
    }
    const match = /^- (?:([0-9]+) )?`([^`]+)`/.exec(line)
    if (match) {
      const prefix = match[1] && folder && folder !== '### ./' ? folder.slice(4) : ''
      const group = described(prefix + match[2], line) ? 0 : 1
      active = groups[group]
      if (folder && previous[group] !== folder) {
        while (active.at(-1) === '') active.pop()
        if (active.length) active.push('')
        active.push(folder, '')
      }
      previous[group] = folder
    }
    if (active) active.push(line)
    else intro.push(line)
  }
  if (!active) return body
  const lead = intro.join('\n').trim()
  const result = []
  for (const [i, rows] of groups.entries()) {
    if (!rows.length) continue
    result.push(i ? unsignedHeading : describedHeading)
    if (result.length === 1 && lead) result.push(lead)
    result.push(rows.join('\n').trimEnd())
  }
  return result.join('\n\n')
}

export async function mapSupplement(p: Project, assets: string[], session: boolean) {
  const [{ marks, locations }, inventory] = await Promise.all([annotationMap(p), mapInventory(p, assets)])
  const listings = assetEntries(assets, inventory)
  const collections = new Map<string, string>()
  const assetRoots = new Set<string>()
  // Keep every member for the full map and the cursor. The startup list
  // uses one folder summary and relative names for individual exceptions.
  function group(rows: Listing[]) {
    const lines: string[] = []
    for (const { path, text, collection, nested } of rows) {
      if (collection) {
        collections.set(path, collection)
        if (path.indexOf('/', collection.length) >= 0) assetRoots.add(collection)
        if (session) continue
      }
      lines.push(session && nested ? nested.text : text)
    }
    return lines
  }
  const rows = {
    annotations: marks,
    paths: listings.paths.map(row => row.text),
    described: group(listings.described),
    missing: group(listings.missing),
  }
  const full = session
    ? { ...rows, described: listings.described.map(row => row.text), missing: listings.missing.map(row => row.text) }
    : rows
  return { rows, full, complete: Object.values(full).flat().join('\n'), locations, collections, assetRoots: [...assetRoots] }
}

export function orderMap(text: string, extra: Awaited<ReturnType<typeof mapSupplement>>) {
  const lines = text.split('\n')
  const { start, end } = mapBounds(lines)
  if (end < 0) return text
  const body = mapSections(lines.slice(start + 1, end).join('\n'), extra.rows)
  return [...lines.slice(0, start + 1), '', body, '', ...lines.slice(end)].join('\n')
}
