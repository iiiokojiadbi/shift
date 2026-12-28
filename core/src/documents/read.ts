import { annotationFilename, DECISIONS, GLOSSARY, KNOWLEDGE, MAP } from '../layout'
import { lineCount, sectionRange, shadowBoundaries, shadowMode } from '../markdown'
import { basename, dirname, documentFile, fromRoot, isInside, normalize, resolvePath } from '../paths'
import { type Project } from '../project/load'
import { docRoots } from '../project/settings'
import { recordLabel } from '../records/names'
import { decisionsForSession } from '../records/validation'
import { alwaysFiles, alwaysPath, excludedDoc, isDoc, mainKnowledge, readingPath, SHADOW_PATH_ERROR, workerAccess } from './access'
import { addressSources } from './address-map'
import {
  type AddressBatch,
  addressSource,
  type FileAddresses,
  hasAddresses,
  knowledgePath,
  observeAddressSource,
  StaleAddressSource,
  type Target,
  unavailableID,
  withAddresses,
} from './addresses'
import { description, escapeRegExp, outline } from './checks'
import { folderSummary } from './entries'
import { omitted } from './exclusions'
import { presentedMap } from './map-render'
import { type ShadowIndex, shadowIndex, shadowInventory } from './scan'
import { outlineRows } from './shadow'

const OUTLINE_PAGE = 50

function pageRows(rows: string[], page: number, format?: (row: string, i: number) => string) {
  const total = Math.max(1, Math.ceil(rows.length / OUTLINE_PAGE))
  if (page > total) throw Error('Choose a page from 1 to ' + total + '.')
  const first = (page - 1) * OUTLINE_PAGE
  const visible = rows.slice(first, first + OUTLINE_PAGE)
  return [
    `${rows.length} ${rows.length === 1 ? 'result' : 'results'} · page ${page}/${total}`,
    ...(format ? visible.map((row, i) => format(row, i + first)) : visible),
  ].join('\n')
}

