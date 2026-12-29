import { expect, test } from 'bun:test'
import { changedRecords } from '../src/context/record-changes'
import { isSaved, savedShiftId, shiftLabel } from '../src/layout'
import { frontmatter } from '../src/markdown'
import { archiveCall, historyAction, readSaved } from '../src/project/archive'
import { readAbout, renderAbout } from '../src/shift/about'
import { acceptShift, resumeShift, settleShift, shiftBase, shiftHistory, shiftNotMade } from '../src/shift/flows'
import { setupReport } from '../src/tools/setup'
import type { PendingShift, ShiftInput } from '../src/types'
import { BOARD, LETTER, R, ROOT } from './fixtures'
import { memoryProject } from './memory'

const AT = Date.UTC(2026, 0, 2, 3, 4, 5)
const DIR = 's-0000000000000001'

const EDIT_NOTE = 'A script can stop after a partial edit. Inspect the changed files before retrying.'
const INPUT: ShiftInput = { after: 'wait', review: 'updated' }

function project(extra: Record<string, string> = {}, ignored = true) {
  return memoryProject(
    {
      [`${R}/letter`]: LETTER,
      [`${R}/board`]: BOARD,
      [`${R}/decisions`]: '# Owner decisions\n\n## Work\n\n- «green first»\n  Permanent',
      ...extra,
    },
    ROOT,
    ignored,
  )
}

async function accepted(store: Awaited<ReturnType<typeof project>>, at = AT): Promise<PendingShift> {
  const result = await acceptShift(store, { input: INPUT, at, sessionId: 's1' })
  if ('deny' in result) throw new Error(result.deny)

  return result.shift
}

test('a shift is refused without a letter, with a bad letter or without a board', async () => {
  const call = { input: INPUT, at: AT, sessionId: 's1' }
  const deny = async (store: Awaited<ReturnType<typeof project>>) => {
    const result = await acceptShift(store, call)
    return 'deny' in result ? result.deny : null
  }
  const noLetter = await project()
  noLetter.files.delete(`${R}/letter`)
  expect(await deny(noLetter)).toContain('No letter found')
  expect(await deny(await project({ [`${R}/letter`]: '## Where I am\nx' }))).not.toBeNull()
  const noBoard = await project()
  noBoard.files.delete(`${R}/board`)
  expect(await deny(noBoard)).toContain('No board')
})

test('a revised file-backed legacy decision must acquire a scope before its next snapshot', async () => {
  const p = await project()
  await accepted(p)
  expect(await setupReport(p, null)).toContain('They pass every check')
  await p.store.write(`${R}/decisions`, '- Keep the preview private.')
  expect(await setupReport(p, null)).toContain('follow the decision with "Permanent"')
  const call = { input: INPUT, at: AT + 1, sessionId: 'another-chat' }
  expect(await acceptShift(p, call)).toEqual({ deny: expect.stringContaining('Permanent') })
  await p.store.write(`${R}/decisions`, '- Keep the preview private.\n  [tasks preview-1] · Until the user approves access')
  expect(await acceptShift(p, call)).toHaveProperty('shift')
})

test("records the project's git does not ignore are excluded locally, and the old opt-out is refused", async () => {
  const call = { input: INPUT, at: AT, sessionId: 's1' }
  const store = await project({ [`${ROOT}/.git/info/exclude`]: '# git ls-files --others --exclude-from=.git/info/exclude' }, false)
  const accepted = await acceptShift(store, call)
  if ('deny' in accepted) throw new Error(accepted.deny)
  expect(accepted.result).toContain('the mod added ".shift/" to /p/.git/info/exclude')
  expect(store.files.get(`${ROOT}/.git/info/exclude`)).toBe('# git ls-files --others --exclude-from=.git/info/exclude\n.shift/\n')

  const committed = await project({ [`${R}/settings.toml`]: 'schema_version = 4\ncommit = true' }, false)
  const kept = await acceptShift(committed, call)
  expect(kept).toHaveProperty('deny', expect.stringContaining('unknown key'))
  expect(committed.files.has(`${ROOT}/.git/info/exclude`)).toBe(false)

  const noRepo = await project({}, false)
  const git = async (_root: string, args: readonly string[]) => ({ code: args[0] === 'check-ignore' ? 1 : 128, stdout: '' })
  const noRepoFile = { ...noRepo, store: { ...noRepo.store, git } }
  expect(await acceptShift(noRepoFile, call)).toEqual({ deny: expect.stringContaining('exclude') })
  // No repository at all, or no git to run: nothing to keep the records out of.
  const noGit = { ...noRepo, store: { ...noRepo.store, git: async () => null } }
  expect(await acceptShift(noGit, call)).toHaveProperty('shift')
})

