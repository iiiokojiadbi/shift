import { type Receipt } from '../context/delivery'
import { guideText, sessionDoctrine } from '../context/instructions'
import { initialMap, type MapPrints } from '../context/map-observer'
import { type ContextHost, observeContext, observeUsage } from '../context/observations'
import { sessionSnapshot } from '../context/session'
import { sizeReport } from '../context/sizes'
import { taskCounts, tasksView } from '../context/tasks'
import { addressTargets, knowledgePath, unavailableID } from '../documents/addresses'
import { editMapEntry } from '../documents/entries'
import { docOutline, docsMentioning } from '../documents/read'
import {
  DIR,
  GUIDE_TOOL,
  HISTORY_TOOL,
  MENTIONS_TOOL,
  MOD,
  OUTLINE_TOOL,
  READ_TOOL,
  RECORD_TOOL,
  savedShiftId,
  SETUP_TOOL,
  SIZES_TOOL,
  START_TOOL,
  STATUS_TOOL,
  TASKS_TOOL,
  TOOL,
} from '../layout'
import { fromRoot, normalize } from '../paths'
import { archiveCall, historyAction } from '../project/archive'
import { backupReport } from '../project/backup'
import { activityChannel, type Project, startProject } from '../project/load'
import { keepRecordsOut, staleLayout } from '../project/privacy'
import { MAIN_SHIFT_TOOLS, type ShiftRole } from '../project/role'
import { docRoots, type Settings } from '../project/settings'
import { editAnnotation } from '../records/annotations'
import { editRecord } from '../records/editing'
import { recordPath } from '../records/names'
import { acceptShift, shiftHistory } from '../shift/flows'
import { holdShift, type Loop } from '../shift/loop'
import { prepareShift } from '../shift/preparation'
import {
  ALREADY_STARTED,
  DISABLED,
  EXCLUDED,
  MEMORY_ONLY,
  NO_BOARD,
  NOT_STARTED,
  renderSessionFiles,
  SERVER_HINT,
  SHIFT_TOO_EARLY,
  startConfirmation,
  STARTED,
  supportLabel,
} from '../texts/prompts'
import { GUIDE_SECTIONS, guideHint, recordHelp, TOOL_TEXTS, type ToolText, WAIT_TOOL } from '../texts/tools'
import { type Reading, type SupportLevel } from '../types'
import { parseHistoryCount, parsePath, parseShiftInput } from './input'
import type { ReadAccess } from './read-operation'
import { migrationReport, setupReport } from './setup'
import { readDocuments } from './shift-read'

export function mayUseShiftTool(name: string, role: ShiftRole, editShared = false): boolean {
  return role === 'main' || (role === 'worker' && (WORKER_TOOLS.has(name) || (editShared && name === RECORD_TOOL)))
}

// The mod's tools as one table: an adapter registers every row the project shows and hands each call to its `run`.
// A new tool is a name in layout, its texts and a row here; no adapter changes.

