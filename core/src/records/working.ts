import type { KnowledgeLink } from '../documents/links'
import { BOARD, DIR, GLOSSARY, KNOWLEDGE, LEGACY_USER, LETTER, logicalRecords, NAMES, OWNER, SHIFT_FILE, storageName } from '../layout'
import { basename, dirname, fromRoot } from '../paths'
import { ARCHIVE_DB, archiveCall } from '../project/archive'
import type { Project } from '../project/load'
import type { Store } from '../project/store'
import type { AnnotationEntry } from './annotations'
import type { SourceEntry } from './sources'
import { ownerRevisionProblem, recordProblem } from './validation'

export type CurrentRecord = { revision: string; text: string; previous?: string; origin?: string }

// Match the whole observed transition. A last writer alone cannot explain skipped revisions.
export async function sourceOf(project: Project, path: string, previous: string, current: string) {
  const key = project.working?.key(path)
  if (!key || !current) return ''
  const record = (await project.working?.all())?.[key]
  if (record?.revision !== current || record.previous !== previous) return ''
  switch (record.origin) {
    case 'Web':
      return ' via Web'
    case 'CLI':
      return ' via CLI'
    case 'Worker':
      return ' by Worker'
    case 'Main':
      return ' by Main'
    default:
      return ''
  }
}
type Current = Record<string, CurrentRecord>
type Origin = 'Main' | 'Worker' | 'Web' | 'CLI'
type WorkingView = {
  records: Current
  links: KnowledgeLink[]
  upgrade?: boolean
  sources?: SourceEntry[]
  annotations?: AnnotationEntry[]
  hasEntries?: boolean
}

export type MigrationView = {
  format: 'SQLite'
  converted: boolean
  records: Record<string, CurrentRecord>
  waiting: number
  pending: number
}

// Each request determines its response. Older archives return just the records
// for a linked view, and an absent archive can return an empty object.
export function workingCall(
  p: Project,
  request: { action: 'working-list'; key: 'with-links'; session: string },
): Promise<Current | WorkingView>
export function workingCall(p: Project, request: { action: 'working-list'; key: 'migration' }): Promise<MigrationView>
export function workingCall(p: Project, request: { action: 'working-list'; key: 'upgrade' }): Promise<boolean>
export function workingCall(p: Project, request: { action: 'working-list'; session: string; key?: never }): Promise<Current>
export function workingCall(
  p: Project,
  request: { action: 'working-write'; session: string; changes: Current; origin?: Origin },
): Promise<Current>
export function workingCall(p: Project, request: { action: 'working-delete'; file: string; revision: string }): Promise<string>
export function workingCall(p: Project, request: Record<string, unknown>): Promise<unknown> {
  return archiveCall(p, request)
}

function linkedView(view: Current | WorkingView): view is WorkingView {
  return 'records' in view && Array.isArray(view.links)
}

const names: string[] = [BOARD, LETTER, OWNER, GLOSSARY, SHIFT_FILE]
const fileKeys: Record<string, 'owner' | 'glossary'> = {
  [OWNER]: 'owner',
  [GLOSSARY]: 'glossary',
} as const

// A project object lives for one operation. Its first record read takes a
// consistent view; revisions fence both later edits and snapshot acceptance.
export class WorkingRecords {
  links: KnowledgeLink[] = []
  sources: SourceEntry[] = []
  annotations: AnnotationEntry[] = []
  hasEntries = false
  upgrade = false
  private loaded: Promise<Current> | undefined
  constructor(
    private project: Project,
    readonly disk: Store,
    readonly session: string,
  ) {}

  all(): Promise<Current> {
    this.loaded ??= this.disk.exists(`${this.project.root}/${ARCHIVE_DB}`).then(async exists => {
      if (!exists) return {}
      // Read private links and working Markdown in one transaction and one process.
      const view = await workingCall(this.project, {
        action: 'working-list',
        session: this.session,
        key: 'with-links',
      })
      if (linkedView(view)) {
        this.links = view.links
        this.annotations = view.annotations ?? []
        this.hasEntries = view.hasEntries === true
        this.sources = Array.isArray(view.sources) ? view.sources : []
        this.upgrade = view.upgrade === true
        return logicalRecords(view.records)
      }
      return logicalRecords(view)
    })
    return this.loaded
  }

  async revisions() {
    return Object.fromEntries(Object.entries(await this.all()).map(([name, r]) => [storageName(name), r.revision]))
  }

  path(name: string) {
    return name === NAMES.owner && !this.project.set.has('files.owner') ? this.project.settings.files.owner : `${DIR}/${name}`
  }