test('the history description comes from the opening paragraph while the letter keeps its detail', async () => {
  const save = async (opening: string) => {
    const store = await project({ [`${R}/letter`]: LETTER.replace('fixing tests', opening) })
    return acceptShift(store, { input: { after: 'wait', review: 'no_changes_needed' }, at: AT, sessionId: 's1' })
  }
  const saved = await save('Verified the fix.\r\nThe input survives restart.\r\n \r\nLonger evidence stays here.')
  if ('deny' in saved) throw new Error(saved.deny)
  expect(saved.shift.about).toBe('Verified the fix. The input survives restart.')
  expect(saved.shift.letter).toContain('Longer evidence stays here.')
  const list = await save(`<!-- template -->\n\nA short opening.\n- ${'x'.repeat(401)}`)
  if ('deny' in list) throw new Error(list.deny)
  expect(list.shift.about).toBe('A short opening.')
  const details = await save(`Done. Verified.\n<details>\n${'x'.repeat(401)}\n</details>`)
  if ('deny' in details) throw new Error(details.deny)
  expect(details.shift.about).toBe('Done. Verified.')
  const crlf = LETTER.replace('HOLD-THIS', '~~~md\n## Where I am\nFenced example.\n~~~').replaceAll('\n', '\r\n')
  const store = await project({ [`${R}/letter`]: crlf })
  const result = await acceptShift(store, {
    input: { after: 'wait', review: 'no_changes_needed' },
    at: AT,
    sessionId: 's1',
  })
  if ('deny' in result) throw new Error(result.deny)
  expect(result.shift.about).toBe('fixing tests')
  expect(await save('x'.repeat(401))).toMatchObject({ deny: expect.stringContaining('opening paragraph') })
})

test('an accepted shift snapshots the records and leaves a pending about.md', async () => {
  const store = await project({ [`${R}/annotations/1.md`]: EDIT_NOTE })
  const shift = await accepted(store)

  expect(shift.dir).toBe(DIR)
  expect(shift.hold).toBe('HOLD-THIS')
  const saved = await readSaved(store, DIR)
  expect(saved.files['letter']).toBe(LETTER)
  expect(saved.files['board']).toBe(BOARD)
  expect(saved.files['decisions']).toBe(store.files.get(`${R}/decisions`))
  expect(saved.files['#1']).toBe(EDIT_NOTE)
  const about = frontmatter(saved.about)
  expect(about.get('result')).toBe('pending')
  expect(about.get('description')).toBe('fixing tests')
  expect(about.get('review')).toBe('updated')
})

test('a legacy pending shift settles and resumes without a review field', async () => {
  const store = await project()
  const meta = { about: 'Earlier pending shift', after: 'wait' as const, at: AT, sessionId: 's1' }
  const dir = await archiveCall<string>(store, {
    action: 'begin',
    key: 'legacy',
    files: { letter: LETTER, board: BOARD },
    about: renderAbout({ ...meta, result: 'pending' }),
  })
  const shift: PendingShift = { ...meta, dir, letter: LETTER, hold: 'HOLD-THIS' }
  await settleShift(store, { shift, before: 100, after: 10 })
  const saved = await readSaved(store, dir)
  expect(saved.about).not.toContain('review:')
  expect(readAbout(saved.about).review).toBeNull()
  expect((await resumeShift(store)).prompt).toContain(LETTER)
})

