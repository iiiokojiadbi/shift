import { expect, test } from 'bun:test'
import { letGoGauge } from '../src/context/hint'
import { frontmatter } from '../src/markdown'
import { readSaved } from '../src/project/archive'
import { acceptShift } from '../src/shift/flows'
import { awaitReplacement, containsOffer, type ReportReplacement } from '../src/shift/lifecycle'
import {
  afterTurn,
  awaitShift,
  dropWaiting,
  FRESH_LOOP,
  holdOwner,
  holdShift,
  type LetGoHarness,
  type Loop,
  loopHint,
  type LoopState,
  restoredLoop,
  shiftNow,
  waitingNote,
} from '../src/shift/loop'
import { ourWords } from '../src/texts/prompts'
import type { Gauge } from '../src/types'
import { BOARD, LETTER, R, ROOT } from './fixtures'
import { memoryProject } from './memory'

// A loop over a variable that keeps its rows, and a project with one shift accepted and held.
async function setUp(after: 'wait' | 'continue' = 'wait') {
  const project = await memoryProject(
    {
      [`${R}/letter`]: LETTER,
      [`${R}/board`]: BOARD,
      [`${R}/decisions`]: 'none',
    },
    ROOT,
  )
  if (after === 'continue') project.actor = 's'
  const rows: [string, string][] = []
  const kept: { state: LoopState } = { state: { ...FRESH_LOOP } }
  const loop: Loop = {
    read: async () => kept.state,
    update: async change => {
      kept.state = change(kept.state)
    },
    tell: (row, level) => rows.push([level, row]),
  }
  const accepted = await acceptShift(project, {
    input: { after, review: 'no_changes_needed' },
    at: 0,
    sessionId: 's',
  })
  if ('deny' in accepted) throw new Error(accepted.deny)
  await holdShift(loop, accepted.shift)

  expect(accepted.result).toContain('Shift accepted (s-1)')
  expect(accepted.result).toContain(after === 'wait' ? 'complete final answer to the user now' : 'one-line final answer')
  expect(accepted.result).toContain('No progress messages, tool calls or further work this turn')
  return { project, loop, kept, rows, dir: accepted.shift.dir }
}

const harness = (letGo: LetGoHarness['letGo'], prompts: string[] = []): LetGoHarness => ({
  fill: async () => 300_000,
  letGo,
  deliverInput: async prompt => {
    prompts.push(prompt)
  },
})
const completed: LetGoHarness['letGo'] = async () => ({ outcome: 'replaced', after: 20_000 })

test('a delayed end from an aborted shift cannot claim the retry', async () => {
  const { project, loop, dir } = await setUp()
  const prompts: string[] = []
  const host = harness(completed, prompts)
  await afterTurn(project, loop, host, true, dir)
  const retry = await acceptShift(project, {
    input: { after: 'wait', review: 'updated' },
    at: 1,
    sessionId: 's',
  })
  if ('deny' in retry) throw new Error(retry.deny)
  await holdShift(loop, retry.shift)
  await afterTurn(project, loop, host, false, dir)
  expect(prompts).toEqual([])
  await afterTurn(project, loop, host, false, retry.shift.dir)
  expect(prompts).toHaveLength(0)
  expect((await waitingNote(loop))?.context).toContain('<letter shift="s-2">')
})

test('an aborted turn lets nothing go; a failed let-go is told as an error; both are written down', async () => {
  const aborted = await setUp()
  await afterTurn(aborted.project, aborted.loop, harness(completed), true)
  expect(aborted.rows).toEqual([['warning', expect.stringContaining('not made — the turn was aborted')]])
  expect(aborted.kept.state.pending).toBeNull()
  expect(frontmatter((await readSaved(aborted.project, aborted.dir)).about).get('result')).toBe('not shifted: the turn was aborted')
  // The owner stopped the turn: the agent, told the shift was accepted, learns otherwise with the owner's next message.
  expect(aborted.kept.state.note?.context).toContain('was not made — the turn was aborted. Nothing was let go')

  const prompts: string[] = []
  const failed = await setUp()
  await afterTurn(
    failed.project,
    failed.loop,
    harness(async () => ({ outcome: 'refused', reason: 'busy' }), prompts),
    false,
  )
  expect(failed.rows).toEqual([['error', expect.stringContaining('not made — busy')]])
  expect(prompts).toEqual([])
  const waiting = failed
  expect(waiting.kept.state.note).toMatchObject({ files: ['the note that the shift failed'] })
})

