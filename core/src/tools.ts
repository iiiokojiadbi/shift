import { addressTargets, knowledgePath, unavailableID } from './addresses'
import { backupReport } from './backup'
import type { Receipt } from './delivery'
import { addressedReads, docOutline, docsMentioning, mappedSource, readingPath, readMapped, workerAccess } from './docs'
import { documentVersion } from './documents'
import { editRecord, numberedText, readBatch, readNamed } from './editing'
import { acceptShift, keepRecordsOut, sessionFiles, shiftHistory, staleLayout, taskCounts, tasksView } from './flows'
import { parseHistoryCount, parsePath, parseShiftInput } from './input'
import {
  atPlaces,
  DIR,
  GUIDE_TOOL,
  HISTORY_TOOL,
  MENTIONS_TOOL,
  MOD,
  OUTLINE_TOOL,
  READ_TOOL,
  RECORD_TOOL,
  SETUP_TOOL,
  SIZES_TOOL,
  START_TOOL,
  STATUS_TOOL,
  TOOL,
} from './layout'
import { holdShift, type Loop } from './loop'
import { initialMap, type MapPrints } from './map'
import { sectionRange, shadowMode } from './markdown'
import { readNotice } from './mechanisms'
import { type ContextHost, observeContext, observeUsage } from './observed-context'
import { prepareShift } from './preparation'
import { type Project, startProject } from './project'
import { recordLabel, recordPath } from './record-names'
import type { ShiftRole } from './role'
import { MAIN_SHIFT_TOOLS } from './role'
import { historyAction, isSaved } from './saved'
import { docRoots } from './settings'
import type { Settings } from './settings'
import { migrationReport, setupReport } from './setup'
import { sizeReport } from './sizes'
import { doctrine, doctrineBody, guideFor } from './texts/doctrine'
import {
  ALREADY_STARTED,
  DISABLED,
  EXCLUDED,
  knowledgePlacement,
  MEMORY_ONLY,
  NO_BOARD,
  NOT_STARTED,
  renderSessionFiles,
  SERVER_HINT,
  SHIFT_TOO_EARLY,
  STARTED,
  WAIT_ONLY,
} from './texts/prompts'
import { GUIDE_SECTIONS, resultHeader, TOOL_SCHEMA, TOOL_TEXTS, type ToolText } from './texts/tools'
import type { Reading, SupportLevel } from './types'

export function mayUseShiftTool(name: string, role: ShiftRole, editShared = false): boolean {
  return role === 'main' || (role === 'worker' && (WORKER_TOOLS.has(name) || (editShared && name === RECORD_TOOL)))
}

// The workspace can preview the same reply without recording a tool invocation.
export function guideText(settings: Settings, section: (typeof GUIDE_SECTIONS)[number] | undefined, level: SupportLevel = 3) {
  const guide = guideFor(section, settings.docs.shadow.length ? 'shadow' : settings.docs.dirs.length > 0, settings.files, level)
  const showPlacement = !section || section === 'knowledge' || section === 'records'
  const prefix = showPlacement ? `${knowledgePlacement(settings.knowledge)}\n\n` : ''
  return prefix + guide.trimEnd()
}

// The mod's tools as one table: an adapter registers every row the project shows and hands each call to its `run`.
// A new tool is a name in layout, its texts and a row here; no adapter changes.

// What a call knows beyond its arguments; the adapter fills it from the harness. What costs a read is asked for
// only by the tool that needs it: the guide uses configured paths, the status reads no files.
export type KnowledgeCall = {
  documentRead?: import('./suggestions').ReadReceipt
  project: () => Promise<Project>
  role: ShiftRole
  host?: ContextHost
  mapHash?: (text: string) => string
  checkRead?: (path: string) => Promise<void>
  editShared?: boolean
  workerReceipt?: Receipt
  subagent?: boolean
  childSession?: string
}

export type MemoryPorts = {
  receipt?: Receipt
  reading?: () => Promise<Reading>
  loaded: () => Promise<string | null>
  status: () => Promise<string>
}

export type ShiftPorts = {
  loop: Loop
  sessionId: () => Promise<string>
  now: () => Promise<number>
  cannotLetGo?: () => Promise<string | null>
}

export type ToolCall = KnowledgeCall & MemoryPorts & ((ShiftPorts & { level?: SupportLevel }) | { level: SupportLevel; loop?: never })

