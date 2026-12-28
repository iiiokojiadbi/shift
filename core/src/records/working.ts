import { sourceAccess, workerAccess } from '../documents/access'
import { DIR, GLOSSARY, KNOWLEDGE, NAMES } from '../layout'
import { basename, dirname, fromRoot } from '../paths'
import { ARCHIVE_DB, archiveCall } from '../project/archive'
import type { Project } from '../project/load'
import type { Store } from '../project/store'
import type { AnnotationEntry } from './annotations'
import { agentName, knowledgeFile, recordFile } from './names'
import type { SourceEntry } from './sources'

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
  sources?: SourceEntry[]
  annotations?: AnnotationEntry[]
  hasEntries?: boolean
}

export type MigrationView = {
  format: 'SQLite'
  waiting: number
  pending: number
}

// An archive removed before the first read can return an empty object.
export function workingCall(
  p: Project,
  request: { action: 'working-list'; key: 'records'; session: string },
): Promise<Record<string, never> | WorkingView>
export function workingCall(p: Project, request: { action: 'working-list'; key: 'migration' }): Promise<MigrationView>
export function workingCall(p: Project, request: { action: 'working-list'; session: string; key?: never }): Promise<Current>
export function workingCall(
  p: Project,
  request: { action: 'working-write'; session: string; changes: Current; origin?: Origin },
): Promise<Current>
export function workingCall(p: Project, request: Record<string, unknown>): Promise<unknown> {
  return archiveCall(p, request)
}

function recordView(view: Record<string, never> | WorkingView): view is WorkingView {
  return 'records' in view && Array.isArray(view.annotations)
}

// A project object lives for one operation. Its first record read takes a
// consistent view; revisions fence both later edits and snapshot acceptance.
export class WorkingRecords {
  sources: SourceEntry[] = []
  annotations: AnnotationEntry[] = []
  hasEntries = false
  private readonly excluded: Record<string, string> = {}
  private loaded: Promise<Current> | undefined
  constructor(
    private project: Project,
    readonly disk: Store,
    readonly session: string,
  ) {}

  placeReader() {
    const allowed = sourceAccess(this.project)
    const canRead = workerAccess(this.project)
    return async (paths: string[]) => {
      for (const path of paths) if (!(path === GLOSSARY ? await canRead(path, false) : await allowed([{ path }]))) return false
      return true
    }
  }

  all(): Promise<Current> {
    this.loaded ??= this.disk.exists(`${this.project.root}/${ARCHIVE_DB}`).then(async exists => {
      if (!exists) return {}
      // Read annotation links and working Markdown in one transaction and one process.
      const view = await workingCall(this.project, {
        action: 'working-list',
        session: this.session,
        key: 'records',
      })
      if (recordView(view)) {
        this.annotations = view.annotations ?? []
        this.hasEntries = view.hasEntries === true
        this.sources = Array.isArray(view.sources) ? view.sources : []
        const visible = this.placeReader()
        for (const mark of this.annotations) {
          if (await visible(mark.paths)) continue
          this.excluded[mark.id] = mark.revision
          delete view.records[mark.id]
        }
        this.annotations = this.annotations.filter(row => !this.excluded[row.id])
        this.sources = this.sources.filter(
          row => !this.excluded[agentName(row.path.slice(DIR.length + 1))] || !row.path.startsWith(KNOWLEDGE + '/'),
        )
        return view.records
      }
      if (Object.keys(view).length) throw Error('Reload the matching archive runtime before editing.')
      return {}
    })
    return this.loaded
  }

  // Skill annotations use a separate, permission-checked receipt. The
  // ordinary observer must see the same records before and after admission.
  skillRecords() {
    return new Set(this.annotations.filter(row => row.paths.some(path => path.startsWith('@skills/'))).map(row => this.path(row.id)))
  }

  async revisions() {
    return { ...Object.fromEntries(Object.entries(await this.all()).map(([name, r]) => [name, r.revision])), ...this.excluded }
  }

  path(name: string) {
    return DIR + '/' + recordFile(name)
  }

  key(path: string) {
    const p = fromRoot(this.project.root, path)
    if (!p.startsWith(DIR + '/')) return null
    const file = p.slice(DIR.length + 1)
    if ([NAMES.board, NAMES.letter, NAMES.map, NAMES.decisions, NAMES.glossary].some(name => file === name)) return file
    const name = agentName(file)
    return knowledgeFile(name) === file ? name : null
  }

  saved = new Map<string, string>()
  async put(changes: Current, session = this.session, origin?: Origin) {
    const before = await this.all()
    const updated = await workingCall(this.project, { action: 'working-write', session, changes, origin })
    for (const name of Object.keys(changes)) if (updated[name]) this.saved.set(name, updated[name].revision)
    this.loaded =
      session === this.session
        ? Promise.resolve({ ...before, ...Object.fromEntries(Object.entries(updated).filter(([n]) => Object.hasOwn(changes, n))) })
        : undefined
    return updated
  }

  store(): Store {
    const disk = this.disk
    const entries = async (path: string): Promise<[string, CurrentRecord][]> => {
      const dir = fromRoot(this.project.root, path)
      if (dir !== DIR && dir !== KNOWLEDGE) return []
      return Object.entries(await this.all()).filter(([name]) => dirname(this.path(name)) === dir)
    }
    return {
      ...disk,
      read: async path => {
        const key = this.key(path)
        if (key) return (await this.all())[key]?.text ?? null
        if (dirname(fromRoot(this.project.root, path)) === KNOWLEDGE) return null
        return disk.read(path)
      },
      exists: async (path, mode) => {
        const key = this.key(path)
        if (key) return !!(await this.all())[key]
        if (dirname(fromRoot(this.project.root, path)) === KNOWLEDGE) return false
        return disk.exists(path, mode)
      },
      write: async (path, text, expected) => {
        const key = this.key(path)
        if (!key) return disk.write(path, text, expected)
        const old = (await this.all())[key]
        if (expected !== undefined && (old?.text ?? null) !== expected) throw new Error('Record changed during initialization.')
        await this.put({ [key]: { text, revision: old?.revision ?? '' } })
      },
      list: async (path, kind) => {
        const physical = fromRoot(this.project.root, path) === KNOWLEDGE ? [] : await disk.list(path, kind)
        if (kind !== 'file') return physical
        return [...new Set([...physical, ...(await entries(path)).map(([name]) => basename(this.path(name)))])].sort()
      },
      stamps: async path => {
        const dir = fromRoot(this.project.root, path)
        const result: Record<string, string> = dir === KNOWLEDGE ? {} : await disk.stamps(path)
        if (dir === DIR) for (const name of Object.keys(result)) if (this.key(DIR + '/' + name)) delete result[name]
        for (const [name, entry] of await entries(path)) result[basename(this.path(name))] = entry.revision
        return result
      },
    }
  }
}
