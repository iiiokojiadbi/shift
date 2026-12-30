import { addressRows, type MapUpdate, readMap } from '../context/map-reads'
import { type ContextHost, observeContext } from '../context/observations'
import { activeCases } from '../context/tasks'
import { readingPath, workerAccess } from '../documents/access'
import { addressTargets, knowledgePath, observeAddresses, observeAddressSource, unavailableID } from '../documents/addresses'
import { documentVersion } from '../documents/edits'
import { addressPlan, mappedSource, type ReadBatch, readSources } from '../documents/read'
import { type HeadingMode, sectionRange, type ShadowHints, shadowMode } from '../markdown'
import { type Project } from '../project/load'
import type { ShiftRole } from '../project/role'
import { article, formatArticle } from '../records/annotations'
import { chatId } from '../records/chat'
import { recordLabel, recordPath } from '../records/names'
import { type Passage, readNotices } from '../records/read-notice'
import { recordLines } from '../records/replacement'
import { agentRevision } from '../records/revisions'
import { renderSources } from '../records/sources'
import { decisionsForSession } from '../records/validation'
import { resultHeader } from '../texts/tools'
import { field, parsePath } from './input'

export type ReadAccess = {
  role: ShiftRole
  host?: ContextHost
  checkRead?: (path: string) => Promise<void>
  editShared?: boolean
  subagent?: boolean
  childSession?: string
  updateMap?: MapUpdate
  mapCancelled?: () => boolean
}

function numberedText(text: string, section?: string, shadow: HeadingMode = false, hints?: ShadowHints) {
  const range = section === undefined ? { first: 0, after: undefined } : sectionRange(text, section, shadow, hints)
  return recordLines(text)
    .slice(range.first, range.after)
    .map((line, i) => `${range.first + i + 1} | ${line}`)
    .join('')
}

function readSelection(text: string, raw: Record<string, unknown>, knowledge = false) {
  const numbered = raw.numbered === true
  if (raw.sections === undefined && raw.section === undefined) return { body: numbered ? numberedText(text) : text }
  if (raw.sections !== undefined && raw.section !== undefined) throw Error('Use section or sections, not both.')
  const titles = raw.sections === undefined ? [raw.section] : raw.sections
  if (!Array.isArray(titles) || !titles.length || titles.some(title => typeof title !== 'string' || !title.trim()))
    throw Error('Provide exact section headings.')
  const rows = recordLines(text)
  const ranges = [...new Set<string>(titles)]
    .map(title => ({ title, ...sectionRange(text, title, false, undefined, knowledge) }))
    .sort((a, b) => a.first - b.first)
  // A parent already includes its descendants.
  let through = 0
  const blocks = []
  for (const { title, first, after } of ranges) {
    if (first < through) continue
    through = after ?? rows.length
    const body = rows
      .slice(first, through)
      .map((line, i) => (numbered ? `${i + first + 1} | ${line}` : line))
      .join('')
    blocks.push({ title, body })
  }
  const body = blocks
    .map(({ title, body }, i) => (blocks.length > 1 ? `${resultHeader(title, i, blocks.length)}\n${body}` : body))
    .join('\n')
  return { body, ranges }
}

// Never return the unfiltered stored map or a worker's unfiltered decisions.
// Rendered maps are for navigation, not revision-fenced editing.
type ReadBlock = {
  path: string
  text: string
  prefix?: string
  passage?: Passage
  heading?: string
  label?: string
}

type Selector = Record<string, unknown>

// Own one caller's checks and selected sources until the complete response
// is known. Never populate a batch from raw or rejected paths.
export class ReadOperation {
  private readonly worker: boolean
  private readonly role: 'worker' | 'main'
  private readonly allowed: ReturnType<typeof workerAccess>
  private readonly paths = new Set<string>()
  private readonly addressed = new Map<string, ReadBlock>()
  private batch?: ReadBatch

  static run(project: Project, call: ReadAccess, raw: Selector, batch?: Selector[]) {
    return new ReadOperation(project, call, !!batch, raw.partial === true).resolve(batch ?? [raw])
  }

  private constructor(
    private readonly project: Project,
    private readonly call: ReadAccess,
    private readonly multiple: boolean,
    private readonly partial: boolean,
  ) {
    this.worker = call.role !== 'main' || !!call.subagent
    this.role = this.worker ? 'worker' : 'main'
    this.allowed = workerAccess(this.project)
    if (multiple) this.call = { ...call, updateMap: undefined }
  }

