import { ABOUT_MAX, AFTER, HISTORY_DEFAULT, HISTORY_MAX, LETTER, SHIFT_REVIEWS } from '../layout'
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

// Older histories can still supply a name or a project path. Only omission selects the default.
export function shiftLetterPath(raw: Record<string, unknown>): string {
  if (raw.letter === undefined) return LETTER
  const requested = text(raw, 'letter')
  return requested === 'letter' ? LETTER : requested
}

export function parseShiftInput(raw: Record<string, unknown>): ShiftInput | string {
  const letter = shiftLetterPath(raw)
  const after = raw.after
  const review = raw.review
  if (!isShiftReview(review)) return SHIFT_REVIEW_REQUIRED
  if (letter === '') return `Invalid letter. Save your working letter and retry with after and review.`
  if (!isOneOf(AFTER, after)) return `after must be ${quote(AFTER, ' or ')}.`
  if (raw.about !== undefined && typeof raw.about !== 'string') return 'about must be a string.'
  const about = raw.about?.trim()
  if (!about) return { letter, after, review }
  if (about.includes('\n')) return 'about is one line, without line breaks.'
  if (about.length > ABOUT_MAX) return `about is ${about.length} characters, the limit is ${ABOUT_MAX}. Shorten it.`
  return { letter, after, review, about }
}

export function parseHistoryCount(raw: Record<string, unknown>): number | string {
  const count = raw.count ?? HISTORY_DEFAULT
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > HISTORY_MAX) {
    return `count is an integer from 1 to ${HISTORY_MAX}.`
  }

  return count
}

// The one path argument of a docs tool; null when it is missing or empty.
export function parsePath(raw: Record<string, unknown>, key: 'path' | 'file'): string | null {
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
