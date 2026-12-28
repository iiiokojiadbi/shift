// The next primary request can precede the end event. Keep the summary
// hooks and the ordered start/end stream paired even when one runs ahead.
interface Installation {
  finished: Promise<void>
  release: () => void
  hook?: boolean
  started?: boolean
  applying?: boolean
  expired?: boolean
}

type History = { queue: Installation[]; sequence?: number; lastEnd?: string }
type Change = { kind: string; id?: string; sequence?: number; sessionID?: string }

export class Compactions {
  private sessions = new Map<string, History>()

  constructor(private readonly eventWait = 2000) {}

  private history(id: string) {
    let history = this.sessions.get(id)
    if (!history) {
      history = { queue: [] }
      this.sessions.set(id, history)
    }
    return history
  }

  private append(queue: Installation[]) {
    let release!: () => void
    const finished = new Promise<void>(resolve => {
      release = resolve
    })
    const next: Installation = { finished, release }
    queue.push(next)
    return next
  }

  begin(id: string, signal: 'hook' | 'started' = 'hook') {
    const { queue } = this.history(id)
    const entry = queue.find(item => !item.applying && !item[signal]) ?? this.append(queue)
    entry[signal] = true
  }

  // Only an accepted terminal event closes an attempt. An old end can also
  // be recognized later, when the session loads its persisted event ID.
  async event(change: Change, handle: () => Promise<void | 'replayed'>) {
    const id = change.sessionID
    if (id && (change.kind === 'session.deleted' || change.kind === 'session.revert.committed')) {
      // A later hook can start while an earlier reset is still saving.
      const state = this.sessions.get(id)
      const earlier = state?.queue.splice(0) ?? []
      if (change.kind === 'session.deleted') this.sessions.delete(id)
      try {
        await handle()
      } finally {
        for (const pending of earlier) pending.release()
      }
      return
    }
    if (!id || !change.kind.startsWith('session.compaction.')) {
      await handle()
      return
    }
    if (change.kind === 'session.compaction.delta') return
    const state = this.history(id)
    if (change.sequence !== undefined) {
      if (state.sequence !== undefined && state.sequence >= change.sequence) return
      state.sequence = change.sequence
    }
    if (change.kind === 'session.compaction.started') this.begin(id, 'started')
    if (change.kind !== 'session.compaction.ended' && change.kind !== 'session.compaction.failed') {
      await handle()
      return
    }
    if (change.id && change.id === state.lastEnd) return
    const pending = state.queue[0]
    const entry = pending ?? this.append(state.queue)
    entry.applying = true
    let replayed = false
    try {
      replayed = (await handle()) === 'replayed'
      if (!replayed && change.id) state.lastEnd = change.id
    } finally {
      if (replayed && pending && !entry.expired) entry.applying = false
      else {
        if (state.queue[0] === entry) state.queue.shift()
        entry.release()
      }
    }
  }

  private cancel(id: string) {
    const state = this.sessions.get(id)
    if (state) for (const item of state.queue) item.release()
    this.sessions.delete(id)
  }

  close() {
    for (const id of this.sessions.keys()) this.cancel(id)
  }

  // A prompt can itself precede replacement. Only a primary context can
  // wait for an end event. A missing event never authorizes another turn.
  async before(id: string, hook: 'prompt' | 'context') {
    const queue = this.sessions.get(id)?.queue
    if (!queue?.length) return
    // An event already being applied owns the reset and the archive write.
    // Start the missing-event deadline separately for each queued attempt.
    for (const pending of queue.slice()) {
      if (hook === 'prompt' && !pending.applying) break
      const timer = setTimeout(() => {
        const index = queue.indexOf(pending)
        pending.expired = true
        if (index < 0 || pending.applying) return
        queue.splice(index, 1)
        pending.release()
      }, this.eventWait)
      try {
        await pending.finished
      } finally {
        clearTimeout(timer)
      }
    }
  }
}