test('saved shift labels round-trip without numeric conversion and never relax storage keys', () => {
  for (const digits of ['1', '7', 'a', 'f', '10', 'abcdef', 'fffffffffffffff', '1000000000000000', 'ffffffffffffffff']) {
    const full = 's-' + digits.padStart(16, '0')
    const short = 's-' + digits
    expect(shiftLabel(full)).toBe(short)
    expect(savedShiftId(short)).toBe(full)
    expect(savedShiftId(full)).toBe(full)
    expect(isSaved(short)).toBe(short === full)
  }
  for (const bad of [
    's-',
    's-0',
    's-0000000000000000',
    's-07',
    's-000000000000007',
    's-00000000000000007',
    's-A',
    's-1 ',
    's-1\n',
    ' s-1',
    's-' + 'a'.repeat(64),
    ['s-7'],
    7,
  ]) {
    expect(savedShiftId(bad)).toBeUndefined()
  }
})

test('the history reads the last shifts, oldest first', async () => {
  const store = await project()
  for (const [index, name] of ['one', 'two', 'three'].entries()) {
    store.files.set(`${R}/board`, BOARD.replace('the mod', name))
    store.files.set(`${R}/letter`, LETTER.replace('fixing tests', name))
    const result = await acceptShift(store, { input: INPUT, sessionId: 's1', at: AT + index })
    if ('deny' in result) throw Error(result.deny)
    await settleShift(store, { shift: result.shift, before: 100, after: 10 })
  }
  const text = await shiftHistory(store, 2)
  expect(text).not.toContain('review:')
  expect(text).toContain('2 of 3')
  expect(text).not.toMatch(/s-0|s-1 ·/)
  expect(text.indexOf('two')).toBeLessThan(text.indexOf('three'))
  expect(text).toContain('before="s-2"')
  expect(await shiftHistory(store, 2, 's-0000000000000002')).toContain('1 of 1')
  expect(await shiftHistory(store, 2, DIR)).toBe('No earlier saved shifts.')
})

test('restore separates earlier descriptions and instructions from the matching letter', async () => {
  const store = await project({ [`${R}/settings.toml`]: 'schema_version = 4\n[history]\nfull = 2\nbrief = 3' })
  const letters = [
    ['Checked export. Kept the existing format.', 'Start export.'],
    ['Tested recovery. The copy restored correctly.', 'Retry the old step.'],
    ['Verified delivery. No retry needed.', 'Check the receipt.'],
  ] as const
  for (const [i, [opening, next]] of letters.entries()) {
    store.files.set(`${R}/letter`, LETTER.replace('fixing tests', opening + '\n\nProcess log ' + i).replace('claude plugin test', next))
    const shift = await accepted(store, AT + i)
    await settleShift(store, { shift, before: 100, after: 10 })
  }
  const { prompt = '', restored } = await resumeShift(store)
  expect(prompt).toContain('historical context only')
  expect(restored).toBe('s-0000000000000003')
  expect(prompt).not.toContain('s-000')
  expect(prompt).toContain('s-1 · ' + letters[0][0])
  expect(prompt).not.toContain('Process log 0')
  expect(prompt).toContain('<previous_letter shift="s-2">')
  expect(prompt.indexOf('Retry the old step.')).toBeGreaterThan(prompt.indexOf('historical context only'))
  expect(prompt.indexOf('</shifts>')).toBeLessThan(prompt.indexOf('<letter shift="s-3">'))
  expect(prompt.split(letters[2][0])).toHaveLength(2)
  expect(prompt).toContain('Check the receipt.')
  expect((await readSaved(store, DIR)).files.letter).toContain('Start export.')
})

