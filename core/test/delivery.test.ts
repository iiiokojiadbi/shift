import { expect, test } from 'bun:test'
import {
  acknowledgeWrite,
  afterTool,
  afterWrite,
  atPrompt,
  beforeTool,
  checkpointChanged,
  type Courier,
  FRESH_LOOKS,
  type Looks,
  mapCheckpoint,
  runEnded,
} from '../src/context/delivery'
import { type GaugeKeeper, letGoGauge } from '../src/context/hint'
import { currentMap, initialMap } from '../src/context/map-observer'
import { readWorkerContext, sessionFiles, sessionSnapshot } from '../src/context/session'
import { sizeReport } from '../src/context/sizes'
import { docStamps } from '../src/documents/scan'
import { historyAction } from '../src/project/archive'
import { acceptShift, settleShift } from '../src/shift/flows'
import { FRESH_LOOP, type Loop, type LoopState } from '../src/shift/loop'
import type { Gauge, Reading } from '../src/types'
import { BOARD, DECISIONS, EDIT_NOTE, LETTER, R, ROOT } from './fixtures'
import { memoryProject } from './memory'

const TOOL = { own: false, readOnly: false }

async function setUp(reading: Reading = { tokens: 20_000, window: 1_000_000, threshold: undefined }) {
  const project = await memoryProject(
    {
      [`${R}/board`]: BOARD,
      [`${R}/decisions`]: DECISIONS,
      [`${R}/settings.toml`]: 'schema_version = 4\n[docs]\nmax_lines = 1',
      [`${ROOT}/docs/a.md`]: '---\ndescription: what A holds\n---\n\n# A\n\n## One\n',
    },
    ROOT,
  )
  const rows: string[] = []
  const kept: { loop: LoopState; looks: Looks; gauge: Gauge | null; reading: Reading } = {
    loop: FRESH_LOOP,
    looks: FRESH_LOOKS,
    gauge: null,
    reading,
  }
  const loop: Loop = {
    read: async () => kept.loop,
    update: async change => {
      kept.loop = change(kept.loop)
    },
    tell: row => rows.push(row),
  }
  const gauge: GaugeKeeper = {
    read: async () => kept.gauge,
    update: async change => {
      kept.gauge = change(kept.gauge ?? { base: null, hinted: null, unassisted: false, growth: {}, whole: true })
    },
    history: async () => ({}),
    base: async () => null,
    reading: async () => kept.reading,
  }
  const courier: Courier = {
    loop,
    gauge,
    project: async () => project,
    looks: async () => kept.looks,
    updateLooks: async change => {
      kept.looks = change(kept.looks)
    },
  }
  const put = (path: string, text: string) => project.store.write(`${R}/${path}`, text)

  return { project, courier, kept, rows, put }
}

test('map checks defer edit evidence until a document changes', async () => {
  const { project } = await setUp()
  const fingerprint = (value: string) => 'host:' + value
  const previous = await initialMap(project, await sessionSnapshot(project), undefined, fingerprint)
  let checks = 0
  const evidence = async () => {
    checks++
    return undefined
  }
  const options = { evidence, fingerprint }
  expect((await currentMap(project, previous, options)).prints).toBe(previous)
  expect(checks).toBe(0)

  await project.store.write(`${ROOT}/docs/a.md`, '# A\n## Updated\n')
  const changed = await currentMap(project, previous, options)
  expect(changed.note).toContain('docs/a.md')
  expect((await currentMap(project, changed.prints, options)).note).toBe('')
  expect(checks).toBe(1)
})

test('tool activity alone never requests another map checkpoint, including after a cold restore', async () => {
  const { project, courier, kept } = await setUp()
  kept.looks = { ...kept.looks, map: await initialMap(project, await sessionSnapshot(project)) }
  await (await atPrompt(courier, { owner: true, runStarts: true })).delivered()
  kept.looks = { ...FRESH_LOOKS, ...structuredClone(mapCheckpoint(kept.looks)) }
  const worker = await readWorkerContext(project)
  const writes: Looks[] = []
  courier.updateLooks = async change => {
    const previous = kept.looks
    kept.looks = change(previous)
    if (checkpointChanged(previous, kept.looks)) writes.push(kept.looks)
  }
  for (let i = 0; i < 3; i++) {
    const before = await beforeTool(courier)
    expect(await afterTool(courier, before, { ...TOOL, shellWrite: true })).toEqual([])
  }
  expect(writes).toHaveLength(0)
  expect((await readWorkerContext(project, structuredClone(worker?.watch)))?.persistWatch).toBe(false)
  await project.store.write(`${ROOT}/docs/a.md`, '# A\n## Changed\n')
  await beforeTool(courier)
  expect(writes.length).toBeGreaterThan(0)
  expect((await readWorkerContext(project, worker?.watch))?.persistWatch).toBe(true)
})