// A refusal, or the result. `started`: the call found or started Shift where the adapter may still hold the project
// as not started, so it shows the mod's other tools and the session's block from here on. `created`: this call
// started the project — an adapter may settle it as at a session's start; without it the project is left as it is.
export type ToolDone = { deny: string } | { result: string; started?: true; created?: boolean; startMap?: MapPrints }

export type Tool = ToolText & {
  name: string
  // Writes the records: a harness that runs tools side by side runs these one at a time.
  writes: boolean
  // Shown only where the mod keeps the project's docs.
  docs: boolean
  needsShift?: (raw: Record<string, unknown>) => boolean
  run: (raw: Record<string, unknown>, call: ToolCall | KnowledgeCall) => Promise<ToolDone>
}

async function readOne(project: Project, call: KnowledgeCall, raw: Record<string, unknown>) {
  if (raw.id !== undefined) throw Error('Use ids for short addresses, or id inside reads.')
  if (raw.numbered !== undefined && typeof raw.numbered !== 'boolean') throw Error('Use a boolean for numbered.')
  if (raw.name !== undefined) {
    if (raw.path !== undefined) throw Error('Use name or path, not both.')
    const result = await readNamed(project, raw, call)
    const heading = typeof raw.section === 'string' ? raw.section : undefined
    return { ...result, ...(heading ? { heading } : {}) }
  }
  if (raw.sections !== undefined) throw Error('Use sections with a named record.')
  const path = parsePath(raw, 'path')
  if (!path) throw Error('Provide a Shift name or a document path from the map.')
  if (raw.section !== undefined && (typeof raw.section !== 'string' || !raw.section.trim())) throw Error('Name a section heading.')

  let result: string
  const requested = path.replace(/^\.\//, '')
  const extra = project.settings.files.always.includes(requested)
  const resolved = extra ? requested : readingPath(path, docRoots(project.settings.docs), project.settings.docs.maxDepth)
  const label = recordLabel(resolved, project.settings.files)
  if (label !== resolved && resolved.startsWith('.shift/')) throw Error(`Use shift_read(name="${label}") for this record.`)
  if (call.checkRead) await call.checkRead(resolved)
  if (raw.numbered === true && !call.subagent && call.role === 'main' && extra) {
    const source = await mappedSource(project, path, 'main')
    result = numberedText(source.text, raw.section, source.shadow)
  } else if (raw.numbered === true && resolved === project.settings.files.glossary) {
    const role = !call.subagent && call.role === 'main' ? 'main' : 'worker'
    result = numberedText(await readMapped(project, path, undefined, role), raw.section)
  } else if (raw.numbered === true) {
    const shadow = !!project.settings.docs.shadow.length && !resolved.startsWith('.shift/')
    const editable =
      !call.subagent && (call.role === 'main' || (call.editShared && (await workerAccess(project)(path)) && !knowledgePath(path)))
    if (!editable) {
      const source = await mappedSource(project, path, 'worker')
      result = numberedText(source.text, raw.section, source.shadow, source.hints)
    } else {
      const saved = await documentVersion(project, path, undefined, shadow && !!raw.section)
      result = `${saved.revision}\n${numberedText(saved.text, raw.section, shadow && shadowMode(path), saved.hints)}`
    }
  } else {
    const source = await mappedSource(project, path, !call.subagent && call.role === 'main' ? 'main' : 'worker')
    const range = raw.section === undefined ? undefined : sectionRange(source.text, raw.section, source.shadow, source.hints)
    const body = range ? source.text.split('\n').slice(range.first, range.after).join('\n').trimEnd() : source.text
    result = (await readNotice(project, resolved, source.text, range)) + body
  }
  return { path: resolved, text: result, ...(raw.section === undefined ? {} : { heading: raw.section }) }
}

type ReadBlock = Awaited<ReturnType<typeof readOne>> & { label?: string }

async function readAddresses(project: Project, ids: string[], partial: boolean, call: KnowledgeCall) {
  const targets = await addressTargets(project, [...new Set(ids)], partial)
  const role = call.role === 'main' && !call.subagent ? 'main' : 'worker'
  const rows = await addressedReads(project, targets, { role, partial, checkRead: call.checkRead })
  const blocks = new Map<string, ReadBlock>()
  for (const { id, label, fullText, range, ...block } of rows) {
    block.text = (await readNotice(project, block.path, fullText, range)) + block.text
    blocks.set(id, { label, ...block })
  }
  return blocks
}

async function readDocuments(project: Project, call: KnowledgeCall, raw: Record<string, unknown>) {
  const strict = raw.ids !== undefined
  if (strict && Object.keys(raw).some(key => key !== 'ids' && raw[key] !== undefined)) throw Error('Supply ids alone.')
  if (raw.partial !== undefined && raw.reads === undefined) throw Error('Use partial only with reads.')
  const requests = readBatch(raw)
  if (strict && (!Array.isArray(raw.ids) || !raw.ids.length || raw.ids.some(id => typeof id !== 'string'))) throw Error(unavailableID)
  const batch: Record<string, unknown>[] | undefined = Array.isArray(raw.ids) ? raw.ids.map(id => ({ id })) : requests
  const ids = batch?.flatMap(row => (typeof row.id === 'string' ? [row.id] : [])) ?? []
  const partial = raw.partial === true
  const addressed = ids.length
    ? await readAddresses(project, ids, partial, call).catch(() => {
        if (!partial) throw Error(unavailableID)
        return new Map<string, ReadBlock>()
      })
    : new Map<string, ReadBlock>()
  const rows: (ReadBlock | string)[] = []
  for (const row of batch ?? [raw]) {
    try {
      if (typeof row.id === 'string' && batch) {
        const block = addressed.get(row.id)
        if (!block) throw Error(unavailableID)
        rows.push(block)
      } else rows.push(await readOne(project, call, row))
    } catch (error) {
      if (!partial) throw error
      rows.push(String(error))
    }
  }
  const results = []
  for (const [i, row] of rows.entries()) {
    if (typeof row === 'string') {
      results.push(rows.length > 1 ? `${resultHeader('ERROR', i, rows.length)}\n${row}` : `ERROR [1] ${row}`)
      continue
    }
    const { label, ...block } = row
    if (call.host)
      await observeContext(project, call.host, call.subagent ? call.childSession : project.actor, 'shift-read', {
        kind: 'read',
        role: call.role === 'worker' || call.subagent ? 'worker' : 'main',
        ...block,
      })
    const header =
      rows.length > 1
        ? resultHeader(
            label ?? [recordLabel(block.path, project.settings.files), block.heading].filter(Boolean).join(' → '),
            i,
            rows.length,
          )
        : (label ?? recordLabel(block.path, project.settings.files))
    results.push(batch ? `${header}\n${block.text}` : block.text)
  }
  if (call.documentRead && !call.subagent && (call.role === 'main' || call.editShared) && project.settings.docs.shadow.length) {
    const paths = rows.flatMap(row => (typeof row === 'string' ? [] : [row.path]))
    const note = await call.documentRead(project, paths).catch(() => '')
    if (note) results.push(note)
  }
  return results.join('\n\n')
}

type Row = { name: string; writes?: boolean; docs?: boolean; needsShift?: Tool['needsShift'] } & (
  | { knowledge: true; run: Tool['run'] }
  | { knowledge?: false; run: (raw: Record<string, unknown>, call: ToolCall) => Promise<ToolDone> }
)

const ROWS: readonly Row[] = [
  {
    name: START_TOOL,
    writes: true,
    run: async (raw, call) => {
      if (raw.language !== undefined && raw.language !== 'ru' && raw.language !== 'en') return { deny: 'Expected language ru or en.' }
      // Every step reads the project again: what the owner or another chat did in between decides. An adapter that
      // still holds it as not started brings itself up to date on any success.
      const project = await call.project()
      await observeUsage(project, START_TOOL)
      const started = await startProject(project, raw.language, raw.sources)
      if ('deny' in started) return started
      const word = 'noBoard' in started ? NO_BOARD : started.created ? STARTED : ALREADY_STARTED

      return {
        ...(await sessionBlock(started.project, word, call)),
        started: true,
        created: 'noBoard' in started ? false : started.created,
      }
    },
  },
  {
    name: GUIDE_TOOL,
    run: async (raw, call) => {
      const section = GUIDE_SECTIONS.find(candidate => candidate === (raw.section === 'owner' ? 'user' : raw.section))
      if (raw.section !== undefined && !section) return { deny: `section must be one of ${GUIDE_SECTIONS.join(', ')}.` }
      const project = await call.project()
      return { result: guideText(project.settings, section, call.level) }
    },
  },
  {
    name: TOOL,
    writes: true,
    needsShift: raw => raw.action !== 'prepare',
    run: async (raw, call) => {
      if (call.level === 1) return { deny: MEMORY_ONLY }
      if (raw.action === 'prepare') {
        if (raw.after !== undefined || raw.review !== undefined || raw.letter !== undefined || raw.about !== undefined)
          return { deny: 'Use shift(action="prepare") alone. No shift requested.' }
        return { result: await prepareShift(await call.project(), call.reading) }
      }
      if (raw.action !== undefined && raw.action !== 'execute') return { deny: 'Use prepare or execute.' }
      if (!call.loop) return { deny: MEMORY_ONLY }
      if (call.level === 2 && raw.after !== 'wait') return { deny: WAIT_ONLY }
      const input = parseShiftInput(raw)
      if (typeof input === 'string') return { deny: input }
      const { pending, letting } = await call.loop.read()
      if (pending !== null || letting != null) return { deny: 'The shift is already accepted: end the turn as its result said.' }
      const cannot = await call.cannotLetGo?.()
      if (cannot != null) return { deny: SHIFT_TOO_EARLY(cannot) }
      const accepted = await acceptShift(await call.project(), { input, at: await call.now(), sessionId: await call.sessionId() })
      if ('deny' in accepted) return accepted
      await holdShift(call.loop, accepted.shift)

      return { result: accepted.result }
    },
  },
  {
    name: HISTORY_TOOL,
    writes: true,
    needsShift: raw => raw.action === 'take',
    run: async (raw, call) => {
      if (raw.action && raw.action !== 'list') {
        try {
          if (raw.action === 'take' && (await call.loop?.read())?.pending) return { deny: 'A shift is already pending here.' }
          return { result: await historyAction(await call.project(), raw) }
        } catch (error) {
          return { deny: String(error) }
        }
      }
      const before = raw.before
      if (before !== undefined && (typeof before !== 'string' || !isSaved(before))) return { deny: 'before must be a saved shift ID.' }
      const count = parseHistoryCount(raw)

      return typeof count === 'string' ? { deny: count } : { result: await shiftHistory(await call.project(), count, before) }
    },
  },
  {
    name: RECORD_TOOL,
    writes: true,
    run: async (raw, call) => {
      try {
        const project = await call.project()
        const stale = await staleLayout(project)
        return stale ? { deny: stale } : { result: await editRecord(project, raw, call.receipt) }
      } catch (error) {
        return { deny: String(error) }
      }
    },
  },
  {
    name: READ_TOOL,
    knowledge: true,
    run: async (raw, call) => {
      try {
        const project = await call.project()
        return { result: await readDocuments(project, call, raw) }
      } catch (error) {
        return { deny: String(error) }
      }
    },
  },
  { name: STATUS_TOOL, run: async (_raw, call) => ({ result: await call.status() }) },
  {
    name: SIZES_TOOL,
    run: async (raw, call) => {
      if (raw.role !== undefined && raw.role !== 'main' && raw.role !== 'worker') return { deny: 'Choose main or worker.' }
      return { result: await sizeReport(await call.project(), { level: call.level, role: raw.role, details: raw.details === true }) }
    },
  },
  {
    name: SETUP_TOOL,
    writes: true,
    run: async (raw, call) => {
      const project = await call.project()
      if (raw.section === undefined) return { result: await setupReport(project, await call.loaded(), call.level) }
      if (raw.section === 'backup') return { result: await backupReport(project) }
      if (raw.section === 'migration') return { result: await migrationReport(project) }
      if (raw.section === 'tasks' || raw.section === 'sbd') return { result: await tasksView(project) }
      if (raw.section === 'runtime') return { result: 'SQLite archive' }
      return { deny: 'Expected section backup, migration, runtime or tasks.' }
    },
  },
  {
    name: OUTLINE_TOOL,
    knowledge: true,
    docs: true,
    run: async (raw, call) => {
      try {
        const project = await call.project()
        const { section, filter, page } = raw
        if ([raw.id, raw.path, raw.name].filter(v => v !== undefined).length > 1) return { deny: 'Use id, name or path.' }
        const target = raw.id === undefined ? undefined : (await addressTargets(project, [raw.id]))[0]
        if (target?.title && section !== undefined) return { deny: 'Use a section address alone.' }
        const path = target?.path ?? (raw.name === undefined ? parsePath(raw, 'path') : recordPath(raw.name, project.settings.files))
        if (path === null) return { deny: "path is the document, from the project's root." }
        if (raw.name !== undefined && !knowledgePath(path)) return { deny: 'Use a knowledge name or a document path.' }
        if (
          (section !== undefined && typeof section !== 'string') ||
          (filter !== undefined && typeof filter !== 'string') ||
          (page !== undefined && typeof page !== 'number')
        )
          return { deny: 'Use text for section and filter and a number for page.' }
        if (call.checkRead) await call.checkRead(path)
        return {
          result: await docOutline(project, path, call.role !== 'main', {
            target,
            section: section?.trim(),
            filter: filter?.trim(),
            page,
          }),
        }
      } catch (error) {
        return { deny: raw.id !== undefined ? unavailableID : String(error) }
      }
    },
  },
  {
    name: MENTIONS_TOOL,
    knowledge: true,
    docs: true,
    run: async (raw, call) => {
      const files = raw.files
      if (files !== undefined) {
        if (
          raw.file !== undefined ||
          !Array.isArray(files) ||
          !files.length ||
          files.some(file => typeof file !== 'string' || !file.trim())
        )
          return { deny: 'Pass files as a nonempty array of paths, or file alone for one path.' }
        return {
          result: await docsMentioning(
            await call.project(),
            files.map(file => file.trim()),
            call.role !== 'main',
          ),
        }
      }
      const file = parsePath(raw, 'file')
      if (!file) return { deny: 'Pass the changed paths in files or one path in file.' }
      return { result: await docsMentioning(await call.project(), file, call.role !== 'main') }
    },
  },
]

const WORKER_TOOLS = new Set(ROWS.filter(row => row.knowledge).map(row => row.name))

export const TOOLS: readonly Tool[] = ROWS.map(row => {
  const text = TOOL_TEXTS[row.name]
  if (text === undefined) throw new Error(`No texts for the tool ${row.name}.`)
  // Every other tool is refused where Shift does not run — a project that has not started it, or one the owner
  // turned off — whatever the harness registered earlier. The project is loaded once for the call and is the one the
  // tool itself works on.
  const guarded = async (raw: Record<string, unknown>, call: ToolCall | KnowledgeCall): Promise<ToolDone> => {
    const role = call.subagent && call.role === 'main' ? 'worker' : call.role
    const editor = role === 'worker' && !call.subagent && call.editShared === true
    if (!mayUseShiftTool(row.name, role, editor)) {
      if (call.subagent && row.name === START_TOOL) return { deny: 'Only the main agent starts Shift, not a subagent.' }
      if (call.subagent && row.name === TOOL) return { deny: 'Only the main agent shifts, not a subagent.' }
      return { deny: MAIN_SHIFT_TOOLS }
    }
    if (row.name === START_TOOL) return 'status' in call ? row.run(raw, call) : { deny: MAIN_SHIFT_TOOLS }
    const project = await call.project()
    if (!project.started) return { deny: NOT_STARTED }
    if (!project.settings.enabled) return { deny: DISABLED }
    if (row.docs && docRoots(project.settings.docs).length === 0) return { deny: 'No documentation is configured for Shift.' }

    const properties = text.schema.properties as Record<string, { enum?: string[] }>
    const action = raw.action ?? (row.name === HISTORY_TOOL ? 'list' : undefined)
    const label = typeof action === 'string' && properties.action?.enum?.includes(action) ? row.name + ' ' + action : row.name
    const batch =
      row.name === READ_TOOL
        ? (raw.reads ?? raw.ids)
        : row.name === RECORD_TOOL
          ? raw.targets
          : row.name === MENTIONS_TOOL
            ? raw.files
            : undefined
    await observeUsage(project, label, Array.isArray(batch) ? batch.length : 1)
    const scoped = { ...call, role, project: async () => project }
    if (row.name === RECORD_TOOL && editor) {
      try {
        const stale = await staleLayout(project)
        return stale ? { deny: stale } : { result: await editRecord(project, raw, scoped.workerReceipt, true) }
      } catch (error) {
        return { deny: String(error) }
      }
    }
    if (row.knowledge) return row.run(raw, scoped)
    if (!('status' in scoped)) return { deny: MAIN_SHIFT_TOOLS }
    return row.run(raw, scoped)
  }

  return { ...text, writes: false, docs: false, ...row, run: guarded }
})

// The tools a project shows: the one that starts Shift where it has not started, none where the mod is off, no docs
// tools where it keeps no docs.
export function shownTools(
  settings: Settings,
  started = true,
  role: ShiftRole = 'main',
  level: SupportLevel = 3,
  editShared = false,
): Tool[] {
  if (!started) return role === 'main' ? TOOLS.filter(tool => tool.name === START_TOOL) : []
  if (!settings.enabled) return []

  const available = TOOLS.filter(
    tool =>
      mayUseShiftTool(tool.name, role, editShared) &&
      (!tool.docs || docRoots(settings.docs).length > 0) &&
      (level !== 1 || tool.name !== TOOL),
  )
  if (level !== 2) return available
  const properties = TOOL_SCHEMA.properties
  return available.map(tool =>
    tool.name === TOOL
      ? {
          ...tool,
          description: `${tool.description} ${WAIT_ONLY}`,
          schema: { ...TOOL_SCHEMA, properties: { ...properties, after: { ...properties.after, enum: ['wait'], description: WAIT_ONLY } } },
          run: (raw, call) => tool.run(raw, 'loop' in call && call.loop && call.level !== 1 ? { ...call, level: 2 } : call),
        }
      : tool,
  )
}

// What the agent is told when it starts Shift, or finds it running: the word, then the doctrine and the session's
// files as the next session start will give them, so the rest of this turn follows the same rules.
async function sessionBlock(project: Project, word: string, { host, level = 3, mapHash }: ToolCall) {
  const loaded = await sessionFiles(project, { refresh: false, level })
  const files = renderSessionFiles(loaded, await taskCounts(project))
  const doctrine = sessionDoctrine(project.settings, level).doctrineBody
  if (host) await observeContext(project, host, project.actor, 'shift-start', { role: 'main', doctrine, files })
  const result = [word, doctrine, files, level === 1 && host === 'codex' ? SERVER_HINT : ''].filter(Boolean).join('\n\n')
  if (project.settings.docs.shadow.length && host && host !== 'claude-code') {
    return { result, startMap: await initialMap(project, loaded, undefined, mapHash) }
  }
  return { result }
}

// What a session starts with: whether the mod is on, the rows for the owner, the tools to register and the doctrine.
export type SessionStart = {
  enabled: boolean
  // false in a project that has not started Shift: the one tool to start it is shown, nothing else.
  started: boolean
  rows: { text: string; level: 'info' | 'warning' }[]
  tools: Tool[]
  // The doctrine for the system prompt, with and without its tag.
  doctrine: string
  doctrineBody: string
}

// A broken settings file is told and leaves the mod on; records in an older layout are named; records the project's
// git would take in are kept out before the first shift too. `settle` false brings a session up to date with a
// project that runs — the tools, the commands, the doctrine — without what a session's start does to the project.
// The doctrine with the tools the project shows, at the places its settings give: in its tag, and the body alone for a
// harness that puts it under a heading of its own. An adapter that has none kept yet builds it here, not from the table.
export function sessionDoctrine(settings: Settings, level: SupportLevel = 3): { doctrine: string; doctrineBody: string } {
  const names = shownTools(settings, true, 'main', level).map(tool => tool.name)

  return {
    doctrine: atPlaces(doctrine(names, settings.knowledge, level, !!settings.docs.shadow.length), settings.files),
    doctrineBody: atPlaces(doctrineBody(names, settings.knowledge, level, !!settings.docs.shadow.length), settings.files),
  }
}

export async function startSession(project: Project, settle = true, openWorkspace = true, level: SupportLevel = 3): Promise<SessionStart> {
  const { settings, problem } = project
  const rows: SessionStart['rows'] = []
  if (problem !== null) rows.push({ text: `${MOD}: ${problem} The mod stays ${settings.enabled ? 'on' : 'off'}.`, level: 'warning' })
  const result = (): SessionStart => ({
    enabled: settings.enabled,
    started: project.started,
    rows,
    tools: shownTools(settings, project.started, 'main', level),
    ...sessionDoctrine(settings, level),
  })
  // Nothing is checked, written or told in a project that has not started Shift.
  if (!project.started) return { ...result(), doctrine: '', doctrineBody: '' }
  if (!settings.enabled) return result()

  if (openWorkspace && !problem && project.store.openWorkspace && (await project.store.exists(`${project.root}/${DIR}/web.enabled`))) {
    try {
      await project.store.openWorkspace(project.root)
    } catch (error) {
      rows.push({ text: `Shift workspace: ${String(error)}`, level: 'warning' })
    }
  }
  const stale = await staleLayout(project)
  if (stale !== null) rows.push({ text: `${MOD}: ${stale}`, level: 'warning' })
  if (settle && (await project.store.exists(`${project.root}/${DIR}`))) {
    const kept = await keepRecordsOut(project)
    if ('deny' in kept) rows.push({ text: kept.deny, level: 'warning' })
    else if (kept.excluded !== null) rows.push({ text: EXCLUDED(kept.excluded), level: 'info' })
  }

  return result()
}
