import type { WorkerWatch } from '../context/changes'
import { type KnowledgeOptions, type WorkerMemory, workerMemory } from '../context/session'
import type { Project } from '../project/load'
import { MAIN_SHIFT_TOOLS } from '../project/role'
import type { LetGoHarness } from '../shift/loop'
import type { SupportLevel } from '../types'
import { type KnowledgeCall, mayUseShiftTool, type MemoryPorts, type ShiftPorts, shownTools, type Tool, type ToolDone } from './registry'

export type ContinueWith = NonNullable<LetGoHarness['continueWith']>

// Host events can arrive on a shared server. Bind these ports to the current caller, never the catalog owner.
export type ShiftModules = { knowledge: KnowledgeCall & KnowledgeOptions } & (
  | { memory?: never; shift?: never; continue?: never }
  | { memory: () => MemoryPorts; shift?: never; continue?: never }
  | { memory: () => MemoryPorts; shift: () => ShiftPorts; continue?: ContinueWith }
)

export function handoverModules(level: SupportLevel, shift: () => ShiftPorts, resume: ContinueWith) {
  return level === 1 ? {} : { shift, continue: level === 3 ? resume : undefined }
}

// Some tool callers fill every optional field, including an empty or repeated
// single read alongside the batch. Accept only an unambiguous request.
export function normalizeReadInput(name: string, args: Record<string, unknown>) {
  if (name === 'shift_record' && args.entry === '') {
    const { entry: _empty, ...rest } = args
    args = rest
  }
  if (name === 'shift_record' && (args.entry !== undefined || args.targets !== undefined || args.annotation !== undefined)) {
    const { i: _intent, ...batch } = args
    return batch
  }
  if (name !== 'shift_read') return args
  const { i: _intent, reads, ...single } = args
  if (single.case === '') delete single.case
  if (single.name === '') delete single.name
  if (single.path === '') delete single.path
  if (Array.isArray(single.sections) && single.sections.length === 0) delete single.sections
  if (single.partial === false) delete single.partial
  if (single.case !== undefined) {
    if (single.full === false) delete single.full
    if (single.missing === '') delete single.missing
    if (single.annotation === '') delete single.annotation
    if (single.numbered === false) delete single.numbered
    if (single.section === '') delete single.section
    if (Array.isArray(single.ids) && !single.ids.length) delete single.ids
    return reads === undefined || (Array.isArray(reads) && !reads.length) ? single : { ...single, reads }
  }
  if (Array.isArray(single.ids)) {
    if (!single.ids.length && (single.name || single.path || Array.isArray(reads))) delete single.ids
    else if (
      single.ids.length &&
      (single.partial === undefined || single.partial === true) &&
      (!Array.isArray(reads) ? reads === undefined : !reads.length) &&
      single.path === undefined &&
      single.name === undefined &&
      single.sections === undefined &&
      (single.section === '' || single.section === undefined) &&
      (single.numbered === false || single.numbered === undefined)
    )
      return single.partial ? { ids: single.ids, partial: true } : { ids: single.ids }
  }
  if (single.section === '') delete single.section
  if (!Array.isArray(reads)) return reads === undefined ? single : args
  if (!reads.length && (single.name || single.path)) return single
  const batch = reads.map(row => {
    if (!row || typeof row !== 'object') return row
    const item = { ...row }
    for (const k of ['section', 'name', 'path', 'id']) if (item[k] === '') delete item[k]
    if (item.id && item.numbered === false) delete item.numbered
    return item
  })
  const first = batch[0]
  if (
    first &&
    (single.name === undefined || single.name === first.name) &&
    (single.path === undefined || single.path === first.path) &&
    (single.section === undefined || single.section === first.section) &&
    (single.numbered === undefined || single.numbered === false || (single.numbered === true && first.numbered === true))
  ) {
    delete single.name
    delete single.path
    delete single.section
    delete single.numbered
  }
  return { ...single, reads: batch }
}

export function registerShift(modules: ShiftModules) {
  const { knowledge, memory, shift } = modules
  if ((modules.continue !== undefined && (!shift || typeof modules.continue !== 'function')) || (shift && !memory))
    throw Error('Shift modules must be registered in order.')
  const { tools = false, notifyChanges = false, ...call } = knowledge
  const role = call.role === 'main' && (call.subagent || !memory) ? 'worker' : call.role
  const editShared = tools && role === 'worker' && call.role === 'worker' && !call.subagent && call.editShared === true
  const level: SupportLevel | undefined = role !== 'main' ? undefined : !shift ? 1 : modules.continue ? 3 : 2
  return {
    role,
    level,
    continueWith: level === 3 ? modules.continue : undefined,
    async context(saved?: WorkerMemory | WorkerWatch) {
      if (role !== 'worker') return null
      return workerMemory(await call.project(), saved, { tools, notifyChanges, editShared })
    },
    async tools() {
      if (role !== 'main' && (role !== 'worker' || !tools)) return []
      const project = await call.project()
      return shownTools(project.settings, project.started, role, level, editShared)
    },
    async run(tool: Tool, raw: Record<string, unknown>): Promise<ToolDone> {
      if (!mayUseShiftTool(tool.name, role, editShared)) return { deny: MAIN_SHIFT_TOOLS }
      if (!level || !memory) return tools ? tool.run(raw, { ...call, role, editShared }) : { deny: MAIN_SHIFT_TOOLS }
      if (mayUseShiftTool(tool.name, 'worker')) return tool.run(raw, call)
      // Structural port implementations may also carry a different caller or level.
      const { receipt, loaded, status, reading } = memory()
      const ports = { ...call, receipt, loaded, status, reading, level }
      if (!shift || !tool.needsShift?.(raw)) return tool.run(raw, ports)
      const { loop, sessionId, now, cannotLetGo } = shift()
      return tool.run(raw, { ...ports, loop, sessionId, now, cannotLetGo })
    },
  }
}

// The adapter verifies the worker and any additional editing capability.
export function registerSub(project: Project, editShared = false) {
  return registerShift({ knowledge: { role: 'worker', editShared, project: async () => project, tools: true, notifyChanges: true } })
}