test('unattributed changes during a tool remain visible and record validation is independent', async () => {
  const { courier, kept, rows, put } = await setUp()
  // The first look only remembers.
  expect(await beforeTool(courier)).toEqual([])
  expect(kept.looks.running).toBe(1)
  expect(await afterTool(courier, [], TOOL)).toEqual([])
  expect(kept.looks.running).toBe(0)

  await put('decisions', `${DECISIONS}\n- «a new rule»`)
  const before = await beforeTool(courier)
  expect(before.map(note => note.kind)).toEqual(['records'])
  // Another tool starts while the first runs: what changes now may be the first one's, not looked at before it.
  await put('board', '## Goal\nbroken')
  expect(await beforeTool(courier)).toEqual([])
  expect(await afterTool(courier, [], { ...TOOL, readOnly: true })).toEqual([])
  const notes = await afterTool(courier, before, TOOL)
  expect(notes).toHaveLength(2)
  expect(notes[0]).toStartWith(`<shift note="the mod's check of the records just changed">\n\`decisions\` changed outside your tools`)
  expect(notes[1]).toContain('`board`: The board lacks sections')
  expect(notes[1]).not.toContain('changed outside')
  expect(rows).toHaveLength(2)
  expect(rows[0]).toStartWith('to the agent — `decisions` changed outside your tools')
  expect(rows[0]).not.toContain('\n')

  await put('board', `${BOARD}\n`)
  await put('decisions', ' ')
  const pending = await beforeTool(courier)
  expect((await afterTool(courier, pending, { ...TOOL, own: true })).join('')).toContain('decisions')
  // Remembered: the next look does not tell it again.
  await beforeTool(courier)
  expect(await afterTool(courier, [], TOOL)).toEqual([])
  expect(kept.looks.running).toBe(0)
})

test('parallel named writes acknowledge their own files and retain an external section until a prompt takes it', async () => {
  const { project, courier, kept } = await setUp()
  const paths = ['a', 'b', 'c'].map(name => `${ROOT}/docs/${name}.md`)
  const body = (section: string) => `---\ndescription: Guide\n---\n# Guide\n## ${section}\nBefore\n`
  for (const path of paths) await project.store.write(path, body('Usage'))
  kept.looks = { ...kept.looks, map: await initialMap(project, await sessionSnapshot(project)) }
  await Promise.all([beforeTool(courier), beforeTool(courier)])
  const content = body('Usage').replace('Before', 'After')
  for (const path of paths) await project.store.write(path, content)
  const notes = await Promise.all(paths.slice(0, 2).map(written => afterTool(courier, [], { ...TOOL, written, content })))
  const deltas = notes.flat().filter(note => note.includes('Usage (changed)'))
  expect(deltas).toHaveLength(1)
  expect(deltas[0]).toContain('docs/c.md')
  expect(deltas[0]).not.toMatch(/docs\/[ab]\.md.*\(changed\)/)
  expect((await atPrompt(courier, { runStarts: true, owner: true })).notes.join('\n')).not.toContain('Usage (changed)')
})

test('a deferred read from an older checkpoint neither prompts nor hides a subsequent edit', async () => {
  const { project, courier, kept } = await setUp()
  project.settings.docs.sources = ['docs']
  const map = await initialMap(project, await sessionSnapshot(project))
  kept.looks = { ...FRESH_LOOKS, map, mapNotes: [{ note: '', events: [['docs/a.md', 'read']] }] }
  const prompt = () => atPrompt(courier, { owner: true, runStarts: true })
  const resumed = await prompt()
  expect(resumed.notes.join('')).not.toContain('docs/a.md')
  await resumed.delivered()
  await project.store.write(`${ROOT}/docs/a.md`, '# Changed externally')
  const edit = await prompt()
  expect(edit.notes.join('')).toContain('Edited: docs/a.md')
  await edit.delivered()
  expect((await prompt()).notes.join('')).not.toContain('Edited: docs/a.md')
})

