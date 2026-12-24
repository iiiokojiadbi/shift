import { expect, test } from 'bun:test'
import {
  ABOUT_MAX,
  addGrowth,
  checkLetter,
  compactInstructions,
  contentChars,
  FRESH_GAUGE,
  frontmatter,
  knowledgeMap,
  LETTER as WORKING_LETTER,
  LETTER_SECTIONS,
  OUTCOME,
  parseHistoryCount,
  parseShiftInput,
  readAbout,
  renderAbout,
  renderHistory,
  renderRecent,
  renderStatus,
  sections,
  SHIFT_CHECKLIST,
  SHIFT_NOW,
  shiftFill,
  shiftHint,
} from '../src/index'
import { editBatch, replaceLines, replacePassage } from '../src/records/replacement'
import { checkOwner } from '../src/records/validation'
import { BOARD, boardWith, check, LETTER, OWNER, TRAPS, WORK } from './fixtures'

// The checks of the records, about.md and the history, the hint rule and the texts: pure logic over plain values.

test('a shift uses the working letter unless an older caller supplied a path', () => {
  const input = { after: 'wait', review: 'updated' } as const
  const normal = { ...input, letter: WORKING_LETTER }
  expect(parseShiftInput(input)).toEqual(normal)
  expect(parseShiftInput({ ...input, letter: 'letter' })).toEqual(normal)
  expect(parseShiftInput({ ...input, letter: null })).toContain('letter')
  expect(parseShiftInput({ ...input, letter: 3 })).toContain('letter')
})

test('parseShiftInput refuses an empty letter, an unknown after and a bad about', () => {
  expect(parseShiftInput({ letter: ' ', after: 'wait', review: 'updated', about: 'a' })).toContain('letter')
  expect(parseShiftInput({ letter: 'l.md', after: 'later', review: 'updated', about: 'a' })).toContain('after')
  expect(parseShiftInput({ letter: 'l.md', after: 'wait', review: 'updated', about: 42 })).toContain('about')
  expect(parseShiftInput({ letter: 'l.md', after: 'wait', review: 'updated', about: 'a\nb' })).toContain('one line')
  expect(parseShiftInput({ letter: 'l.md', after: 'wait', review: 'updated', about: 'x'.repeat(401) })).toContain('401')
  expect(parseShiftInput({ letter: ' l.md ', after: 'continue', review: 'updated', about: ' a ' })).toEqual({
    letter: 'l.md',
    after: 'continue',
    review: 'updated',
    about: 'a',
  })
})

test('the letter needs every section, none empty', () => {
  expect(checkLetter(LETTER)).toBeNull()
  expect(checkLetter('## Where I am\nhere')).toContain('"## Next"')
  expect(checkLetter(LETTER.replace('none', ''))).toContain('"Unverified"')
  expect(sections(LETTER).get('Hold')).toBe('HOLD-THIS')
})

test('the board is a state, not a diary', () => {
  expect(check(WORK)).toBeNull()
  expect(check({ ...WORK, board: '## Goal\nmod' })).toContain('"## Current focus"')
  expect(check({ ...WORK, board: boardWith(['- tests go first, 2026-10-23']) })).toContain('date')
  const long = boardWith(Array.from({ length: 200 }, (_, i) => `- decision ${i}`))
  expect(check({ ...WORK, board: long })).toContain('diary')
  expect(check({ ...WORK, board: `${BOARD}\n## Owner decisions\nnone` })).toContain('Move project-wide rules to the decisions record')
  expect(check({ ...WORK, board: '## Goal\n- First outcome\n- Second outcome\n## Current focus\nVerifying both.' })).toBeNull()
  expect(check({ ...WORK, board: '## Goal\nOne outcome\n## Current focus\nReviewing results.' })).toBeNull()
})

test("the user's decisions are a code of rules beside the board", () => {
  expect(check({ ...WORK, owner: null })).toContain('No decisions')
  expect(check({ ...WORK, owner: ' ' })).toContain('"none"')
  expect(check({ ...WORK, owner: `${OWNER} (19.10.2026)` })).toContain('rewrites the older line')
  const long = Array.from({ length: 160 }, (_, i) => `- rule ${i}\n  Permanent`).join('\n')
  expect(check({ ...WORK, owner: long })).toBeNull()
  expect(check({ ...WORK, owner: 'none' })).toBeNull()
})

