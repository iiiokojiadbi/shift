import { type AddressSource, addressSource, type FileAddresses, knowledgePath } from './addresses'
import type { ShadowIndex } from './docs'
import { KNOWLEDGE } from './layout'
import { mappedSections } from './markdown'
import { basename } from './paths'
import { shadowSections } from './shadow'
import type { KnowledgeFile } from './types'

// Only the model-facing projection carries addresses. The web, link resolver
// and change observers continue to consume the complete canonical paths.
export function addressSources(paths: Iterable<string>, snapshot: ShadowIndex, knowledge: KnowledgeFile[]) {
  const sources = new Map<string, AddressSource>()
  const texts = new Map(knowledge.map(row => [KNOWLEDGE + '/' + row.name, row.text]))
  for (const path of paths) {
    const row = snapshot[path]
    if (row?.shape) sources.set(path, { ...row, shape: row.shape })
    else if (texts.has(path)) {
      const text = texts.get(path)!
      const source = addressSource(path, text)
      const byLine = new Map(source.shape.boundaries.map(([name, line]) => [line, name]))
      source.topics = mappedSections(text).map(({ line }) => byLine.get(line) ?? '')
      sources.set(path, source)
    }
  }
  return sources
}

export function addressedEntry(path: string, entry: string, source: AddressSource, file: FileAddresses | undefined, select: boolean) {
  const [header, ...lines] = entry.split('\n')
  const knowledge = knowledgePath(path)
  const first = !file
    ? header!
    : header!.replace('- `' + path + '`', () => '- ' + file.id + ' `' + (knowledge ? path : basename(path)) + '`')
  const visible = select && source.hints?.selection ? new Set(source.hints.selection) : null
  const pins = new Set(source.hints?.sections.filter(s => s.pin).map(s => s.title))
  const topics = source.topics ?? [
    ...(source.shape.archived ? [] : shadowSections(source.shape, source.hints)).filter(row => !row.pin).map(row => row.title),
    ...(source.hints?.pins ?? []).map(row => row.section ?? ''),
  ]
  const result = [first]
  let skip = false,
    count = 0,
    hidden = 0
  const ancestors: string[] = []
  const literal = new Map(source.shape.literalChains)
  for (const line of lines) {
    if (line.startsWith('  pinned')) skip = false
    if (!line.startsWith('  - ')) {
      if (!skip) result.push(line)
      continue
    }
    const name = topics[count] ?? ''
    const summary = line.endsWith('\\') && line.slice(4) !== name
    const title = line.slice(4, summary ? -1 : undefined)
    count++
    skip = !!visible && !visible.has(name) && !pins.has(name)
    if (skip) {
      hidden++
      continue
    }
    if (!file) {
      result.push(line)
      continue
    }
    const chain = literal.get(name)
    while (ancestors.length) {
      const parent = ancestors.at(-1)!
      if (chain ? chain.some((_, i) => i > 0 && chain.slice(0, i).join(' → ') === parent) : name.startsWith(parent + ' → ')) break
      ancestors.pop()
    }
    const local = ancestors.length ? name.slice(ancestors.at(-1)!.length + 3) : title
    const code = file.code(name, false)
    result.push('  '.repeat(1 + ancestors.length) + '- ' + (code || '·') + ' ' + local + (summary ? '\\' : ''))
    if (!pins.has(name)) ancestors.push(name)
  }
  if (visible) result.splice(1, 0, `  selective · ${count} sections · ${hidden} hidden · doc_outline`)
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