test('a parallel batch delivers only the deletion and later writes survive reattachment', async () => {
  const { project, courier, kept } = await setUp()
  const { docs } = project.settings
  docs.sources = ['docs']
  docs.exclude = ['docs/private.md']
  const paths = Array.from({ length: 7 }, (_, i) => `${ROOT}/docs/${i}.md`)
  const removed = `${ROOT}/docs/removed.md`
  for (const path of [...paths, `${ROOT}/docs/private.md`, `${ROOT}/RUNBOOK.md`, removed]) await project.store.write(path, '# Roadmap')
  kept.looks = { ...kept.looks, map: await initialMap(project, await sessionSnapshot(project)) }
  await (await atPrompt(courier, { owner: true, runStarts: true })).delivered()
  const read = async () => afterTool(courier, await beforeTool(courier), { ...TOOL, readOnly: true })
  expect(await afterTool(courier, await beforeTool(courier), { ...TOOL, shellWrite: true })).toEqual([])
  project.files.delete(removed)
  const calls = await Promise.all(paths.map(() => beforeTool(courier)))
  const notes = (await Promise.all(calls.map(before => afterTool(courier, before, { ...TOOL, readOnly: true })))).flat()
  expect(notes).toHaveLength(1)
  expect(notes[0]).toContain('`docs/removed.md` (deleted)')
  expect(notes[0]).not.toMatch(/not necessarily this conversation|docs\/\d|private|RUNBOOK/)
  const saved = structuredClone(mapCheckpoint(kept.looks))
  expect(saved).not.toHaveProperty('reads')
  kept.looks = { ...FRESH_LOOKS, ...saved }
  expect(await read()).toEqual([])
  const create = async (name: string) => {
    const written = `${ROOT}/${name}`,
      content = '# New'
    const before = await beforeTool(courier)
    await project.store.write(written, content)
    return (await afterTool(courier, before, { ...TOOL, written, content })).join('')
  }
  expect(await create('outside.md')).not.toContain('outside.md')
  const created = await create('docs/new.md')
  expect(created).toContain('New: docs/new.md')
  expect(created).toContain('not necessarily this conversation')
  expect(await read()).toEqual([])
  const before = await beforeTool(courier)
  await project.store.write(`${ROOT}/docs/new.md`, '# New\nChanged')
  const changed = (await afterTool(courier, before, { ...TOOL, shellWrite: true })).join('')
  expect(changed).toContain('docs/new.md')
  expect(changed).not.toContain('Do the hints still help')
  expect(await read()).toEqual([])
})

test('a blocked sibling preserves only creation advice and rechecks deleted targets', async () => {
  const { project, courier, kept } = await setUp()
  project.settings.docs.sources = ['docs']
  kept.looks = { ...kept.looks, map: await initialMap(project, await sessionSnapshot(project)) }
  const prompt = () => atPrompt(courier, { owner: true, runStarts: true })
  await (await prompt()).delivered()
  for (let i = 0; i < 3; i++) await beforeTool(courier)
  await afterTool(courier, [], { ...TOOL, readOnly: true })
  const written = `${ROOT}/docs/b.md`,
    content = '# B'
  await project.store.write(written, content)
  await afterTool(courier, [], { ...TOOL, written, content })
  await afterTool(courier, [], null)
  const offer = await prompt()
  const advice = offer.notes.filter(note => note.includes('New:') || note.includes('No navigation hints:'))
  expect(advice).toHaveLength(1)
  expect(advice[0]).toContain('New: docs/b.md')
  expect(advice[0]).not.toContain('docs/a.md')
  project.files.delete(`${ROOT}/docs/a.md`)
  const retried = await prompt()
  expect(retried.notes.join('')).toContain('`docs/a.md` (deleted)')
  expect(retried.notes.join('')).toContain('New: docs/b.md')
  await retried.delivered()
  expect((await prompt()).notes.join('')).not.toContain('New: docs/b.md')
})