test('knowledge files have a kind, an about, their entry fields and room', () => {
  const file = (name: string, text: string) => check({ ...WORK, knowledge: [{ name, text }] })
  expect(file('traps.md', TRAPS)).toBeNull()
  expect(file('traps-tooling.md', TRAPS)).toBeNull()
  expect(file('notes.md', TRAPS.replace('kind: traps', 'kind: notes'))).toContain('one of traps, lessons, runbook, facts')
  expect(file('lessons.md', TRAPS)).toContain('traps or traps:<topic>')
  expect(file('traps.md', TRAPS.replace(/about: .*/, 'about:'))).toContain('"about"')
  expect(file('traps.md', TRAPS.replace('**Do.**', 'Do:'))).toContain('"### The script stopped on the third replacement"')
  expect(file('traps.md', `${TRAPS}\n\nConfirmed 2026-10-19.`)).toContain('date')
  expect(file('traps.md', `${TRAPS}\n${'x\n'.repeat(400)}`)).toContain('split the rest by topic')
  const runbook = '---\nkind: runbook\nabout: commands\n---\n\n### Check\n\n**Shows.** green.'
  expect(file('runbook.md', runbook)).toContain('a command block')
  expect(file('runbook.md', runbook.replace('**Shows.**', '    bun run check\n\n**Shows.**'))).toBeNull()
  expect(file('facts.md', '---\nkind: facts\nabout: how the harness behaves\n---\n\n### Plugins load from the cache\n\nA copy.')).toContain(
    '"**Source.**"',
  )
  expect(file('glossary.md', '---\nkind: glossary\nabout: terms\n---\n\n- **shift** — the boundary')).toContain('glossary now')
  expect(knowledgeMap(WORK.knowledge)).toBe(
    '### Experience\n\n- `.shift/knowledge/traps.md` — traps of edits and tests; lessons — lessons.md\n\n  - Edits',
  )
})

test('the knowledge map shows topic summaries and separates sibling files', () => {
  const annotated = TRAPS.replace('## Edits', '## Edits\n<!-- shift:summary Read before retrying a replacement. -->')
  expect(
    knowledgeMap([
      { name: 'traps.md', text: annotated },
      { name: 'traps-other.md', text: TRAPS },
    ]),
  ).toContain('\n\n  - Edits\\\n    Read before retrying a replacement.\n\n- `.shift/knowledge/traps-other.md`')
})

test('the summarizer gets the hold and is told not to plan', () => {
  const text = compactInstructions({ hold: 'goal: ship the mod', board: '/b.md', owner: '/USER.md', dir: '/d' })
  expect(text).toContain('goal: ship the mod')
  expect(text).toContain('Do not write next steps')
  expect(text).not.toContain('working on now')
})

