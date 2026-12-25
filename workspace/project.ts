// Bundle the same read paths used by the harnesses for the standalone Bun CLI.
import { createHash, randomUUID } from 'node:crypto'
import { constants, existsSync, statSync } from 'node:fs'
import { link, lstat, open, realpath, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { nodeStore, runArchive, startupPort } from '../adapters/npm/store'
import { guideText, sessionDoctrine, workerContext, type WorkerProfile } from '../core/src/context/instructions'
import { sessionSnapshot } from '../core/src/context/session'
import { contextSizes } from '../core/src/context/sizes'
import { sourceAccess, workerAccess } from '../core/src/documents/access'
import { addressTargets } from '../core/src/documents/addresses'
import { hasManualEntries } from '../core/src/documents/entries'
import { presentedMap } from '../core/src/documents/map-render'
import { archivedKnowledge } from '../core/src/documents/read'
import { shadowIndex, shadowInventory } from '../core/src/documents/scan'
import { join as recordPath, loadProject, type Project, readMapped } from '../core/src/index'
import { BOARD, decisionPaths, GLOSSARY, KNOWLEDGE, LETTER, NAMES, recordName, SETTINGS } from '../core/src/layout'
import { isInside, normalize, stripDotPrefix } from '../core/src/paths'
import { archiveCall, hasArchive, isSaved, readSaved, savedEntries } from '../core/src/project/archive'
import { visibleMap } from '../core/src/project/load'
import { keepRecordsOut } from '../core/src/project/privacy'
import { startupRole } from '../core/src/project/role'
import { parseSettings, projectGlossarySettings } from '../core/src/project/settings'
import { checkGlossary } from '../core/src/records/glossary'
import { agentName, knowledgeFile } from '../core/src/records/names'
import { textCounts } from '../core/src/records/owner-budget'
import { codeMap, type SourceEntry } from '../core/src/records/sources'
import { ownerForSession } from '../core/src/records/validation'
import { fileBlock } from '../core/src/texts/prompts'
import { GUIDE_SECTIONS } from '../core/src/texts/tools'
import { builtInRules } from '../core/src/texts/user'
import type { SupportLevel } from '../core/src/types'
import { mapLabels, mapLinks, type RelatedRows, sessionTargets } from './navigation'
import { workspaceSettings } from './settings'

export { isLinkId } from '../core/src/documents/links'
export { recordName, storageName } from '../core/src/layout'
export { annotationPage, formatAnnotationPage } from '../core/src/records/annotations'
export function knowledgePath(key: string) {
  const name = knowledgeFile(key)
  return name ? '.shift/' + name : key
}
export function sourcePath(input: string) {
  const path = stripDotPrefix(input)
  if (!isInside(path) || normalize(path) !== path || /[\\\0\r\n]|^[a-z]:/i.test(path) || (path.startsWith('case:') && path !== input))
    throw Error('Use a knowledge name, case:ID or a project-relative path.')
  return path
}
export function linkPath(input: string) {
  const path = stripDotPrefix(knowledgePath(input))
  // The link resolver decides whether the document is active and linkable.
  if (!isInside(path) || normalize(path) !== path || /[\\\0\r\n]|^[a-z]:/i.test(path))
    throw Error('Use a knowledge name or a project-relative path, e.g. docs/guide.md.')
  return path
}
export function knowledgeLabel(path: string) {
  if (!path.startsWith('.shift/knowledge/') || !path.endsWith('.md')) return path
  const name = agentName(path.slice(7))
  return knowledgePath(name) === path ? name : path
}
export { hintMentions } from './hint-mentions'
export { parseIdeaChanges } from './idea-input'
export { changeLink, linkView } from './knowledge-links'
export { statusValues } from './options'
export { editRecord, mapAddress } from './record-edit'
export { workspaceSettings }

// CLI processes do not inherit a host's per-thread role. Apply restrictions
// when the launch supplies an explicit Sub profile or a worker terminal.
async function helperTerminal(root: string) {
  return (
    process.env.SHIFT_PROFILE === 'sub' ||
    !!process.env.HC_PARENT?.trim() ||
    (await startupRole(false, undefined, startupPort(root))) === 'worker'
  )
}

export async function checkCaseWriter(root: string) {
  if (await helperTerminal(root)) throw Error('Cases and epics are read-only for helpers. Send proposed changes to the main agent.')
}

const disk = {
  ...nodeStore,
  archive: async (root: string, request: string) => {
    const parent = resolve(import.meta.dirname, '..')
    const bin = existsSync(join(parent, 'archive/cli.mjs')) ? join(parent, 'archive/cli.mjs') : join(parent, 'storage/cli.mjs')
    return runArchive(process.execPath, bin, dirname(bin), root, request)
  },
}
export async function shadowImport(project: Project, revision?: string, cleanup?: 'switch' | 'imported' | 'update' | 'remove') {
  const { docs } = project.settings
  if (!docs.shadow.length && !docs.dirs.length) throw Error('Documentation mapping is off.')
  if (cleanup && cleanup !== 'switch' && !docs.shadow.length) throw Error('Use shadow-cleanup only in Shadow Docs.')
  if (cleanup === 'switch' && !docs.dirs.length) throw Error('Already using Shadow Docs. Preview with sft shadow-cleanup.')
  const preview = docs.shadow.length
    ? project
    : { ...project, settings: { ...project.settings, docs: { ...docs, dirs: [], shadow: docs.dirs } } }
  const paths = Object.keys(await shadowIndex(preview, undefined, 'stamps'))
    .filter(path => path.endsWith('.md'))
    .sort()
  if (!paths.length) throw Error('No eligible project documents. Check the roots and exclusions.')
  if (revision !== undefined) {
    if (!revision) throw Error('Supply the preview revision.')
    const kept = await keepRecordsOut(project, 'history')
    if ('deny' in kept) throw Error(kept.deny)
    if (cleanup) {
      const cache = await keepRecordsOut(project, true)
      if ('deny' in cache) throw Error(cache.deny)
    }
  }
  if (cleanup)
    return archiveCall(project, {
      action: revision ? 'shadow-clean' : 'shadow-clean-preview',
      paths,
      revision,
      state: cleanup,
      expected: { settings: project.settingsText ?? undefined },
    })
  return archiveCall(project, { action: revision ? 'shadow-import' : 'shadow-preview', paths, revision })
}

export async function docsReview(
  project: Project,
  selection?: unknown,
  document?: { path: string; text?: string; section?: string },
  query?: string,
) {
  if (!project.settings.docs.shadow.length) throw Error('Select Shadow Docs first.')
  const visible = await shadowIndex(project, undefined, 'stamps')
  if (document && !Object.hasOwn(visible, document.path)) throw Error('Choose a visible Shadow Docs path.')
  const paths = document ? [document.path] : Object.keys(visible).sort()
  if (selection !== undefined) {
    const kept = await keepRecordsOut(project, 'history')
    if ('deny' in kept) throw Error(kept.deny)
  }
  return archiveCall(project, {
    action: selection === undefined ? 'shadow-review' : 'shadow-confirm',
    paths,
    selection,
    query,
    section: document?.section,
    files: document?.text !== undefined ? { [document.path]: document.text } : undefined,
    expected: { settings: project.settingsText ?? undefined },
  })
}
export { sourceInventory } from '../core/src/records/mechanisms'
export { codeMap }
export { saveSources } from '../core/src/records/sources'
export { checkDocs } from './docs-check'

export async function protectBackup(root: string) {
  const project = await loadProject(disk, root)
  if (project.settings.commit) throw Error('Backup requires internal records')
  const protection = await keepRecordsOut(project)
  if ('deny' in protection) throw Error(protection.deny)
}
export async function workspaceProject(start: string, { exact = false, archive = disk.archive } = {}) {
  if (!statSync(start, { throwIfNoEntry: false })?.isDirectory()) throw Error('Project directory not found')
  for (let path = resolve(start); ; path = dirname(path)) {
    if (existsSync(join(path, '.shift'))) {
      const project = await loadProject({ ...disk, archive }, path)
      if (project.started) return project.settings.enabled && !project.problem ? project : null
    }
    if (exact || dirname(path) === path || existsSync(join(path, '.git'))) return null
  }
}
// Only these single working records have a read-only entry in SHIFT.
// Decisions have their own pages. Never treat a requested record name as a path.
function currentRecords(project: Project) {
  const { files } = project.settings
  return [
    { name: NAMES.shift, path: files.shift },
    { name: NAMES.glossary, path: files.glossary },
    { name: NAMES.board, path: BOARD },
  ]
}

// A configured glossary may coincide with a private record, even through a
// link. Check the file we actually opened before reading any of its contents.
async function currentText(project: Project, path: string) {
  const { root, working } = project
  const visible = (text: string) => (path === project.settings.files.shift ? visibleMap(project, text) : text)
  const privatePaths = [LETTER, ...decisionPaths(project.settings.files)]
  if (privatePaths.some(name => resolve(root, name) === resolve(root, path))) return null
  const glossary = path === project.settings.files.glossary && path !== GLOSSARY
  const key = working?.key(path)
  if (working && key) {
    const saved = (await working.all())[key]
    if (saved) return visible(saved.text)
  }
  try {
    const target = await realpath(join(root, path === BOARD ? (project.store.boardPath ?? BOARD) : path))
    const local = relative(await realpath(root), target)
    if (glossary && local.split(sep).join('/') !== path) return null
    if (isAbsolute(local) || local.startsWith(`..${sep}`) || !/\.(md|markdown)$/i.test(target) || !(await stat(target)).isFile())
      return null
    const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await file.stat({ bigint: true })
      if (!info.isFile() || (glossary && info.nlink !== 1n)) return null
      for (const name of privatePaths) {
        const other = statSync(join(root, name), { bigint: true, throwIfNoEntry: false })
        if (other && info.dev === other.dev && info.ino === other.ino) return null
      }
      return visible(await file.readFile('utf8'))
    } finally {
      await file.close()
    }
  } catch {
    return path === project.settings.files.shift &&
      (project.settings.docs.shadow.length || project.settings.files.always.length || (await hasManualEntries(project)))
      ? ''
      : null
  }
}