test('Shadow batches filter excluded changes on retry and compare every named write with the final text', async () => {
  const { project, courier, kept } = await setUp()
  project.settings.docs.sources = ['docs']
  kept.looks = { ...kept.looks, map: await initialMap(project, await sessionSnapshot(project)) }
  await (await atPrompt(courier, { owner: true, runStarts: true })).delivered()
  await beforeTool(courier)
  await beforeTool(courier)
  await project.store.write(`${ROOT}/docs/a.md`, '# Edited')
  expect(await afterTool(courier, [], { ...TOOL, shellWrite: true })).toEqual([])
  expect(await afterTool(courier, [], null)).toEqual([])
  const next = await atPrompt(courier, { owner: true, runStarts: true })
  expect(next.notes.join('')).toContain('Edited: docs/a.md')
  project.settings.docs.exclude = ['docs/a.md']
  const hidden = await atPrompt(courier, { owner: true, runStarts: true })
  expect(hidden.notes.join('')).not.toContain('docs/a.md')
  await hidden.delivered()
  project.settings.docs.exclude = []
  expect((await afterTool(courier, await beforeTool(courier), { ...TOOL, readOnly: true })).join('')).toContain('New: docs/a.md')
  for (let i = 0; i < 3; i++) await beforeTool(courier)
  for (const name of ['b', 'c']) {
    const written = `${ROOT}/docs/${name}.md`,
      content = '# New'
    await project.store.write(written, content)
    expect(await afterTool(courier, [], { ...TOOL, written, content })).toEqual([])
  }
  await project.store.write(`${ROOT}/docs/c.md`, '# Replaced')
  const last = await afterTool(courier, [], { ...TOOL, readOnly: true })
  expect(last).toHaveLength(1)
  expect(last[0]).toContain('New: docs/b.md')
  expect(last[0]).not.toContain('`docs/b.md` (new)')
  expect(last[0]).toContain('`docs/c.md` (new)')
})

test('a tool that threw is only counted down; a run that ended clears what a dead process left counted', async () => {
  const { courier, kept, put } = await setUp()
  await beforeTool(courier)
  await put('board', '## Goal\nbroken')
  expect(await afterTool(courier, [], null)).toEqual([])
  expect(kept.looks.running).toBe(0)
  kept.looks = { ...kept.looks, running: 3 }
  await runEnded(courier)
  expect(kept.looks.running).toBe(0)
})

test('a written file is settled with the next prompt, by the main agent or a subagent alike, never mid-tool', async () => {
  const { courier, project, kept, rows } = await setUp()
  await beforeTool(courier)
  expect(await afterTool(courier, [], { ...TOOL, written: `${ROOT}/docs/a.md` })).toEqual([])
  expect(project.files.get(`${ROOT}/docs/a.md`)).not.toContain('<!-- toc -->')
  await afterWrite(courier, `${ROOT}/docs/a.md`)
  expect(kept.looks.written).toEqual(['docs/a.md'])

  kept.looks = { ...kept.looks, running: 1 }
  expect((await atPrompt(courier, { runStarts: false, owner: true })).notes).toEqual([])
  expect(project.files.get(`${ROOT}/docs/a.md`)).not.toContain('<!-- toc -->')

  const told = await atPrompt(courier, { runStarts: true, owner: true })
  expect(told.notes.join('')).toContain('over max_lines = 1')
  expect(project.files.get(`${ROOT}/docs/a.md`)).not.toContain('<!-- toc -->')
  expect(kept.looks.written).toEqual(['docs/a.md'])
  await told.delivered()
  expect(project.files.get(`${ROOT}/docs/a.md`)).not.toContain('<!-- toc -->')
  expect(kept.looks.written).toEqual([])
  expect(rows.at(-1)).toContain('over max_lines = 1')
  expect((await atPrompt(courier, { runStarts: true, owner: true })).notes).toEqual([])
})

test('a hint goes last in a tool result, in its own tag, and is told to the user', async () => {
  const { courier, kept, rows } = await setUp()
  await beforeTool(courier)
  await afterTool(courier, [], TOOL)
  kept.reading = { tokens: 920_000, window: 1_000_000, threshold: undefined }
  kept.gauge = { base: 20_000, hinted: null, unassisted: false, growth: {}, whole: true }
  await beforeTool(courier)
  const notes = await afterTool(courier, [], TOOL)
  expect(notes).toEqual([expect.stringMatching(/^<shift note="a hint from the mod, not part of what it came with">\nShift hint: /)])
  expect(rows.at(-1)).toStartWith('to the agent — Shift hint: ')
})

