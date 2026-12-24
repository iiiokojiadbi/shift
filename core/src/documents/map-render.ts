import { KNOWLEDGE } from '../layout'
import { frontmatter } from '../markdown'
import { basename, dirname } from '../paths'
import { archiveCall } from '../project/archive'
import { type Project } from '../project/load'
import { docRoots, type Settings } from '../project/settings'
import { readKnowledge } from '../project/store'
import { agentName } from '../records/names'
import { knowledgeMap } from '../records/validation'
import { type KnowledgeFile } from '../types'
import { alwaysFiles, alwaysPath, excludedDoc, isDoc, mainKnowledge, workerAccess } from './access'
import { addressedEntry, addressSources, retainAddresses } from './address-map'
import { type AddressSource, type FileAddresses, hasAddresses, withAddresses } from './addresses'
import { annotateMap, type KnowledgeLink, knowledgeLinks, linkablePath, linkProblem, type LinkTarget, linkTarget } from './links'
import { type Doc, MAP_END, MAP_START, mapBounds, mapEntryPath, mapHeading, mapParts, renderMap, withMap, workerMap } from './map-format'
import { documentGroups, mapSupplement, orderMap } from './map-layout'
import { emptyShadowScope, type ShadowIndex, shadowInventory } from './scan'
import { shadowSections, shadowTarget } from './shadow'
import { fitDocuments, type MapItem, type StartupMap, visibleMapText } from './startup-map'

function shadowDocs(snapshot: ShadowIndex, targets: LinkTarget[]) {
  const docs: Doc[] = []
  for (const [path, { hints, shape }] of Object.entries(snapshot)) {
    if (!shape) {
      docs.push({ path, description: 'unavailable', sections: [], pins: [] })
      continue
    }
    if (!shape.archived) targets.push(shadowTarget(path, shape))
    const sections = shadowSections(shape, hints).filter(row => !row.pin)
    const pins = [...(shape.pins ?? []), ...(hints?.pins ?? [])]
    docs.push({ path, description: hints?.description || null, sections, pins, archived: !!shape.archived })
  }
  return docs
}

// Keep the complete projection for the initial checkpoint and the size report.
// Neither the full projection nor the index belongs in the persisted session.
export type ShadowPresentation = { source: string; full: string; plan: StartupMap }

