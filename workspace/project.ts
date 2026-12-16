// Bundle the same read paths used by the harnesses for the standalone Bun CLI.
import { execFile } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { nodeStore } from '../adapters/npm/store'
import { presentedMap, workerAccess } from '../core/src/docs'
import { join as recordPath, loadProject, type Project, readMapped } from '../core/src/index'
import { BOARD, LETTER, NAMES, OWNER, recordName } from '../core/src/layout'
import { keepRecordsOut } from '../core/src/privacy'
import { visibleMap } from '../core/src/project'
import { ownerForSession } from '../core/src/records'
import { archiveCall, isSaved, readSaved, savedEntries } from '../core/src/saved'
import { contextSizes } from '../core/src/sizes'
import { workspaceSettings } from './settings'

export { parseIdeaChanges } from './idea-input'
export { changeLink, linkView } from './knowledge-links'
export { statusValues } from './options'
export { editRecord } from './record-edit'
export { workspaceSettings }

const disk = {
  ...nodeStore,
  archive: async (root: string, request: string) => {
    const parent = resolve(import.meta.dirname, '..')
    const bin = existsSync(join(parent, 'archive/cli.mjs')) ? join(parent, 'archive/cli.mjs') : join(parent, 'runtime/archive/cli.mjs')
    const proc = promisify(execFile)(process.execPath, ['--no-env-file', '--no-install', bin, join(root, '.shift/history.db')], {
      cwd: dirname(bin),
      timeout: 150000,
      maxBuffer: 64 * 1024 * 1024,
    })
    proc.child.stdin?.on('error', () => {})
    proc.child.stdin?.end(request)
    return (await proc).stdout
  },
}
export async function protectBackup(root: string) {
  const project = await loadProject(disk, root)
  if (project.settings.commit) throw Error('Backup requires internal records')
  const protection = await keepRecordsOut(project)
  if ('deny' in protection) throw Error(protection.deny)
}
export async function workspaceProject(start: string, { exact = false } = {}) {
  if (!statSync(start, { throwIfNoEntry: false })?.isDirectory()) throw Error('Project directory not found')
  for (let path = resolve(start); ; path = dirname(path)) {
    if (existsSync(join(path, '.shift'))) {
      const project = await loadProject(disk, path)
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
  const privatePaths = [LETTER, OWNER, project.settings.files.owner]
  if (privatePaths.some(name => resolve(root, name) === resolve(root, path))) return null
  const key = working?.key(path)
  if (working && key) {
    const saved = (await working.all())[key]
    if (saved) return visible(saved.text)
  }
  try {
    const target = await realpath(join(root, path === BOARD ? (project.store.boardPath ?? BOARD) : path))
    const local = relative(await realpath(root), target)
    if (isAbsolute(local) || local.startsWith(`..${sep}`) || !/\.(md|markdown)$/i.test(target) || !(await stat(target)).isFile())
      return null
    const file = await open(target, 'r')
    try {
      const info = await file.stat({ bigint: true })
      if (!info.isFile()) return null
      for (const name of privatePaths) {
        const other = statSync(join(root, name), { bigint: true, throwIfNoEntry: false })
        if (other && info.dev === other.dev && info.ino === other.ino) return null
      }
      return visible(await file.readFile('utf8'))
    } finally {
      await file.close()
    }
  } catch {
    return path === project.settings.files.shift && project.settings.docs.shadow.length ? '' : null
  }
}

async function currentView(project: Project, section: string, key?: string) {
  const records = currentRecords(project)
  const name = section === 'map' ? NAMES.shift : section === 'glossary' ? NAMES.glossary : key
  if (name != null) {
    const item = records.find(record => record.name === recordName(name))
    const text = item ? await currentText(project, item.path) : null
    if (text === null && section === 'records') throw Error('Unknown Shift record. Run sft records to list available names.')
    return name === NAMES.shift && text !== null ? presentedMap(project, text) : (text ?? '')
  }
  const texts = await Promise.all(records.map(item => currentText(project, item.path)))
  const available = records.filter((_, index) => texts[index] !== null)
  return section === 'navigation'
    ? {
        map: texts[0] != null ? await presentedMap(project, texts[0]) : '',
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
  if (text === null) throw Error('Record unavailable')
  return map ? presentedMap(project, text, allowed, true) : ownerForSession(text, role)
}

export function discardShift(project: Project, id: string, revision: string) {
  if (!isSaved(id) || !revision || typeof revision !== 'string') throw Error('Invalid shift ID')
  return archiveCall(project, { action: 'discard', id, revision })
}

export async function projectView(project: Project, section: string, key?: string, heading?: string) {
  const { root } = project
  if (section === 'sizes') return contextSizes(project, { role: key === 'worker' ? 'worker' : 'main' })
  if (section === 'settings') return workspaceSettings(root)
  if (section === 'history')
    return key
      ? readSaved(project, key, undefined, 'cleanup')
      : (await savedEntries(project)).map(({ id, state, about }) => ({ id, state, about }))
  if (section === 'document' && key) return readMapped(project, key, heading)
  if (section === 'contexts')
    return JSON.parse(
      await disk.archive(root, JSON.stringify(key ? { action: 'context-read', id: key } : { action: 'context-list', limit: 100 })),
    )
  const read = (path: string) => project.store.read(recordPath(root, path))
  const { files } = project.settings
  if (section === 'decisions') return (await read(files.owner)) ?? ''
  if (['map', 'navigation', 'glossary', 'records'].includes(section)) return currentView(project, section, key)
  throw Error('Unknown project view')
}

export { recordProblem } from '../core/src/records'
export { addDecision, decisionPage } from './decisions'
