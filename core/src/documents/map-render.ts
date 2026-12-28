import { MAP } from '../layout'
import { basename } from '../paths'
import { archiveCall } from '../project/archive'
import { type Project } from '../project/load'
import { alwaysFiles, alwaysPath, mainKnowledge, workerAccess } from './access'
import { addressedEntry, addressSources, retainAddresses } from './address-map'
import { type AddressSource, type FileAddresses, hasAddresses, withAddresses } from './addresses'
import { type Doc, MAP_END, MAP_START, mapBounds, mapHeading, mapParts, renderMap, withMap, workerMap } from './map-format'
import { documentGroups, mapSupplement, orderMap } from './map-layout'
import { emptyShadowScope, type ShadowIndex, shadowInventory } from './scan'
import { shadowSections } from './shadow'
import { fitDocuments, fittingList, type MapItem, mapSections, type StartupMap, utf8Bytes } from './startup-map'

function shadowDocs(snapshot: ShadowIndex) {
  const docs: Doc[] = []
  for (const [path, { hints, shape }] of Object.entries(snapshot)) {
    if (!shape) {
      docs.push({ path, description: 'unavailable', sections: [], pins: [] })
      continue
    }
    const sections = shadowSections(shape, hints).filter(row => !row.pin)
    const pins = [...(shape.pins ?? []), ...(hints?.pins ?? [])]
    docs.push({ path, description: hints?.description || null, sections, pins, archived: !!shape.archived })
  }
  return docs
}

// Keep the complete projection for the initial checkpoint and the size report.
// Neither the full projection nor the index belongs in the persisted session.
export type ShadowPresentation = { source: string; full: string; plan: StartupMap }

type Projection = {
  issued?: (text: string) => Promise<string>
  session: boolean
  contextOnly?: boolean
  extra?: Awaited<ReturnType<typeof mapSupplement>>
}
type MapView = {
  text: string
  observed?: string
  presentation?: ShadowPresentation
  supplement?: string
  assetRoots?: string[]
  locations?: Map<string, string[]>
  collections?: Map<string, string>
}

async function startupDocuments(
  project: Project,
  { source, display, worker }: { source: string; display: string; worker: boolean },
  snapshot: ShadowIndex,
  projection: Projection,
): Promise<MapView> {
  // Charge the labels the reader will see. The observer still needs canonical paths and link text.
  const entries = mapParts(display).entries
  const sources = addressSources(entries.keys(), snapshot)
  if (hasAddresses(project)) {
    const shared = workerAccess(project)
    try {
      const rendered = await withAddresses(
        project,
        sources,
        async files => {
          const view = await projectDocuments(project, source, snapshot, entries, sources, files, projection)
          const lines = view.text.split('\n')
          const { start, end } = mapBounds(lines)
          const delivered = projection.issued ? await projection.issued(view.text) : lines.slice(start + 1, end).join('\n')
          retainAddresses(delivered, files)
          return { view, files }
        },
        // A deletion observed on the main map also retires main-only addresses.
        async path => (!worker && mainKnowledge(project, path)) || shared(path),
      )
      for (const [path, file] of rendered.files) {
        const entry = snapshot[path]
        if (entry && file.delivered) entry.addressVersion = file.version
      }
      return rendered.view
    } catch {
      // Keep path navigation when the address registry cannot be updated.
    }
  }
  return projectDocuments(project, source, snapshot, entries, sources, new Map(), projection)
}

