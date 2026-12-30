import type { OutlinePrint } from '../documents/shadow'
import { DIR, KNOWLEDGE, NAMES } from '../layout'
import { basename, dirname, fromRoot } from '../paths'
import { ARCHIVE_DB, archiveCall } from '../project/archive'
import type { Project } from '../project/load'
import type { Store } from '../project/store'
import { placeReader, visibleAnnotations } from './annotation-reader'
import type { AnnotationEntry } from './annotations'
import { agentName, knowledgeFile, recordFile } from './names'
import type { SourceEntry } from './sources'

export type CurrentRecord = { revision: string; text: string; previous?: string; origin?: string }

// Match the whole observed transition. A last writer alone cannot explain skipped revisions.
export async function sourceOf(project: Project, path: string, previous: string, current: string) {
  const key = project.working?.key(path)
  if (!key || !current) return ''
  const record = await project.working?.get(key)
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
  annotations: AnnotationEntry[]
  hasEntries?: boolean
}

export type MigrationView = {
  format: 'SQLite'
  waiting: number
  pending: number
}

// An archive removed before the first read can return an empty object.
export function workingCall(p: Project, request: { action: 'working-list'; key: 'records'; session: string }): Promise<Partial<WorkingView>>
export function workingCall(p: Project, request: { action: 'working-list'; key: 'migration' }): Promise<MigrationView>
export function workingCall(p: Project, request: { action: 'working-list'; session: string; key?: never }): Promise<Current>
export function workingCall(
  p: Project,
  request: { action: 'working-write'; session: string; changes: Current; origin?: Origin; channel?: string | undefined },
): Promise<Current>
export function workingCall(p: Project, request: Record<string, unknown>): Promise<unknown> {
  return archiveCall(p, request)
}

function recordView(view: Partial<WorkingView>): WorkingView {
  if (!Object.keys(view).length) return { records: {}, annotations: [] }
  const { records, annotations } = view
  if (!records || !Array.isArray(annotations) || Object.keys(records).some(name => name.startsWith('#')))
    throw Error('Reload the matching archive runtime before editing.')
  return { ...view, records, annotations }
}

type WorkingSnapshot = {
  current: () => boolean
  records: Current
  headers: Record<string, { revision: string }>
  marks: Map<string, AnnotationEntry>
  excluded: Record<string, string>
  sources: SourceEntry[]
  hasEntries: boolean
  bodies: Map<string, Promise<CurrentRecord>>
  outlines?: Promise<Record<string, OutlinePrint>>
}

function checked(view: WorkingSnapshot) {
  if (!view.current()) throw Error('Record access changed. Read the current selection again.')
  return view
}

// A project object lives for one operation. Its first record read takes a
// consistent view; revisions fence both later edits and snapshot acceptance.
export class WorkingRecords {
  private cache?: { skills: Project['skills']; view: Promise<WorkingSnapshot> }
  private entryAdded = false
  constructor(
    private project: Project,
    readonly disk: Store,
    readonly session: string,
  ) {}

  placeReader(view = this.project) {
    return placeReader(view)
  }

  // Never publish an old read or write into a new catalog. Each operation
  // keeps its own view, including the promises for its selected articles.
  private async snapshot() {
    const skills = this.project.skills
    if (!this.cache || this.cache.skills !== skills) {
      const view = this.load({ ...this.project, skills }, () => this.cache?.view === view && this.project.skills === skills)
      this.cache = { skills, view }
    }
    return checked(await this.cache.view)
  }

  private async load(project: Project, current: () => boolean): Promise<WorkingSnapshot> {
    const view = (await this.disk.exists(`${project.root}/${ARCHIVE_DB}`))
      ? await workingCall(project, { action: 'working-list', session: this.session, key: 'records' })
      : {}
    const { records, annotations, sources = [], hasEntries = false } = recordView(view)
    const withheld = new Set<string>()
    const visible = await visibleAnnotations(project, annotations, withheld)
    const headers: Record<string, { revision: string }> = Object.create(null)
    for (const [name, row] of Object.entries(records)) headers[name] = { revision: row.revision }
    for (const { id, revision } of visible) headers[id] = { revision }
    return {
      current,
      records,
      headers,
      hasEntries,
      marks: new Map(visible.map(row => [row.id, row])),
      excluded: Object.fromEntries(annotations.filter(mark => withheld.has(mark.id)).map(mark => [mark.id, mark.revision])),
      sources: sources.filter(row => !row.path.startsWith(KNOWLEDGE + '/') || !withheld.has(agentName(row.path.slice(DIR.length + 1)))),
      bodies: new Map(),
    }
  }

  async index() {
    return [...(await this.snapshot()).marks.values()]
  }

  async headers() {
    return (await this.snapshot()).headers
  }

  async sources() {
    return (await this.snapshot()).sources
  }

  addedEntry() {
    this.entryAdded = true
  }

