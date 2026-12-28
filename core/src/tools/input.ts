import { AFTER, HISTORY_DEFAULT, HISTORY_MAX, SHIFT_REVIEWS } from '../layout'
import { isOneOf, quote } from '../markdown'
import { REVIEW_DESCRIPTION } from '../texts/tools'
import type { ShiftInput, ShiftReview } from '../types'

export const SHIFT_REVIEW_REQUIRED = `Pass review as ${quote(SHIFT_REVIEWS, ' or ')}. ${REVIEW_DESCRIPTION}`

export function isShiftReview(value: unknown): value is ShiftReview {
  return isOneOf(SHIFT_REVIEWS, value)
}

// A string argument, trimmed; '' when it is missing or not a string.
function text(raw: Record<string, unknown>, key: string): string {
  const value = raw[key]

  return typeof value === 'string' ? value.trim() : ''
}

// A string argument that may be left out: null when it is missing or empty.
function optional(raw: Record<string, unknown>, key: string): string | null {
  return text(raw, key) === '' ? null : text(raw, key)
}

export function parseShiftInput(raw: Record<string, unknown>, canContinue = true): ShiftInput | string {
  const { after, review } = raw
  if (raw.letter !== undefined || raw.about !== undefined)
    return 'Remove letter and about. Shift uses the working letter and its opening paragraph. Restart a client with outdated tools.'
  if (!isShiftReview(review)) return SHIFT_REVIEW_REQUIRED
  if (!canContinue && after !== 'wait')
    return 'This session supports only after="wait" on user request. Keep working after saving your letter.'
  if (!isOneOf(AFTER, after))
    return `after must be ${quote(AFTER, ' or ')}. For a routine reminder, update the board and letter and keep working without calling shift.`
  return { after, review }
}

export function parseHistoryCount(raw: Record<string, unknown>): number | string {
  const count = raw.count ?? HISTORY_DEFAULT
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > HISTORY_MAX) {
    return `count is an integer from 1 to ${HISTORY_MAX}.`
  }

  return count
}

// The one path argument of a docs tool; null when it is missing or empty.
export function parsePath(raw: Record<string, unknown>, key: 'path'): string | null {
  return optional(raw, key)
}

export function fields(input: unknown, allowed: string[]): asserts input is Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !allowed.includes(k)))
    throw Error('Expected an object with only ' + allowed.join(', ') + '.')
}

export function field(raw: Record<string, unknown>, name: string): string {
  const value = raw[name]
  if (typeof value !== 'string') throw new Error(`Expected a string for ${name}.`)
  return value
}
