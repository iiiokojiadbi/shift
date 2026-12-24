import { dirname, isInside, normalize } from '../paths'
import { archiveCall, hasArchive } from '../project/archive'
import type { Project } from '../project/load'
import { keepRecordsOut } from '../project/privacy'
import { docRoots } from '../project/settings'
import { excludedDoc, isDoc, projectFileAccess, trimDir } from './access'
import type { ShadowEntry } from './scan'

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

export type Listing = { path: string; text: string; collection?: string; nested?: { folder: string; text: string } }

export function assetLine(path: string) {
  return '- File `' + path + '`'
}

function listing(kind: 'Path' | 'Folder' | 'File', path: string, description = '', collection?: string): Listing {
  const label = kind === 'File' ? assetLine(path) : '- ' + kind + ' `' + path + '`'
  return { path, text: label + (description ? ' — ' + description : ''), collection }
}

type AssetGroup = { folder: string; description?: string; individual: string[]; others: string[] }

// Only configured Shadow roots supply assets. Resolve the nearest collection
// before separating individual exceptions, so each file contributes once.
export async function mapInventory(p: Project, assets: string[]) {
  const labels = await descriptions(p)
  const roots = p.settings.docs.shadow.map(trimDir)
  const folders = new Set([...labels.keys()].filter(path => path.endsWith('/') && roots.some(root => path.startsWith(root + '/'))))
  const groups = new Map<string, AssetGroup>()
  let individual = 0,
    covered = 0,
    unsigned = 0,
    unsignedFolders = 0
  for (const path of assets) {
    let dir = dirname(path)
    while (dir !== '.' && !folders.has(dir + '/')) dir = dirname(dir)
    const folder = (dir === '.' ? dirname(path) : dir) + '/'
    let group = groups.get(folder)
    if (!group) {
      group = { folder, description: folders.has(folder) ? labels.get(folder) : undefined, individual: [], others: [] }
      groups.set(folder, group)
    }
    if (labels.has(path)) {
      group.individual.push(path)
      individual++
    } else {
      if (group.description) covered++
      else {
        if (!group.others.length) unsignedFolders++
        unsigned++
      }
      group.others.push(path)
    }
  }
  return { groups, labels, folders, individual, covered, unsigned, unsignedFolders }
}

type Inventory = Awaited<ReturnType<typeof mapInventory>>

function groupCounts(group: AssetGroup) {
  const own = group.individual.length
  const rest = group.others.length
  return [
    `${own + rest} ${own + rest === 1 ? 'asset' : 'assets'}`,
    `${own} individual`,
    `${rest} ${group.description ? 'covered by folder' : 'undescribed'}`,
  ].join(' · ')
}

export function assetEntries(assets: string[], { groups, labels }: Inventory) {
  const paths: Listing[] = []
  const described: Listing[] = []
  const missing: Listing[] = []
  const files = new Set(assets)
  for (const [path, description] of labels) {
    if (files.has(path) || groups.has(path)) continue
    if (/\.(png|jpe?g|webp|svg|gif|ico|pdf|woff2?|ttf|mp[34]|zip)$/i.test(path)) described.push(listing('File', path, description))
    else paths.push(listing('Path', path, description))
  }
  for (const group of groups.values()) {
    const { folder, description, individual, others } = group
    const named = !!description
    const summary = named || individual.length + others.length > 1
    const rows = named || !others.length ? described : missing
    if (summary) {
      const row = listing('Folder', folder, description)
      row.text += '\n  ' + groupCounts(group)
      rows.push(row)
    }
    for (const path of individual) {
      const row = listing('File', path, labels.get(path))
      if ((named || !others.length) && summary)
        row.nested = { folder, text: '  - `' + path.slice(folder.length) + '` — ' + labels.get(path)! }
      described.push(row)
    }
    for (const path of others) rows.push(listing('File', path, '', summary ? folder : undefined))
  }
  const order = (a: Listing, b: Listing) => {
    const left = a.nested?.folder ?? a.path,
      right = b.nested?.folder ?? b.path
    if (left !== right) return left < right ? -1 : 1
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
  }
  return { paths: paths.sort(order), described: described.sort(order), missing: missing.sort(order) }
}

// Report the whole visible subtree. Filtering and pagination affect only the
// document rows that follow the summary. A child can inherit an outer label.
export async function folderSummary(project: Project, folder: string, documents: ShadowEntry[], assets: string[]) {
  const prefix = folder ? folder + '/' : './'
  const inventory = await mapInventory(project, assets)
  const label = inventory.folders.has(prefix) ? inventory.labels.get(prefix) : undefined
  let described = 0,
    review = 0,
    unavailable = 0
  for (const { shape, hints } of documents) {
    if (!shape) unavailable++
    else if (hints?.reviews?.some(row => !row.title)) review++
    else if (hints?.description) described++
  }
  const lines = [
    prefix + (label ? ' — ' + label : ''),
    '',
    'Documents: ' + documents.length,
    '  Described: ' + described,
    '  Undescribed: ' + (documents.length - described - review - unavailable),
  ]
  if (review) lines.push('  Descriptions to review: ' + review)
  if (unavailable) lines.push('  Unavailable: ' + unavailable)
  lines.push(
    '',
    'Assets: ' + assets.length,
    '  Individual descriptions: ' + inventory.individual,
    '  Covered by folder: ' + inventory.covered,
    '  Undescribed: ' + inventory.unsigned,
  )
  if (assets.length) {
    const formats = new Map<string, number>()
    for (const path of assets) {
      const format = /\.([a-z0-9]{1,12})$/i.exec(path)?.[1]?.toUpperCase() ?? 'Other'
      formats.set(format, (formats.get(format) ?? 0) + 1)
    }
    const sorted = [...formats].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    const list = sorted.slice(0, 10).map(([name, n]) => name + ' ' + n)
    if (sorted.length > 10) list.push('Remaining formats ' + sorted.slice(10).reduce((n, [, count]) => n + count, 0))
    lines.push('', 'Formats: ' + list.join(' · '))
  }
  const nested = []
  for (const group of inventory.groups.values()) {
    if (!group.description || group.folder === prefix) continue
    if (folder && prefix.startsWith(group.folder)) lines.push('Parent collection: ' + group.folder + ' — ' + group.description)
    else nested.push('  ' + group.folder + ' — ' + groupCounts(group))
  }
  if (nested.length) {
    lines.push('', 'Nested collections (included above):', ...nested.slice(0, 10))
    if (nested.length > 10) lines.push('  ' + (nested.length - 10) + ' more')
  }
  return lines.join('\n')
}