type Projection = { issued?: (text: string) => Promise<string>; session: boolean; linkTag?: string; contextOnly?: boolean }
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
  knowledgeFiles: KnowledgeFile[],
  projection: Projection,
): Promise<MapView> {
  // Charge the labels the reader will see. The observer still needs canonical paths and link text.
  const entries = mapParts(display).entries
  const sources = addressSources(entries.keys(), snapshot, knowledgeFiles)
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
          const delivered = projection.issued ? await projection.issued(agentMap(view.text)) : lines.slice(start + 1, end).join('\n')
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
      // Read-only projects and older archive runtimes keep path navigation.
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
  { session, linkTag, contextOnly }: Projection,
): Promise<MapView> {
  const lines = source.split('\n')
  const { start, end } = mapBounds(lines)
  if (end < 0) return { text: source }
  const first = mapHeading(lines, '## Documents', start, end)
  if (first < 0) return { text: source }
  const knowledge = mapHeading(lines, '## Knowledge', first, end)
  const after = knowledge >= 0 ? knowledge : end
  const formatted = new Map<string, string>()
  const selected = new Map<string, string>()
  const items: MapItem[] = []
  let pending = false
  for (const [path, original] of entries) {
    const file = files.get(path)
    const info = sources.get(path)
    const chosen = session && info?.hints?.selection ? addressedEntry(path, original, info, file, true, contextOnly) : undefined
    const whole = file && info ? addressedEntry(path, original, info, file, false) : original
    // A new history may have lost the original change notice. Keep a
    // route to the live outline without replaying the unverified advice.
    const row = snapshot[path]
    const count = row?.hints?.reviews?.length ?? 0
    if (count) pending = true
    const mark = (entry: string) =>
      count ? entry.replace(/^[^\n]+/, line => line + ` · Hints to review: ${count}${contextOnly ? '' : ' · doc_outline'}`) : entry
    const fullEntry = mark(whole)
    formatted.set(path, fullEntry)
    const entry = chosen ? mark(chosen) : fullEntry
    selected.set(path, entry)
    if (!row) continue
    items.push({
      path,
      entry: file ? entry.replace('`' + basename(path) + '`', () => '`' + path + '`') : entry,
      ...(file ? { id: file.id } : {}),
      headings: row.shape?.boundaries.filter(([title]) => title).length ?? 0,
      virtual: row.hints?.sections.filter(h => h.first !== undefined).length ?? 0,
      description: row.hints?.description ? 'current' : row.hints?.reviews?.some(h => !h.title) ? 'review' : 'missing',
      sizes: row.sizes,
    })
  }
  function projectRows(from: number, to: number, rows: Map<string, string>) {
    const out: string[] = []
    for (let i = from; i < to; i++) {
      const line = lines[i]!
      const path = mapEntryPath(/^- `([^`]+)`/.exec(line)?.[1], from === knowledge)
      if (path && rows.has(path)) {
        out.push(rows.get(path)!)
        i += entries.get(path)!.split('\n').length - 1
      } else out.push(line)
    }
    return out.join('\n').trimEnd()
  }
  const documents = (rows: Map<string, string>) =>
    documentGroups(projectRows(first, after, rows), path => !!snapshot[path]?.hints?.description)
  const full = documents(formatted)
  const tail = projectRows(after, end, formatted)
  const joined = (body: string) => [...lines.slice(0, first), body, '', ...(tail ? [tail, ''] : []), ...lines.slice(end)].join('\n')
  if (!session) return { text: joined(full) }
  const startup = documents(selected)
  const budget = {
    full: startup,
    byDescription: true,
    ...(full !== startup ? { complete: full } : {}),
    items,
    limit: project.settings.docs.startupTokens,
    pending,
    contextOnly,
    linkTag,
  }
  let plan = await archiveCall<StartupMap>(project, { action: 'startup-map', budget }).catch(() => null)
  if (!plan || typeof plan.text !== 'string') {
    // Byte fallback is an upper bound even for non-Latin text.
    plan = {
      ...fitDocuments(budget, text => {
        let bytes = 0
        for (const char of text) {
          const code = char.codePointAt(0)!
          bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4
        }
        return bytes
      }),
      estimated: true,
    }
  }
  return { text: joined(plan.text), presentation: { source, full, plan } }
}

// Stored Managed entries can predate a rule change, even after a refresh
// if the map could not be published. Keep knowledge independent of the rules.
function managedFilter(settings: Settings) {
  if (!settings.docs.dirs.length || (!settings.docs.exclude.length && !settings.files.always.length)) return undefined
  return async (path: string) => dirname(path) === KNOWLEDGE || !excludedDoc(settings, path.replace(/\/$/, ''), path.endsWith('/'))
}

// An old Managed header can contain both a valid shorter path and the
// actual key. Rebuild the generated group before filtering or assigning IDs.
async function managedKnowledge(project: Project, raw: string) {
  if (!/^- `\.shift\/knowledge\/[^`\n]*(?:$|`[^\n]*\.md`)/m.test(raw)) return raw
  const lines = raw.split('\n')
  const { start, end } = mapBounds(lines)
  const at = mapHeading(lines, '## Knowledge', start, end)
  if (at < 0) return raw
  const knowledge = knowledgeMap(await readKnowledge(project))
  return [...lines.slice(0, at), ...(knowledge ? ['## Knowledge', '', knowledge, ''] : []), ...lines.slice(end)].join('\n')
}

export async function mapForObservation(project: Project, snapshot?: ShadowIndex) {
  const raw = await project.store.read(`${project.root}/${project.settings.files.shift}`)
  if (project.settings.docs.shadow.length) return (await presentedMap(project, raw ?? '', { snapshot, extras: new Map() })).text
  if (!raw) return raw
  const text = await managedKnowledge(project, raw)
  const allowed = managedFilter(project.settings)
  return allowed ? workerMap(text, allowed) : text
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
  arrow?: (index: number, link: KnowledgeLink) => void
}

export async function presentedMap(
  project: Project,
  raw: string,
  { allowed, session = false, contextOnly, snapshot, assets, inventory, issued, agent = false, extras, arrow }: MapOptions = {},
): Promise<MapView> {
  let knowledgeFiles: KnowledgeFile[] = []
  const targets: LinkTarget[] = []
  // A worker or the workspace may open the previous map before the next main refresh.
  if (project.settings.docs.shadow.length) {
    if (!snapshot) ({ snapshot, assets } = await shadowInventory(project))
    const docs = shadowDocs(snapshot, targets)
    knowledgeFiles = await readKnowledge(project)
    const knowledge = knowledgeMap(knowledgeFiles)
    const scope = docs.length ? undefined : await emptyShadowScope(project)
    raw = withMap(raw || null, renderMap(docs, project.settings.docs, [], knowledge, scope))
  } else raw = await managedKnowledge(project, raw)
  if (!project.settings.docs.shadow.length && !project.settings.docs.dirs.length) {
    const lines = raw.split('\n')
    const { start, end } = mapBounds(lines)
    if (end >= 0) {
      const at = mapHeading(lines, '## Knowledge', start, end)
      const knowledge =
        at < 0
          ? ''
          : lines
              .slice(at + 1, end)
              .join('\n')
              .trim()
      raw = [...lines.slice(0, start), renderMap([], project.settings.docs, [], knowledge), ...lines.slice(end + 1)].join('\n')
    }
  }
  const extra =
    session || agent || arrow || inventory
      ? await mapSupplement(project, assets ?? [], session, contextOnly).catch((error: unknown) => {
          if (agent || inventory) throw error
          return {
            annotations: 'Check unavailable.',
            complete: '',
            locations: new Map<string, string[]>(),
            collections: new Map<string, string>(),
            assetRoots: [],
            paths: '',
            described: '',
            missing: '',
          }
        })
      : undefined
  const supplement = extra?.complete
  const worker = !!allowed
  allowed ??= managedFilter(project.settings)
  const text = allowed ? await workerMap(raw, allowed) : raw
  const linked = await addMapLinks(project, text, targets, allowed)
  // An authored summary can be identical to a link. Mark only generated
  // rows with a prefix absent from the input; never infer origins by count.
  const links = arrow && linked ? ([] as KnowledgeLink[]) : undefined
  let linkTag: string | undefined
  if (links) {
    linkTag = '↳'
    while (text.includes('↳ ' + linkTag)) linkTag += linkTag
  }
  const display = linked?.(session || agent, links ? row => `${linkTag}${links.push(row) - 1}:` : undefined) ?? text
  let presentation: ShadowPresentation | undefined
  let result = display
  if ((session || agent) && snapshot) {
    const source = session && linked ? linked(false) : display
    const view = await startupDocuments(project, { source, display, worker }, snapshot, knowledgeFiles, {
      session,
      linkTag,
      contextOnly,
      issued,
    })
    result = view.text
    presentation = view.presentation
  }
  if (session || agent) result = agentMap(result)
  if (!worker && project.settings.files.always.length) {
    const files = extras ? [...extras.keys()].filter(path => alwaysPath(project, path)) : [...(await alwaysFiles(project)).keys()]
    if (files.length) {
      if (mapBounds(result.split('\n')).end < 0) result = withMap(result || null, renderMap([], project.settings.docs, []))
      const lines = result.split('\n')
      const { start } = mapBounds(lines)
      lines.splice(start + 1, 0, '', '## Always', '', ...files.map(file => '* \x60' + file + '\x60'))
      result = lines.join('\n')
    }
  }
  if (extra) {
    const lines = result.split('\n')
    const { start, end } = mapBounds(lines)
    if (end < 0 && extra.complete) result = [result, '', MAP_START, '', MAP_END].join('\n')
    if (end >= 0 && !(snapshot && (session || agent))) {
      const first = mapHeading(lines, '## Documents', start, end)
      const last = mapHeading(lines, '## Knowledge', first, end)
      const after = last < 0 ? end : last
      if (first >= 0) {
        const docs = documentGroups(lines.slice(first, after).join('\n').trimEnd(), (path, line) =>
          snapshot
            ? !!snapshot[path]?.hints?.description
            : !/^-[^\n]*?` — (?:\[archived\] )?(?:no description: add `description:` to its frontmatter|no such file|no such folder|no documents)$/.test(
                line,
              ),
        )
        result = [...lines.slice(0, first), docs, '', ...lines.slice(after)].join('\n')
      }
    }
    result = orderMap(result, extra)
  }
  if (!arrow || !links?.length || !linkTag)
    return {
      text: result,
      observed: snapshot ? undefined : text,
      presentation,
      supplement,
      locations: extra?.locations,
      collections: extra?.collections,
      assetRoots: extra?.assetRoots,
    }
  const lines = result.split('\n')
  for (const [i, line] of lines.entries()) {
    if (/^ +↳ /.test(line)) lines[i] = visibleMapText(line, linkTag, id => arrow(i, links[id]!))
  }
  return { text: lines.join('\n'), presentation }
}