  key(path: string) {
    const p = fromRoot(this.project.root, path)
    const matches = (configured: string) =>
      configured === p || (p === BOARD && configured === this.disk.boardPath) || (p === OWNER && configured === this.disk.userPath)
    if (this.project.settings.commit || this.project.settings.files.always.some(matches)) return null
    for (const key of ['owner', 'glossary'] as const) {
      if (this.project.set.has(`files.${key}`) && matches(this.project.settings.files[key])) return null
    }
    if (p === LEGACY_USER && this.path(NAMES.owner) === p) return NAMES.owner
    const key = fileKeys[p]
    if (key && (this.project.set.has(`files.${key}`) || this.project.settings.files[key] !== p)) return null
    if (
      !names.includes(p) &&
      !(dirname(p) === KNOWLEDGE && !basename(p).includes('\\') && basename(p).endsWith('.md') && basename(p).length > 3)
    )
      return null
    return p.slice(DIR.length + 1)
  }

  saved = new Map<string, string>()
  async put(changes: Current, session = this.session, origin?: Origin) {
    const before = await this.all()
    const stored = Object.fromEntries(Object.entries(changes).map(([name, value]) => [storageName(name), value]))
    const updated = logicalRecords(await workingCall(this.project, { action: 'working-write', session, changes: stored, origin }))
    for (const name of Object.keys(changes)) if (updated[name]) this.saved.set(name, updated[name].revision)
    this.loaded =
      session === this.session
        ? Promise.resolve({ ...before, ...Object.fromEntries(Object.entries(updated).filter(([n]) => Object.hasOwn(changes, n))) })
        : undefined
    return updated
  }

  async remove(file: string, revision: string) {
    await workingCall(this.project, { action: 'working-delete', file, revision })
    this.loaded = undefined
  }

  async importFiles() {
    const { root } = this.project
    const paths = [
      ...names.map(path => (path === OWNER ? this.path(NAMES.owner) : path)),
      ...(await this.disk.list(`${root}/${KNOWLEDGE}`, 'file')).map(n => `${KNOWLEDGE}/${n}`),
    ]
    const current = logicalRecords(await workingCall(this.project, { action: 'working-list', session: '' }))
    const changes: Current = {}
    for (const path of paths) {
      const name = this.key(path)
      if (!name || current[name] || !(await this.disk.exists(`${root}/${path}`))) continue
      const text = await this.disk.read(`${root}/${path}`)
      if (text === null) throw new Error(`Cannot import ${path}; existing file is unreadable.`)
      const problem = recordProblem(name, text, true) ?? (name === NAMES.owner ? await ownerRevisionProblem(this.project, text) : null)
      if (problem) throw new Error(`Cannot import ${path}: ${problem}`)
      changes[name] = { text, revision: '' }
    }
    if (Object.keys(changes).length) await this.put(changes, '')
    return Object.keys(changes)
  }

  store(): Store {
    const disk = this.disk
    const entries = async (path: string): Promise<[string, CurrentRecord][]> => {
      const dir = fromRoot(this.project.root, path)
      if (dir !== DIR && dir !== KNOWLEDGE) return []
      return Object.entries(await this.all()).filter(([n]) => dirname(`${DIR}/${n}`) === dir && this.key(this.path(n)))
    }
    return {
      ...disk,
      read: async path => {
        const key = this.key(path)
        return (key && (await this.all())[key]?.text) ?? disk.read(path)
      },
      exists: async (path, mode) => {
        const key = this.key(path)
        return !!(key && (await this.all())[key]) || (await disk.exists(path, mode))
      },
      write: async (path, text, expected) => {
        const key = this.key(path)
        if (!key) return disk.write(path, text, expected)
        const old = (await this.all())[key]
        // Existing loose files remain editable until an explicit import.
        if (!old && (await disk.exists(path))) return disk.write(path, text, expected)
        if (expected !== undefined && (old?.text ?? null) !== expected) throw new Error('Record changed during initialization.')
        await this.put({ [key]: { text, revision: old?.revision ?? '' } })
      },
      list: async (path, kind) => {
        const physical = await disk.list(path, kind)
        if (kind !== 'file') return physical
        return [...new Set([...physical, ...(await entries(path)).map(([name]) => basename(this.path(name)))])].sort()
      },
      stamps: async path => {
        const result = await disk.stamps(path)
        for (const [name, entry] of await entries(path)) result[basename(this.path(name))] = entry.revision
        return result
      },
    }
  }
}