test('resume restores the saved letter last', async () => {
  const store = await project()
  expect((await resumeShift(store)).text).toContain('No shifts')
  const shift = await accepted(store)
  await settleShift(store, { shift, before: 100, after: 10 })
  const resumed = await resumeShift(store)
  expect(resumed.text).toContain('s-1')
  expect(resumed.restored).toBe(shift.dir)
  expect(resumed.prompt).toContain(LETTER)
  expect(resumed.prompt).not.toContain('review:')
  expect(resumed.prompt).toContain('recovery and saved shifts — shift_guide(section="flow")')
  expect(resumed.prompt?.indexOf('<shift-record name="board">')).toBeLessThan(resumed.prompt?.indexOf('<letter shift=') ?? 0)
})
test('an explicit wait preserves the accepted snapshot and parks the letter', async () => {
  const store = await project()
  const shift = await accepted(store)
  const letGo = { shift, before: 300_000, after: 20_000 }

  const pending = await readSaved(store, DIR)
  expect(pending.about).not.toContain('summary_chars:')
  expect(pending.files).not.toHaveProperty('summary.md')
  const going = await settleShift(store, letGo)
  expect(going).toMatchObject({
    after: 'wait',
    row: `shift s-1 done (300K → 20K) — waiting for you, the letter goes with your next message`,
  })
  const saved = await readSaved(store, DIR)
  expect(saved.files).toEqual(pending.files)
  const meta = frontmatter(saved.about)
  expect(meta.has('summary_chars')).toBe(false)
  expect(meta.get('tokens')).toBe('300K → 20K')
  expect(meta.get('result')).toBe('shifted (300K → 20K), waiting for the user')
  expect(meta.get('review')).toBe('updated')

  expect((await settleShift(store, letGo)).note.dir).toBe(going.note.dir)

  const other = await project()
  const waiting = await settleShift(other, { ...letGo, shift: { ...(await accepted(other)), after: 'wait' } })
  if (waiting.after !== 'wait') throw new Error('expected a wait')
  expect(waiting.note.dir).toBe(DIR)
  expect(waiting.note.files).toContain('board')
  expect(waiting.note.context).toContain('HOLD-THIS')
})

test('a let-go that failed is written down; the base comes back only from this session', async () => {
  const store = await project()
  const shift = await accepted(store)
  expect(await shiftNotMade(store, shift, 'busy', 100_000)).toBe('shift s-1 not made — busy')
  expect(frontmatter((await readSaved(store, DIR)).about).get('result')).toBe('not shifted: busy')
  expect(await shiftBase(store, 's1')).toBeNull()
  // Not shifted, so the same records may shift again, with a new request key.
  const retried = await acceptShift(store, { input: INPUT, at: AT + 1, sessionId: 's1' })
  if ('deny' in retried) throw new Error(retried.deny)
  const retry = retried.shift
  expect(retry.dir).toBe('s-0000000000000002')
  expect(frontmatter((await readSaved(store, DIR)).about).get('result')).toBe('not shifted: busy')

  await settleShift(store, { shift: retry, before: 300_000, after: 20_000 })
  expect(await shiftBase(store, 's1')).toBe(20_000)
  expect(await shiftBase(store, 's2')).toBeNull()
})

