import { type WorkerWatch } from './changes'
import { type KnowledgeOptions, type WorkerMemory, workerMemory } from './flows'
import type { LetGoHarness } from './loop'
import type { Project } from './project'
import { MAIN_SHIFT_TOOLS } from './role'
import { type KnowledgeCall, mayUseShiftTool, type MemoryPorts, type ShiftPorts, shownTools, type Tool, type ToolDone } from './tools'
import type { SupportLevel } from './types'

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

export function registerShift(modules: ShiftModules) {
  const { knowledge, memory, shift } = modules
  if ((modules.continue !== undefined && (!shift || typeof modules.continue !== 'function')) || (shift && !memory))
    throw Error('Shift modules must be registered in order.')
  const { tools = false, notifyChanges = false, ...call } = knowledge
  const role = call.role === 'main' && (call.subagent || !memory) ? 'worker' : call.role
  const level: SupportLevel | undefined = role !== 'main' ? undefined : !shift ? 1 : modules.continue ? 3 : 2
  return {
    role,
    level,
    continueWith: level === 3 ? modules.continue : undefined,
    async context(saved?: WorkerMemory | WorkerWatch) {
      if (role !== 'worker') return null
      return workerMemory(await call.project(), saved, { tools, notifyChanges })
    },
    async tools() {
      if (role !== 'main' && (role !== 'worker' || !tools)) return []
      const project = await call.project()
      return shownTools(project.settings, project.started, role, level)
    },
    async run(tool: Tool, raw: Record<string, unknown>): Promise<ToolDone> {
      if (!mayUseShiftTool(tool.name, role)) return { deny: MAIN_SHIFT_TOOLS }
      if (!level || !memory) return tools ? tool.run(raw, { ...call, role }) : { deny: MAIN_SHIFT_TOOLS }
      if (mayUseShiftTool(tool.name, 'worker')) return tool.run(raw, call)
      // Structural port implementations may also carry a different caller or level.
      const { receipt, loaded, status } = memory()
      const ports = { ...call, receipt, loaded, status, level }
      if (!shift || !tool.needsShift?.(raw)) return tool.run(raw, ports)
      const { loop, sessionId, now, cannotLetGo } = shift()
      return tool.run(raw, { ...ports, loop, sessionId, now, cannotLetGo })
    },
  }
}

// For hosts that have already verified a worker and offer all three reads.
export function registerSub(project: Project) {
  return registerShift({ knowledge: { role: 'worker', project: async () => project, tools: true, notifyChanges: true } })
}