test.each(['prompt', 'tool'])('after automatic compaction the %s points to the board record once', async via => {
  const { courier, kept } = await setUp()
  kept.gauge = letGoGauge(true)
  const prompt = () => atPrompt(courier, { runStarts: true, owner: true })
  const tool = async () => afterTool(courier, await beforeTool(courier), TOOL)
  const input = via === 'prompt' ? await prompt() : undefined
  const text = (input?.notes ?? (await tool())).join('\n')
  expect(text).toContain('shift_read(name="board")')
  expect(text).not.toContain('.shift/board')
  await input?.delivered()
  expect(await tool()).toEqual([])
  expect((await prompt()).hint).toBeUndefined()
})

test('a waiting letter follows the change notice and takes priority over the recovery hint', async () => {
  const { courier, kept, rows, put } = await setUp()
  await atPrompt(courier, { runStarts: true, owner: false })
  kept.loop = { ...kept.loop, note: { context: '<letter/>', dir: 's-0000000000000001', files: ['board'] } }
  await put('decisions', `${DECISIONS}\n- «a new rule»`)
  kept.looks = { ...kept.looks, running: 2 }

  // A tool runs (a message queued mid-run): its change is not looked at.
  const queued = await atPrompt(courier, { runStarts: false, owner: false })
  expect(queued.notes).toEqual([])

  kept.gauge = letGoGauge(true)
  const told = await atPrompt(courier, { runStarts: true, owner: true })
  expect(told.hint).toBeUndefined()
  expect(told.notes).toHaveLength(2)
  expect(told.notes[0]).toContain('`decisions` changed outside your tools')
  expect(told.notes[1]).toBe('<letter/>')
  expect(rows).toEqual([])
  await told.delivered()
  expect(rows[0]).toStartWith('to the agent — `decisions`')
  expect(rows[1]).toStartWith('went with your message: board')
  expect(kept.loop.note).toBeNull()
  expect((await atPrompt(courier, { runStarts: true, owner: true })).hint).toBeUndefined()
})

test('tools started together tell an outside change once', async () => {
  const { courier, put } = await setUp()
  await beforeTool(courier)
  await afterTool(courier, [], TOOL)
  await put('decisions', `${DECISIONS}\n- «a new rule»`)
  const [first, second] = await Promise.all([beforeTool(courier), beforeTool(courier)])
  expect([...(first ?? []), ...(second ?? [])].map(note => note.kind)).toEqual(['records'])
  await afterTool(courier, [], TOOL)
  expect(await afterTool(courier, [...(first ?? []), ...(second ?? [])], TOOL)).toHaveLength(1)
  await beforeTool(courier)
  expect(await afterTool(courier, [], TOOL)).toEqual([])
})

test('a prompt that did not go keeps its notes — the records, the docs, the hint — for the next one', async () => {
  const { courier, kept, put } = await setUp()
  await atPrompt(courier, { runStarts: true, owner: true })
  await put('decisions', `${DECISIONS}\n- «a new rule»`)
  await afterWrite(courier, `${ROOT}/docs/a.md`)
  kept.reading = { tokens: 920_000, window: 1_000_000, threshold: undefined }

  const dropped = await atPrompt(courier, { runStarts: true, owner: true })
  expect(dropped.notes).toHaveLength(3)
  const told = await atPrompt(courier, { runStarts: true, owner: true })
  expect(told.notes).toEqual(dropped.notes)
  await told.delivered()
  expect(kept.looks.written).toEqual([])
  expect((await atPrompt(courier, { runStarts: true, owner: true })).notes).toEqual([])
})

test('a doc changed between the prompt and its delivery keeps the change and is settled again', async () => {
  const { courier, project, kept } = await setUp()
  await afterWrite(courier, `${ROOT}/docs/a.md`)
  const told = await atPrompt(courier, { runStarts: true, owner: true })
  expect(told.notes).toHaveLength(1)
  await project.store.write(`${ROOT}/docs/a.md`, '---\ndescription: what A holds\n---\n\n# A\n\n## One\n\n## Two\n')
  await told.delivered()
  expect(project.files.get(`${ROOT}/docs/a.md`)).not.toContain('<!-- toc -->')
  expect(kept.looks.written).toEqual(['docs/a.md'])
})