test('a failure note that cannot start the next turn waits for the user instead', async () => {
  const { project, loop, kept } = await setUp()
  const stuck: LetGoHarness = {
    ...harness(async () => ({ outcome: 'refused', reason: 'busy' })),
    deliverInput: async () => Promise.reject(new Error('dropped')),
  }
  await afterTurn(project, loop, stuck, false)
  expect(kept.state.note).toMatchObject({ files: ['the note that the shift failed'] })
})

test('a failure whose about.md cannot be written is still told, and says so', async () => {
  const { project, loop, rows } = await setUp()
  project.store.archive = async () => {
    throw new Error('disk full')
  }
  await afterTurn(project, loop, harness(completed), true)
  expect(rows).toEqual([
    ['warning', expect.stringMatching(/not made — the turn was aborted \(and about was not written: Error: disk full\)$/)],
  ])
})

test('a failure after the let-go is told and written as let go but not settled', async () => {
  const broken = await setUp()
  const throwing = { ...harness(completed), afterLetGo: async () => Promise.reject(new Error('disk')) }
  await afterTurn(broken.project, broken.loop, throwing, false)
  expect(broken.rows).toEqual([['error', expect.stringContaining('the history was let go, but the message after it failed')]])
  // The agent lost its history and got nothing back: it is sent to its records.
  expect(broken.kept.state.note?.context).toContain('shift_history')
  expect(frontmatter((await readSaved(broken.project, broken.dir)).about).get('result')).toBe('let go, not settled: Error: disk')
})

test('one confirmed continuation resumes without a reminder, including after duplicate turn ends', async () => {
  const { project, loop, dir } = await setUp('continue')
  const sent: string[] = []
  let calls = 0
  const host = harness(async instructions => {
    calls++
    expect(instructions).toContain('saved letter (s-1)')
    expect(instructions).toContain('HOLD-THIS')
    expect(instructions).not.toContain('wait for the next user message')
    return completed(instructions)
  }, sent)
  await Promise.all([afterTurn(project, loop, host, false, dir), afterTurn(project, loop, host, false, dir)])
  expect(calls).toBe(1)
  expect(sent).toHaveLength(1)
  expect(sent[0]?.split('<letter shift="s-1">')).toHaveLength(2)
  expect(sent[0]).toContain('HOLD-THIS')
  expect(await waitingNote(loop, project)).toBeNull()
})

test.each(['abort', 'refused', 'unknown', 'unsettled', 'lost contact'])('continue never wakes on %s', async failure => {
  const { project, loop, dir } = await setUp('continue')
  const sent: string[] = []
  const host = harness(async instructions => {
    if (failure === 'lost contact') throw Error('connection closed')
    if (failure === 'unknown' || failure === 'refused') return { outcome: failure, reason: 'failed' }
    return completed(instructions)
  }, sent)
  if (failure === 'unsettled')
    host.afterLetGo = async () => {
      throw Error('lost checkpoint')
    }
  expect(await afterTurn(project, loop, host, failure === 'abort')).toBeUndefined()
  expect(sent).toEqual([])
  expect((await readSaved(project, dir)).files.letter).toContain('HOLD-THIS')
})

test('input during the final delivery check still joins the continuation, including its image', async () => {
  const { project, loop } = await setUp('continue')
  const sent: string[] = []
  await afterTurn(
    project,
    loop,
    {
      ...harness(completed),
      canDeliver: async () => holdOwner(loop, { text: 'Change direction', attachments: ['IMAGE'] }),
      deliverInput: async (text, images) => {
        sent.push(text)
        expect(images).toEqual(['IMAGE'])
      },
    },
    false,
  )
  expect(sent).toHaveLength(1)
  expect(sent[0]).toContain('HOLD-THIS')
  expect(sent[0]).toEndWith('Change direction')
})