async function navigationMap(project: Project, text: string | null, role?: 'main' | 'worker') {
  if (text === null) return { map: '' }
  const { snapshot, assets } = project.settings.docs.shadow.length ? await shadowInventory(project) : {}
  const allowed = role === 'worker' ? workerAccess(project) : undefined
  const related: RelatedRows = {}
  const linkOwners = new Map<number, string>()
  const { text: map, presentation } = await presentedMap(project, text, {
    allowed,
    session: !!role,
    snapshot,
    assets,
    arrow(index, link) {
      related[index] = { path: link.file, section: link.topic }
      if (role && link.section) linkOwners.set(index, link.section)
    },
  })
  if (role && snapshot)
    return {
      map,
      related,
      targets: await sessionTargets(map, snapshot, ids => addressTargets(project, ids, true), presentation?.plan.folded, linkOwners),
    }
  return { map, related, labels: snapshot ? mapLabels(map, snapshot, related) : undefined }
}

// Use the same role projection and framing as the map row in context sizes.
// Never load a historical block or advance a reader's delivery cursor.
export async function startupMap(project: Project, role: 'main' | 'worker') {
  if (role !== 'main' && role !== 'worker') throw Error('Choose --startup main or --startup worker.')
  if (role === 'main' && (await helperTerminal(project.root))) throw Error('Use --startup worker in a helper terminal.')
  // Main proposes updates to Managed contents lists and the stored map.
  // Workers see only the published version until main actually starts.
  const refresh = role === 'main' && !project.settings.docs.shadow.length
  const previewDocuments = new Map<string, string>()
  const store: Project['store'] = {
    ...project.store,
    read: async path => previewDocuments.get(relative(project.root, path).split(sep).join('/')) ?? project.store.read(path),
  }
  const { files } = await sessionSnapshot({ ...project, store, previewDocuments }, { refresh, role })
  const item = files.find(file => file.name === 'map')
  const block = item ? fileBlock(item.path, item.text, item.name) : ''
  const { counts, estimated } = await textCounts(project, [block])
  return { preview: true, role, tokens: counts[0], estimated, map: item?.text ?? '' }
}

