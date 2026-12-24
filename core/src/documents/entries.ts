import { dirname, isInside, normalize } from '../paths'
import { archiveCall, hasArchive } from '../project/archive'
import type { Project } from '../project/load'
import { keepRecordsOut } from '../project/privacy'
import { docRoots } from '../project/settings'
import { excludedDoc, isDoc, projectFileAccess, trimDir } from './access'

type Label = { path: string; description: string }

function mappedDocument(p: Project, path: string) {
  const { docs } = p.settings
  return isDoc(path, docRoots(docs), docs.maxDepth, !!docs.shadow.length)
}

function visibleEntry(p: Project) {
  const access = projectFileAccess(p)
  return async (entry: string) => {
    const path = entry.replace(/\/$/, '')
    return (
      isInside(path) &&
      normalize(path) === path &&
      !/[\\:\x60\p{Cc}\u2028\u2029]/u.test(path) &&
      !path.split('/').some(part => part.startsWith('.')) &&
      !excludedDoc(p.settings, path, entry.endsWith('/')) &&
      !p.working?.key(path) &&
      (await access(path, 'shadow'))
    )
  }
}

export async function editMapEntry(p: Project, raw: Record<string, unknown>) {
  const { entry, action, replacement, revision, ...rest } = raw
  const save = action === 'annotate'
  if (
    !p.store.nativeRecords ||
    p.problem ||
    typeof entry !== 'string' ||
    !entry.trim() ||
    Object.values(rest).some(value => value !== undefined) ||
    (save
      ? typeof replacement !== 'string' || typeof revision !== 'string'
      : action !== 'prepare' || revision !== undefined || replacement !== undefined)
  )
    throw Error('Use prepare with entry alone, then annotate with entry, revision and replacement.')
  if (!(await visibleEntry(p)(entry))) throw Error('Choose a visible project file or folder.')
  if (mappedDocument(p, entry)) throw Error('This document is already mapped. Use path instead of entry for its description.')
  if (save) {
    const kept = await keepRecordsOut(p, 'history')
    if ('deny' in kept) throw Error(kept.deny)
  }
  const result = await archiveCall(p, {
    action: save ? 'map-entry-save' : 'map-entry-prepare',
    path: entry,
    settings: p.settingsText,
    revision,
    replacement,
  })
  if (save && p.working) p.working.hasEntries = true
  return JSON.stringify(result)
}

// A restored project may have labels before its first generated map.
export async function hasManualEntries(p: Project) {
  return (await descriptions(p)).size > 0
}

async function descriptions(p: Project) {
  const labels = new Map<string, string>()
  if (!p.store.nativeRecords || p.problem) return labels
  if (p.working) {
    await p.working.all()
    if (!p.working.hasEntries) return labels
  } else if (!(await hasArchive(p))) return labels
  const visible = visibleEntry(p)
  const rows = await archiveCall<Label[]>(p, { action: 'map-entries', settings: p.settingsText })
  for (const { path, description } of rows) if (!mappedDocument(p, path) && (await visible(path))) labels.set(path, description)
  return labels
}

export type Listing = { path: string; text: string; collection?: string }

export function assetLine(path: string) {
  return '- File `' + path + '`'
}

function listing(kind: 'Path' | 'Folder' | 'File', path: string, description = '', collection?: string): Listing {
  const label = kind === 'File' ? assetLine(path) : '- ' + kind + ' `' + path + '`'
  return { path, text: label + (description ? ' — ' + description : ''), collection }
}

function quantity(files: string[], other = false) {
  const extensions = new Set(files.map(path => /\.([a-z0-9]{1,8})$/i.exec(path)?.[1]?.toUpperCase()))
  const format = extensions.size === 1 ? extensions.values().next().value : undefined
  return [files.length, other && 'other', format, files.length === 1 ? 'file' : 'files'].filter(Boolean).join(' ')
}

// Only inventoried assets can be covered by a collection. A closer folder
// takes precedence, and an individual label always stays visible.
function groupEntries(assets: string[], labels: Map<string, string>, roots: string[]) {
  const folders = new Set([...labels.keys()].filter(path => path.endsWith('/') && roots.some(root => path.startsWith(root + '/'))))
  const paths: Listing[] = []
  const described: Listing[] = []
  const missing: Listing[] = []
  const collections = new Map<string, string[]>()
  const loose = new Map<string, string[]>()
  const inventory = new Set(assets)
  let unsigned = 0
  for (const path of assets) {
    let dir = dirname(path)
    while (dir !== '.' && !folders.has(dir + '/')) dir = dirname(dir)
    const covered = dir !== '.'
    if (!covered && labels.has(path)) continue
    const group = covered ? collections : loose
    const key = (covered ? dir : dirname(path)) + '/'
    const files = group.get(key) ?? []
    files.push(path)
    group.set(key, files)
    if (!covered) unsigned++
  }
  for (const [path, description] of labels) {
    if (collections.has(path)) continue
    if (inventory.has(path) || /\.(png|jpe?g|webp|svg|gif|ico|pdf|woff2?|ttf|mp[34]|zip)$/i.test(path))
      described.push(listing('File', path, description))
    else paths.push(listing('Path', path, description))
  }
  for (const [folder, files] of collections) {
    const other = files.filter(path => !labels.has(path))
    const detail = ' · ' + quantity(files) + (other.length && other.length < files.length ? ' (' + quantity(other, true) + ')' : '')
    described.push(listing('Folder', folder, labels.get(folder)! + detail))
    for (const path of other) described.push(listing('File', path, '', folder))
  }
  for (const [folder, files] of loose) {
    const fold = files.length > 1 && !labels.has(folder)
    if (fold) missing.push(listing('Folder', folder, quantity(files)))
    for (const path of files) missing.push(listing('File', path, '', fold ? folder : undefined))
  }
  const order = (a: Listing, b: Listing) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  return { paths: paths.sort(order), described: described.sort(order), missing: missing.sort(order), unsigned, folders: loose.size }
}

export async function mapInventory(p: Project, assets: string[]) {
  return groupEntries(assets, await descriptions(p), p.settings.docs.shadow.map(trimDir))
}