test('a failed automatic submission leaves one recoverable letter and never retries on another end', async () => {
  const { project, loop, dir } = await setUp('continue')
  let starts = 0
  const host = {
    ...harness(completed),
    deliverInput: async () => {
      starts++
      throw Error('no admission')
    },
  }
  await afterTurn(project, loop, host, false)
  await afterTurn(project, loop, host, false)
  expect(starts).toBe(1)
  const note = await waitingNote(loop, project)
  expect(note?.dir).toBe(dir)
  expect(note?.context).toContain('<letter shift="s-1">')
  await note?.delivered()
  expect(await waitingNote(loop, project)).toBeNull()
})

test('an explicit wait never starts a new turn', async () => {
  const prompts: string[] = []
  const waiting = await setUp('wait')
  await afterTurn(waiting.project, waiting.loop, harness(completed, prompts), false)
  expect(prompts).toEqual([])
  expect(waiting.kept.state.note?.context).toContain('HOLD-THIS')
  const note = await waitingNote(waiting.loop)
  expect(waiting.kept.state.note).not.toBeNull()
  await note?.delivered()
  expect(waiting.kept.state.note).toBeNull()
  expect(waiting.rows.at(-1)).toEqual(['info', expect.stringContaining('went with your message: letter, board')])
  expect(await waitingNote(waiting.loop)).toBeNull()
})

test('no hint while a shift is pending', async () => {
  const { loop } = await setUp()
  let gauge: Gauge | null = letGoGauge(true)
  const keeper = {
    read: async () => gauge,
    update: async (change: (g: Gauge) => Gauge) => {
      gauge = change(gauge ?? letGoGauge(false))
    },
    history: async () => ({}),
    base: async () => null,
    reading: async () => ({ tokens: 20_000, window: 200_000, threshold: undefined }),
  }
  expect(await loopHint(loop, keeper)).toBeNull()
  await loop.update(state => ({ ...state, pending: null }))
  expect(await loopHint(loop, keeper)).toContain('The host replaced the history')
})

test('durable wait delivery is acknowledged before the waiting outcome is published', async () => {
  const { project, loop, dir, kept } = await setUp('wait')
  const about = async () => (await readSaved(project, dir)).about
  const observed: string[] = []
  const letters: string[] = []
  await afterTurn(
    project,
    loop,
    {
      ...harness(completed),
      parkWait: async note => {
        observed.push((await about()) ?? '')
        letters.push(note.context)
      },
    },
    false,
  )
  expect(observed).toHaveLength(1)
  expect(observed[0]).not.toContain('waiting for the user')
  expect(letters).toEqual([expect.stringContaining('HOLD-THIS')])
  expect(await about()).toContain('waiting for the user')
  expect(kept.state.note).toBeNull()
})

test('a wait shift carries nothing: a harness is never asked to put the letter into the history', async () => {
  const { project, loop, kept } = await setUp('wait')
  const carries: number[] = []
  await afterTurn(
    project,
    loop,
    harness(async (...args) => {
      carries.push(args.length)
      return { outcome: 'replaced', after: 20_000 }
    }),
    false,
  )
  expect(carries).toEqual([1])
  expect(kept.state.note?.context).toContain('<letter shift=')
})

test('two ends of one turn let go once; a fill that cannot be read does not stop the shift', async () => {
  const { project, loop, dir } = await setUp()
  let letGoes = 0
  const counting: LetGoHarness = {
    ...harness(async () => {
      letGoes++
      return { outcome: 'replaced', after: 20_000 }
    }),
    fill: async () => Promise.reject(new Error('no reading')),
  }
  await Promise.all([afterTurn(project, loop, counting, false), afterTurn(project, loop, counting, false)])
  expect(letGoes).toBe(1)
  expect(frontmatter((await readSaved(project, dir)).about).get('result')).toStartWith('shifted (')
})

test('the user speaking while a wait shift lets go gets the letter right after their message', async () => {
  const { project, loop, kept } = await setUp('wait')
  const prompts: string[] = []
  const during: LetGoHarness['letGo'] = async instructions => {
    // The owner's message comes in while the history is let go: no letter yet.
    expect(await waitingNote(loop)).toBeNull()
    return completed(instructions)
  }
  await afterTurn(project, loop, harness(during, prompts), false)
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('<letter shift=')
  expect(kept.state).toMatchObject({ note: null, letting: null })

  const quiet = await setUp('wait')
  await afterTurn(quiet.project, quiet.loop, harness(completed, []), false)
  expect(quiet.kept.state.note?.context).toContain('<letter shift=')
  expect(quiet.kept.state.letting).toBeNull()
})

