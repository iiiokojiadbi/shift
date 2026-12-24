import { alwaysFiles, workerAccess } from '../documents/access'
import { hasManualEntries } from '../documents/entries'
import { withMap } from '../documents/map-format'
import { presentedMap, type ShadowPresentation } from '../documents/map-render'
import { type ShadowIndex, shadowInventory, shadowMapIndex } from '../documents/scan'
import { refreshDocs } from '../documents/upkeep'
import type { Project } from '../project/load'
import { staleLayout } from '../project/privacy'
import { recordLabel } from '../records/names'
import { ownerForSession } from '../records/validation'
import type { SessionFile } from '../types'
import { workerChanges, type WorkerWatch } from './changes'
import { workerContext, workerProfile } from './instructions'
import { deliveredMap } from './map-reads'

// Rebuild older cached blocks that could contain an unpublished documentation map.
export const SESSION_FILES_VERSION = 8

// Only files go to the host. Keep the complete index and budget decision
// together until observation or measurement finishes, even if files are copied.
export type SessionSnapshot = {
  files: SessionFile[]
  shadow?: ShadowIndex
  presentation?: ShadowPresentation
  observed?: string
  supplement?: string
  assetRoots?: string[]
}

type SessionOptions = { refresh?: boolean | 'observe'; role?: 'main' | 'worker'; contextOnly?: boolean }

// A preview never retires hints. Hosts that already refreshed use 'observe'.
export async function sessionSnapshot(
  project: Project,
  { refresh = true, role = 'main', contextOnly }: SessionOptions = {},
): Promise<SessionSnapshot> {
  if (!project.settings.enabled || (await staleLayout(project)) !== null) return { files: [] }
  if (role === 'main' && refresh === true) await refreshDocs(project)
  return sharedRecords(project, role, role === 'worker' ? workerAccess(project) : undefined, refresh ? 'observe' : 'map', { contextOnly })
}

export async function sessionFiles(project: Project, options?: SessionOptions) {
  return (await sessionSnapshot(project, options)).files
}

// Workers read published records without refreshing the map or loading main-only extras.
export type KnowledgeOptions = { tools?: boolean; notifyChanges?: boolean; editShared?: boolean }

export async function readWorkerContext(project: Project, previous?: WorkerWatch, options?: KnowledgeOptions, reuseFiles = false) {
  if (!project.started || !project.settings.enabled || (await staleLayout(project)) !== null) return null
  const allowed = workerAccess(project)
  const profile = workerProfile(options)
  const {
    files: shared,
    shadow: snapshot,
    presentation,
    supplement,
    assetRoots,
  } = await sharedRecords(project, 'worker', allowed, 'observe', {
    reuseFiles,
    contextOnly: profile === 'context',
  })
  const changes =
    options && !options.notifyChanges
      ? { watch: undefined, notice: '', persistWatch: false }
      : await workerChanges(project, shared, previous, allowed, snapshot, profile).catch(() => ({
          watch: previous,
          notice: '',
          persistWatch: false,
        }))
  const freshCursor = () =>
    reuseFiles || profile === 'context'
      ? undefined
      : deliveredMap(shared.find(file => file.name === 'map')?.text ?? '', presentation?.full, supplement, assetRoots)
  if (changes.watch && !reuseFiles && (!previous || previous.replaced || previous.root !== project.root) && profile !== 'context')
    changes.watch.cursor = freshCursor()
  return { ...workerContext(project.settings, shared, profile), ...changes, freshCursor }
}

export type WorkerMemory = {
  root: string
  observation: ReturnType<typeof workerContext>['observation']
  // Before rules moved into the instructions, the snapshot marked their exact span in the files.
  rulesSpan?: { start: number; end: number }
  watch?: WorkerWatch
  tools?: boolean
  editShared?: boolean
}

// The rendered files belong to the history. Advance the watch separately, only when the host accepts a notice.
export async function workerMemory(project: Project, saved?: WorkerMemory | WorkerWatch, options?: KnowledgeOptions) {
  const prior = saved?.root === project.root && 'observation' in saved && saved.observation.role === 'worker' ? saved : undefined
  const watch = saved && 'files' in saved ? saved : prior?.watch
  const profile = workerProfile(options)
  const tools = profile !== 'context'
  const editShared = profile === 'edit'
  const sameTools = (prior?.tools ?? true) === tools && !!prior?.editShared === editShared
  const current = await readWorkerContext(project, watch, options, !!prior)
  if (!current) return null
  let observation = prior?.observation ?? current.observation
  if (prior && !sameTools) {
    // Refresh permissions without rereading or replacing the delivered project data.
    let files = prior.observation.files
    const span = prior.rulesSpan
    if (span && files) {
      const divider = '\n\n---\n\n'
      const end = files.startsWith(divider, span.end) ? span.end + divider.length : span.end
      files = files.slice(0, span.start) + files.slice(end)
    }
    observation = { ...current.observation, files }
  }
  const memory = {
    root: project.root,
    observation,
    rulesSpan: sameTools ? prior?.rulesSpan : undefined,
    watch: current.watch,
    tools,
    editShared,
  }
  return {
    memory,
    text: [observation.doctrine, observation.files].filter(Boolean).join('\n\n'),
    freshCursor: current.freshCursor,
    notice: current.notice,
    persistWatch: current.persistWatch,
    changed: !prior || !sameTools || current.persistWatch || (!!prior.watch && !current.watch),
  }
}

async function sharedRecords(
  project: Project,
  role: 'main' | 'worker',
  allowed: ReturnType<typeof workerAccess> | undefined,
  mode: 'observe' | 'map',
  { reuseFiles, contextOnly }: { reuseFiles?: boolean; contextOnly?: boolean },
): Promise<SessionSnapshot> {
  const { store, root, settings } = project
  const { snapshot, assets } = !settings.docs.shadow.length
    ? {}
    : reuseFiles
      ? { snapshot: await shadowMapIndex(project, undefined, mode), assets: undefined }
      : await shadowInventory(project, mode)
  const { shift, owner, glossary } = settings.files
  const extras = role === 'main' ? await alwaysFiles(project, undefined, true) : new Map<string, string>()
  const paths = [...new Set([owner, glossary, shift, ...extras.keys()])]
  const loaded = await Promise.all(
    paths.map(async path => {
      if (allowed && !(await allowed(path, false))) return { path, text: null }
      const text = extras.get(path) ?? (await store.read(`${root}/${path}`))
      // A restored worker keeps its delivered files. Its watch compares only
      // the rules outside the map and the individual document fingerprints.
      if (path === shift && snapshot && reuseFiles) return { path, text: withMap(text || null, '') }
      if (path === shift && (text !== null || settings.docs.shadow.length || extras.size || (await hasManualEntries(project))))
        return { path, ...(await presentedMap(project, text ?? '', { allowed, session: true, snapshot, assets, extras, contextOnly })) }
      return { path, text: path === owner && text !== null ? ownerForSession(text, role) : text }
    }),
  )
  const result: SessionFile[] = []
  for (const { path, text } of loaded) {
    if (text === null) continue
    result.push(extras.has(path) ? { path, text } : { path, text, name: recordLabel(path, settings.files) })
  }
  const map = loaded.find(row => row.path === shift)
  return {
    files: result,
    shadow: snapshot,
    observed: map && 'observed' in map ? map.observed : undefined,
    supplement: map && 'supplement' in map ? map.supplement : undefined,
    assetRoots: map && 'assetRoots' in map ? map.assetRoots : undefined,
    presentation: map && 'presentation' in map ? map.presentation : undefined,
  }
}