// What a call knows beyond its arguments; the adapter fills it from the harness. What costs a read is asked for
// only by the tool that needs it: the guide uses configured paths, the status reads no files.
export type KnowledgeCall = ReadAccess & {
  project: () => Promise<Project>
  mapHash?: (text: string) => string
  workerReceipt?: Receipt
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

type Row = { name: string; writes?: boolean; docs?: boolean; needsShift?: Tool['needsShift'] } & (
  | { knowledge: true; run: Tool['run'] }
  | { knowledge?: false; run: (raw: Record<string, unknown>, call: ToolCall) => Promise<ToolDone> }
)

// The host controls the actions available in Full + Exp. Never infer them from a model argument.
export function canContinue(host?: ContextHost) {
  return host !== 'omp'
}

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
      // This host rebuilds the system section before the very next model request.
      // Let that hook own the snapshot, including its observer and map cursor.
      if (call.host === 'opencode') {
        const created = !('noBoard' in started) && started.created
        return { result: startConfirmation(created, 'noBoard' in started), started: true, created }
      }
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
      const requested = raw.section
      const section = GUIDE_SECTIONS.find(candidate => candidate === requested)
      if (requested !== undefined && !section) return { deny: `section must be one of ${GUIDE_SECTIONS.join(', ')}.` }
      const project = await call.project()
      return { result: guideText(project.settings, section, call.level, canContinue(call.host)) }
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
        return { result: await prepareShift(await call.project(), call.reading, call.updateMap, canContinue(call.host)) }
      }
      if (raw.action !== undefined) return { deny: 'Use prepare alone or omit action and pass after and review.' }
      if (!call.loop) return { deny: MEMORY_ONLY }
      const input = parseShiftInput(raw, canContinue(call.host))
      if (typeof input === 'string') return { deny: input }
      const { pending, letting } = await call.loop.read()
      if (pending !== null || letting != null) return { deny: 'The shift is already accepted: end the turn as its result said.' }
      const cannot = await call.cannotLetGo?.()
      if (cannot != null) return { deny: SHIFT_TOO_EARLY(cannot, input.after) }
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
          const help =
            typeof raw.action === 'string' && ['compare', 'export', 'delete', 'take'].includes(raw.action) ? ` ${guideHint('flow')}` : ''
          return { deny: String(error) + help }
        }
      }
      const before = savedShiftId(raw.before)
      if (raw.before !== undefined && !before) return { deny: 'before must be a saved shift ID.' }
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
        return { deny: String(error) + recordHelp(raw) }
      }
    },
  },
  {
    name: TASKS_TOOL,
    writes: true,
    run: async (raw, call) => {
      try {
        const project = await call.project()
        if (Object.keys(raw).some(k => k !== 'args')) return { deny: 'Pass only args.' }
        const { args } = raw
        if (args === undefined || (Array.isArray(args) && !args.length)) return { result: await tasksView(project) }
        if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string') || !['case', 'idea', 'settings'].includes(args[0]))
          return { deny: 'Pass an array beginning with case, idea or settings.' }
        const path = args[0] === 'settings' ? 'workspace.toml' : args[0] === 'idea' ? 'ideas/data.mdb' : 'cases/data.mdb'
        await call.checkRead?.(`${DIR}/${path}`)
        const { value: result } = await archiveCall<{ value: unknown }>(project, { action: 'tasks', args })
        return { result: typeof result === 'string' ? result : JSON.stringify(result) }
      } catch (error) {
        return { deny: error instanceof Error ? error.message : String(error) }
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
        return { deny: error instanceof Error ? error.message : String(error) }
      }
    },
  },
  { name: STATUS_TOOL, run: async (_raw, call) => ({ result: supportLabel(call.level ?? 2) + '\n' + (await call.status()) }) },
  {
    name: SIZES_TOOL,
    run: async (raw, call) => {
      if (raw.role !== undefined && raw.role !== 'main' && raw.role !== 'worker') return { deny: 'Choose main or worker.' }
      return {
        result: await sizeReport(await call.project(), {
          level: call.level,
          canContinue: canContinue(call.host),
          role: raw.role,
          details: raw.details === true,
        }),
      }
    },
  },
  {
    name: SETUP_TOOL,
    writes: true,
    run: async (raw, call) => {
      const project = await call.project()
      if (raw.section === undefined) return { result: await setupReport(project, await call.loaded(), call.level, canContinue(call.host)) }
      if (raw.section === 'backup') return { result: await backupReport(project) }
      if (raw.section === 'migration') return { result: await migrationReport(project) }
      return { deny: 'Expected section backup or migration.' }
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
        const path = target?.path ?? (raw.name === undefined ? parsePath(raw, 'path') : recordPath(raw.name))
        if (path === null) return { deny: "path is the document, from the project's root." }
        if (raw.path !== undefined && knowledgePath(normalize(fromRoot(project.root, path)) ?? ''))
          return { deny: 'Use a knowledge name instead of its storage path.' }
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
          return { deny: 'Pass files as a nonempty array of paths.' }
        return {
          result: await docsMentioning(
            await call.project(),
            files.map(file => file.trim()),
            call.role !== 'main',
          ),
        }
      }
      return { deny: 'Pass the changed paths in files, even for one path.' }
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
    const loaded = await call.project()
    const project =
      role === 'main' && (row.name === RECORD_TOOL || row.name === TOOL)
        ? { ...loaded, activityChannel: activityChannel(loaded, call.host) }
        : loaded
    if (!project.started) return { deny: NOT_STARTED }
    if (!project.settings.enabled) return { deny: project.problem ?? DISABLED }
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
    if (row.name === RECORD_TOOL && [raw.entry, raw.annotation, raw.places, raw.detach].some(v => v !== undefined)) {
      if (
        role !== 'main' &&
        !(editor && raw.annotation === 'new' && raw.entry === undefined && raw.places === undefined && raw.detach === undefined)
      )
        return { deny: MAIN_SHIFT_TOOLS }
      try {
        const stale = await staleLayout(project)
        if (stale) return { deny: stale }
        return { result: await (raw.entry !== undefined ? editMapEntry(project, raw) : editAnnotation(project, raw, editor)) }
      } catch (error) {
        return { deny: String(error) }
      }
    }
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

const waitTools = TOOLS.map(tool => (tool.name === TOOL ? { ...tool, ...WAIT_TOOL } : tool))
export function hostTools(host?: ContextHost) {
  return canContinue(host) ? TOOLS : waitTools
}

// The tools a project shows: the one that starts Shift where it has not started, none where the mod is off, no docs
// tools where it keeps no docs.
export function shownTools(
  settings: Settings,
  started = true,
  role: ShiftRole = 'main',
  level: SupportLevel = 2,
  editShared = false,
  host?: ContextHost,
): Tool[] {
  if (!started) return role === 'main' ? TOOLS.filter(tool => tool.name === START_TOOL) : []
  if (!settings.enabled) return []

  const available = hostTools(host).filter(
    tool =>
      mayUseShiftTool(tool.name, role, editShared) &&
      (!tool.docs || docRoots(settings.docs).length > 0) &&
      (level !== 1 || tool.name !== TOOL),
  )
  return available
}

// What the agent is told when it starts Shift, or finds it running: the word, then the doctrine and the session's
// files as the next session start will give them, so the rest of this turn follows the same rules.
async function sessionBlock(project: Project, word: string, { host, level = 2, mapHash }: ToolCall) {
  const loaded = await sessionSnapshot(project, { refresh: 'observe' })
  const files = renderSessionFiles(loaded.files, await taskCounts(project))
  const doctrine = sessionDoctrine(project.settings, level, canContinue(host)).doctrineBody
  if (host) await observeContext(project, host, project.actor, 'shift-start', { role: 'main', doctrine, files })
  const result = [word, doctrine, files, level === 1 && host === 'codex' ? SERVER_HINT : ''].filter(Boolean).join('\n\n')
  if (project.settings.docs.sources.length && host && host !== 'claude-code') {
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

// A broken settings file disables Shift and reports the problem; records in an older layout are named; records the project's
// git would take in are kept out before the first shift too. `settle` false brings a session up to date with a
// project that runs — the tools, the commands, the doctrine — without what a session's start does to the project.
export async function startSession(
  project: Project,
  settle = true,
  openWorkspace = true,
  level: SupportLevel = 2,
  host?: ContextHost,
): Promise<SessionStart> {
  const { settings, problem } = project
  const rows: SessionStart['rows'] = []
  if (problem !== null) rows.push({ text: `${MOD}: ${problem} The mod stays ${settings.enabled ? 'on' : 'off'}.`, level: 'warning' })
  const result = (): SessionStart => ({
    enabled: settings.enabled,
    started: project.started,
    rows,
    tools: shownTools(settings, project.started, 'main', level, false, host),
    ...sessionDoctrine(settings, level, canContinue(host)),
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