  private async addresses(selectors: Selector[]) {
    const ids = selectors.flatMap(row => (typeof row.id === 'string' ? [row.id] : []))
    if (!ids.length) return
    try {
      const targets = await addressTargets(this.project, [...new Set(ids)], this.partial)
      const plan = await addressPlan(this.project, targets, { role: this.role, partial: this.partial, checkRead: this.call.checkRead })
      for (const path of plan.paths) this.paths.add(path)
      return plan
    } catch {
      if (!this.partial) throw Error(unavailableID)
    }
  }

  private async prepare(raw: Selector): Promise<() => Promise<ReadBlock> | ReadBlock> {
    const { project, call } = this
    if (this.multiple && typeof raw.id === 'string') {
      const id = raw.id
      return () => {
        const block = this.addressed.get(id)
        if (!block) throw Error(unavailableID)
        return block
      }
    }
    if (raw.id !== undefined) throw Error('Use ids for short addresses, or id inside reads.')
    if (raw.numbered !== undefined && typeof raw.numbered !== 'boolean') throw Error('Use a boolean for numbered.')
    if (raw.name !== undefined) {
      if (raw.path !== undefined) throw Error('Use name or path, not both.')
      const name = field(raw, 'name')
      if (chatId(name)) {
        return async () => {
          const row = await article(project, name)
          const text = row.text.trim() ? row.text : formatArticle(project, row)
          return { path: name, text: readSelection(text, raw, true).body }
        }
      }
      const path = recordPath(name)
      const knowledge = knowledgePath(path)
      if (this.worker && (name === 'board' || name === 'letter' || !(await this.allowed(path, knowledge))))
        throw Error('Workers can read the shared map, decisions, glossary and knowledge only.')
      await call.checkRead?.(path)
      if (knowledge) this.paths.add(path)
      return async () => {
        const result = await this.named(raw, name, path)
        const heading = typeof raw.section === 'string' ? raw.section : undefined
        return { ...result, ...(heading ? { heading } : {}) }
      }
    }
    if (raw.sections !== undefined) throw Error('Use sections with a named record.')
    const path = parsePath(raw, 'path')
    if (!path) throw Error('Provide a Shift name or a document path from the map.')
    if (raw.section !== undefined && (typeof raw.section !== 'string' || !raw.section.trim())) throw Error('Name a section heading.')

    const requested = path.replace(/^\.\//, '')
    const extra = project.settings.files.always.includes(requested)
    const resolved = extra ? requested : readingPath(path)
    const label = recordLabel(resolved)
    if (label !== resolved && resolved.startsWith('.shift/')) throw Error(`Use shift_read(name="${label}") for this record.`)
    await call.checkRead?.(resolved)
    if (!raw.numbered && !extra) this.paths.add(resolved)
    return () => this.file(raw, path, resolved, extra)
  }
  private async named(raw: Selector, name: string, path: string) {
    const { project: p, call, worker, batch } = this
    const knowledge = knowledgePath(path)
    if (worker && name === 'decisions') {
      const text = await p.store.read(`${p.root}/${path}`)
      if (text === null) throw Error('Record missing.')
      return { path, text: readSelection(decisionsForSession(text, 'worker'), raw).body }
    }
    if (name === 'map') {
      const refresh = !raw.numbered && raw.sections === undefined && raw.section === undefined
      const selection =
        refresh && !raw.full && (call.updateMap || raw.missing) ? addressRows(call.updateMap, raw.missing as string | undefined) : undefined
      const source = await mappedSource(p, path, this.role, { issued: selection })
      if (refresh) {
        if (call.mapCancelled?.()) throw Error('Map read cancelled.')
        return {
          path,
          text: await readMap(
            source.text,
            call.updateMap,
            raw.full === true,
            raw.missing as string | undefined,
            'locations' in source ? source.locations : undefined,
            'collections' in source ? source.collections : undefined,
          ),
        }
      }
      return { path, text: readSelection(source.text, raw).body }
    }
    const editable = !worker || (call.editShared === true && !call.subagent)
    const key = p.working?.key(path)
    const current = key ? await p.working!.get(key) : undefined
    const revision = editable ? current?.revision : undefined
    const text = current?.text ?? (await p.store.read(`${p.root}/${path}`))
    if (knowledge) await observeAddressSource(p, path, text, undefined, undefined, batch?.addresses)
    if (text === null) {
      if (!editable) throw Error('Record missing.')
      if (key && !p.working?.session) return { path, text: 'Record missing. A session identity is required to edit records.' }
      if (knowledge) return { path, text: 'Record missing. Create another annotation with prepare and annotation="new".' }
      const draft = key && !worker ? 'checkout or ' : ''
      return { path, text: `Record missing. Use ${draft}replace with revision="new", lines="all" and the complete text in replacement.` }
    }
    const prefix = revision ? agentRevision(revision) + '\n' : ''
    const selection = readSelection(text, raw, knowledge)
    if (name === 'board' && !raw.numbered && raw.section === undefined && raw.sections === undefined) {
      const cases = await activeCases(p, call.checkRead)
      return { path, prefix, text: cases ? selection.body + '\n\n---\n\n' + cases : selection.body }
    }
    const passage = !raw.numbered && (knowledge || name === 'glossary') ? { path, text, range: selection.ranges } : undefined
    return { path, prefix, passage, text: selection.body }
  }

  private async file(raw: Selector, path: string, resolved: string, extra: boolean) {
    const { project, call, batch } = this
    const section = typeof raw.section === 'string' ? raw.section : undefined
    let result: string
    let passage: Passage | undefined
    if (raw.numbered === true && !call.subagent && call.role === 'main' && extra) {
      const source = await mappedSource(project, path, 'main')
      result = numberedText(source.text, section, source.shadow)
    } else if (raw.numbered === true) {
      const shadow = !!project.settings.docs.sources.length && !resolved.startsWith('.shift/')
      const editable = !call.subagent && (call.role === 'main' || (call.editShared && (await this.allowed(path)) && !knowledgePath(path)))
      if (!editable) {
        const source = await mappedSource(project, path, 'worker')
        result = numberedText(source.text, section, source.shadow, source.hints)
      } else {
        const saved = await documentVersion(project, path, undefined, shadow && !!section)
        result = `${saved.revision}\n${numberedText(saved.text, section, shadow && shadowMode(path), saved.hints)}`
      }
    } else {
      const source = await mappedSource(project, path, this.role, { batch })
      const range = section === undefined ? undefined : sectionRange(source.text, section, source.shadow, source.hints)
      const body = range ? source.text.split('\n').slice(range.first, range.after).join('\n').trimEnd() : source.text
      passage = { path: resolved, text: source.text, range }
      result = body
    }
    return { path: resolved, passage, text: result, ...(section === undefined ? {} : { heading: section }) }
  }

  private async each<I, T>(items: I[], apply: (item: I) => T | Promise<T>): Promise<(T | string)[]> {
    const results = []
    for (const item of items) {
      try {
        results.push(await apply(item))
      } catch (error) {
        if (!this.partial) throw error
        results.push(String(error))
      }
    }
    return results
  }

  private async resolve(selectors: Selector[]) {
    const plan = this.multiple ? await this.addresses(selectors) : undefined
    const prepared = await this.each(selectors, row => this.prepare(row))
    if (this.multiple && this.paths.size) this.batch = await readSources(this.project, [...this.paths])
    if (plan && this.batch) {
      try {
        for (const { id, label, fullText, range, ...block } of await plan.read(this.batch)) {
          this.addressed.set(id, { label, ...block, passage: { path: block.path, text: fullText, range } })
        }
      } catch {
        if (!this.partial) throw Error(unavailableID)
      }
    }
    let rows
    try {
      rows = await this.each(prepared, row => (typeof row === 'string' ? row : row()))
    } finally {
      if (this.batch) await observeAddresses(this.project, this.batch.addresses)
    }
    return this.render(rows, !this.multiple && selectors[0]?.name !== undefined)
  }

  private async render(rows: (ReadBlock | string)[], named: boolean) {
    const { project, call } = this
    const checks = await readNotices(
      project,
      rows.map(row => (typeof row === 'string' ? undefined : row.passage)),
      named,
    )
    const notices = renderSources(checks.map(check => check?.sources))
    const results = []
    for (const [i, row] of rows.entries()) {
      if (typeof row === 'string') {
        results.push(rows.length > 1 ? `${resultHeader('ERROR', i, rows.length)}\n${row}` : `ERROR [1] ${row}`)
        continue
      }
      const { label, prefix = '', passage: _passage, ...block } = row
      const notice = checks[i]
      block.text = prefix + (notice ? notice.marks + notices[i] : '') + block.text + (notice?.route ?? '')
      if (call.host)
        await observeContext(project, call.host, call.subagent ? call.childSession : project.actor, 'shift-read', {
          kind: 'read',
          role: this.role,
          ...block,
        })
      const header =
        rows.length > 1
          ? resultHeader(label ?? [recordLabel(block.path), block.heading].filter(Boolean).join(' → '), i, rows.length)
          : (label ?? recordLabel(block.path))
      results.push(this.multiple ? `${header}\n${block.text}` : block.text)
    }
    return results.join('\n\n')
  }
}
