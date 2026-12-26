// One instance belongs to one active branch. In-flight callbacks retain that
// instance when the terminal switches projects, clears or navigates the tree.
import { createHash, randomUUID } from 'node:crypto'
import {
  afterTurn,
  archivedWait,
  type ContinueWith,
  deliveryStatus,
  dropWaiting,
  FAILURE_NOTE,
  FRESH_LOOP,
  type Loop,
  type LoopState,
  NOT_CONTINUED,
  OMP_DIGEST_LIMIT,
  OMP_INVALID_MODE,
  OMP_NEW_INPUT,
  OMP_OPEN_TODOS,
  OMP_SEPARATE_SHIFT,
  type Project,
  type Replacement,
  type WaitNote,
  wakeFor,
} from '../../../core/src/index'
import { projectAt } from '../store'
import type { CompactEvent, CompactOptions, Context, Entry, OmpPort, Stop, Summary, TodoSnapshot } from './port'

const channel = 'shift:channel'
const letterBranch = 'shift:letter-branch'
const wait = 'shift:wait'
const offer = 'shift:offer'
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
type Offer = { id: string; cached?: string | undefined; tag: string; hash: string }
type Checkpoint = { note?: WaitNote; id?: string; received?: string }
type Scope = { root: string; actor: string }
type Receipt = { event?: CompactEvent; finish(): void }
const boundary = (ctx: Context) => ctx.sessionManager.getBranch().findLast(e => 'type' in e && e.type === 'compaction')?.id

function shiftMode(): CompactOptions['mode'] | undefined {
  const mode = process.env.SHIFT_OMP_COMPACTION || 'soft'
  if (mode === 'soft' || mode === 'handoff') return mode
}

// OMP checks the latest branch snapshot before session_stop. A view or a
// failed change does not replace it; a manual edit or an empty list does.
function openTodos(entries: readonly Entry[]) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const { customType, data, message } = entries[i]!
    let snapshot: TodoSnapshot | undefined
    if (customType === 'user_todo_edit') snapshot = data as TodoSnapshot
    else if (message?.role === 'toolResult' && message.toolName === 'todo' && !message.isError && message.details?.op !== 'view')
      snapshot = message.details
    if (Array.isArray(snapshot?.phases))
      return snapshot.phases.some(phase =>
        phase.tasks.some(task => task.status === 'pending' || task.status === 'in_progress' || task.status === 'blocked'),
      )
  }
  return false
}

export class OmpTurn implements Loop {
  private readonly mode = shiftMode()
  private state: LoopState = FRESH_LOOP
  private anchor: string | null = null
  private letter?: string
  private offered?: Offer
  private writes = Promise.resolve()
  private confirming?: Promise<void>
  private stop?: Stop
  private receipt?: Receipt
  private attempt?: Promise<void>
  private flushed?: Promise<void>
  private competing?: 'input' | 'prompt'
  private changed = false
  private scope: Scope
  private active = true
  private replaced?: string

  constructor(
    private omp: OmpPort,
    private ctx: Context,
    actor: string,
  ) {
    this.scope = { root: ctx.cwd, actor }
  }

  get current() {
    return (
      this.active &&
      this.scope.root === (this.ctx.sessionManager.getCwd?.() ?? this.ctx.cwd) &&
      this.scope.actor === 'omp:' + this.ctx.sessionManager.getSessionId()
    )
  }
  close() {
    this.active = false
    this.receipt?.finish()
  }
  private save(key: string, value: unknown) {
    if (this.current) this.omp.appendEntry(key, { ...this.scope, value })
  }

  // A fork copies custom entries but has a new actor. Clear keeps the
  // session ID and starts a new path behind a reset boundary.
  async restore(fork: boolean) {
    const entries = this.ctx.sessionManager.getBranch()
    const start = entries.findLastIndex(e => 'type' in e && e.type === 'reset_boundary')
    let checkpoint: Checkpoint | undefined
    for (let i = start + 1; i < entries.length; i++) {
      const row = entries[i]!
      const data = row.data as (Scope & { value: unknown }) | undefined
      if (data?.root !== this.scope.root || data.actor !== this.scope.actor) continue
      switch (row.customType) {
        case letterBranch:
          this.letter = data.value as string
          break
        case channel:
          this.anchor = data.value as string
          checkpoint = undefined
          this.offered = undefined
          break
        case wait:
          checkpoint = data.value as Checkpoint
          break
        case offer:
          this.offered = data.value as Offer | undefined
          break
      }
    }
    if (fork || (start >= 0 && !this.letter)) {
      this.letter = randomUUID()
      this.save(letterBranch, this.letter)
    }
    const project = await this.project('start')
    this.state = { ...FRESH_LOOP, note: checkpoint?.note ?? null, received: checkpoint?.received }
    if (checkpoint?.id && project.started && project.settings.enabled) {
      const id = checkpoint.id
      const status = await deliveryStatus(project, id, project.actor, 'cache')
      if (status.saved?.id === id && status.saved.state === 'complete' && !status.removed) {
        this.state.note = { dir: id, context: await archivedWait(project, id, status.saved), files: ['letter'] }
      }
    }
    if (project.started && project.settings.enabled) await this.confirm(project)
    return project
  }