test('the user speaking after the turn ends and before the let-go is heard too', async () => {
  const { project, loop, kept } = await setUp('wait')
  // The shift is accepted and its turn over, not yet claimed: the owner's message finds no letter.
  expect(await waitingNote(loop)).toBeNull()
  expect(kept.state.letting).toEqual({ heard: true })
  const prompts: string[] = []
  await afterTurn(project, loop, harness(completed, prompts), false)
  expect(prompts[0]).toContain('<letter shift=')
  expect(kept.state).toMatchObject({ note: null, letting: null })
})

test("the user's message held during a shift goes after the letter in one prompt, never before it", async () => {
  // No shift under way: the message goes as it is.
  const idle = await setUp()
  idle.kept.state = { ...FRESH_LOOP }
  expect(await holdOwner(idle.loop, { text: 'hi' })).toBe(false)
  expect(idle.kept.state.letting).toBeUndefined()

  for (const after of ['wait', 'continue'] as const) {
    const { project, loop, kept } = await setUp(after)
    const sent: { prompt: string; attachments?: readonly unknown[] }[] = []
    // One message while the turn is still to end, one while the history is let go.
    expect(await holdOwner(loop, { text: 'FIRST' })).toBe(true)
    const during: LetGoHarness['letGo'] = async instructions => {
      expect(await holdOwner(loop, { text: 'SECOND', attachments: ['IMAGE'] })).toBe(true)
      return completed(instructions)
    }
    await afterTurn(
      project,
      loop,
      {
        ...harness(during),
        deliverInput: async (prompt, attachments) => {
          sent.push({ prompt, attachments })
        },
      },
      false,
    )
    expect(sent).toHaveLength(1)
    const { prompt } = sent[0] ?? { prompt: '' }
    expect(prompt.indexOf('<letter shift=')).toBeGreaterThanOrEqual(0)
    expect(prompt.indexOf('the user wrote while you shifted')).toBeGreaterThan(prompt.indexOf('<letter shift='))
    expect(prompt).toEndWith('FIRST\n\nSECOND')
    expect(sent[0]?.attachments).toEqual(['IMAGE'])
    expect(kept.state).toMatchObject({ note: null, letting: null })
    // Once the let-go is over, a message is not held.
    expect(await holdOwner(loop, { text: 'LATER' })).toBe(false)
  }
})

test("the user's held message is never lost: a turn that does not start keeps it with the letter, a shift not made sends it", async () => {
  const failing = await setUp()
  await holdOwner(failing.loop, { text: 'KEEP ME', attachments: ['IMAGE'] })
  await afterTurn(
    failing.project,
    failing.loop,
    {
      ...harness(completed),
      deliverInput: async () => Promise.reject(new Error('dropped')),
    },
    false,
  )
  expect(failing.kept.state.note?.context).toContain('<letter shift=')
  expect(failing.kept.state.note?.context).toEndWith('KEEP ME')
  expect((await waitingNote(failing.loop))?.attachments).toEqual(['IMAGE'])
  expect(failing.kept.state.letting).toBeNull()

  // The owner stopped the turn that shifted and wrote: the shift is not made, and their message goes with that news.
  const aborted = await setUp()
  await holdOwner(aborted.loop, { text: 'WHY' })
  const prompts: string[] = []
  await afterTurn(aborted.project, aborted.loop, harness(completed, prompts), true)
  expect(prompts).toEqual([expect.stringContaining('was not made — the turn was aborted')])
  expect(prompts[0]).toEndWith('WHY')
  expect(aborted.kept.state).toMatchObject({ note: null, letting: null })
})

