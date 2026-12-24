import { DOCS_MAX_DEPTH, KNOWLEDGE } from '../layout'
import { type ShadowHints, shadowMode } from '../markdown'
import { basename, dirname, documentFile, isInside, normalize } from '../paths'
import { archiveCall } from '../project/archive'
import { type Project } from '../project/load'
import { canCacheDocuments } from '../project/privacy'
import { type Store } from '../project/store'
import { excludedDoc, isDoc, isFile, projectFileAccess, trimDir, workerAccess } from './access'
import { type AddressWatch } from './addresses'
import { omitted } from './exclusions'
import { type DocumentSizes, type ShadowShape, shadowShape } from './shadow'

// A directory link can lead back to an ancestor. Track physical paths on this branch
// so an independently listed alias can still appear under its configured name.
async function walkDocDirs(
  store: Store,
  root: string,
  dir: string,
  remaining: number,
  visit: (dir: string) => Promise<void>,
  exclude: readonly string[],
  physicalRoot?: string,
  strict = false,
  ancestors = new Set<string>(),
): Promise<void> {
  if (omitted(exclude, dir, true)) return
  const path = `${root}/${dir}`
  if (physicalRoot) {
    const actual = await store.realPath?.(path)
    if (strict && !actual) await checkDirectory(store, path)
    if (actual !== `${physicalRoot}/${dir}`) return
  }
  const identity = store.directoryIdentity ? await store.directoryIdentity(path) : path
  if (strict && identity === null) await checkDirectory(store, path)
  if (identity === null || ancestors.has(identity)) return
  ancestors.add(identity)
  await visit(dir)
  if (remaining > 0) {
    for (const name of await store.list(path, 'dir')) {
      if (!name.startsWith('.'))
        await walkDocDirs(store, root, `${dir}/${name}`, remaining - 1, visit, exclude, physicalRoot, strict, ancestors)
    }
  }
  ancestors.delete(identity)
}

// A best-effort map may skip a directory. An explicit review must not
// report it as empty, even when resolution failed before the first listing.
async function checkDirectory(store: Store, path: string) {
  if ((await store.listing?.(path)) === 'denied') throw Error('Document directory unavailable.')
}

// Every document the settings name, from the project's root, sorted: each .md file under a folder — a missing folder
// has none, a hidden one is skipped — and a named document that is there.
export async function docPaths(
  store: Store,
  root: string,
  dirs: readonly string[],
  maxDepth = DOCS_MAX_DEPTH,
  exclude: readonly string[] = [],
  strict = false,
): Promise<string[]> {
  return docCandidates(store, root, dirs, maxDepth, {
    exclude,
    strict,
    exists: async entry => {
      const path = `${root}/${entry}`
      if ((await store.read(path)) !== null) return true
      if (strict && (await store.exists(path, 'checked'))) throw Error('Document unavailable.')
      return false
    },
  })
}

// A caller that reads the contents itself can check named documents in the same pass.
export async function docCandidates(
  store: Store,
  root: string,
  dirs: readonly string[],
  maxDepth: number,
  {
    exists,
    physicalRoot,
    shadow = false,
    strict = false,
    assets,
    exclude,
  }: {
    exists?: (entry: string) => Promise<boolean>
    physicalRoot?: string | undefined
    shadow?: boolean
    strict?: boolean
    assets?: Set<string>
    exclude: readonly string[]
  },
): Promise<string[]> {
  const paths = new Set<string>()
  const visit = async (dir: string): Promise<void> => {
    const names = await store.list(`${root}/${dir}`, 'file')
    if (strict && !names.length) await checkDirectory(store, `${root}/${dir}`)
    for (const name of names) {
      const path = dir + '/' + name
      if (omitted(exclude, path)) continue
      if (documentFile(name, shadow)) paths.add(path)
      else if (assets && !name.startsWith('.') && !/[\\:\x60\p{Cc}]/u.test(path)) assets.add(path)
    }
  }
  for (const entry of dirs.map(trimDir)) {
    if (!documentFile(entry, shadow)) await walkDocDirs(store, root, entry, maxDepth, visit, exclude, physicalRoot, strict)
    else if (!omitted(exclude, entry) && (!exists || (await exists(entry)))) paths.add(entry)
  }

  return [...paths].sort((a, b) => a.localeCompare(b))
}