test('the effective limit sets the soft and final milestones, once each per stretch', () => {
  let gauge = FRESH_GAUGE
  const step = (tokens: number | undefined, threshold?: number) => {
    const hint = shiftHint(gauge, { tokens, window: 500_000, threshold })
    gauge = hint.gauge
    return hint.text
  }
  expect(step(undefined)).toBeNull()
  expect(step(20_000)).toBeNull()
  expect(step(299_999)).toBeNull()
  const soft = step(300_000)
  expect(soft).toContain('grown by 280K')
  expect(soft).not.toContain(SHIFT_CHECKLIST)
  expect(step(419_999)).toBeNull()
  const final = step(420_000)
  expect(final).toContain('420K of 500K used')
  expect(final).toContain(SHIFT_CHECKLIST)
  expect(SHIFT_CHECKLIST).toContain('user decisions and knowledge')
  expect(SHIFT_NOW('Keep the tests')).toContain(SHIFT_CHECKLIST)
  expect(SHIFT_NOW('Keep the tests')).toContain('Keep the tests')
  for (const item of [...LETTER_SECTIONS, `${ABOUT_MAX} characters`, 'no_changes_needed', 'updated'])
    expect(SHIFT_CHECKLIST).toContain(item)
  expect(step(420_000)).toBeNull()
  expect(step(490_000)).toBeNull()

  gauge = FRESH_GAUGE
  const small = (tokens: number) => step(tokens, 258_000)
  expect(small(0)).toBeNull()
  expect(small(154_800)).toBeNull()
  expect(small(200_000)).toBeNull()
  expect(small(216_719)).toBeNull()
  expect(small(216_720)).toContain('Shift now')
  expect(small(257_000)).toBeNull()

  gauge = { ...FRESH_GAUGE, unassisted: true }
  expect(step(undefined)).toContain('without your shift')
  expect(step(undefined)).toBeNull()
  expect(step(430_000)).toBeNull()
  expect(step(454_999)).toBeNull()
  expect(step(455_000)).toContain('455K of 500K')
  gauge = FRESH_GAUGE
  expect(step(490_000)).toBeNull()
  expect(step(494_999)).toBeNull()
  expect(step(495_000)).toContain('495K of 500K')
  expect(step(70_000)).toBeNull()
  expect(step(300_000)).toContain('grown by 230K')
})

test('a late reading skips a soft hint near the final, including on a high starting fill', () => {
  const reading = (tokens: number) => ({ tokens, window: 500_000, threshold: undefined })
  const gauge = { ...FRESH_GAUGE, base: 20_000 }
  expect(shiftHint(gauge, reading(370_001)).text).toBeNull()
  expect(shiftHint(gauge, reading(421_000)).text).toContain('421K of 500K')
  expect(renderStatus({ ...gauge, base: 180_000 }, reading(200_000))).toContain('no soft hint')
})

test('a hint and the status name what the history grew from', () => {
  expect(contentChars([{ type: 'text', text: 'abcd' }, { type: 'tool_use', input: { a: 1 } }, { type: 'image' }])).toBe(4 + 7 + 6000)
  expect(contentChars([{ type: 'tool_result', content: [{ type: 'text', text: 'xyz' }] }])).toBe(3)

  let gauge = addGrowth(addGrowth(addGrowth(FRESH_GAUGE, 'Read', 600), 'Bash', 300), 'your responses', 30)
  gauge = addGrowth(gauge, 'Read', 70)
  gauge = shiftHint(gauge, { tokens: 20_000, window: 1_000_000, threshold: undefined }).gauge
  expect(shiftHint(gauge, { tokens: 600_000, window: 1_000_000, threshold: undefined }).text).toContain('Mostly from: Read 67%, Bash 30%.')

  const status = renderStatus(gauge, { tokens: 300_000, window: 1_000_000, threshold: 800_000 })
  expect(status).toContain('Used: 300K of 1000K window; the harness lets the history go by itself at 800K.')
  expect(status).toContain('Since the last shift: +280K.')
  expect(status).toContain('next soft hint at 480K; final at 672K.')
  expect(status).toContain('Grown mostly from: Read 67%, Bash 30%.')
  expect(renderStatus(FRESH_GAUGE, { tokens: undefined, window: 1_000_000, threshold: undefined })).toContain('No reading yet')
})

test('history: count defaults to 10, entries read oldest first, the last one shows the outcome', () => {
  expect(parseHistoryCount({})).toBe(10)
  expect(parseHistoryCount({ count: 0 })).toContain('count')
  const about = renderAbout({ about: 'webhooks ready', sessionId: 's', at: 0, after: 'wait', result: 'pending' })
  expect(frontmatter(about).get('description')).toBe('webhooks ready')
  const text = renderHistory(
    [
      { name: 'a', about: null },
      { name: 'b', about },
    ],
    7,
  )
  expect(text).toContain('2 of 7')
  expect(text).toContain('--- [1/2] a ---\n\nNo about.md.')
  expect(text).toContain('--- [2/2] b · wait · pending ---\n\nwebhooks ready')
  expect(renderHistory([{ name: 'b', about }], 7)).toContain('### b · wait · pending')
  expect(renderHistory([], 0)).toContain('No shifts')
})