test("the user's message kept in a harness's hook until the shift is over takes the shift's message as a note", async () => {
  for (const after of ['wait', 'continue'] as const) {
    const { project, loop, kept } = await setUp(after)
    const prompts: string[] = []
    // The hook waits while the history is let go; its sleep lets the let-go run.
    let waiting: Promise<boolean> | undefined
    const during: LetGoHarness['letGo'] = async instructions => {
      waiting = awaitShift(loop, () => new Promise(done => setTimeout(done, 1)), 60_000)
      return completed(instructions)
    }
    await afterTurn(project, loop, harness(during, prompts), false)
    expect(await waiting).toBe(true)
    // Nothing started apart from the owner's message: the shift's message waits for it.
    expect(prompts).toEqual([])
    expect(kept.state.letting).toBeNull()
    const note = await waitingNote(loop)
    expect(note?.context).toContain('<letter shift=')
    expect(note?.context).toContain('current board and actual results')
    expect(note?.context).toContain("user's latest request takes priority")
  }

  // No shift under way: the message goes at once, as it is. A hook that gives up lets the shift's message go on its own.
  const idle = await setUp()
  idle.kept.state = { ...FRESH_LOOP }
  expect(await awaitShift(idle.loop, async () => {}, 1000)).toBe(false)
  const tired = await setUp()
  expect(await awaitShift(tired.loop, async () => {}, 500)).toBe(false)
  const prompts: string[] = []
  await afterTurn(tired.project, tired.loop, harness(completed, prompts), false)
  expect(prompts).toHaveLength(0)
})

test('a failed idle recovery leaves a wait for the next input', async () => {
  const { project, loop } = await setUp()
  const recover = async () => {
    throw new Error('Project read failed')
  }
  await expect(awaitShift(loop, async () => {}, 500, recover)).rejects.toThrow('Project read failed')
  const prompts: string[] = []
  await afterTurn(project, loop, harness(completed, prompts), false)
  expect(prompts).toHaveLength(0)
})

test('a delivered letter clears only itself; a newer shift or /unshift drops an older one', async () => {
  const waiting = await setUp('wait')
  await afterTurn(waiting.project, waiting.loop, harness(completed), false)
  const offered = await waitingNote(waiting.loop)
  // A newer note parked before the older offer is told as delivered stays.
  const newer = { context: 'NEWER', dir: 'x', files: [] }
  waiting.kept.state = { ...waiting.kept.state, note: newer }
  await offered?.delivered()
  expect(waiting.kept.state.note).toEqual(newer)
  await dropWaiting(waiting.loop)
  expect(waiting.kept.state.note).toBeNull()

  // A letter left waiting is older than the next shift's, which continues.
  const going = await setUp()
  going.kept.state = { ...going.kept.state, note: { context: 'OLD', dir: 'y', files: [] } }
  await afterTurn(going.project, going.loop, harness(completed, []), false)
  expect(going.kept.state.note?.context).toContain('<letter shift=')
})

test("a harness's reason reaches the agent in the mod's words, a path as it is", () => {
  expect(ourWords('Compaction cancelled: nothing to summarize')).toBe('let-go cancelled: nothing to let go')
  // A path keeps its file's name.
  expect(ourWords('EACCES: .shift/.board.md.12.tmp')).toBe('EACCES: .shift/.board.md.12.tmp')
  expect(ourWords('wrote summary.md, the summary failed')).toBe('wrote summary.md, the digest failed')
})

test("the user's /shift takes a letter still waiting; an older letter does not hide the user from a newer shift", async () => {
  const waiting = await setUp('wait')
  await afterTurn(waiting.project, waiting.loop, harness(completed), false)
  const now = await shiftNow(waiting.loop, 'please')
  expect(now.text).toMatch(/<letter shift=[\s\S]*The user asks you to shift now/)
  await now.delivered()
  expect(waiting.kept.state.note).toBeNull()
  expect((await shiftNow(waiting.loop, '')).text).not.toContain('<letter shift=')

  // Letter A waits while shift B lets go: the owner's message takes A, and B's letter follows it at once.
  const newer = await setUp('wait')
  newer.kept.state = { ...newer.kept.state, note: { context: 'LETTER A', dir: 's-000000000000000a', files: [] } }
  const prompts: string[] = []
  const during: LetGoHarness['letGo'] = async instructions => {
    expect((await waitingNote(newer.loop))?.context).toBe('LETTER A')
    return completed(instructions)
  }
  await afterTurn(newer.project, newer.loop, harness(during, prompts), false)
  expect(prompts[0]).toContain('<letter shift=')
})