// Apply the same visibility ceiling to every Shadow Docs consumer, including main.
// Real stores verify independent regular files together, without a process per path.
export async function shadowIndex(
  project: Project,
  selection?: string[],
  mode: 'source' | 'stamps' | 'map' | 'review' | 'observe' = 'source',
  assets?: Set<string>,
) {
  const stampsOnly = mode === 'stamps'
  const metadata = mode === 'map' || mode === 'review' || mode === 'observe'
  const {
    root,
    store,
    settings: { docs },
  } = project
  const base = await store.realPath?.(root)
  if (store.realPath && !base) throw Error('Cannot resolve the project root.')
  const dirs = docs.shadow.filter(dir => !dir.split('/').some(part => /^\.(git|shift)$/i.test(part)))
  const candidates =
    selection ??
    (await docCandidates(store, root, dirs, docs.maxDepth, {
      physicalRoot: base ?? undefined,
      shadow: true,
      assets,
      exclude: docs.exclude,
      strict: mode === 'review',
    }))
  const allowed = workerAccess(project)
  const paths: string[] = []
  for (const path of candidates) {
    if (isDoc(path, dirs, docs.maxDepth, true) && !excludedDoc(project.settings, path) && (await allowed(path))) paths.push(path)
  }
  const entries: Record<string, ShadowEntry> = Object.create(null)
  if (store.nativeRecords) {
    const cache = metadata && paths.length > 0 && (await canCacheDocuments(project).catch(() => false))
    // Only a complete observation can propose retirements. A fresh session
    // may have no previous watch, no issued addresses and no remaining files.
    const scan = mode === 'observe' && !selection && project.started && !project.problem && project.settings.enabled
    let missing: [string, string][] | undefined
    let start = 0
    while (start < paths.length || (scan && !start)) {
      const batch = await archiveCall<{ entries: ShadowIndex; next?: number; missing?: [string, string][] }>(project, {
        action: 'shadow-list',
        paths: start ? paths.slice(start) : paths,
        stampsOnly,
        metadata,
        cache,
        scan: scan && !start,
        observe: scan,
      })
      Object.assign(entries, batch.entries)
      if (scan && batch.missing?.length) (missing ??= []).push(...batch.missing)
      if (!batch.next) break
      start += batch.next
    }
    if (missing && (await canCacheDocuments(project, 'history.db').catch(() => false))) {
      const confirmed = []
      for (const item of missing) {
        const [path] = item
        if (entries[path] || excludedDoc(project.settings, path) || !(await allowed(path))) continue
        if (!(await store.exists(`${root}/${path}`, 'checked').catch(() => true))) confirmed.push(item)
      }
      if (confirmed.length)
        await archiveCall(project, {
          action: 'shadow-retire',
          missing: confirmed,
          expected: { settings: project.settingsText },
        }).catch(() => undefined)
    }
    return entries
  }
  for (const path of paths) {
    const folder = dirname(path)
    const stamp = (await store.stamps(folder === '.' ? root : `${root}/${folder}`))[basename(path)]
    if (stamp !== undefined) {
      const text = stampsOnly ? null : await store.read(`${root}/${path}`)
      entries[path] = text === null ? { stamp } : { stamp, text }
    }
  }
  return entries
}

export type ShadowEntry = AddressWatch & { stamp: string; text?: string; hints?: ShadowHints; shape?: ShadowShape; sizes?: DocumentSizes }

export async function shadowInventory(project: Project, mode: 'map' | 'observe' | 'review' = 'map') {
  const names = new Set<string>()
  const snapshot = await shadowMapIndex(project, undefined, mode, names)
  const access = projectFileAccess(project)
  const assets: string[] = []
  for (const path of names) {
    if (
      !isInside(path) ||
      normalize(path) !== path ||
      excludedDoc(project.settings, path) ||
      path.split('/').some(part => part.startsWith('.'))
    )
      continue
    if (await access(path, 'shadow')) assets.push(path)
  }
  return {
    snapshot,
    assets:
      assets.length && project.store.nativeRecords
        ? await archiveCall<string[]>(project, { action: 'asset-list', paths: assets.sort() })
        : assets.sort(),
  }
}

