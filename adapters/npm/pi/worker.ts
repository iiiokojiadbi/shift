import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import {
  acknowledgeWorkerWrite,
  type MapUpdate,
  MOD,
  observeContext,
  type Project,
  type Receipt,
  registerShift,
  replacedWatch,
  type ShiftRole,
  type WorkerMemory,
  type WorkerWatch,
} from '../../../core/src/index'
import { branchProject, receipts, SUGGESTION_ENTRY } from './branch'

// Children keep the launcher's tools. Never restore a standalone worker's block into a child.
export function piWorker(pi: ExtensionAPI, child: boolean, access: () => { role: ShiftRole; editShared: boolean }) {
  let carried: WorkerWatch | undefined
  const batch = new Set<string>()
  async function knowledge(project: Project, saved?: WorkerMemory) {
    const { role, editShared } = access()
    return registerShift({
      knowledge: {
        role: child ? 'worker' : role,
        editShared: !child && editShared,
        project: async () => project,
        tools: !child,
        notifyChanges: true,
      },
    }).context(saved ?? carried)
  }
  const workerEntry = child ? `${MOD}:child-watch` : `${MOD}:worker-watch`
  let persist = false
  let memory: WorkerMemory | undefined
  let session = ''
  let pending: WorkerMemory | undefined
  function restore(ctx: ExtensionContext) {
    const id = ctx.sessionManager.getSessionId()
    if (session !== id) {
      session = id
      persist = !child || !!ctx.sessionManager.getSessionFile?.()
      carried = undefined
      batch.clear()
      pending = memory = undefined
      for (const entry of ctx.sessionManager.getBranch().toReversed()) {
        if (entry.type === 'compaction') break
        if (entry.type === 'custom' && entry.customType === SUGGESTION_ENTRY) {
          const suggested = receipts(ctx, entry.data, access().role)
          if (suggested) carried = { root: ctx.cwd, files: {}, suggested, replaced: true }
          break
        }
        if (entry.type === 'custom' && entry.customType === workerEntry) {
          memory = entry.data as WorkerMemory
          break
        }
      }
    }
  }
  function remember(value: WorkerMemory) {
    memory = value
    if (persist) pi.appendEntry(workerEntry, value)
  }
  async function prompt(ctx: ExtensionContext, project?: Project) {
    restore(ctx)
    const block = await knowledge(project ?? (await branchProject(ctx)), memory)
    pending = block?.changed ? block.memory : undefined
    if (block?.notice) return { message: { customType: MOD, content: block.notice, display: false } }
  }

  async function context(ctx: ExtensionContext) {
    restore(ctx)
    const project = await branchProject(ctx)
    const block = await knowledge(project, pending ?? memory)
    if (!block) return
    if (pending) remember(pending)
    else if (!block.notice && block.changed) remember(block.memory)
    pending = undefined
    await observeContext(project, 'pi', session, 'prompt', block.memory.observation)

    return block.text
  }
  function clear() {
    carried = replacedWatch(memory?.watch ?? carried)
    batch.clear()
    pending = memory = undefined
  }
  async function result(ctx: ExtensionContext, id: string) {
    restore(ctx)
    batch.delete(id)
    if (batch.size) return
    const block = await knowledge(await branchProject(ctx), memory)
    if (!block?.changed) return
    remember(block.memory)
    return block.notice
  }

  function receipt(actor: string): Receipt {
    return async (...args) => {
      if (memory && session === actor) remember({ ...memory, watch: acknowledgeWorkerWrite(memory.watch, ...args) })
    }
  }

  return {
    prompt,
    context,
    receipt,
    mapReader(actor: string): MapUpdate {
      return async change => {
        if (session !== actor || !memory?.watch) return
        const cursor = change(memory.watch.cursor)
        if (cursor !== memory.watch.cursor) remember({ ...memory, watch: { ...memory.watch, cursor } })
      }
    },
    clear,
    invalidate() {
      session = ''
    },
    suggestions: () => memory?.watch?.suggested ?? carried?.suggested,
    begin(ctx: ExtensionContext, id: string) {
      restore(ctx)
      batch.add(id)
    },
    cancel(id: string) {
      batch.delete(id)
    },
    result,
  }
}