test('recent shifts: descriptions oldest first, a pointer to the earlier ones, no wait or continue', () => {
  const about = (description: string, after: 'wait' | 'continue') =>
    renderAbout({
      about: description,
      sessionId: 's',
      at: 0,
      after,
      result: 'pending',
    })
  const text = renderRecent({
    entries: [
      { name: 'a', about: about('parser started', 'wait') },
      { name: 'b', about: about('parser done', 'continue') },
    ],
    total: 14,
  })
  expect(text).toContain('12 shifts before them are not listed: shift_history reads them')
  expect(text.indexOf('- a · parser started')).toBeLessThan(text.indexOf('- b · parser done'))
  expect(text.indexOf('12 shifts before')).toBeLessThan(text.indexOf('<shifts>'))
  expect(text).not.toMatch(/wait|continue/)
  const one = renderRecent({ entries: [{ name: 'a', about: null }], total: 2 })
  expect(one).toContain('the last 1 shift, oldest first')
  expect(one).toContain('1 shift before them is not listed')
  expect(renderRecent({ entries: [{ name: 'a', about: null }], total: 1 })).not.toContain('not listed')
})

test('about.md is read back by one reader: the base of a fill under 1K too, only from a shift of this session that let go', () => {
  const about = (result: string, tokens: string) =>
    `---\ndescription: d\nafter: wait\nresult: ${result}\ntokens: ${tokens}\nsession: s1\n---\n`
  expect(shiftFill(about(OUTCOME.waiting('2K → 950', 'waiting for the user'), '2K → 950'), 's1')).toBe(950)
  expect(shiftFill(about(OUTCOME.continuing('300K → 20K'), '300K → 20K'), 's1')).toBe(20_000)
  expect(shiftFill(about(OUTCOME.continuing('300K → 20K'), '300K → 20K'), 's2')).toBeNull()
  expect(shiftFill(about(OUTCOME.unsettled('disk'), '300K → 20K'), 's1')).toBeNull()
  expect(readAbout(about(OUTCOME.pending, 'unknown'))).toMatchObject({ description: 'd', after: 'wait', shifted: false, tokensAfter: null })
})

test('line ranges count physical lines and preserve neighboring bytes', () => {
  const body = 'one\r\n\r\nsame\r\nsame\r\nlast'
  expect(replaceLines(body, '3', 'два')).toBe('one\r\n\r\nдва\r\nsame\r\nlast')
  expect(replaceLines(body, '2-4', 'alpha\nbeta\n')).toBe('one\r\nalpha\r\nbeta\r\nlast')
  expect(replaceLines(body, '1-2', '')).toBe('same\r\nsame\r\nlast')
  expect(replaceLines(body, '5', 'end')).toBe('one\r\n\r\nsame\r\nsame\r\nend')
  expect(replaceLines('a\nb\n', '2', 'c')).toBe('a\nc\n')
  expect(replaceLines('a\nb\n', '2', '\n')).toBe('a\n\n')
  expect(replaceLines('a\nb', '2', '')).toBe('a\n')
  expect(replaceLines(body, 'all', 'fresh\n')).toBe('fresh\n')
  for (const lines of ['', '0', '-1', '1-', '1.2', '2-1', '3', '1-3', '1-2-3', '1\n', '9007199254740993'])
    expect(() => replaceLines('a\nb\n', lines, 'x')).toThrow('lines')
  expect(() => replaceLines('', '1', 'x')).toThrow('lines')
})

test('literal replacement uses one Markdown section and rejects ambiguous matches', () => {
  const source = '## Goal\nentry\n```md\n## Inner\n```\n## Next\nentry\n'
  expect(replacePassage(source, 'entry', 'done', 'Goal')).toBe(source.replace('entry', 'done'))
  expect(() => replacePassage(source, 'entry', 'done')).toThrow('one exact match')
  expect(() => replacePassage(source, 'entry', 'done', 'Inner')).toThrow('Section')
  expect(() => replacePassage(`${source}## Goal\n`, 'entry', 'done', 'Goal')).toThrow('Section')
  expect(() => replacePassage(source, 'absent', 'done', 'Next')).toThrow('one exact match')
})