test('a stale host receipt preserves only held user input alongside the current archive letter', async () => {
  const waiting = await setUp('wait')
  const project = { ...waiting.project, actor: 's' }
  await afterTurn(project, waiting.loop, harness(completed), false)
  const stale = {
    dir: '.shift/shifts/old',
    files: [],
    context: 'obsolete letter',
    held: [{ text: 'user message', attachments: ['image'] }],
  }
  waiting.kept.state.note = stale
  let failClear = true
  const loop = {
    ...waiting.loop,
    update: (change: (state: LoopState) => LoopState) =>
      waiting.loop.update(state => {
        const next = change(state)
        if (failClear && state.note && !next.note) throw Error('host storage failure')
        return next
      }),
  }
  const offer = await waitingNote(loop, project)
  expect(offer?.dir).toBe(waiting.dir)
  expect(offer?.context).toContain('HOLD-THIS')
  expect(offer?.context).not.toContain('obsolete letter')
  expect(offer?.context.match(/user message/g)).toHaveLength(1)
  expect(offer?.attachments).toEqual(['image'])
  if (!offer) throw Error('Expected a waiting letter')
  await expect(offer.delivered()).rejects.toThrow('host storage failure')
  const retry = await waitingNote(loop, project)
  expect(retry?.context).toBe(offer.context)
  expect(retry?.attachments).toEqual(['image'])
  failClear = false
  await retry?.delivered()
  expect(await waitingNote(waiting.loop, project)).toBeNull()

  waiting.kept.state.note = stale
  const ownerOnly = await waitingNote(waiting.loop, project)
  expect(ownerOnly?.context).toContain('user message')
  expect(ownerOnly?.context).not.toContain('obsolete letter')
  expect(ownerOnly?.attachments).toEqual(['image'])
  await ownerOnly?.delivered()
  expect(await waitingNote(waiting.loop, project)).toBeNull()
})

test('an invalid pending receipt admits the user to the current wait without starting another turn', async () => {
  const { loop, project, kept } = await setUp('wait')
  const pending = kept.state.pending
  if (!pending) throw Error('Expected an accepted shift')
  project.actor = pending.sessionId
  await afterTurn(project, loop, harness(completed), false)
  kept.state = {
    ...kept.state,
    pending: { ...pending, dir: '.shift/shifts/old' },
    letting: { heard: true, held: [{ text: 'earlier user input', attachments: ['image'] }] },
  }
  expect(await holdOwner(loop, { text: 'next user input' })).toBe(false)
  const offer = await waitingNote(loop, project)
  expect(offer?.context).toContain('HOLD-THIS')
  expect(offer?.context.split('earlier user input')).toHaveLength(2)
  expect(offer?.attachments).toEqual(['image'])
  await offer?.delivered()
  await afterTurn(
    project,
    loop,
    harness(async () => {
      throw Error('unexpected let-go')
    }),
    false,
  )
  expect(await waitingNote(loop, project)).toBeNull()
})

test('a discarded or unverifiable pending shift leaves history and held user input intact', async () => {
  for (const removed of [true, false]) {
    const { loop, project } = await setUp()
    await holdOwner(loop, { text: 'Held input', attachments: ['image'] })
    project.store.archive = async () => {
      if (!removed) throw Error('offline')
      return 'true'
    }
    const prompts: string[] = []
    let calls = 0
    await afterTurn(
      project,
      loop,
      {
        ...harness(async () => {
          calls++
          return { outcome: 'replaced' }
        }),
        deliverInput: async (text, files) => {
          prompts.push(text)
          expect(files).toEqual(['image'])
        },
      },
      false,
    )
    expect(calls).toBe(0)
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('Held input')
    expect(prompts[0]).not.toContain(LETTER)
  }
})

test('transport loss protects the accepted snapshot and held input without retrying or waking', async () => {
  const { project, loop, dir, rows } = await setUp()
  project.actor = 's'
  await holdOwner(loop, { text: 'owner edit', attachments: ['image'] })
  const prompts: string[] = []
  const host = harness(async () => {
    throw Error('connection lost')
  }, prompts)
  await afterTurn(project, loop, host, false)
  await afterTurn(project, loop, host, false)
  expect(await readSaved(project, dir)).toMatchObject({
    state: 'unsettled',
    about: expect.stringContaining('history replacement unconfirmed'),
  })
  expect(rows).toHaveLength(1)
  expect(prompts).toEqual([])
  const next = await waitingNote(loop, project)
  expect(next?.context).toContain('unconfirmed shift')
  expect(next?.context).toEndWith('owner edit')
  expect(next?.attachments).toEqual(['image'])
  await next?.delivered()
  expect(await waitingNote(loop, project)).toBeNull()
})