  async hasEntries() {
    return this.entryAdded || (await this.snapshot()).hasEntries
  }

  async outline(path: string) {
    const key = this.key(path)
    if (!key?.startsWith('#')) return
    const view = await this.snapshot()
    if (!view.marks.has(key)) return
    view.outlines ??= archiveCall(this.project, {
      action: 'annotation-report',
      projection: 'outlines',
      shadow: !!this.project.settings.docs.sources.length,
      settings: this.project.settingsText,
      selected: [...view.marks.values()],
    })
    const outlines = await view.outlines
    checked(view)
    return outlines[key]
  }

  private loadBodies(view: WorkingSnapshot, selected: AnnotationEntry[]) {
    const missing = selected.filter(row => !view.bodies.has(row.id))
    if (!missing.length) return
    const batch = archiveCall<Current>(this.project, {
      action: 'annotation-report',
      projection: 'records',
      settings: this.project.settingsText,
      selected: missing,
    })
    for (const { id, revision } of missing)
      view.bodies.set(
        id,
        batch.then(records => {
          checked(view)
          if (records[id]?.revision !== revision) throw Error('Annotation or evidence changed.')
          return records[id]!
        }),
      )
  }

  async get(name: string): Promise<CurrentRecord | undefined> {
    const view = await this.snapshot()
    if (!name.startsWith('#')) return view.records[name]
    const item = view.marks.get(name)
    if (!item) return
    this.loadBodies(view, [item])
    return view.bodies.get(name)
  }

  async preload(paths: string[]) {
    const names = paths.filter(path => path.startsWith(KNOWLEDGE + '/')).map(path => this.key(path))
    if (!names.length) return
    const view = await this.snapshot()
    const selected = names.flatMap(name => (name && view.marks.has(name) ? [view.marks.get(name)!] : []))
    const missing = selected.filter(row => !view.bodies.has(row.id))
    this.loadBodies(view, missing)
    try {
      await Promise.all(selected.map(row => view.bodies.get(row.id)!))
    } catch (error) {
      // A rejected batch must not poison independent reads of other items.
      for (const row of missing) view.bodies.delete(row.id)
      throw error
    }
  }

  async all(): Promise<Current> {
    const view = await this.snapshot()
    const selected = [...view.marks.values()]
    this.loadBodies(view, selected)
    const marks = await Promise.all(selected.map(async ({ id }) => [id, await view.bodies.get(id)!] as const))
    return { ...checked(view).records, ...Object.fromEntries(marks) }
  }

  // Skill marks have independent receipts, so an ordinary observer must
  // ignore them both before and after admission.
  async skillRecords() {
    return new Set((await this.index()).filter(row => row.paths.some(path => path.startsWith('@skills/'))).map(row => this.path(row.id)))
  }

  async revisions() {
    const view = await this.snapshot()
    return { ...Object.fromEntries(Object.entries(view.headers).map(([name, r]) => [name, r.revision])), ...view.excluded }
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
  async put(changes: Current, session = this.session, origin?: Origin, channel?: string) {
    const view = await this.snapshot()
    for (const name of Object.keys(changes)) if (name.startsWith('#') && !view.marks.has(name)) throw Error('Annotation unavailable.')
    const updated = await workingCall(this.project, { action: 'working-write', session, changes, origin, channel })
    // A successful write belongs to its caller even if access changed in flight.
    if (!view.current()) return updated
    for (const name of Object.keys(changes)) {
      const row = updated[name]
      if (!row) continue
      this.saved.set(name, row.revision)
      view.headers[name] = { revision: row.revision }
      const mark = view.marks.get(name)
      if (mark) {
        mark.revision = row.revision
        view.bodies.set(name, Promise.resolve(row))
        view.outlines = undefined
      } else view.records[name] = row
    }
    if (session !== this.session) this.cache = undefined
    return updated
  }

  store(): Store {
    const disk = this.disk
    const entries = async (path: string): Promise<[string, { revision: string }][]> => {
      const dir = fromRoot(this.project.root, path)
      if (dir !== DIR && dir !== KNOWLEDGE) return []
      return Object.entries(await this.headers()).filter(([name]) => dirname(this.path(name)) === dir)
    }
    return {
      ...disk,
      read: async path => {
        const key = this.key(path)
        if (key) return (await this.get(key))?.text ?? null
        if (dirname(fromRoot(this.project.root, path)) === KNOWLEDGE) return null
        return disk.read(path)
      },
      exists: async (path, mode) => {
        const key = this.key(path)
        if (key) return Object.hasOwn(await this.headers(), key)
        if (dirname(fromRoot(this.project.root, path)) === KNOWLEDGE) return false
        return disk.exists(path, mode)
      },
      write: async (path, text, expected) => {
        const key = this.key(path)
        if (!key) return disk.write(path, text, expected)
        const old = await this.get(key)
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