// A file keeps its full outline by default. Folders list only visible descendants.
export async function docOutline(
  project: Project,
  file: string,
  worker = false,
  options: { section?: string; page?: number; filter?: string; target?: Target } = {},
): Promise<string> {
  const { store, root } = project
  const path = fromRoot(root, file)
  const { page, section, filter } = options
  if (page !== undefined && (!Number.isSafeInteger(page) || page < 1)) throw Error('Use a positive page number.')
  if (project.settings.docs.sources.length) {
    if (!documentFile(path, true)) {
      const folder = file === './' || file === '.' ? '' : path.replace(/\/+$/, '')
      if ((folder === '' && file !== '.' && file !== './') || (folder && (!isInside(folder) || normalize(folder) !== folder)))
        throw Error(SHADOW_PATH_ERROR)
      const { snapshot, assets } = await shadowInventory(project)
      const within = (name: string) => !folder || name.startsWith(folder + '/')
      const visible = Object.entries(snapshot).filter(([name]) => within(name))
      const members = assets.filter(within)
      const summary = await folderSummary(
        project,
        folder,
        visible.map(([, row]) => row),
        members,
      )
      const allowed = workerAccess(project)
      const inFolder = async (name: string) => within(name) && !knowledgePath(name) && (await allowed(name))
      const needle = filter?.toLowerCase()
      const filtered = visible.filter(
        ([name, row]) => !needle || name.toLowerCase().includes(needle) || row.hints?.description.toLowerCase().includes(needle),
      )
      const matches = filtered.map(([name, row]) =>
        [name, row.hints?.description, row.shape ? row.shape.boundaries.filter(([title]) => title).length + ' headings' : 'unavailable']
          .filter(Boolean)
          .join(' — '),
      )
      function renderFolder(files?: Map<string, FileAddresses>) {
        // Even a rejected page or an asset-only folder can retire old document addresses.
        if (!visible.length && !members.length) throw Error(SHADOW_PATH_ERROR)
        if (section) throw Error('Choose a document before selecting a section.')
        if (!visible.length && !filter && (page ?? 1) === 1) return summary
        return (
          summary +
          '\n\n' +
          pageRows(matches, page ?? 1, (line, i) => {
            const file = files?.get(filtered[i]![0])
            return file ? file.show() + ' ' + line : line
          })
        )
      }
      if (!hasAddresses(project)) return renderFolder()
      const first = ((page ?? 1) - 1) * OUTLINE_PAGE
      const paths = new Set(filtered.slice(first, first + OUTLINE_PAGE).map(([name]) => name))
      for (const [name] of visible) paths.add(name)
      const sources = addressSources(paths, Object.fromEntries(visible))
      return withAddresses(project, sources, renderFolder, inFolder).catch(() => renderFolder())
    }
    const source = await liveAddressSource(project, path, worker ? 'worker' : 'main')
    const { text, hints, shape } = source
    const target = options.target
    function render(file?: FileAddresses) {
      const range = target?.title ? exactRange(source, target) : section ? sectionRange(text, section, shadowMode(path), hints) : undefined
      const [title, ...content] = outlineRows(recordLabel(path), shape, hints, range, { filter })
      const details = filter ? content.filter(row => row.name) : content
      const rows = details.map(row => row.text)
      function decorate(line: string, index: number) {
        const name = details[index]!.name
        const code = name && file?.code(name)
        return file && code ? file.id + code + '  ' + line : line
      }
      return [
        (file ? file.show() + ' ' : '') + title!.text,
        ...(filter ? content.filter(row => !row.name).map(row => row.text) : []),
        ...(page === undefined && !filter ? rows.map(decorate) : [pageRows(rows, page ?? 1, decorate)]),
      ].join('\n')
    }
    if (!hasAddresses(project)) return render()
    const result = await withAddresses(project, new Map([[path, source]]), files => {
      const file = files.get(path)!
      if (target && !file.matches(target)) return null
      return render(file)
    }).catch(error => {
      if (target) throw error
      return render()
    })
    if (result === null) throw Error(unavailableID)
    return result
  }
  if (page !== undefined || section || filter) throw Error('Outline options require Shadow Docs.')
  const canonical = normalize(path) ?? path
  const map = canonical === MAP
  if (!map && dirname(canonical) !== KNOWLEDGE && omitted(project.settings.docs.exclude, canonical))
    throw Error('Choose a document from the project map.')
  const text =
    map || worker
      ? await readMapped(project, map ? canonical : path, undefined, worker ? 'worker' : 'main')
      : await store.read(resolvePath(root, path))
  if (text === null) return knowledgePath(path) ? `Record missing: ${recordLabel(path)}.` : `No file at ${path}.`
  const rows = outline(text).map(
    heading =>
      `${'  '.repeat(heading.level - 2)}${String(heading.line).padStart(5)}  ${heading.title}${heading.note === '' ? '' : ` - ${heading.note}`}`,
  )

  return [`${recordLabel(path)} — ${lineCount(text)} lines`, `  ${description(text) ?? 'no description'}`, ...rows].join('\n')
}

export type ReadBatch = { shadow?: ShadowIndex; addresses: AddressBatch }

// Only prefetch paths that passed the host check. The shadow index also
// applies project visibility. Independent reads can survive a stale sibling.
export async function readSources(project: Project, paths: string[]): Promise<ReadBatch> {
  const unique = [...new Set(paths)]
  const docs = unique.filter(path => !knowledgePath(path))
  const notes = unique.filter(knowledgePath)
  if (notes.length > 1) await project.working?.preload(notes).catch(() => {})
  const shadow = docs.length ? await shadowIndex(project, docs).catch(() => undefined) : undefined
  return { shadow, addresses: new Map() }
}