// The working store merges archived and loose names. Listing them needs
// neither document discovery nor the contents of each knowledge record.
export async function knowledgeNames(project: Project) {
  const allowed = (await helperTerminal(project.root)) ? workerAccess(project) : undefined
  const names: string[] = []
  for (const file of await project.store.list(join(project.root, KNOWLEDGE), 'file')) {
    if (!file.endsWith('.md')) continue
    const path = KNOWLEDGE + '/' + file
    const name = knowledgeLabel(path)
    if (name === path || (allowed && !(await allowed(path)))) continue
    if (file.includes(':') && !(await archivedKnowledge(project, path))) continue
    names.push(name)
  }
  return names.sort()
}

export async function readableMap(project: Project) {
  const { map, labels, related } = await navigationMap(project, await currentText(project, project.settings.files.shift))
  return mapLinks(map, labels ?? {}, related)
    .map((row, i) => {
      const target = related?.[i]
      if (target) return row.line.replace(/↳ .*$/, () => '↳ ' + knowledgeLabel(target.path) + ' → ' + target.section)
      if (!row.knowledge || !row.path || row.section) return row.line
      return row.line.replace(row.path, () => knowledgeLabel(row.path!))
    })
    .join('\n')
}

async function currentView(project: Project, section: string, key?: string) {
  const records = currentRecords(project)
  const name = section === 'map' ? NAMES.shift : section === 'glossary' ? NAMES.glossary : key
  if (name != null) {
    const item = records.find(record => record.name === recordName(name))
    const text = item ? await currentText(project, item.path) : null
    if (text === null && section === 'records') throw Error('Unknown Shift record. Run sft records to list available names.')
    return name === NAMES.shift && text !== null ? (await presentedMap(project, text, { inventory: true })).text : (text ?? '')
  }
  const texts = await Promise.all(records.map(item => currentText(project, item.path)))
  const available = records.filter((_, index) => texts[index] !== null)
  return section === 'navigation'
    ? {
        ...(await navigationMap(project, texts[0] ?? null)),
        records: available,
        glossaryPath: project.settings.files.glossary,
      }
    : available
}