async function projectDocuments(
  project: Project,
  source: string,
  snapshot: ShadowIndex,
  entries: Map<string, string>,
  sources: Map<string, AddressSource>,
  files: Map<string, FileAddresses>,
  { session, contextOnly, extra }: Projection,
): Promise<MapView> {
  const lines = source.split('\n')
  const { start, end } = mapBounds(lines)
  if (end < 0) return { text: source }
  const heading = mapHeading(lines, '## Documents', start, end)
  if (heading < 0 && !(session && extra?.complete)) return { text: source }
  const first = heading < 0 ? end : heading
  const after = end
  const formatted = new Map<string, string>()
  const items: MapItem[] = []
  let pending = false
  for (const [path, original] of entries) {
    const file = files.get(path)
    const info = sources.get(path)
    const whole = file && info ? addressedEntry(path, original, info, file) : original
    // A new history may have lost the original change notice. Keep a
    // route to the live outline without replaying the unverified advice.
    const row = snapshot[path]
    const count = row?.hints?.reviews?.length ?? 0
    if (count) pending = true
    const mark = (entry: string) =>
      count ? entry.replace(/^[^\n]+/, line => line + ` · Hints to review: ${count}${contextOnly ? '' : ' · doc_outline'}`) : entry
    const fullEntry = mark(whole)
    formatted.set(path, fullEntry)
    if (!row) continue
    const entry = whole.split('\n', 1)[0]!
    items.push({
      path,
      entry: file ? entry.replace('`' + basename(path) + '`', () => '`' + path + '`') : entry,
      ...(file ? { id: file.id } : {}),
      review: count > 0,
      pins: [...(row.shape?.pins ?? []), ...(row.hints?.pins ?? [])],
      description: row.hints?.description ? 'current' : row.hints?.reviews?.some(h => !h.title) ? 'review' : 'missing',
    })
  }
  function projectRows(from: number, to: number, rows: Map<string, string>) {
    const out: string[] = []
    for (let i = from; i < to; i++) {
      const line = lines[i]!
      const path = /^- `([^`]+)`/.exec(line)?.[1]
      if (path && rows.has(path)) {
        out.push(rows.get(path)!)
        i += entries.get(path)!.split('\n').length - 1
      } else out.push(line)
    }
    return out.join('\n').trimEnd()
  }
  const documents = (rows: Map<string, string>) =>
    documentGroups(projectRows(first, after, rows), path => !!snapshot[path]?.hints?.description)
  const index = documents(formatted)
  const tail = projectRows(after, end, formatted)
  const joined = (body: string) => [...lines.slice(0, first), body, '', ...(tail ? [tail, ''] : []), ...lines.slice(end)].join('\n')
  if (!session) return { text: joined(index) }
  const full = extra ? mapSections(index, extra.full) : index
  const budget = {
    full,
    extra: extra?.rows,
    empty: items.length ? undefined : index,
    items,
    limit: project.settings.docs.startupTokens,
    pending,
    contextOnly,
  }
  let plan = fittingList(budget) ?? (await archiveCall<StartupMap>(project, { action: 'startup-map', budget }).catch(() => null))
  if (!plan || typeof plan.text !== 'string') plan = { ...fitDocuments(budget, utf8Bytes), estimated: true }
  return { text: joined(plan.text), presentation: { source, full, plan } }
}

export async function mapForObservation(project: Project, snapshot?: ShadowIndex) {
  const raw = await project.store.read(`${project.root}/${MAP}`)
  return (await presentedMap(project, raw ?? '', { snapshot, extras: new Map() })).text
}

type MapOptions = {
  allowed?: ReturnType<typeof workerAccess>
  session?: boolean
  contextOnly?: boolean
  snapshot?: ShadowIndex
  assets?: string[]
  issued?: Projection['issued']
  inventory?: boolean
  agent?: boolean
  extras?: Map<string, string>
}

export async function presentedMap(
  project: Project,
  raw: string,
  { allowed, session = false, contextOnly, snapshot, assets, inventory, issued, agent = false, extras }: MapOptions = {},
): Promise<MapView> {
  const rawRules = raw
  if (!snapshot) ({ snapshot, assets } = await shadowInventory(project))
  const docs = shadowDocs(snapshot)
  const scope = docs.length ? undefined : await emptyShadowScope(project)
  raw = withMap(raw || null, renderMap(docs, project.settings.docs, scope))
  const extra =
    session || agent || inventory
      ? await mapSupplement(project, assets ?? [], session).catch((error: unknown) => {
          if (agent || inventory) throw error
          const rows = { annotations: ['Check unavailable.'], paths: [], described: [], missing: [] }
          return {
            rows,
            full: rows,
            complete: '',
            locations: new Map<string, string[]>(),
            collections: new Map<string, string>(),
            assetRoots: [],
          }
        })
      : undefined
  const supplement = extra?.complete
  const worker = !!allowed
  const text = allowed ? await workerMap(raw, allowed) : raw
  const display = text
  let presentation: ShadowPresentation | undefined
  let result = display
  if ((session || agent) && snapshot) {
    const source = display
    const view = await startupDocuments(project, { source, display, worker }, snapshot, {
      session,
      contextOnly,
      issued,
      extra,
    })
    result = view.text
    presentation = view.presentation
  }
  if (!worker && project.settings.files.always.length) {
    const files = extras ? [...extras.keys()].filter(path => alwaysPath(project, path)) : [...(await alwaysFiles(project)).keys()]
    if (files.length) {
      if (mapBounds(result.split('\n')).end < 0) result = withMap(result || null, renderMap([], project.settings.docs))
      const lines = result.split('\n')
      const { start } = mapBounds(lines)
      lines.splice(start + 1, 0, '', '## Always', '', ...files.map(file => '* `' + file + '`'))
      result = lines.join('\n')
    }
  }
  if (extra && !session) {
    const lines = result.split('\n')
    const { start, end } = mapBounds(lines)
    if (end < 0 && extra.complete) result = [result, '', MAP_START, '', MAP_END].join('\n')
    if (end >= 0 && !(snapshot && (session || agent))) {
      const first = mapHeading(lines, '## Documents', start, end)
      const after = end
      if (first >= 0) {
        const docs = documentGroups(lines.slice(first, after).join('\n').trimEnd(), path => !!snapshot[path]?.hints?.description)
        result = [...lines.slice(0, first), docs, '', ...lines.slice(after)].join('\n')
      }
    }
    result = orderMap(result, extra)
  }
  if (!project.settings.docs.sources.length && !supplement && !rawRules.trim() && !result.includes('## Always')) result = ''
  return {
    text: result,
    observed: snapshot ? undefined : text,
    presentation,
    supplement,
    locations: extra?.locations,
    collections: extra?.collections,
    assetRoots: extra?.assetRoots,
  }
}