  async project(lifecycle?: 'start') {
    const { root, actor } = this.scope
    const project = await projectAt(root, actor, this.letter ? JSON.stringify([actor, this.letter]) : actor, lifecycle)
    project.deliveryKey = JSON.stringify([actor, this.anchor])
    return project
  }

  async read() {
    return this.state
  }
  async update(change: (state: LoopState) => LoopState) {
    const old = this.state
    const next = change(old)
    if (next.pending && next.pending !== old.pending) {
      if (!this.current) throw new Error('The active branch changed.')
      this.anchor = next.pending.dir
      this.save(channel, this.anchor)
      this.stop = undefined
      this.offered = undefined
      this.changed = false
      this.competing = undefined
      this.replaced = undefined
    }
    if (next.note !== old.note || next.received !== old.received) {
      const note = next.note
      // Rehydrate successful letters from the archive, including on rewind.
      this.save(wait, {
        received: next.received,
        ...(note && !note.files.includes(FAILURE_NOTE) && note.dir === this.replaced ? { id: note.dir } : { note }),
      })
    }
    this.state = next
  }
  tell(text: string, level: Parameters<Loop['tell']>[1]) {
    if (this.current) this.ctx.ui.notify(text, level)
  }

  offer(id: string, text: string, cached?: string) {
    const tag = 'shift:' + randomUUID()
    this.offered = { id, cached, tag, hash: digest(text) }
    this.save(offer, this.offered)
    return tag
  }
  // A prepared prompt can be discarded or retried. The session manager
  // commits the custom message asynchronously, after the context transform.
  async confirm(project: Project) {
    while (this.confirming) await this.confirming
    const sent = this.offered
    if (!sent || !this.current) return
    const match = this.ctx.sessionManager.getBranch().findLast(e => e.customType === sent.tag)
    if (
      !match ||
      !('type' in match) ||
      match.type !== 'custom_message' ||
      typeof match.content !== 'string' ||
      digest(match.content) !== sent.hash
    )
      return
    this.confirming = dropWaiting(this, project, sent.id, sent.cached)
    try {
      await this.confirming
      if (this.offered === sent) {
        this.offered = undefined
        this.save(offer, null)
      }
    } finally {
      this.confirming = undefined
    }
  }
  // OMP may execute multiple writes from the same model response in parallel.
  // Serialize before loading the project so a later call sees the new channel.
  write<T>(action: () => Promise<T>) {
    const next = this.writes.then(action)
    this.writes = next.then(
      () => {},
      () => {},
    )
    return next
  }
  async beforeShift(project: Project, ctx: Context) {
    if (!this.mode) throw new Error(OMP_INVALID_MODE)
    await this.confirm(project)
    if (this.state.received) await dropWaiting(this, project, this.state.received)
    if (this.busy) throw new Error('A shift is already in progress.')
    if (this.offered || this.state.received) throw new Error('The preceding Shift message has not been confirmed. Retry after delivery.')
    // A sibling call can update todos directly or through a nested tool.
    const batch = ctx.toolContext?.toolCall
    if (batch && batch.toolCalls.length > 1) throw new Error(OMP_SEPARATE_SHIFT)
    if (this.omp.getActiveTools().includes('todo') && openTodos(ctx.sessionManager.getBranch())) throw new Error(OMP_OPEN_TODOS)
  }
  get busy() {
    return !!(this.state.pending || this.state.letting || this.attempt)
  }
  input() {
    // OMP reports local commands here too, even if no prompt follows.
    this.competing ??= 'input'
  }
  async prompt() {
    this.competing = 'prompt'
    // A steer can arrive inside the accepting run. Retire the snapshot
    // before preparing that prompt so the agent can revise and retry now.
    // Never wait for the terminal flush: it can be waiting for this prompt.
    if (this.state.pending && !this.attempt) await this.end(false)
    if (this.attempt) await this.attempt
  }
  stopped(event: Stop) {
    if (this.state.pending) this.stop = event
  }
  compacted(event: CompactEvent) {
    if (!this.receipt) {
      this.changed = true
      return false
    }
    if (this.receipt.event) this.changed = true
    this.receipt.event = event
    this.receipt.finish()
    return true
  }