test("records changed by the agent's tools are told only when broken, by someone else always", async () => {
  const p = await project()
  const put = (path: string, text: string) => p.store.write(`${R}/${path}`, text)
  const first = await changedRecords(p, null, 'agent')
  expect(first.body).toBeNull()
  expect(Object.keys(first.seen)).toContain('.shift/board')
  expect((await changedRecords(p, first.seen, 'agent')).body).toBeNull()

  await put('board', BOARD.replace('the mod', 'Green tests'))
  const whole = await changedRecords(p, first.seen, 'agent')
  expect(whole.body).toBeNull()

  await put('board', '## Goal\nthe mod')
  await put('letter', '## Where I am\nhere')
  const broken = await changedRecords(p, whole.seen, 'agent')
  expect(broken.body).toContain('`board`: The board lacks sections: "## Current focus"')
  expect(broken.body).toContain('`letter`: The letter')
  expect(broken.body).toContain('if you are still writing them, go on')
  // Told once: unchanged since, the same broken board says nothing more; another record is not this look's.
  expect((await changedRecords(p, broken.seen, 'agent')).body).toBeNull()
  // Rewritten with the same text: a new stamp, no change.
  await put('board', '## Goal\nthe mod')
  expect((await changedRecords(p, broken.seen, 'other')).body).toBeNull()

  await put('decisions', '# Owner decisions\n\n## Work\n\n- «green first, always»\n  Permanent')
  const outside = (await changedRecords(p, broken.seen, 'other')).body ?? ''
  expect(outside).toContain('`decisions` changed outside your tools — Work')
  expect(outside).not.toContain('board')
  expect(outside).not.toContain('refuses')
})

test('a later failure preserves the base of the completed shift', async () => {
  const store = await project()
  const shift = await accepted(store)
  await settleShift(store, { shift, before: 300000, after: 20000 })
  store.files.set(`${R}/board`, BOARD.replace('the mod', 'a new goal'))
  await shiftNotMade(store, await accepted(store, AT + 1), 'busy', 100000)
  expect(await shiftBase(store, 's1')).toBe(20000)
})

test('an unchanged shift is refused against the last complete archive entry of this session', async () => {
  const store = await project()
  const shift = await accepted(store)
  await settleShift(store, { shift, before: 100, after: 10 })
  const input = { input: INPUT, sessionId: 's1', at: AT + 1 }
  expect(await acceptShift(store, input)).toMatchObject({ deny: expect.stringContaining('Nothing changed') })
  store.files.set(`${R}/decisions`, 'none')
  expect(await acceptShift(store, input)).toHaveProperty('shift')
})

test('a folder with a letter cannot restore or appear in history without a native archive', async () => {
  const path = `${R}/shifts/20250101-000000/letter.md`
  const store = await project({ [path]: 'foreign letter' })
  expect(await resumeShift(store)).not.toHaveProperty('prompt')
  expect(await shiftHistory(store, 10)).toContain('No shifts')
  expect(() => readSaved(store, path)).toThrow('saved shift ID')
  const shift = await accepted(store)
  expect(shift.dir).toBe(DIR)
  expect(store.files.get(path)).toBe('foreign letter')
})

test('a retained record checkpoint reports only deleted files still watched by this version', async () => {
  const knowledge = '.shift/annotations/1.md'
  const store = await project({ [`${ROOT}/${knowledge}`]: EDIT_NOTE })
  const first = await changedRecords(store, null, 'other')
  const seen = { ...first.seen, '.shift/TASKS.md': '1#1' }
  store.files.delete(`${ROOT}/${knowledge}`)
  store.files.delete(`${R}/letter`)
  const changed = await changedRecords(store, seen, 'other')
  expect(changed.body?.split('\n').sort()).toEqual(['`#1` was removed outside your tools.', '`letter` was removed outside your tools.'])
  expect(changed.seen).not.toHaveProperty('.shift/TASKS.md')
  expect((await changedRecords(store, changed.seen, 'other')).body).toBeNull()
})

test('the board keeps its snapshot contents under the same name in reads and exports', async () => {
  const p = await project()
  const { dir } = await accepted(p)
  expect(await historyAction(p, { action: 'read', id: dir, name: 'board' })).toBe(BOARD)
  expect(await historyAction(p, { action: 'read', id: 's-1', name: 'board' })).toBe(BOARD)
  expect(JSON.parse(await historyAction(p, { action: 'export', id: 's-1' })).id).toBe(dir)
  const { records } = JSON.parse(await historyAction(p, { action: 'export', id: dir }))
  expect(await historyAction(p, { action: 'read', id: dir, name: 'settings' })).toBe('schema_version = 4')
  expect(records.settings).toBe(p.settingsText)
  expect(records.board).toBe(BOARD)
  expect(records.letter).toBe(LETTER)
  expect(records['board.md']).toBeUndefined()
})

