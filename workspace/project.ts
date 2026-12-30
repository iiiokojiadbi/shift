// Bundle the same read paths used by the harnesses for the standalone Bun CLI.
import { existsSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { nodeStore, runArchive, startupPort } from '../adapters/npm/store'
import { guideText, sessionDoctrine, workerContext, type WorkerProfile } from '../core/src/context/instructions'
import { sessionSnapshot } from '../core/src/context/session'
import { contextSizes } from '../core/src/context/sizes'
import { sourceAccess, workerAccess } from '../core/src/documents/access'
import { presentedMap } from '../core/src/documents/map-render'
import { shadowIndex, shadowInventory } from '../core/src/documents/scan'
import { join as recordPath, loadProject, type Project, readMapped } from '../core/src/index'
import { BOARD, DECISIONS, GLOSSARY, MAP, NAMES, savedShiftId } from '../core/src/layout'
import { isInside, normalize, stripDotPrefix } from '../core/src/paths'
import { archiveCall, readSaved, savedEntries } from '../core/src/project/archive'
import { keepRecordsOut } from '../core/src/project/privacy'
import { startupRole } from '../core/src/project/role'
import { annotationRows } from '../core/src/records/annotation-reader'
import { type AnnotationSummary, pendingPlace } from '../core/src/records/annotations'
import { textCounts } from '../core/src/records/decision-budget'
import { agentName, knowledgeFile } from '../core/src/records/names'
import { annotationCaption } from '../core/src/records/places'
import { type SkillView, visibleSkill } from '../core/src/records/skills'
import { codeMap } from '../core/src/records/sources'
import { decisionsForSession } from '../core/src/records/validation'
import { readAbout } from '../core/src/shift/about'
import { fileBlock } from '../core/src/texts/prompts'
import { GUIDE_SECTIONS } from '../core/src/texts/tools'
import { builtInRules } from '../core/src/texts/user'
import type { SupportLevel } from '../core/src/types'
import { mapLabels, mapLinks, sessionTargets } from './navigation'
import { workspaceSettings } from './settings'

export { agentName, recordFile } from '../core/src/records/names'
export { annotationGraph } from '../core/src/records/graph'
export { chatId } from '../core/src/records/chat'
export { readDocuments } from '../core/src/tools/shift-read'
export { annotationPage, formatAnnotationPage } from '../core/src/records/annotations'
export function knowledgePath(key: string) {
  const name = knowledgeFile(key)
  if (name) return '.shift/' + name
  const path = stripDotPrefix(key)
  if (/^\.shift\/annotations\//i.test(path) || (!path.includes('/') && path.includes(':') && !path.startsWith('case:')))
    throw Error('Use an annotation ID from sft annotations or a project-relative path.')
  return key
}
export function sourcePath(input: string) {
  const path = stripDotPrefix(input)
  if (!isInside(path) || normalize(path) !== path || /[\\\0\r\n]|^[a-z]:/i.test(path) || (path.startsWith('case:') && path !== input))
    throw Error('Use an annotation ID, case:ID or a project-relative path.')
  return path
}
export function knowledgeLabel(path: string) {
  if (path === GLOSSARY) return 'glossary'
  if (!path.startsWith('.shift/annotations/') || !path.endsWith('.md')) return path
  const name = agentName(path.slice(7))
  return knowledgeFile(name) === path.slice(7) ? name : path
}
export { hintMentions } from './hint-mentions'
export { parseIdeaChanges } from './idea-input'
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

export async function checkBindingWriter(root: string) {
  if (await helperTerminal(root)) throw Error('Only main can change shared connections.')
}

export async function skillNotes(file: string, input?: object, revision?: string) {
  if (await helperTerminal(process.cwd())) throw Error('Use the confirmed skill list for this session.')
  return JSON.parse(await disk.archive(process.cwd(), JSON.stringify({ action: 'global-note', file: resolve(file), input, revision })))
}

// Give this owner request its own catalog. It never enters any host's
// skill selection, project map or delivery receipts.
async function ownerProject(project: Project): Promise<Project> {
  const selection = await archiveCall<Pick<SkillView, 'skills' | 'index'>>(project, { action: 'owner-skills' })
  return { ...project, skills: { ...selection, withheld: new Set() } }
}

function skillSummary(p: Project, row: Pick<AnnotationSummary, 'id' | 'revision' | 'places'>, caption: string) {
  const targets = row.places.flatMap(place => {
    const skill = visibleSkill(p, place.path)
    if (!skill) return []
    const file = place.path.split('/').slice(2).join('/')
    const selection =
      place.section ?? place.symbol ?? place.pointer ?? place.currentLines ?? (place.state === 'route' ? place.lines : undefined)
    return [{ skill: skill.name, target: [file, selection].filter(Boolean).join(' → ') }]
  })
  const first = targets[0]
  if (!first) return
  return {
    id: row.id,
    revision: row.revision,
    skill: first.skill,
    targets,
    title: caption.split(' — ')[0] || first.target,
    review: row.places.some(pendingPlace),
  }
}

export async function skillView(project: Project, id?: string, revision?: string) {
  const p = await ownerProject(project)
  if (id !== undefined) {
    if (!/^G?#[1-9]\d*$/.test(id) || !revision) return null
    const [row] = await annotationRows(p, { projection: 'full', filter: { annotation: id, skills: true } })
    if (!row || row.revision !== revision) return null
    // The skill can change without rewriting its annotation.
    const skill = skillSummary(p, row, annotationCaption(row.text))
    return skill ? { text: row.text, skill } : null
  }
  if (!p.skills?.skills.length) return { rows: [] }
  const notes = await annotationRows(p, { projection: 'summary', filter: { skills: true } })
  return { rows: notes.map(row => skillSummary(p, row, row.caption)).filter(Boolean) }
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
export async function docsReview(project: Project, selection?: unknown, document?: { path: string; text?: string }, query?: string) {
  if (!project.settings.docs.sources.length) throw Error('Select Shadow Docs first.')
  const visible = await shadowIndex(project, undefined, 'stamps')
  if (document && !Object.hasOwn(visible, document.path)) throw Error('Choose a visible Shadow Docs path.')
  const paths = document ? [document.path] : Object.keys(visible).sort()
  if (selection !== undefined) {
    const kept = await keepRecordsOut(project)
    if ('deny' in kept) throw Error(kept.deny)
  }
  return archiveCall(project, {
    action: selection === undefined ? 'shadow-review' : 'shadow-confirm',
    paths,
    selection,
    query,
    files: document?.text !== undefined ? { [document.path]: document.text } : undefined,
    expected: { settings: project.settingsText ?? undefined },
  })
}
export { sourceInventory } from '../core/src/records/read-notice'
export { codeMap }
export { existingBinding, saveSources, sourceQueue } from '../core/src/records/sources'
export { checkDocs } from './docs-check'

export async function protectBackup(root: string) {
  const project = await loadProject(disk, root)

  const protection = await keepRecordsOut(project)
  if ('deny' in protection) throw Error(protection.deny)
}
export async function workspaceProject(start: string, { exact = false, archive = disk.archive, reportProblem = false } = {}) {
  if (!statSync(start, { throwIfNoEntry: false })?.isDirectory()) throw Error('Project directory not found')
  for (let path = resolve(start); ; path = dirname(path)) {
    if (existsSync(join(path, '.shift'))) {
      // A web request is bound to a single registered archive. Only the local CLI
      // can follow the owner's chat configuration from here.
      const store = archive === disk.archive ? disk : { ...disk, archive, globalChat: undefined }
      const project = await loadProject(store, path)
      if (project.problem && reportProblem) throw Error(project.problem)
      if (project.started) return project.settings.enabled && !project.problem ? project : null
    }
    if (exact || dirname(path) === path || existsSync(join(path, '.git'))) return null
  }
}
// Only these single working records have a read-only entry in SHIFT.
// Decisions have their own pages. Never treat a requested record name as a path.
function currentRecords(_project: Project) {
  return [
    { name: NAMES.map, path: MAP },
    { name: NAMES.glossary, path: GLOSSARY },
    { name: NAMES.board, path: BOARD },
  ]
}

async function currentText(project: Project, path: string) {
  const key = project.working?.key(path)
  if (!key || key === NAMES.decisions || key === NAMES.letter) return null
  return (await project.working!.get(key))?.text ?? (key === NAMES.map ? '' : null)
}

async function navigationMap(project: Project, text: string | null, role?: 'main' | 'worker') {
  if (text === null) return { map: '' }
  const { snapshot, assets } = project.settings.docs.sources.length ? await shadowInventory(project) : {}
  const allowed = role === 'worker' ? workerAccess(project) : undefined
  const { text: map } = await presentedMap(project, text, {
    allowed,
    session: !!role,
    snapshot,
    assets,
    inventory: true,
  })
  if (role && snapshot)
    return {
      map,
      targets: sessionTargets(map, snapshot),
    }
  return { map, labels: snapshot ? mapLabels(map, snapshot) : undefined }
}

// Use the same role projection and framing as the map row in context sizes.
// Never load a historical block or advance a reader's delivery cursor.
export async function startupMap(project: Project, role: 'main' | 'worker') {
  if (role !== 'main' && role !== 'worker') throw Error('Choose --startup main or --startup worker.')
  if (role === 'main' && (await helperTerminal(project.root))) throw Error('Use --startup worker in a helper terminal.')
  const { files } = await sessionSnapshot(project, { refresh: false, role })
  const item = files.find(file => file.name === 'map')
  const block = item ? fileBlock(item.path, item.text, item.name) : ''
  const { counts, estimated } = await textCounts(project, [block])
  return { preview: true, role, tokens: counts[0], estimated, map: item?.text ?? '' }
}

export async function readableMap(project: Project, fullHeadings = false) {
  const { map, labels } = await navigationMap(project, await currentText(project, MAP))
  return mapLinks(map, fullHeadings ? {} : labels)
    .map(row => row.line)
    .join('\n')
}

async function currentView(project: Project, section: string, key?: string) {
  const records = currentRecords(project)
  const name = section === 'map' ? NAMES.map : section === 'glossary' ? NAMES.glossary : key
  if (name != null) {
    const item = records.find(record => record.name === name)
    const text = item ? await currentText(project, item.path) : null
    if (text === null && section === 'records') throw Error('Unknown Shift record. Run sft records to list available names.')
    return name === NAMES.map && text !== null ? (await presentedMap(project, text, { inventory: true })).text : (text ?? '')
  }
  const texts = await Promise.all(records.map(item => currentText(project, item.path)))
  const available = records.filter((_, index) => texts[index] !== null)
  return section === 'navigation'
    ? {
        ...(await navigationMap(project, texts[0] ?? null)),
        records: available,
        glossaryPath: GLOSSARY,
      }
    : available
}

// Open the same filtered copy measured in the size tree. The regular owner
// editor and navigation keep using the complete project records.
export async function sessionPreview(project: Project, section: 'map' | 'decisions', role: 'main' | 'worker') {
  const map = section === 'map'
  const path = map ? MAP : DECISIONS
  const allowed = role === 'worker' ? workerAccess(project) : undefined
  if (allowed && !(await allowed(path, false))) throw Error('Record unavailable')
  const text = map ? await currentText(project, path) : await project.store.read(recordPath(project.root, path))
  if (map) {
    if (text === null) throw Error('Record unavailable')
    return navigationMap(project, text, role)
  }
  return text === null ? '' : decisionsForSession(text, role)
}

// A preview uses only the current settings. It never starts a session or reads its records.
export function instructionPreview({ settings }: Project) {
  const worker = (profile: WorkerProfile) => workerContext(settings, [], profile).observation.doctrine
  const levels = (text: (level: SupportLevel) => string) => ({ 1: text(1), 2: text(2) })
  return {
    main: levels(level => sessionDoctrine(settings, level).doctrine),
    worker: { read: worker('read'), edit: worker('edit'), context: worker('context') },
    guides: GUIDE_SECTIONS.map(section => {
      const texts = levels(level => guideText(settings, section, level))
      // Most sections, including the upgrade guide, are identical across levels.
      return { section, text: texts[1] === texts[2] ? texts[2] : texts }
    }),
  }
}

export { shiftLabel } from '../core/src/layout'

function historyKey(label: string) {
  const id = savedShiftId(label)
  if (!id) throw Error('Invalid shift ID')
  return id
}

export function discardShift(project: Project, label: string, revision: string) {
  const id = historyKey(label)
  if (!revision || typeof revision !== 'string') throw Error('Invalid shift ID')
  return archiveCall(project, { action: 'discard', id, revision })
}

// The archive is for recovery. Only the adapter can say what it prepared at startup.
export async function shiftView(project: Project, label: string, letterOnly: boolean) {
  const id = historyKey(label)
  if (letterOnly) {
    const owner = await ownerProject(project).catch(() => project)
    const entry = await readSaved(owner, id, NAMES.letter, 'activity')
    const stats = entry.activity
    const letter = entry.files[NAMES.letter]
    if (!stats) return { letter }
    const notes = stats.notes.flatMap(note => {
      const text = entry.files[note.id]
      return text === undefined ? [] : [{ ...note, title: annotationCaption(text).split(' — ')[0] }]
    })
    const allowed = sourceAccess(owner)
    const paths = []
    for (const file of stats.paths) if (await allowed([file])) paths.push(file)
    return { letter, activity: { ...stats, notes, paths } }
  }
  const entry = await readSaved(project, id, NAMES.letter, 'cleanup')
  const { initial, about, state, receipt, cleanup } = entry
  // A native snapshot records the source at the cut. It makes no claim
  // about the exact input the host later prepared.
  if (readAbout(about).after === 'native') return { id, about, state, letter: entry.files[NAMES.letter] }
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
      ? readSaved(project, historyKey(key), undefined, 'cleanup')
      : (await savedEntries(project, { key: 'activity' })).map(({ id, state, about, stats }) => ({
          id,
          state,
          about,
          ...(stats && { stats }),
        }))
  if (section === 'document' && key) return readMapped(project, key, heading, role)
  if (section === 'contexts')
    return archiveCall(project, key ? { action: 'context-read', id: key } : { action: 'context-list', limit: 100 })
  const read = (path: string) => project.store.read(recordPath(root, path))
  if (section === 'decisions') return (await read(DECISIONS)) ?? ''
  if (['map', 'navigation', 'glossary', 'records'].includes(section)) return currentView(project, section, key)
  throw Error('Unknown project view')
}

export { recordProblem } from '../core/src/records/validation'
export { addDecision, decisionPage } from './decisions'
