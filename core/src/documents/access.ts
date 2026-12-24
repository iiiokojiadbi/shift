import {
  BOARD,
  BOARD_KEY,
  decisionPaths,
  DIR,
  DOCS_MAX_DEPTH,
  GLOSSARY,
  KNOWLEDGE,
  LEGACY_USER,
  LETTER,
  NAMES,
  OWNER,
  SETTINGS,
  SHIFT_FILE,
} from '../layout'
import { dirname, documentFile, isInside, normalize } from '../paths'
import { archiveCall } from '../project/archive'
import { type Project } from '../project/load'
import { docRoots, type Settings } from '../project/settings'
import { knowledgePath } from './addresses'
import { omitted } from './exclusions'
import { linkablePath } from './links'

export const SHADOW_PATH_ERROR =
  'Choose a visible Shadow Docs path. A map label alone grants no access. Check the path and your permissions.'

export function isDoc(path: string, dirs: readonly string[], maxDepth = DOCS_MAX_DEPTH, shadow = false): boolean {
  return (
    dirname(path) !== KNOWLEDGE &&
    documentFile(path, shadow) &&
    dirs.map(trimDir).some(entry => {
      if (documentFile(entry, shadow)) return path === entry
      if (!path.startsWith(`${entry}/`)) return false
      const parts = path.slice(entry.length + 1).split('/')
      return parts.length - 1 <= maxDepth && !parts.slice(0, -1).some(folder => folder.startsWith('.'))
    })
  )
}

// Working records must not become ordinary documents (or receive a generated
// toc) when a project maps their directory.
function recordPaths({ files }: Settings) {
  return [
    BOARD,
    `${DIR}/${BOARD_KEY}`,
    LETTER,
    SETTINGS,
    OWNER,
    LEGACY_USER,
    GLOSSARY,
    SHIFT_FILE,
    files.owner,
    files.glossary,
    files.shift,
    files.legacyMap,
  ].filter((path): path is string => !!path)
}

function internalFile(settings: Settings, path: string) {
  return recordPaths(settings).some(file => file.toLowerCase() === path.toLowerCase()) || /^\.shift\/(drafts|sessions)\//i.test(path)
}

// Extras are main-only working files. They have no map addresses or annotations.
export function alwaysPath({ settings, working }: Project, path: string, session = false) {
  return (
    settings.files.always.includes(path) &&
    isInside(path) &&
    normalize(path) === path &&
    !/[\\:\0\r\n\x60]/.test(path) &&
    !path.split('/').some(part => /^\.git$/i.test(part) || (!session && /^\.shift$/i.test(part))) &&
    (!internalFile(settings, path) ||
      (session &&
        path.toLowerCase() === OWNER.toLowerCase() &&
        settings.files.owner.toLowerCase() !== path.toLowerCase() &&
        settings.files.glossary.toLowerCase() !== path.toLowerCase())) &&
    !working?.key(path)
  )
}

export async function alwaysFiles(project: Project, only?: string, session = false) {
  const paths = [...new Set(project.settings.files.always)].filter(
    path => (only === undefined || only === path) && alwaysPath(project, path, session),
  )
  const files = new Map<string, string>()
  if (!paths.length) return files
  if (project.store.nativeRecords) {
    const entries = await archiveCall<Record<string, string>>(project, { action: 'always-list', paths })
    for (const path of paths) if (Object.hasOwn(entries, path)) files.set(path, entries[path]!)
  } else
    for (const path of paths) {
      const file = project.root + '/' + path
      const real = project.store.realPath
      if (real && (await real(file)) !== (await real(project.root)) + '/' + path) continue
      const text = await project.store.read(file)
      if (text !== null) files.set(path, text)
    }
  return files
}

export function excludedDoc(settings: Settings, path: string, directory = false): boolean {
  path = normalize(path) ?? path
  return (
    dirname(path) === KNOWLEDGE ||
    internalFile(settings, path) ||
    settings.files.always.some(file => file.toLowerCase() === path.toLowerCase()) ||
    omitted(settings.docs.exclude, path, directory)
  )
}