test('the ongoing send owns the archive wait until the host admits the prompt', async () => {
  const { project, loop } = await setUp()
  await holdOwner(loop, { text: 'next message' })
  project.actor = 's'
  let sent = 0
  await afterTurn(
    project,
    loop,
    {
      ...harness(completed),
      deliverInput: async () => {
        sent++
        expect(await waitingNote(loop, project)).toBeNull()
      },
    },
    false,
  )
  expect(sent).toBe(1)
  expect(await waitingNote(loop, project)).toBeNull()
})

test.each(['edit user text', 'remove shift context'])('a downstream rewrite never replays admitted input or files (%s)', async change => {
  const { project, loop } = await setUp('continue')
  await holdOwner(loop, { text: 'New instruction', attachments: ['picture'] })
  await afterTurn(
    project,
    loop,
    {
      ...harness(completed),
      deliverInput: async (text, files) => {
        expect(text).toEndWith('New instruction')
        expect(files).toEqual(['picture'])
        return { acceptedText: change === 'edit user text' ? text.replace('New instruction', 'Reworded instruction') : 'New instruction' }
      },
    },
    false,
  )
  const next = await waitingNote(loop, project)
  if (change === 'edit user text') expect(next).toBeNull()
  else {
    expect(next?.context).toContain(LETTER.trim())
    expect(next?.context).not.toContain('New instruction')
    expect(next?.attachments).toBeUndefined()
    await next?.delivered()
    expect(await waitingNote(loop, project)).toBeNull()
  }
})

test('a queued prompt survives until confirmed, including held input and attachments', async () => {
  const { project, loop, dir } = await setUp()
  project.actor = 's'
  await holdOwner(loop, { text: 'pending input', attachments: ['picture'] })
  let offered = ''
  await afterTurn(
    project,
    loop,
    {
      ...harness(completed),
      admission: 'queued',
      deliverInput: async (prompt, files, receipt) => {
        offered = prompt
        expect(receipt?.dir).toBe(dir)
        expect(files).toEqual(['picture'])
        expect((await loop.read()).note?.context).toBe(prompt)
      },
    },
    false,
  )
  const next = await waitingNote(loop, project)
  expect(next?.context).toBe(offered)
  expect(next?.attachments).toEqual(['picture'])
  await next?.delivered()
  expect(await waitingNote(loop, project)).toBeNull()
})

test('a replacement needs the request and the first terminal event in either order', async () => {
  const start = Promise.withResolvers<void>()
  const early = awaitReplacement(report => {
    report({ outcome: 'replaced', before: 100 })
    report({ outcome: 'refused', reason: 'duplicate' })
    return start.promise
  })
  let observed = false
  void early.then(() => {
    observed = true
  })
  await Bun.sleep(1)
  expect(observed).toBe(false)
  start.resolve()
  expect(await early).toEqual({ outcome: 'replaced', before: 100 })
  let late!: ReportReplacement
  const other = awaitReplacement(report => {
    late = report
  })
  await Promise.resolve()
  late({ outcome: 'refused', reason: 'cancelled' })
  late({ outcome: 'replaced' })
  expect(await other).toEqual({ outcome: 'refused', reason: 'cancelled' })
  const lost = awaitReplacement(report => {
    report({ outcome: 'replaced' })
    report({ outcome: 'unknown', reason: 'disconnected' })
    return new Promise(() => {})
  })
  expect((await lost).outcome).toBe('unknown')
})

test('offer matching checks the entire payload even when its first line occurs twice', () => {
  const hash = (text: string) => text
  expect(containsOffer('start...start letter!', 'start', 12, 'start letter', hash)).toBe(true)
  expect(containsOffer('start altered', 'start', 12, 'start letter', hash)).toBe(false)
})