// Only generated headers change. Preserve the authored rules outside the map.
function agentMap(text: string) {
  if (!text.includes(KNOWLEDGE + '/')) return text
  const lines = text.split('\n')
  const { start, end } = mapBounds(lines)
  for (let i = start + 1; i < end; i++) {
    const line = lines[i]!
    if (line.startsWith('- '))
      lines[i] = line.replace(
        /^(- (?:\d+ )?`)\.shift\/(knowledge\/[^/`]+\.md)`(?= — |\s*$)/,
        (_, prefix, file) => prefix + agentName(file) + '`',
      )
  }
  return lines.join('\n')
}

async function addMapLinks(project: Project, text: string, targets: LinkTarget[], allowed?: ReturnType<typeof workerAccess>) {
  if (!text.includes('## Knowledge')) return
  const links = await knowledgeLinks(project)
  if (!links.length) return
  const lines = text.split('\n')
  const { start, end } = mapBounds(lines)
  if (end < 0) return
  // A displayed ## can become ambiguous through a nested heading, invisible in the
  // map. Recheck just the linked paths, once each, before suggesting a section.
  for (const path of new Set(links.flatMap(row => [row.file, row.document]))) {
    if (allowed && !(await allowed(path))) continue
    if (path === project.settings.files.shift || !linkablePath(path)) continue
    const knowledge = dirname(path) === KNOWLEDGE
    const { maxDepth } = project.settings.docs
    const dirs = docRoots(project.settings.docs)
    if (!knowledge && project.settings.docs.shadow.length) continue
    if (!knowledge && (excludedDoc(project.settings, path) || !isDoc(path, dirs, maxDepth))) continue
    const source = await project.store.read(`${project.root}/${path}`)
    if (source !== null && (knowledge || frontmatter(source).get('archived') !== 'true')) targets.push(linkTarget(path, source))
  }
  return annotateMap(
    lines,
    start,
    end,
    links
      .filter(row => !linkProblem(row, targets))
      .map(row => {
        const address = targets.find(target => target.path === row.document)?.addresses?.get(row.section)
        return address ? { ...row, section: address } : row
      }),
  )
}