export async function shadowMapIndex(
  project: Project,
  selection?: string[],
  mode: 'map' | 'review' | 'observe' = 'map',
  assets?: Set<string>,
) {
  const snapshot = await shadowIndex(project, selection, mode, assets)
  for (const [path, row] of Object.entries(snapshot)) {
    if (!row.shape && row.text !== undefined) row.shape = shadowShape(row.text, row.hints?.managed, shadowMode(path))
  }
  return snapshot
}

export type ShadowIndex = Record<string, ShadowEntry>

// Every document the settings name with its stamp, from one listing per folder and no reads: what the next prompt
// compares to find the documents a script changed, which no Edit or Write told the mod of. The map is the mod's own.
export async function docStamps(project: Project, snapshot?: Record<string, ShadowEntry>): Promise<Record<string, string>> {
  const { store, root, settings } = project
  const found: Record<string, string> = {}
  if (!settings.enabled) return found
  if (settings.docs.shadow.length) {
    for (const [path, { stamp }] of Object.entries(snapshot ?? (await shadowIndex(project, undefined, 'stamps')))) found[path] = stamp
  }
  const visit = async (dir: string): Promise<void> => {
    for (const [name, stamp] of Object.entries(await store.stamps(`${root}/${dir}`)))
      if (name.endsWith('.md') && `${dir}/${name}` !== settings.files.shift) found[`${dir}/${name}`] = stamp
  }
  for (const entry of settings.docs.dirs.map(trimDir)) {
    if (!isFile(entry)) await walkDocDirs(store, root, entry, settings.docs.maxDepth, visit, settings.docs.exclude)
    else if (!excludedDoc(settings, entry)) {
      const folder = dirname(entry)
      const stamp = (await store.stamps(folder === '.' ? root : `${root}/${folder}`))[basename(entry)]
      if (stamp !== undefined && entry !== settings.files.shift) found[entry] = stamp
    }
  }

  for (const path of Object.keys(found)) if (excludedDoc(settings, path)) delete found[path]
  for (const [name, stamp] of Object.entries(await store.stamps(`${root}/${KNOWLEDGE}`))) {
    if (name.endsWith('.md')) found[`${KNOWLEDGE}/${name}`] = stamp
  }
  return found
}

// A missing configured root is useful in a new project. An inaccessible
// directory or a file omitted by the physical checks is not an empty root.
export async function emptyShadowScope(project: Project) {
  const { root, store, settings } = project
  const access = projectFileAccess(project)
  const names: string[] = []
  let unavailable = false
  for (const path of new Set(settings.docs.shadow.map(trimDir))) {
    const file = documentFile(path, true)
    if (
      !isInside(path) ||
      normalize(path) !== path ||
      /[\\:\p{Cc}`]/u.test(path) ||
      path.split('/').some(part => /^\.(git|shift)$/i.test(part)) ||
      excludedDoc(settings, path, !file)
    )
      continue
    try {
      // A missing leaf can have a linked or unreadable parent.
      let part = path
      while (part !== '.' && !(await store.exists(`${root}/${part}`, 'checked'))) part = dirname(part)
      if (part !== '.' && (!(await access(part, 'shadow')) || (store.realPath && !(await store.realPath(`${root}/${part}`))))) {
        unavailable = true
        continue
      }
      if ((file && part === path) || (part !== '.' && store.listing && (await store.listing(`${root}/${part}`)) !== 'ok')) {
        unavailable = true
        continue
      }
      names.push('`' + path + (file ? '`' : '/`'))
    } catch {
      unavailable = true
    }
  }
  const scope = names.length ? `Shadow Docs maps ${names.join(', ')}. ` : ''
  if (unavailable) return scope + 'Some document sources are unavailable.'
  return scope ? scope + 'No documents yet.' : 'No visible document sources.'
}
