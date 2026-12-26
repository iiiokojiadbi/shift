import { type Plugin } from '@opencode/plugin'
import {
  mergeClaims,
  registerSub,
  replacedWatch,
  retainPending,
  type Suggestions,
  type WorkerMemory,
  type WorkerWatch,
} from '../../../core/src/index'
import { projectAt } from '../store'
import { type sessionStore } from './sessions'

type WorkerPatch = {
  files: Record<string, WorkerWatch['files'][string] | null>
  suggested: Suggestions
  mode?: WorkerWatch['mode']
  sources?: Record<string, string | boolean | null>
  linkIssues?: Record<string, boolean>
}

export type WorkerOffer = {
  messageID: string
  notice: string
  patch: WorkerPatch
  reservedUntil?: number
  added?: string[]
  edited?: string[]
}

export type WorkerCarry = WorkerWatch & { offers?: WorkerOffer[] }

export type WorkerState = WorkerMemory & { offers?: WorkerOffer[] }

// Compaction or a later edit may have advanced the file baseline before
// the inbox rejected the notice. Only retry reviews that are still pending.
export function retryWorkerChanges(state: WorkerState, offer: WorkerOffer) {
  const files = state.watch?.files
  if (!files) return
  for (const [path, titles] of Object.entries(offer.patch.suggested)) {
    if (!titles.length) continue
    // The next admission can replace the accepted file with a snapshot
    // that already includes this review, without owning its receipt.
    const file = files[path]
    if (file?.pending?.length) files[path] = { ...file, retryReview: true }
    for (const other of state.offers ?? []) {
      const queued = other.patch.files[path]
      if (other !== offer && queued?.pending?.length) other.patch.files[path] = { ...queued, retryReview: true }
    }
  }
  for (const path of offer.added ?? []) if (offer.patch.suggested[path]) delete files[path]
  for (const path of offer.edited ?? []) {
    const file = files[path]
    if (file && offer.patch.suggested[path]) files[path] = { ...file, edited: true }
  }
}

// Compaction replaces the baseline, not the inbox. Keep the reminder
// claims and how to retry them, never an old file snapshot.
export function workerCarry(saved?: WorkerState): WorkerCarry | undefined {
  const watch = saved?.watch
  if (!watch) return
  const carry = replacedWatch(watch)
  if (!saved.offers?.length) return carry
  const offers: WorkerOffer[] = []
  for (const offer of saved.offers ?? []) {
    const { suggested } = offer.patch
    if (Object.keys(suggested).length) offers.push({ ...offer, patch: { files: {}, suggested } })
  }
  return { ...(carry ?? { root: watch.root, files: {}, replaced: true }), offers }
}

// Compare against offered changes, but persist only the paths each prompt
// owns. A cancelled prompt cannot roll back a later tool's observation.
export function workerPatch(state: WorkerState, before: WorkerWatch, after: WorkerWatch) {
  const patch: WorkerPatch = { files: {}, suggested: {} }
  for (const [path, value] of Object.entries(after.files)) {
    const old = before.files[path]
    if (old !== value && (!old || JSON.stringify(value) !== JSON.stringify(old))) patch.files[path] = value
  }
  for (const path in before.files) if (!Object.hasOwn(after.files, path)) patch.files[path] = null
  if (after.suggested !== before.suggested) {
    // A retired review title belongs to the receipt that already held it.
    // Shrinking a reservation must not create an accepted reminder.
    if (state.watch?.suggested) state.watch.suggested = retainPending(state.watch.suggested, after.files)
    for (const offer of state.offers ?? []) offer.patch.suggested = retainPending(offer.patch.suggested, after.files)!
    for (const [path, titles] of Object.entries(after.suggested ?? {})) {
      const prior = before.suggested?.[path]
      if (!prior) patch.suggested[path] = titles
      else if (prior !== titles) {
        const added = titles.filter(title => !prior.includes(title))
        if (added.length) patch.suggested[path] = added
      }
    }
  }
  // Each queued turn owns only its changed links. Accepting a later turn
  // must not acknowledge the earlier turn's independent warnings.
  if (after.linkIssues) {
    const prior = new Set(before.linkIssues)
    const current = new Set(after.linkIssues)
    if (!before.linkIssues) patch.linkIssues = {}
    for (const id of current) if (!prior.has(id)) (patch.linkIssues ??= {})[id] = true
    for (const id of prior) if (!current.has(id)) (patch.linkIssues ??= {})[id] = false
  }
  if (after.mode !== before.mode) patch.mode = after.mode
  // Another offer may own part of the observed state. Only acknowledge
  // claims, routes and marks that changed in this delivery.
  if (after.sources !== before.sources) {
    for (const [id, value] of Object.entries(after.sources ?? {})) if (before.sources?.[id] !== value) (patch.sources ??= {})[id] = value
    for (const id in before.sources) if (after.sources?.[id] === undefined) (patch.sources ??= {})[id] = null
  }
  return patch
}