// Open the same filtered copy measured in the size tree. The regular owner
// editor and navigation keep using the complete project records.
export async function sessionPreview(project: Project, section: 'map' | 'decisions', role: 'main' | 'worker') {
  const map = section === 'map'
  const path = map ? project.settings.files.shift : project.settings.files.owner
  const allowed = role === 'worker' ? workerAccess(project) : undefined
  if (allowed && !(await allowed(path, false))) throw Error('Record unavailable')
  const text = map ? await currentText(project, path) : await project.store.read(recordPath(project.root, path))
  if (map) {
    if (text === null) throw Error('Record unavailable')
    return navigationMap(project, text, role)
  }
  return text === null ? '' : ownerForSession(text, role)
}

// A preview uses only the current settings. It never starts a session or reads its records.
export function instructionPreview({ settings }: Project) {
  const worker = (profile: WorkerProfile) => workerContext(settings, [], profile).observation.doctrine
  const levels = (text: (level: SupportLevel) => string) => ({ 1: text(1), 2: text(2), 3: text(3) })
  return {
    main: levels(level => sessionDoctrine(settings, level).doctrine),
    worker: { read: worker('read'), edit: worker('edit'), context: worker('context') },
    guides: GUIDE_SECTIONS.map(section => {
      const texts = levels(level => guideText(settings, section, level))
      // Most sections, including the upgrade guide, are identical across levels.
      return { section, text: texts[1] === texts[2] && texts[2] === texts[3] ? texts[3] : texts }
    }),
  }
}

