// Shared test records. Keep these data-only so the plugin test runner can load them in isolation.

export const ROOT = '/p'
export const R = `${ROOT}/.shift`

export const LETTER = [
  '## Where I am',
  'fixing tests',
  '## Next',
  'claude plugin test',
  '## Unverified',
  'none',
  '## Hold',
  'HOLD-THIS',
].join('\n')

export function boardWith(focus: string[] = ['none']): string {
  return ['## Goal', '- the mod', '## Current focus', ...focus].join('\n')
}

export const BOARD = boardWith()
export const OWNER = '# Owner decisions\n\n## How to work\n\n- «тесты зеленые перед коммитом»\n  Permanent'
export const TRAPS = [
  '---',
  'kind: traps',
  'about: traps of edits and tests; lessons — lessons.md',
  '---',
  '',
  '## Edits',
  '',
  '### The script stopped on the third replacement',
  '',
  '**Cause.** the pattern matched twice.',
  '',
  '**Do.** check the count before writing.',
].join('\n')