test('user decisions carry an explicit duration and optional task references', () => {
  for (const line of ['Permanent', 'Until the user approves access', '[tasks trial-1, trial-2.1] · Until both trials finish']) {
    expect(checkOwner(`## Access\n- Keep the preview private.\n  ${line}`)).toBeNull()
  }
  for (const heading of ['Case — Preview', 'Дело — Закрытый просмотр']) {
    expect(checkOwner(`## ${heading}\n- Keep the preview private.\n  Until the user approves access`)).toBeNull()
  }
  const legacy = '- Keep the preview private.'
  expect(checkOwner(legacy, { allowLegacy: true })).toBeNull()
  expect(checkOwner(legacy)).toContain('Permanent')
  for (const scope of ['Until', '[tasks ] · Permanent', '[tasks issue-1]', 'Permanent\n- Another rule']) {
    expect(checkOwner(`${legacy}\n  ${scope}`, { allowLegacy: true })).toContain('Permanent')
  }
})

test('procedure and experience groups preserve legacy paths and support manual steps', () => {
  const runbook = {
    name: 'runbook-build.md',
    text: '---\nkind: runbook\nabout: builds\n---\n# Builds\n## Check\n### Inspect\n**Steps.** Open the report.\n**Shows.** All tests passed.',
  }
  const experience = {
    name: 'experience-build.md',
    text: '---\nkind: experience\nabout: test cache\n---\n# Cache\n## Retry\n### Stale\n**Why.** Old cache.\n**Do.** Clear it.',
  }
  const knowledge = [...WORK.knowledge, experience, runbook]
  expect(check({ ...WORK, knowledge })).toBeNull()
  expect(check({ ...WORK, knowledge: [{ ...experience, text: experience.text.replace('**Why.**', '') }] })).toContain('**Why.**')
  const map = knowledgeMap(knowledge)
  expect(map).toStartWith('### Runbooks\n\n- `.shift/knowledge/runbook-build.md`')
  expect(map.split('### Experience')[1]).toContain('knowledge/traps.md')
  expect(map.split('### Experience')[1]).toContain('knowledge/experience-build.md')
  expect(knowledgeMap([])).toBe('')
})

test('line batches use the original positions and reject conflicting or mixed edits', () => {
  const text = 'a\r\nb\r\nc\r\nd'
  const first = { lines: '1-2', replacement: 'one\ntwo\nthree' }
  const last = { lines: '4', replacement: 'four' }
  for (const edits of [
    [first, last],
    [last, first],
  ])
    expect(editBatch(text, edits)).toBe('one\r\ntwo\r\nthree\r\nc\r\nfour')
  expect(
    editBatch(text, [
      { lines: '1', replacement: '' },
      { lines: '2', replacement: '' },
    ]),
  ).toBe('c\r\nd')
  expect(() => editBatch(text, [first, { lines: '2-3', replacement: 'X' }])).toThrow('overlap')
  expect(() => editBatch(text, [last, last])).toThrow('overlap')
  expect(() => editBatch(text, [first, { section: 'Other', replacement: 'no' }])).toThrow()
  expect(() => editBatch(text, [first, { lines: '5', replacement: 'no' }])).toThrow('Invalid lines')
})

test('section batches retain summaries and line endings and refuse comment boundaries', () => {
  const text = '## First\r\n<!-- shift:summary Keep this. -->\r\n\r\ntext\r\n\r\n## Last'
  expect(
    editBatch(text, [
      { section: 'First', replacement: 'edited' },
      { section: 'Last', append: 'new' },
    ]),
  ).toBe(`${text.replace('text', 'edited')}\r\nnew`)
  const hidden = '## Intro\n<!--\n## Example\nhidden\n-->\nvisible\n## Next'
  for (const section of ['Intro', 'Example']) expect(() => editBatch(hidden, [{ section, replacement: 'oops' }])).toThrow()
  expect(() => editBatch(text, [{ section: 'First', append: '<!--' }])).toThrow('comments')
})
