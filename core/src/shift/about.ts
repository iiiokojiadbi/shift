import { AFTER, SHIFT_REVIEWS } from '../layout'
import { formatK, isOneOf } from '../markdown'
import type { AboutMeta, ShiftAfter, ShiftReview } from '../types'

// about, a shift in brief with a strict structure: written once when the shift is accepted and again with its
// outcome, read by the history, by the message after a shift and by a fresh process for its base. One module writes
// and reads it, so the keys, the sections and the outcomes cannot drift between them.

// What became of a shift, as its `result:` line says it.
export const OUTCOME = {
  pending: 'pending',
  native: 'shifted by the host',
  waiting: (shrank: string, why: string) => `shifted (${shrank}), ${why}`,
  notShifted: (why: string) => `not shifted: ${why}`,
  unknown: (why: string) => `history replacement unconfirmed: ${why}`,
  unsettled: (why: string) => `let go, not settled: ${why}`,
}

export type About = {
  description: string | null
  after: ShiftAfter | 'native' | null
  review: ShiftReview | null
  result: string | null
  session: string | null
  // Whether the history was let go and settled.
  shifted: boolean
  // The fill right after the let-go; null when unknown.
  tokensAfter: number | null
}

export function renderAbout(meta: AboutMeta): string {
  // Unlike the display in result, this count restores the stretch base. Only abbreviate exact thousands.
  const fill = (tokens: number | undefined) => (tokens === undefined ? '?' : tokens % 1000 === 0 ? formatK(tokens) : String(tokens))
  const tokens =
    meta.tokensBefore === undefined && meta.tokensAfter === undefined ? 'unknown' : `${fill(meta.tokensBefore)} → ${fill(meta.tokensAfter)}`

  return [
    '---',
    `description: ${meta.about}`,
    `at: ${new Date(meta.at).toISOString()}`,
    `after: ${meta.after}`,
    ...(meta.review === undefined ? [] : [`review: ${meta.review}`]),
    // A harness's reason may run over lines; the line keeps all of it.
    `result: ${meta.result.replace(/\s*\r?\n\s*/g, ' ')}`,
    `tokens: ${tokens}`,
    `session: ${meta.sessionId}`,
    '---',
    '',
  ].join('\n')
}

const aboutKeys = new Set(['description', 'at', 'after', 'review', 'result', 'tokens', 'session'])

export function shiftMetadata(text: string) {
  const fields = new Map<string, string>()
  const lines = text.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  if (lines.shift() !== '---' || lines.pop() !== '---') return fields
  for (const line of lines) {
    const split = line.indexOf(':')
    const field = line.slice(0, split)
    if (split < 1 || !aboutKeys.has(field) || fields.has(field)) return new Map<string, string>()
    const value = line.slice(split + 1).trim()
    // An explicit wait authorizes both a cross-chat offer and automatic expiry.
    if (field === 'after' && line !== 'after: ' + value) return new Map<string, string>()
    fields.set(field, value)
  }
  return fields
}

export function readAbout(text: string): About {
  const meta = shiftMetadata(text)
  const after = meta.get('after') ?? null
  const review = meta.get('review')
  const result = meta.get('result') ?? null
  // `tokens: 300K → 20K`, also accepts exact counts without K.
  const fill = /→ (\d+)(K?)$/.exec(meta.get('tokens') ?? '')

  return {
    description: meta.get('description') ?? null,
    after: after === 'native' || isOneOf(AFTER, after) ? after : null,
    review: isOneOf(SHIFT_REVIEWS, review) ? review : null,
    result,
    session: meta.get('session') ?? null,
    shifted: result?.startsWith('shifted') ?? false,
    tokensAfter: fill === null ? null : Number(fill[1]) * (fill[2] === 'K' ? 1000 : 1),
  }
}

// The fill the stretch started from, if the shift was this session's and let the history go.
export function shiftFill(text: string, sessionId: string): number | null {
  const about = readAbout(text)

  return about.session === sessionId && about.shifted ? about.tokensAfter : null
}