  private compact(instructions: string, stop?: Stop): Promise<Replacement> {
    const ctx = this.ctx
    const mode = this.mode
    if (!mode) return Promise.resolve({ outcome: 'refused', reason: OMP_INVALID_MODE })
    if (this.competing === 'prompt') return Promise.resolve({ outcome: 'refused', reason: OMP_NEW_INPUT })
    if (
      this.competing ||
      !this.current ||
      this.changed ||
      !stop ||
      stop.signal.aborted ||
      !ctx.compact ||
      !ctx.isIdle() ||
      ctx.hasPendingMessages()
    )
      return Promise.resolve({ outcome: 'refused', reason: 'the run or active conversation changed' })
    const previous = boundary(ctx)
    // TUI swallows cancellation and even "nothing to compact". Conversely,
    // it can start flushing owner prompts before the call returns. Settle on
    // the matching committed entry and callback, then wait for flush to wake.
    return new Promise(resolve => {
      let result: Summary | undefined
      let error: Error | undefined
      const finish = (returned = false) => {
        if (this.receipt !== receipt) return
        const event = receipt.event
        if (!returned && this.current && !(result && event) && !error) return
        this.receipt = undefined
        const entry = event?.compactionEntry
        const latest = boundary(ctx)
        if (
          this.current &&
          !this.changed &&
          !error &&
          result &&
          entry &&
          !event?.fromExtension &&
          (entry.method === mode || (mode === 'soft' && entry.method === undefined)) &&
          latest !== previous &&
          latest === entry.id &&
          result.summary === entry.summary &&
          result.firstKeptEntryId === entry.firstKeptEntryId
        ) {
          this.replaced = this.anchor ?? undefined
          resolve({ outcome: 'replaced', before: result.tokensBefore || undefined })
        } else {
          const refused = error && this.current && !this.changed && previous === latest && !event
          // OMP budgets a split turn's prefix separately. Only the main
          // digest uses summaryMaxTokens. Never change the user's settings.
          const reason = error?.message ?? 'No matching replacement on the active branch.'
          const limited =
            mode === 'soft' && refused && reason.endsWith('Summarization failed: model output ended incomplete (stopReason: length)')
          resolve({ outcome: refused ? 'refused' : 'unknown', reason: limited ? OMP_DIGEST_LIMIT : reason })
        }
      }
      const receipt: Receipt = { finish }
      this.receipt = receipt
      const fail = (cause: Error) => {
        error = cause
        finish()
      }
      try {
        this.flushed = ctx.compact!({
          mode,
          internalGuidance: instructions,
          suppressContinuation: true,
          onComplete: done => {
            result = done
            finish()
          },
          onError: fail,
        }).then(() => finish(true), fail)
      } catch (err) {
        fail(new Error(String(err)))
      }
    })
  }

  readonly resume: ContinueWith = async text => {
    await this.omp.sendUserMessage!(text, { attribution: 'agent', deliverAs: 'aside' })
  }

  // A built-in reminder can resume the tool loop without a new prompt or a
  // session_stop. Only a new action or a replacement proves the turn moved on.
  async interruptPending(reason: string) {
    const id = this.state.pending?.dir
    if (!id || this.attempt) return
    await this.write(async () => {
      if (this.state.pending?.dir === id && !this.attempt) await this.end(false, reason)
    })
  }

  async end(willContinue: boolean, interruption?: string) {
    const stop = this.stop
    this.stop = undefined
    if (willContinue || !this.current) return
    const pending = this.state.pending
    if (!pending) {
      if (this.offered) await this.confirm(await this.project())
      return
    }
    if (this.attempt) return
    // A later prompt can arrive while the project loads. It must not
    // reclassify a host abort as a steer from inside the accepting run.
    const aborted = this.competing !== 'prompt' && stop?.last_assistant_message?.stopReason !== 'stop'
    const settle = async () => {
      const project = await this.project()
      // Park both outcomes. OMP wakes only for a confirmed replacement,
      // never to report a refusal to a prompt already in progress.
      await afterTurn(
        project,
        this,
        {
          fill: async () => this.ctx.getContextUsage()?.tokens,
          letGo: async instructions => (interruption ? { outcome: 'refused', reason: interruption } : this.compact(instructions, stop)),
        },
        (!interruption && (aborted || this.changed)) || !this.current || !project.settings.enabled || !project.started,
        pending.dir,
      )
    }
    const attempt = settle()
    this.attempt = attempt
    try {
      await attempt
      await this.flushed
    } finally {
      this.flushed = undefined
      this.attempt = undefined
    }
    if (
      !this.omp.sendUserMessage ||
      this.replaced !== pending.dir ||
      pending.after !== 'continue' ||
      !this.current ||
      this.changed ||
      this.competing ||
      this.state.note?.dir !== pending.dir ||
      this.state.note.files.includes(FAILURE_NOTE) ||
      !this.ctx.isIdle() ||
      this.ctx.hasPendingMessages()
    )
      return
    // A hidden nextTurn message skips system prompt preparation on idle OMP.
    // Send only the trigger here. The regular prompt hook supplies the letter.
    void this.resume(wakeFor(pending.dir)).catch((err: unknown) => this.tell(NOT_CONTINUED(String(err)), 'warning'))
  }
}