// A mapped directory can overlap private files. Check both the configured
// name and, where available, the target of a filesystem alias.
export function projectFileAccess({ settings, store, root }: Project) {
  const { files, docs } = settings
  const resolved = store.realPath
  const physicalRoot = resolved?.(root)
  // A private setting can itself point through a link to a mapped file.
  // Resolve both sides once per observation, keeping the configured shared name usable.
  const privatePaths = new Set([
    ...recordPaths(settings),
    ...files.always,
    ...(docs.shadow.length ? docs.exclude.filter(rule => !rule.includes('*')) : []),
  ])
  const physical = (path: string) => (path === OWNER ? (store.userPath ?? path) : path === BOARD ? (store.boardPath ?? path) : path)
  const targets =
    resolved && Promise.all([...privatePaths].map(async path => ({ path: physical(path), target: await resolved(`${root}/${path}`) })))
  return async (path: string, mode: 'shadow' | 'mapped' | 'source') => {
    if (!resolved) return true
    const base = await physicalRoot
    const target = await resolved(`${root}/${path}`)
    if (!target) return true // Logical records can live entirely in the archive.
    if ((await targets)?.some(entry => entry.target === target && entry.path !== physical(path))) return false
    // The archive never follows source links. Keep their original name
    // available for an unavailable result unless a private alias hides it.
    if (mode === 'source') return true
    if (!base || !target.startsWith(`${base}/`)) return false
    const actual = target.slice(base.length + 1)
    if (actual !== physical(path) && (mode === 'shadow' || excludedDoc(settings, actual))) return false
    return true
  }
}

export function workerAccess(project: Project) {
  const { settings } = project
  const access = projectFileAccess(project)
  const { files, docs } = settings
  const shared = [files.shift, files.owner, files.glossary]
  const extra = new Set(files.always.map(path => path.toLowerCase()))
  const checked = new Map<string, Promise<boolean>>()
  const privateFile = (path: string) => internalFile(settings, path) || extra.has(path.toLowerCase())
  const visible = async (path: string, document: boolean) => {
    if (!isInside(path) || normalize(path) !== path || /[\\:\0]/.test(path)) return false
    const shadow = !!docs.shadow.length && !shared.includes(path) && dirname(path) !== KNOWLEDGE
    if (shadow && (!linkablePath(path, true) || path.split('/').some(part => /^\.(git|shift)$/i.test(part)))) return false
    if (shared.includes(path)) {
      if (project.problem || extra.has(path.toLowerCase())) return false
      if (
        path === files.glossary &&
        [...decisionPaths(files), files.shift, SHIFT_FILE].some(other => other.toLowerCase() === path.toLowerCase())
      )
        return false
      if (document || [BOARD, LETTER, SETTINGS].some(name => name.toLowerCase() === path.toLowerCase())) return false
      if (/^\.shift\/(drafts|sessions)\//i.test(path)) return false
    } else {
      if (privateFile(path)) return false
      if (dirname(path) !== KNOWLEDGE && (!isDoc(path, docRoots(docs), docs.maxDepth, shadow) || omitted(docs.exclude, path))) return false
    }
    if (!documentFile(path, shadow) && !shared.includes(path)) return false
    return access(path, shadow ? 'shadow' : 'mapped')
  }
  return (path: string, document = true) => {
    const key = (document ? 'doc:' : 'shared:') + path
    const result = checked.get(key) ?? visible(path, document)
    checked.set(key, result)
    return result
  }
}

// A logical knowledge name is shorthand for the path printed in the session map.
export function readingPath(input: string, dirs: readonly string[], maxDepth = DOCS_MAX_DEPTH): string {
  if (input.startsWith(`${NAMES.knowledge}/`) && !isDoc(input, dirs, maxDepth, true)) return `${DIR}/${input}`
  return input.replace(/^\.\//, '')
}

// An entry of `[docs] dirs` as paths from the root are written: `./docs/` is `docs`.
export function trimDir(dir: string): string {
  return dir.replace(/^(\.\/)+/, '').replace(/\/+$/, '')
}

// An entry of `[docs] dirs` that names one document rather than a folder.
export function isFile(entry: string): boolean {
  return entry.endsWith('.md')
}

// An entry as the mod names it to the agent: a folder with its slash, a document as it is.
export function entryName(entry: string): string {
  return isFile(entry) ? `\`${entry}\`` : `\`${entry}/\``
}

export function mainKnowledge(project: Project, path: string) {
  return knowledgePath(path) && (path.includes(':') ? !!project.working?.key(path) : alwaysPath(project, path, true))
}

export function sourceAccess(p: Project) {
  const access = projectFileAccess(p)
  const checked = new Map<string, Promise<boolean>>()
  return async (targets: { path: string }[]) => {
    for (const target of targets) {
      const path = target?.path
      if (
        typeof path !== 'string' ||
        !isInside(path) ||
        normalize(path) !== path ||
        /[\\:\p{Cc}]/u.test(path) ||
        excludedDoc(p.settings, path) ||
        /(^|\/)\.(?:git|shift)(\/|$)/i.test(path)
      )
        return false
      if (!checked.has(path)) checked.set(path, access(path, 'source'))
      if (!(await checked.get(path))) return false
    }
    return true
  }
}