export async function mappedSource(
  project: Project,
  input: string,
  role?: 'main' | 'worker',
  { issued, batch }: { issued?: (text: string) => Promise<string>; batch?: ReadBatch } = {},
) {
  const requested = input.replace(/^\.\//, '')
  if (role !== 'worker' && alwaysPath(project, requested)) {
    const text = (await alwaysFiles(project, requested)).get(requested)
    if (text === undefined) throw Error('Unavailable project file.')
    return { text, shadow: documentFile(requested, true) ? shadowMode(requested) : ('txt' as const), hints: undefined }
  }
  const path = readingPath(input)
  const map = path === MAP
  const allowed = role === 'worker' ? workerAccess(project) : undefined
  const shared = (role === 'worker' && path === DECISIONS) || (path === GLOSSARY && !!role && (await workerAccess(project)(path, false)))
  const knowledge = dirname(path) === KNOWLEDGE
  if (knowledge && !annotationFilename(basename(path))) throw Error('Choose a knowledge name from the map.')
  const { docs } = project.settings
  const doc = !excludedDoc(project.settings, path) && isDoc(path, docRoots(docs), docs.maxDepth, !!docs.sources.length)
  if (
    !isInside(path) ||
    /[\\:]/.test(path) ||
    path.includes('\0') ||
    (!map && !shared && !documentFile(path, doc && !!docs.sources.length)) ||
    (allowed && !(await allowed(path, false))) ||
    (!map && !knowledge && !doc && !shared)
  ) {
    if (docs.sources.length) throw Error(SHADOW_PATH_ERROR)
    throw new Error(`Choose a Shift name or a document path from the project map.`)
  }
  const shadow = doc && project.settings.docs.sources.length ? (batch?.shadow ?? (await shadowIndex(project, [path]))) : undefined
  // A cursor can outlive the last manual path in a project without a stored map.
  const source = shadow ? (shadow[path]?.text ?? null) : ((await project.store.read(`${project.root}/${path}`)) ?? (map ? '' : null))
  if (shadow || knowledge) await observeAddressSource(project, path, source, shadow?.[path]?.hints, shadow?.[path]?.stamp, batch?.addresses)
  if (source === null) throw new Error(shadow ? SHADOW_PATH_ERROR : `Not found: ${recordLabel(path)}.`)
  const view = map ? await presentedMap(project, source, { allowed, agent: true, issued }) : undefined
  const text = view?.text ?? (role && path === DECISIONS ? decisionsForSession(source, role) : source)
  return {
    text,
    locations: view?.locations,
    collections: view?.collections,
    shadow: shadow ? shadowMode(path) : (false as const),
    hints: shadow?.[path]?.hints,
  }
}

export async function readMapped(project: Project, input: string, section?: string, role?: 'main' | 'worker'): Promise<string> {
  const { text, shadow, hints } = await mappedSource(project, input, role)
  if (section === undefined) return text
  const { first, after } = sectionRange(text, section, shadow, hints, dirname(input) === KNOWLEDGE)
  return text.split('\n').slice(first, after).join('\n').trimEnd()
}

// Return each matching document once, without echoing the list of changed files.
export async function docsMentioning(project: Project, files: readonly string[], worker = false): Promise<string> {
  const { root, settings } = project
  const allowed = worker ? workerAccess(project) : undefined
  const dirs = docRoots(settings.docs)
  if (dirs.length === 0) return 'The user turned the docs off: `[docs] sources = []`.'
  const queries = new Map<string, { pattern: RegExp; skip: string | null }>()
  for (const input of files) {
    const relative = fromRoot(root, input)
    const path = relative.startsWith('/') ? relative : (normalize(relative) ?? relative)
    const name = basename(input)
    if (!name) return 'Name a file.'
    const prior = queries.get(name)
    // A document cannot mention itself, but it can mention a namesake in another folder.
    if (!prior) queries.set(name, { pattern: new RegExp(`(?<![\\w-])${escapeRegExp(name)}(?![\\w-])`), skip: path })
    else if (prior.skip !== path) prior.skip = null
  }
  const found: string[] = []
  const shadow = await shadowIndex(project)
  for (const path of Object.keys(shadow)) {
    if (allowed && !(await allowed(path))) continue
    const body = shadow[path]?.text
    if (!body) continue
    for (const { pattern, skip } of queries.values()) {
      if (path === skip || !pattern.test(body)) continue
      found.push(path)
      break
    }
  }
  return found.join('\n') || 'No matches.'
}

async function liveAddressSource(project: Project, path: string, role: 'main' | 'worker', batch?: ReadBatch) {
  const knowledge = knowledgePath(path)
  const privateKnowledge = role === 'main' && mainKnowledge(project, path)
  if (!privateKnowledge && !(await workerAccess(project)(path))) throw Error(SHADOW_PATH_ERROR)
  if (knowledge) {
    const text = !privateKnowledge
      ? await project.store.read(project.root + '/' + path)
      : (await alwaysFiles(project, path, true)).get(path)
    if (text != null) return { ...addressSource(path, text), text, path }
  }
  const entry = knowledge ? undefined : (batch?.shadow ?? (await shadowIndex(project, [path])))[path]
  if (entry?.text === undefined) {
    if (!entry && hasAddresses(project)) await withAddresses(project, new Map([[path, null]]), () => {}).catch(() => {})
    throw Error(SHADOW_PATH_ERROR)
  }
  return { ...addressSource(path, entry.text, entry.hints), text: entry.text, path, stamp: entry.stamp }
}

type LiveSource = Awaited<ReturnType<typeof liveAddressSource>>

// A short address never uses suffix matching. The canonical parent can have
// disappeared while a heading of the same name survives under another parent.
function exactRange(source: LiveSource, target: Target) {
  const { text, hints, path } = source
  if (target.virtual) {
    const section = hints?.sections.find(row => row.title === target.title && row.first !== undefined)
    if (section) return { first: section.first!, after: section.after }
  } else if (target.title) return exactHeadingRange(text, path, target.title)
  throw Error(unavailableID)
}

export function exactHeadingRange(text: string, path: string, title: string) {
  const outline = shadowBoundaries(text, shadowMode(path))
  const matches = outline.filter(row => row.address === title)
  if (matches.length !== 1) throw Error(unavailableID)
  const heading = matches[0]!
  const next = outline.find(row => row.line > heading.line && row.level <= heading.level)
  return { first: heading.line - 1, after: next ? next.line - 1 : undefined }
}

type AddressAccess = { role: 'main' | 'worker'; partial?: boolean; checkRead?: (path: string) => Promise<void> }

export async function addressedReads(project: Project, targets: Target[], access: AddressAccess) {
  const plan = await addressPlan(project, targets, access)
  return plan.read(await readSources(project, plan.paths))
}

// A mixed read can fetch the authorized address targets alongside
// ordinary paths. Never resolve a denied ID from an overlapping path.
export async function addressPlan(project: Project, targets: Target[], { role, partial, checkRead }: AddressAccess) {
  const allowed = workerAccess(project)
  const paths: string[] = []
  const requested = new Set(targets.map(row => row.path))
  for (const path of requested) {
    try {
      if (checkRead) await checkRead(path)
      if ((role === 'main' && mainKnowledge(project, path)) || (await allowed(path))) paths.push(path)
    } catch {
      // The host may deny individual targets in a partial request.
    }
  }
  if (!partial && paths.length !== requested.size) throw Error(unavailableID)
  return { paths, read: (batch: ReadBatch) => selectTargets(project, targets, paths, role, partial, batch) }
}

async function selectTargets(
  project: Project,
  targets: Target[],
  paths: string[],
  role: AddressAccess['role'],
  partial: boolean | undefined,
  batch: ReadBatch,
) {
  const sources = new Map<string, LiveSource>()
  for (const path of paths) {
    try {
      sources.set(path, await liveAddressSource(project, path, role, batch))
    } catch {
      // Report inaccessible paths just like missing or retired addresses.
    }
  }
  const resolve = (group: Map<string, LiveSource>) =>
    withAddresses(project, group, files => targets.filter(target => files.get(target.path)?.matches(target)))
  const valid = await resolve(sources).catch(async error => {
    if (!partial || sources.size < 2 || !(error instanceof StaleAddressSource)) throw error
    // A stale file can invalidate the whole registry proposal. Recheck each
    // original snapshot independently, without rereading a newer target.
    const matches: Target[] = []
    for (const entry of sources) matches.push(...(await resolve(new Map([entry])).catch(() => [])))
    return matches
  })
  if (!partial && valid.length !== targets.length) throw Error(unavailableID)
  return valid.map(target => {
    const { path, title, id } = target
    const source = sources.get(path)!
    const lines = source.text.split('\n')
    const { first, after } = title ? exactRange(source, target) : { first: 0, after: undefined }
    const label = [id + ' ' + recordLabel(path), title, `lines ${first + 1}-${after ?? source.shape.lines}`].filter(Boolean).join(' — ')
    return {
      id,
      label,
      path,
      fullText: source.text,
      range: title ? { first, after } : undefined,
      text: title ? lines.slice(first, after).join('\n').trimEnd() : source.text,
      ...(title ? { heading: title } : {}),
    }
  })
}