export function discardShift(project: Project, id: string, revision: string) {
  if (!isSaved(id) || !revision || typeof revision !== 'string') throw Error('Invalid shift ID')
  return archiveCall(project, { action: 'discard', id, revision })
}

// The archive is for recovery. Only the adapter can say what it prepared at startup.
export async function shiftView(project: Project, id: string, letterOnly: boolean) {
  const entry = await readSaved(project, id, NAMES.letter, 'cleanup')
  if (letterOnly) return { letter: entry.files[NAMES.letter] }
  const { initial, about, state, receipt, cleanup } = entry
  const start = initial
    ? await archiveCall<{ continuation?: string } | null>(project, { action: 'context-start', shift: id, initial }).catch(() => null)
    : null
  return { id, about, state, receipt, cleanup, start }
}

export async function projectView(project: Project, section: string, key?: string, heading?: string, role?: 'worker') {
  const { root } = project
  if (section === 'builtins') return builtInRules
  if (section === 'instructions') return instructionPreview(project)
  if (section === 'code') {
    if (!key) return codeMap(project)
    if (!/^[a-f0-9]{64}$/.test(key)) return null
    const points = await codeMap(project, [], key)
    return points.find(row => row.point === key && row.excerpt) ?? null
  }
  if (section === 'sizes') return contextSizes(project, { role: key === 'worker' ? 'worker' : 'main' })
  if (section === 'settings') return workspaceSettings(root)
  if (section === 'history')
    return key
      ? readSaved(project, key, undefined, 'cleanup')
      : (await savedEntries(project)).map(({ id, state, about }) => ({ id, state, about }))
  if (section === 'document' && key) return readMapped(project, key, heading, role)
  if (section === 'contexts')
    return archiveCall(project, key ? { action: 'context-read', id: key } : { action: 'context-list', limit: 100 })
  const read = (path: string) => project.store.read(recordPath(root, path))
  const { files } = project.settings
  if (section === 'decisions') return (await read(files.owner)) ?? ''
  if (['map', 'navigation', 'glossary', 'records'].includes(section)) return currentView(project, section, key)
  throw Error('Unknown project view')
}

export { recordProblem } from '../core/src/records/validation'
export { addDecision, decisionPage } from './decisions'

