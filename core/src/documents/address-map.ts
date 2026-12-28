import { basename } from '../paths'
import { type AddressSource, type FileAddresses } from './addresses'
import type { ShadowIndex } from './scan'
import { sectionTrail, shadowSections } from './shadow'

// Only the model-facing projection carries addresses. The web, link resolver
// and change observers continue to consume the complete canonical paths.
export function addressSources(paths: Iterable<string>, snapshot: ShadowIndex) {
  const sources = new Map<string, AddressSource>()
  for (const path of paths) {
    const row = snapshot[path]
    if (row?.shape) sources.set(path, { ...row, shape: row.shape })
  }
  return sources
}

export function addressedEntry(path: string, entry: string, source: AddressSource, file: FileAddresses | undefined) {
  const [header, ...lines] = entry.split('\n')
  const first = !file ? header! : header!.replace('- `' + path + '`', () => '- ' + file.id + ' `' + basename(path) + '`')
  const pins = new Set(source.hints?.sections.filter(s => s.pin).map(s => s.title))
  const topics = [
    ...(source.shape.archived ? [] : shadowSections(source.shape, source.hints)).filter(row => !row.pin).map(row => row.title),
    ...(source.hints?.pins ?? []).map(row => row.section ?? ''),
  ]
  const result = [first]
  let count = 0
  const trail = sectionTrail(source.shape, source.hints)
  for (const line of lines) {
    if (!line.startsWith('  - ')) {
      result.push(line)
      continue
    }
    const name = topics[count] ?? ''
    const summary = line.endsWith('\\') && line.slice(4) !== name
    const title = line.slice(4, summary ? -1 : undefined)
    count++
    if (!file) {
      result.push(line)
      continue
    }
    const { depth, label } = pins.has(name) ? { depth: 0, label: title } : trail(name)
    const local = depth ? label : title
    const code = file.code(name, false)
    result.push('  '.repeat(1 + depth) + '- ' + (code || '·') + ' ' + local + (summary ? '\\' : ''))
  }
  return result.join('\n')
}

// Track only rendered rows. Pinned text and summaries never start with a
// section bullet at the map's first indentation level.
export function retainAddresses(text: string, files: Map<string, FileAddresses>) {
  const byId = new Map([...files.values()].map(f => [f.id, f]))
  let current: FileAddresses | undefined
  let codes = new Set<string>()
  for (const line of text.split('\n')) {
    if (line && !line.startsWith(' ')) {
      current?.retain(codes)
      current = byId.get(/^- (\d+) `/.exec(line)?.[1] ?? '')
      codes = new Set()
    } else if (current) {
      const code = /^ +- ([a-z]+\d*) /.exec(line)?.[1]
      if (code) codes.add(code)
    }
  }
  current?.retain(codes)
}
