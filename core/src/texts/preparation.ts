const SMALL_RESERVE = 20_000

export function remainingAdvice(remaining: number) {
  const advice =
    remaining < SMALL_RESERVE
      ? 'Prioritize the letter and critical checks. Leave unfinished checks in Unverified.'
      : 'Take time to review relevant findings before writing the letter.'
  return `Working context: ~${remaining} tokens left before automatic compaction at the last reading. ${advice}`
}

export function missingDescriptions(count: number) {
  const advice = count ? ' Would a short note help you find the right document next time?' : ''
  return `Without description: ${count}.${advice}`
}

export const PREPARE_REVIEW = `What would the next agent have to rediscover, even if you edited no docs? Save verified pitfalls in experience and non-obvious behavior in mechanism, with scope and a way to check. Follow the project's knowledge placement. Improve existing entries first; don't write to meet a quota.
Review affected documents, decisions and the board. Write your letter with shift_guide(section="letter"), then call shift with letter, after and review.`

export const PREPARE_FIRST = 'If not already prepared, call shift(action="prepare") alone for a read-only review list.'