// Never overwrite a checkout's glossary. Publishing a copy and selecting it
// are separate guarded operations, so an interruption can be retried safely.
export async function exportGlossary(project: Project, expected?: string) {
  const { root, settings, settingsText, set, store } = project
  const file = NAMES.glossary
  const repair = set.has('files.glossary')
  const unchanged = { selected: settings.files.glossary, changed: false }
  if (repair && settings.files.glossary !== file) return unchanged
  const next = repair ? settingsText! : projectGlossarySettings(settingsText ?? '')
  const parsed = parseSettings(next)
  if (typeof parsed === 'string' || parsed.settings.files.glossary !== file) throw Error('Check the glossary selection.')
  const destination = { ...project, settings: parsed.settings }
  const privateView = { ...project, settings: { ...settings, files: { ...settings.files, glossary: GLOSSARY } } }
  const canSelect = await workerAccess(destination)(file, false)
  const canRead = await workerAccess(privateView)(GLOSSARY, false)
  if (repair && (!canSelect || !canRead)) return unchanged
  if (!canRead) throw Error('Check the private glossary selection.')

  const archived = await hasArchive(project)
  const entries = archived ? await archiveCall<SourceEntry[]>(project, { action: 'source-index' }) : []
  const bindings = entries.filter(row => row.path === GLOSSARY || row.path === file).map(row => [row.id, row.revision])
  const allowed = sourceAccess(project)
  const after = sourceAccess(destination)
  const selected = []
  let losesAccess = false
  for (const row of entries) {
    if (row.path !== GLOSSARY || !(await allowed(row.sources))) continue
    if (!(await after(row.sources))) losesAccess = true
    selected.push(row)
  }
  if (repair && !selected.length) return unchanged
  // A previously selected project file could be a manual choice. Only an
  // explicit revision may attach old checks, and only to an identical copy.
  const retained = repair && !settings.commit ? (await project.working?.all())?.[file]?.text : undefined
  const source = retained ?? (await currentText(project, GLOSSARY))
  if (!source?.trim()) throw Error('No private glossary to export.')
  const problem = checkGlossary(source, file)
  if (problem) throw Error(problem)
  async function regular(path: string) {
    const info = await lstat(join(root, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (info && (!info.isFile() || info.nlink !== 1)) throw Error('Expected independent project files.')
    return info
  }
  await regular(SETTINGS)
  const target = (await regular(file)) ? await archiveCall<string | null>(project, { action: 'glossary-read', file }) : null
  const hiddenSource = 'A source would become private after export. Review the glossary bindings with sft sources before continuing.'
  const collision = selected.some(row => entries.some(other => other.path === file && other.section === row.section))
  const different = (repair || target !== null) && target !== source
  const warning = collision
    ? 'Resolve the conflicting glossary checks before export. Both copies have a binding for the same term.'
    : losesAccess
      ? hiddenSource
      : different
        ? 'GLOSSARY.md already has different content. Resolve the conflict before exporting.'
        : undefined
  const checks = selected.map(row => row.id)
  const revision = createHash('sha256')
    .update(JSON.stringify([root, settingsText, source, target, bindings, checks, warning]))
    .digest('hex')
  if (expected === undefined)
    return {
      ...(repair ? unchanged : { path: file, source }),
      revision,
      conflict: !!warning,
      checks: checks.length,
      ...(warning && { warning }),
      ...(repair && !warning && { action: 'Transfer private checks to the selected glossary with --revision.' }),
    }
  if (expected !== revision) throw Error('Revision conflict. Preview the glossary again.')
  if (warning) throw Error(warning)
  if (!canSelect) throw Error('Check the glossary selection and other shared paths.')
  const fresh = await loadProject(disk, root)
  if (fresh.problem || fresh.settingsText !== settingsText || (!repair && (await currentText(fresh, GLOSSARY)) !== source))
    throw Error('Revision conflict. Preview the glossary again.')
  if (archived) {
    const kept = await keepRecordsOut(fresh, 'history')
    if ('deny' in kept) throw Error(kept.deny)
  }
  if (target === null) {
    const temporary = join(root, `.shift-${randomUUID()}.tmp`)
    await writeFile(temporary, source, { flag: 'wx', mode: 0o600 })
    try {
      await link(temporary, join(root, file))
    } finally {
      await unlink(temporary)
    }
  }
  if (!(await regular(file)) || (await archiveCall(project, { action: 'glossary-read', file })) !== source)
    throw Error('Glossary changed during export.')
  // Creating the file can resolve a previously dangling private alias.
  if (!(await workerAccess(destination)(file, false))) throw Error('Check the glossary selection and other shared paths.')
  const visible = sourceAccess(destination)
  for (const row of selected) if (!(await visible(row.sources))) throw Error(hiddenSource)
  if (archived)
    return archiveCall(project, {
      action: 'glossary-select',
      settings: settingsText,
      source,
      bindings,
      selected: checks,
      repair,
    })
  if (await hasArchive(fresh)) throw Error('Revision conflict. Preview the glossary again.')
  await store.write(join(root, SETTINGS), next, settingsText)
  return { selected: file, changed: true }
}