test('unknown snapshots remain intact without an alias', async () => {
  const p = await project()
  const id = await archiveCall<string>(p, {
    action: 'begin',
    files: { 'summary.md': 'Earlier digest', letter: LETTER },
    about: '',
    key: 'other',
  })
  await expect(historyAction(p, { action: 'read', id, name: 'summary' })).rejects.toThrow('Shift name')
  expect(JSON.parse(await historyAction(p, { action: 'export', id })).records['summary.md']).toBe('Earlier digest')
})

test('history rejects non-string identifiers and file names before they can select a record', async () => {
  const p = await project()
  const { dir } = await accepted(p)
  await expect(historyAction(p, { action: 'read', id: dir, name: ['board'] })).rejects.toThrow('Shift name')
  await expect(historyAction(p, { action: 'compare', id: dir, other: [dir] })).rejects.toThrow('Pass a saved shift ID')
  await expect(historyAction(p, { action: 'delete', id: [dir] })).rejects.toThrow('Pass a saved shift ID')
  expect((await readSaved(p, dir)).id).toBe(dir)
})

test('the board checkpoint follows only its current identity', async () => {
  const p = await memoryProject({ [`${R}/board`]: BOARD })
  const { seen } = await changedRecords(p, null, 'other')
  expect((await changedRecords(p, seen, 'other')).body).toBeNull()
  await p.store.write(`${R}/board`, BOARD + '\nChanged.')
  expect((await changedRecords(p, seen, 'other')).body).toContain('`board` changed')
})

test('large owner records stay valid and notify only when a role crosses a budget upwards', async () => {
  const path = `${R}/decisions`
  const p = await project({ [path]: 'none' })
  const archive = p.store.archive
  if (!archive) throw Error('Missing test archive')
  let measurements = 0
  p.store.archive = async (root, stdin) => {
    const input = JSON.parse(stdin)
    if (input.action !== 'count-tokens') return archive(root, stdin)
    measurements++
    return JSON.stringify(input.texts.map((text: string) => Number(text.match(/cost (\d+)/)?.[1] ?? 12)))
  }
  let state = await changedRecords(p, null, 'other')
  const write = async (n: number, role = 'main') => {
    const extra = `- Additional rule\n  Permanent ${role}\n`.repeat(85)
    const body = `## Budget\n- cost ${n}\n  Permanent ${role}\n${extra}`
    await p.store.write(path, body)
    state = await changedRecords(p, state.seen, 'other')
    return state.body
  }
  const offline = structuredClone(state.seen)
  expect(await write(2999)).not.toContain('tokens')
  const saved = JSON.parse(JSON.stringify(state.seen))
  state = await changedRecords(p, saved, 'other')
  expect(state.body).toBeNull()
  expect(await write(3000)).toContain('main 3000 · worker 12 tokens')
  expect(await write(4999)).not.toContain('tokens')
  expect(await write(5000)).toContain('main 5000 · worker 12 tokens')
  expect(await write(5001, 'worker')).toContain('main 12 · worker 5001 tokens')
  expect(await write(3001, 'worker')).toBeNull()
  expect(await write(5000, 'worker')).toContain('worker 5000 tokens')
  expect((await changedRecords(p, JSON.parse(JSON.stringify(state.seen)), 'other')).body).toBeNull()
  expect(measurements).toBe(7)
  const resumed = await changedRecords(p, offline, 'other')
  expect(resumed.body).toContain('worker 5000 tokens')
  expect((await changedRecords(p, resumed.seen, 'other')).body).toBeNull()
  expect(await setupReport(p, null)).toContain('main 12, worker 5000')
  expect(await accepted(p)).toBeDefined()
})
