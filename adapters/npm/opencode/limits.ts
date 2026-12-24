// The TUI has the session report. The server can only see the model limits.
// Use a server-issued ticket so a late report cannot revive an obsolete measurement.
export const limitRpc = {
  id: 'shift',
  methods: { begin: { input: {}, output: {} }, report: { input: {}, output: {} } },
  events: {},
}

export function modelKey(model: { providerID: string; id: string }) {
  return JSON.stringify([model.providerID, model.id])
}

type Measurement = { window: number; threshold: number | null }
type Slot = { model: string; ticket: string; started: number; value?: Measurement }

export function sessionLimits(now = Date.now) {
  const slots = new Map<string, Slot>()
  const revisions = new Map<string, symbol>()
  const lifetime = 300_000
  const timeout = 10_000

  // A model lookup or role check can outlive the session settings it started with.
  function watch(sessionID: string) {
    const revision = revisions.get(sessionID) ?? Symbol()
    revisions.set(sessionID, revision)
    return () => revisions.get(sessionID) === revision
  }

  function begin(sessionID: string, model: string) {
    const started = now()
    const previous = slots.get(sessionID)
    if (previous?.model === model && started - previous.started < (previous.value ? lifetime : timeout)) return null
    const ticket = crypto.randomUUID()
    slots.set(sessionID, { model, ticket, started })
    return ticket
  }

  function report(input: unknown) {
    if (!input || typeof input !== 'object') return false
    const { sessionID, ticket, model, window, threshold } = input as Record<string, unknown>
    if (typeof sessionID !== 'string') return false
    const slot = slots.get(sessionID)
    if (!slot || slot.ticket !== ticket || slot.value || now() - slot.started >= timeout) return false
    if (
      model !== slot.model ||
      typeof window !== 'number' ||
      !Number.isSafeInteger(window) ||
      window <= 0 ||
      (threshold !== null && (typeof threshold !== 'number' || !Number.isSafeInteger(threshold) || threshold <= 0 || threshold > window))
    ) {
      slots.delete(sessionID)
      return false
    }
    slot.value = { window, threshold }
    return true
  }

  function read(sessionID: string, model: string, window: number) {
    const slot = slots.get(sessionID)
    if (!slot?.value) return undefined
    if (now() - slot.started >= lifetime) slots.delete(sessionID)
    else if (slot.model === model && slot.value.window === window) return slot.value.threshold
    return undefined
  }

  function invalidate(sessionID?: string) {
    if (sessionID === undefined) {
      revisions.clear()
      slots.clear()
    } else {
      revisions.delete(sessionID)
      slots.delete(sessionID)
    }
  }

  return { watch, begin, report, read, invalidate }
}
