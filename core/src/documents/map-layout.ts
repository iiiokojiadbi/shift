import type { Project } from '../project/load'
import { annotationMap } from '../records/annotations'
import { assetEntries, type Listing, mapInventory } from './entries'
import { mapBounds } from './map-format'
import { describedHeading, unsignedHeading } from './startup-map'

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

export async function mapSupplement(p: Project, assets: string[], session: boolean, contextOnly?: boolean) {
  const [{ marks, locations }, inventory] = await Promise.all([annotationMap(p), mapInventory(p, assets)])
  const listings = assetEntries(assets, inventory)
  const complete: string[] = []
  const collections = new Map<string, string>()
  const assetRoots = new Set<string>()
  let remaining = session ? 4000 : Infinity
  function take(rows: Listing[]) {
    const lines: string[] = []
    let hidden = 0
    let active: string | undefined
    for (const { path, text, collection, nested } of rows) {
      complete.push(text)
      if (collection) {
        if (session) {
          if (path.indexOf('/', collection.length) >= 0) assetRoots.add(collection)
          continue
        }
        collections.set(path, collection)
      }
      // A skipped group header must never leave a relative child without a path.
      if (!nested) active = undefined
      const line = session && nested && nested.folder === active ? nested.text : text
      if (line.length > remaining) {
        hidden++
        continue
      }
      if (path.endsWith('/')) active = path
      remaining -= line.length + 1
      lines.push(line)
    }
    if (hidden) lines.push(hidden + ' more. ' + (contextOnly ? 'Ask the main agent.' : 'Use shift_read(name="map", missing="*").'))
    return lines.join('\n')
  }
  const annotations = take(marks.map(text => ({ path: '', text })))
  const paths = take(listings.paths)
  const described = take(listings.described)
  const missing = take(listings.missing)
  return { annotations, paths, described, missing, complete: complete.join('\n'), locations, collections, assetRoots: [...assetRoots] }
}

export function orderMap(text: string, extra: Awaited<ReturnType<typeof mapSupplement>>) {
  const lines = text.split('\n')
  const { start, end } = mapBounds(lines)
  if (end < 0) return text
  const sections = new Map<string, string[]>()
  let heading = ''
  for (const line of lines.slice(start + 1, end)) {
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
  emit('## Knowledge')
  emit('## Annotations', extra.annotations)
  emit('## Pinned')
  emit(describedHeading, extra.paths && '### Manual entries (labels only)\n\n' + extra.paths)
  emit('## Assets with descriptions', extra.described)
  emit(unsignedHeading)
  for (const key of sections.keys()) emit(key)
  emit('## Assets without descriptions', extra.missing)
  return [...lines.slice(0, start + 1), '', output.join('\n\n'), '', ...lines.slice(end)].join('\n')
}