function applyWorkerPatch(watch: WorkerWatch, patch: WorkerPatch) {
  const files = { ...watch.files }
  for (const [path, value] of Object.entries(patch.files)) {
    if (value) files[path] = value
    else delete files[path]
  }
  const next = { ...watch, files }
  if (Object.keys(patch.suggested).length) next.suggested = mergeClaims(watch.suggested, patch.suggested)
  if (patch.linkIssues) {
    const issues = new Set(watch.linkIssues)
    for (const [id, broken] of Object.entries(patch.linkIssues)) {
      if (broken) issues.add(id)
      else issues.delete(id)
    }
    next.linkIssues = [...issues]
  }
  if (patch.mode) next.mode = patch.mode
  if (patch.sources) {
    const sources = { ...watch.sources }
    for (const [id, value] of Object.entries(patch.sources)) {
      if (value === null) delete sources[id]
      else sources[id] = value
    }
    next.sources = Object.keys(sources).length ? sources : undefined
  }
  return next
}

export function workerView(state: WorkerState) {
  let watch = state.watch
  for (const offer of state.offers ?? []) if (watch && offer.reservedUntil !== undefined) watch = applyWorkerPatch(watch, offer.patch)
  if (watch?.suggested && !state.watch?.suggested) watch.introPending = true
  return watch
}

export function commitWorkerPatch(state: WorkerState, patch: WorkerPatch, through?: WorkerOffer) {
  if (state.watch) state.watch = applyWorkerPatch(state.watch, patch)
  for (const older of state.offers ?? []) {
    if (older === through) break
    for (const path in patch.files) delete older.patch.files[path]
    // An older prompt can still own a different title in the same file.
    for (const path in patch.suggested) if (!older.patch.suggested[path]?.length) delete older.patch.suggested[path]
    if (older.patch.linkIssues) for (const id in patch.linkIssues) delete older.patch.linkIssues[id]
    if (patch.mode) delete older.patch.mode
    if (older.patch.sources) for (const id in patch.sources) delete older.patch.sources[id]
  }
}

export function workerUpdate(saved: WorkerState, before: WorkerWatch | undefined, memory: WorkerMemory) {
  if (!before || !memory.watch || !saved.offers?.length) return memory
  commitWorkerPatch(saved, workerPatch(saved, before, memory.watch))
  return { ...memory, watch: saved.watch, offers: saved.offers }
}

export const workerKey = (id: string) => `worker-block:${id}`

type Client = Parameters<Plugin.Plugin['setup']>[0]
export function workerSessions(
  ctx: Pick<Client, 'session' | 'storage' | 'location'>,
  canEdit: (id: string) => Promise<boolean>,
  keep: ReturnType<typeof sessionStore>['keep'],
) {
  const root = ctx.location.directory
  const workerPrompts = new Map<string, Promise<void>>()
  async function updateWorker(sessionID: string, work: () => Promise<void>) {
    const previous = workerPrompts.get(sessionID)
    const task = previous ? previous.then(work, work) : work()
    workerPrompts.set(sessionID, task)
    try {
      await task
    } finally {
      if (workerPrompts.get(sessionID) === task) workerPrompts.delete(sessionID)
    }
  }

  // Enqueued inputs are still cancellable. Only advance the watch when the notice appears in history.
  async function workerState(sessionID: string): Promise<WorkerState | undefined> {
    let state = (await ctx.storage.get(workerKey(sessionID))) as WorkerState | undefined
    if (!state) {
      const old = (await ctx.storage.get(`worker-watch:${sessionID}`)) as WorkerCarry | undefined
      if (old?.root !== root) return
      const first = await registerSub(await projectAt(root, sessionID), await canEdit(sessionID)).context(old)
      if (!first) return
      const watch = old.replaced ? first.memory.watch : old
      for (const offer of old.offers ?? []) offer.patch.suggested = retainPending(offer.patch.suggested, watch?.files)!
      state = { ...first.memory, watch, offers: old.offers }
      await keep(workerKey(sessionID), state)
      await keep(`worker-watch:${sessionID}`, null)
    }
    if (!state.offers?.length) return state
    const messages = await ctx.session.context({ sessionID }).catch(() => undefined)
    if (!messages) return state
    const remaining = state.offers.filter(offer => {
      const message = messages.find(m => m.type === 'user' && m.id === offer.messageID)
      if (!message && (!offer.reservedUntil || Date.now() < offer.reservedUntil)) return true
      if (message?.type === 'user' && message.text.includes(offer.notice)) commitWorkerPatch(state, offer.patch, offer)
      else retryWorkerChanges(state, offer)
      return false
    })
    if (remaining.length !== state.offers.length) {
      state.offers = remaining
      await keep(workerKey(sessionID), state)
    }
    return state
  }

  return { updateWorker, workerState }
}