test('a failed waiting letter lookup leaves the save reminder available to the next tool', async () => {
  const { courier, kept, project, put } = await setUp()
  await (await atPrompt(courier, { runStarts: true, owner: true })).delivered()
  kept.reading.tokens = 950_000
  project.actor = 'writer'
  await put('history.db', '')
  project.store.archive = async (_root, input) => {
    if (JSON.parse(input ?? '{}').action === 'waiting') throw Error('Cannot check letter')
    return '[]'
  }
  await expect(atPrompt(courier, { runStarts: true, owner: true })).rejects.toThrow('Cannot check letter')
  expect((await afterTool(courier, [], TOOL)).join('')).toContain('save your working letter now')
})

test('a failed record checkpoint after delivery cannot undo a save reminder', async () => {
  const { courier, kept, put } = await setUp()
  await (await atPrompt(courier, { runStarts: true, owner: true })).delivered()
  kept.reading.tokens = 950_000
  await put('decisions', DECISIONS + '\n- Changed\n  Permanent')
  const told = await atPrompt(courier, { runStarts: true, owner: true })
  expect(told.hint?.text).toContain('save your working letter now')
  const update = courier.updateLooks.bind(courier)
  courier.updateLooks = async () => {
    throw Error('Checkpoint failed')
  }
  await expect(told.delivered()).rejects.toThrow('Checkpoint failed')
  courier.updateLooks = update
  expect(kept.gauge?.hinted).toBe(950_000)
  const retry = await atPrompt(courier, { runStarts: true, owner: true })
  expect(retry.notes.join('')).toContain('decisions')
  expect(retry.hint).toBeUndefined()
})

test('a broken task store cannot interrupt a shift, prompt or archive report', async () => {
  const { project, courier, put } = await setUp()
  project.actor = 'writer'
  await put('history.db', '')
  await put('beads/.beads/metadata.json', 'broken')
  await put('letter', LETTER)
  const id = 's-0000000000000001'
  const store = project.store
  const calls: string[] = []
  store.archive = async (_root, stdin) => {
    const req = JSON.parse(stdin ?? '{}')
    calls.push(req.action)
    if (req.action === 'begin') return JSON.stringify(id)
    if (req.action === 'list') return '{"entries":[]}'
    if (req.action === 'search') return '[]'
    if (req.action === 'waiting' && !req.key) return '{"id":""}'
    if (req.action === 'waiting' || req.action === 'finish') return '""'
    throw new Error(`Unexpected archive action: ${req.action}`)
  }
  expect((await sessionFiles(project)).map(f => f.path)).not.toContain('beads:claimed')
  const accepted = await acceptShift(project, {
    input: { after: 'wait', review: 'no_changes_needed' },
    sessionId: 'writer',
    at: 1,
  })
  if ('deny' in accepted) throw new Error(accepted.deny)
  const settled = await settleShift(project, { shift: accepted.shift, before: 400, after: 20 })
  expect(settled.note.context).toContain(`<letter shift="${id}">\n${LETTER.trim()}`)
  expect(settled.note.context).not.toMatch(/task cards|No task is in progress|Tracker ·/)
  await (await atPrompt(courier, { runStarts: true, owner: true })).delivered()
  expect(await sizeReport(project)).toContain('Native recovery')
  expect(await historyAction(project, { action: 'search', query: 'needle' })).toBe('No matches.')
  expect(calls).toContain('finish')
})

test('a cancelled tool and a dropped prompt leave the same quiet knowledge change for the next delivery', async () => {
  const { courier, project, kept, rows, put } = await setUp()
  const path = 'annotations/1.md'
  await put(path, EDIT_NOTE)
  kept.looks = { ...kept.looks, map: await initialMap(project, await sessionSnapshot(project)) }
  const prompt = () => atPrompt(courier, { runStarts: true, owner: true })
  await (await prompt()).delivered()
  await put(path, `${EDIT_NOTE}\n\n## New topic\nConfidential content.\n`)
  const before = await beforeTool(courier)
  expect(before.map(n => n.body).join('')).toContain('New topic')
  await afterTool(courier, before, null)
  const skipped = await prompt()
  const received = await prompt()
  expect(received.notes).toEqual(skipped.notes)
  const notes = received.notes.join('\n')
  expect(notes.split('`#1`')).toHaveLength(2)
  expect(notes).not.toContain('Confidential content')
  expect(notes).toContain('New topic')
  await received.delivered()
  expect((await prompt()).notes).toEqual([])
  expect(rows).toEqual([])
})