test('a slow owner lookup cannot steal a letter from a newer admission', async () => {
  const { project, loop } = await setUp()
  project.actor = 's'
  const archive = project.store.archive!
  const reading = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  project.store.archive = async (root, input) => {
    const request = JSON.parse(input)
    if (request.action === 'waiting' && !request.key && !request.id) {
      reading.resolve()
      await release.promise
    }
    return archive(root, input)
  }
  const competing = waitingNote(loop, project)
  await reading.promise
  let result
  await afterTurn(
    project,
    loop,
    {
      ...harness(completed),
      deliverInput: async () => {
        release.resolve()
        result = await competing
      },
    },
    false,
  )
  expect(result).toBeNull()
})

test('a restart during enqueue restores held input and a late transport error cannot undo admission', async () => {
  const { project, loop, dir } = await setUp()
  project.actor = 's'
  await holdOwner(loop, { text: 'queued input', attachments: ['file'] })
  let during: LoopState | undefined
  const watch = {
    ...loop,
    update: async (change: (current: LoopState) => LoopState) => {
      await loop.update(current => {
        const next = change(current)
        if (next.sending) during ??= next
        return next
      })
    },
  }
  await afterTurn(
    project,
    watch,
    {
      ...harness(completed),
      admission: 'queued',
      deliverInput: async () => {
        await dropWaiting(loop, project, dir)
        throw Error('late failure')
      },
    },
    false,
  )
  expect(await waitingNote(loop, project)).toBeNull()
  if (!during) throw Error('missing checkpoint')
  const recovered = await waitingNote({ ...loop, read: async () => restoredLoop(during!) })
  expect(recovered?.context).toEndWith('queued input')
  expect(recovered?.attachments).toEqual(['file'])
})

test('a completed send cannot release user input held for the next shift', async () => {
  const { project, loop, kept } = await setUp()
  await holdOwner(loop, { text: 'next message' })
  const pending = kept.state.pending!
  let calls = 0
  await afterTurn(
    project,
    loop,
    {
      ...harness(completed),
      deliverInput: async () => {
        if (++calls > 1) return
        await holdShift(loop, { ...pending, dir: 's-0000000000000022' })
        await holdOwner(loop, { text: 'second', attachments: ['image'] })
      },
    },
    false,
  )
  expect(calls).toBe(1)
  expect(kept.state.letting?.held).toEqual([{ text: 'second', attachments: ['image'] }])
})

test('a failed archive receipt retries only the acknowledgement', async () => {
  const { project, loop, kept, dir } = await setUp()
  await holdOwner(loop, { text: 'next message' })
  project.actor = 's'
  const archive = project.store.archive!
  let writes = 0
  project.store.archive = async (root, input) => {
    if (JSON.parse(input).action === 'received' && ++writes === 1) throw Error('offline')
    return archive(root, input)
  }
  await afterTurn(project, loop, harness(completed), false)
  expect(kept.state.received).toBe(dir)
  expect(await waitingNote(loop, project)).toBeNull()
  expect(kept.state.received).toBeUndefined()
  expect(writes).toBe(2)
})

test('a failed checkpoint for an unknown outcome never starts a turn with held input alone', async () => {
  const { project, loop } = await setUp()
  await holdOwner(loop, { text: 'held', attachments: ['file'] })
  const prompts: string[] = []
  let failed = false
  const update: Loop['update'] = change =>
    loop.update(current => {
      const next = change(current)
      if (!failed && next.note) {
        failed = true
        throw Error('write failed')
      }
      return next
    })
  await expect(
    afterTurn(
      project,
      { ...loop, update },
      harness(async () => ({ outcome: 'unknown', reason: 'lost' }), prompts),
      false,
    ),
  ).rejects.toThrow('write failed')
  expect(prompts).toEqual([])
  expect((await waitingNote(loop))?.attachments).toEqual(['file'])
})

test('a wait-only host parks competing input without a continuation port', async () => {
  const { project, loop, kept } = await setUp('wait')
  await holdOwner(loop, { text: 'keep input', attachments: ['photo'] })
  await afterTurn(project, loop, { fill: async () => 100000, letGo: completed }, false)
  expect(kept.state.note?.held).toEqual([{ text: 'keep input', attachments: ['photo'] }])
  expect(kept.state.note?.context).toContain('keep input')
  expect(kept.state.sending).toBeUndefined()
})
