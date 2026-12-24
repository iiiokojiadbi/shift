// A smaller fill or an accepted request is not evidence of a new history.
// Each adapter observes its own session and translates only terminal events.
export type Replacement =
  | { outcome: 'replaced'; before?: number; after?: number; carried?: boolean }
  | { outcome: 'refused'; reason: string }
  | { outcome: 'unknown'; reason: string }

export type ReportReplacement = (result: Replacement) => void

// Hosts with a request and a separate event stream can report either first.
// Each invocation owns its callback. Late and duplicate reports cannot settle another attempt.
export async function awaitReplacement(start: (report: ReportReplacement) => void | Promise<void>): Promise<Replacement> {
  return new Promise<Replacement>((resolve, reject) => {
    let accepted = false
    let terminal: Replacement | undefined
    const request = start(result => {
      // A disconnect before the request resolves still leaves success unconfirmed.
      if (terminal && !(result.outcome === 'unknown' && !accepted && terminal.outcome === 'replaced')) return
      terminal = result
      // A successful replacement needs both the request and its matching
      // event. Refusal or lost contact can terminate even a stalled request.
      if (accepted || result.outcome !== 'replaced') resolve(result)
    })
    Promise.resolve(request).then(() => {
      accepted = true
      if (terminal) resolve(terminal)
    }, reject)
  })
}

// A host with a separate prompt hook persists these phases across calls.
// Only a recorded offer is final. A later owner prompt can retry a lost one.
export type DeliveryPhase = 'prepared' | 'ready' | 'offered' | 'delivered'

export type PromptDelivery = {
  // Both reads and the wake are scoped to the accepted shift and its session.
  phase(): DeliveryPhase | undefined
  // Return a promise when a competing turn can still claim the letter.
  ownerTurn(): Promise<void> | undefined
  wake(): Promise<void>
}

export async function wakeIfNeeded(prompt: PromptDelivery): Promise<void> {
  while (prompt.phase() === 'ready') {
    const owner = prompt.ownerTurn()
    if (!owner) return prompt.wake()
    await owner
  }
}

// The host may wrap an offer in other context. Check the entire offered text,
// including repeated prefixes, without persisting a second copy of the letter.
export function containsOffer(text: string, prefix: string, length: number, hash: string, digest: (text: string) => string): boolean {
  if (!prefix || length < prefix.length) return false
  for (let start = text.indexOf(prefix); start >= 0 && start + length <= text.length; start = text.indexOf(prefix, start + 1)) {
    if (digest(text.slice(start, start + length)) === hash) return true
  }
  return false
}