test('one session can acknowledge only its own exact write and each worker keeps an independent baseline', async () => {
  const { courier, project, kept, put } = await setUp()
  const path = 'docs/a.md'
  const file = `${ROOT}/${path}`
  kept.looks = { ...kept.looks, map: await initialMap(project, await sessionSnapshot(project)) }
  const prompt = () => atPrompt(courier, { runStarts: true, owner: true })
  await (await prompt()).delivered()
  project.settings.docs.maxLines = null
  const worker = await readWorkerContext(project)
  expect(worker?.watch).toBeDefined()
  const second = structuredClone(worker?.watch)
  const source = project.files.get(file) as string
  const edit = `${source}New instructions.\n`
  const before = await beforeTool(courier)
  await project.store.write(file, edit)
  kept.looks = acknowledgeWrite(kept.looks, project, path, source, edit)
  await put('board', `${BOARD}\nParallel edit.\n`)
  const result = await afterTool(courier, before, { ...TOOL, own: true })
  expect(result.join('')).toContain('board` changed — Current focus')
  expect(result.join('')).not.toContain('Parallel edit')
  expect((await prompt()).notes).toEqual([])
  for (const old of [worker?.watch, second]) {
    const next = await readWorkerContext(project, old)
    expect(next?.notice).toContain('~ docs/a.md — A → One')
    expect(next?.notice).not.toMatch(/board|New instructions|revision/)
    expect((await readWorkerContext(project, next?.watch))?.notice).toBe('')
  }
  await beforeTool(courier)
  await project.store.write(file, `${edit}\n## Another\nAdded while a shell ran.`)
  const shell = await afterTool(courier, [], { ...TOOL, shellWrite: true })
  expect(shell.join('')).toContain('Another (new)')
  expect(shell.join('')).not.toContain('Added while')
})

test('workers observe only role-visible updates, new files, line spans and removals', async () => {
  const { project, put } = await setUp()
  const owner = (lead: string, helper: string) =>
    `## Private topic\n- ${lead}\n  Permanent main\n\n## Shared topic\n- ${helper}\n  Permanent worker`
  await put('decisions', owner('Secret', 'A'))
  const old = await readWorkerContext(project)
  await put('decisions', owner('Changed secret', 'A'))
  expect((await readWorkerContext(project, old?.watch))?.notice).toBe('')
  await put('decisions', owner('Changed secret', 'B'))
  const extra = `${ROOT}/docs/short.md`
  await project.store.write(extra, 'First\nSecond\nThird')
  const changed = await readWorkerContext(project, old?.watch)
  expect(changed?.notice).toContain('+ docs/short.md')
  expect(changed?.notice).toContain('decisions — Shared topic')
  expect(changed?.text).not.toMatch(/Private topic|secret/)
  await project.store.write(extra, 'First\nNew\nThird')
  const updated = await readWorkerContext(project, changed?.watch)
  expect(updated?.notice).toContain('~ docs/short.md — line 2')
  project.files.delete(extra)
  expect((await readWorkerContext(project, updated?.watch))?.notice).toContain('- docs/short.md')
})

test('active observers verify unchanged stamps after 20 seconds, independently and without a clock in checkpoints', async () => {
  const { project, courier, kept } = await setUp()
  const clock = Date.now
  let time = 100_000
  Date.now = () => time
  try {
    const doc = `${ROOT}/docs/a.md`
    const board = `${R}/board`
    const worker = () => readWorkerContext(project)
    const check = async () => {
      const pending = await atPrompt(courier, { owner: true, runStarts: true })
      await pending.delivered()
      return pending.notes.join('\n')
    }
    kept.looks = { ...kept.looks, map: await initialMap(project, await sessionSnapshot(project)) }
    await check()
    const first = await worker()
    const second = await worker()
    const watch = first?.watch
    expect(watch).toBeDefined()
    const before = JSON.stringify(watch)
    const stamped = await docStamps(project)
    const original = project.files.get(doc) as string
    const source = original.replace('## One', '## Two')
    const changedBoard = BOARD.replace('the mod', 'the app')
    expect(source).not.toBe(original)
    expect(changedBoard).not.toBe(BOARD)
    // Change equal-length text directly, bypassing the fixture's write clock.
    project.files.set(doc, source)
    project.files.set(board, changedBoard)
    expect(await docStamps(project)).toEqual(stamped)
    time += 19_999
    expect((await readWorkerContext(project, watch))?.notice).toContain('Two')
    expect(await check()).not.toContain('board')
    expect(JSON.stringify(watch)).toBe(before)
    time++
    const next = await readWorkerContext(project, watch)
    expect(next?.notice).toContain('docs/a.md')
    expect(next?.notice).not.toContain('board')
    expect((await readWorkerContext(project, second?.watch))?.notice).toContain('Two')
    const notes = await check()
    expect(notes).toContain('board')
    expect(notes).toContain('board')
    expect(project.files.has(`${R}/map`)).toBe(false)
    expect(await check()).toBe('')
    time += 20_000
    const files = [...project.files]
    const resumed = await readWorkerContext(project, next?.watch)
    expect(resumed?.notice).toBe('')
    expect(resumed?.watch).toEqual(next?.watch)
    expect(await check()).toBe('')
    expect([...project.files]).toEqual(files)
    // A cold process cannot rely on the previous process's time of verification.
    project.files.set(doc, original)
    expect((await readWorkerContext(project, structuredClone(resumed?.watch)))?.notice).toContain('One')
  } finally {
    Date.now = clock
  }
})

test('a delayed notice for one record keeps a concurrent receipt for another', async () => {
  const { courier, project, kept, put } = await setUp()
  await (await atPrompt(courier, { runStarts: true, owner: true })).delivered()
  await put('decisions', `${DECISIONS}\n- Keep records current\n  Permanent`)
  const before = await beforeTool(courier)
  const edit = `${BOARD}\nCurrent action.`
  await put('board', edit)
  kept.looks = acknowledgeWrite(kept.looks, project, '.shift/board', BOARD, edit)
  const result = (await afterTool(courier, before, { ...TOOL, own: true })).join('')
  expect(result).toContain('decisions')
  expect(result).not.toContain('board')
  expect(await beforeTool(courier)).toEqual([])
})

test('document receipts advance section fingerprints before another edit or a revert', async () => {
  const { courier, project, kept } = await setUp()
  const path = 'docs/a.md'
  const file = `${ROOT}/${path}`
  await project.store.write(file, '# Guide\n\n## One\nFirst\n\n## Two\nSecond\n')
  kept.looks = { ...kept.looks, map: await initialMap(project, await sessionSnapshot(project)) }
  const source = project.files.get(file) as string
  const edit = source.replace('First', 'Saved')
  const acknowledged = acknowledgeWrite(kept.looks, project, path, source, edit)
  for (const [text, changed, quiet] of [
    [edit.replace('Second', 'Other'), 'Two', 'One'],
    [source, 'One', 'Two'],
  ] as const) {
    kept.looks = acknowledged
    await project.store.write(file, text)
    const message = (await atPrompt(courier, { runStarts: true, owner: true })).notes.join('')
    expect(message).toContain(`${changed} (changed)`)
    expect(message).not.toContain(`${quiet} (changed)`)
  }
})

test('a prompt reserves its estimate against a concurrent tool but a dropped prompt can retry', async () => {
  const { courier, kept, rows } = await setUp({ tokens: 20_000, window: 500_000, threshold: undefined, progress: true })
  const prompt = () => atPrompt(courier, { runStarts: false, owner: true })
  await (await prompt()).delivered()
  const before = await beforeTool(courier)
  kept.reading.tokens = 70_000
  const dropped = await prompt()
  expect(dropped.notes.join(' ')).toContain('~430K tokens left')
  expect(await afterTool(courier, before, TOOL)).toEqual([])
  const retry = await prompt()
  expect(retry.notes).toEqual(dropped.notes)
  await retry.delivered()
  expect((await prompt()).notes).toEqual([])
  expect(rows.filter(row => row.includes('~430K'))).toHaveLength(1)
})
