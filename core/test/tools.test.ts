import { expect, test } from 'bun:test'
import { readWorkerMap, sessionFiles, tasksView } from '../src/flows'
import { EMPTY_BOARD } from '../src/layout'
import { FRESH_LOOP, type Loop, type LoopState } from '../src/loop'
import type { Project } from '../src/project'
import { loadProject } from '../src/project'
import { archiveCall } from '../src/saved'
import { DEFAULT_SETTINGS } from '../src/settings'
import { mayUseShiftTool, sessionDoctrine, shownTools, startSession, TOOLS, type ToolCall } from '../src/tools'
import { BOARD, LETTER, OWNER, R, ROOT, TRAPS } from './fixtures'
import { memoryProject, memoryStore, started } from './memory'

const loopAt = (state: LoopState): Loop => ({
  read: async () => state,
  update: async change => {
    state = change(state)
  },
  tell: () => {},
})

const callOn = (project: Project, extra: Partial<ToolCall> = {}): ToolCall => ({
  project: async () => project,
  sessionId: async () => 's1',
  now: async () => 0,
  subagent: false,
  loop: loopAt(FRESH_LOOP),
  loaded: async () => null,
  status: async () => 'STATUS',
  cannotLetGo: async () => null,
  ...extra,
})

const tool = (name: string) => {
  const found = TOOLS.find(each => each.name === name)
  if (found === undefined) throw new Error(`no ${name}`)
  return found
}

test('every row has its texts; the docs tools only where the mod keeps docs, none where it is off or not started', () => {
  for (const each of TOOLS) expect(each.description.length * each.brief.length * each.label.length).toBeGreaterThan(0)
  const names = (settings: typeof DEFAULT_SETTINGS) => shownTools(settings).map(each => each.name)
  expect(names(DEFAULT_SETTINGS)).toContain('doc_outline')
  expect(names({ ...DEFAULT_SETTINGS, docs: { ...DEFAULT_SETTINGS.docs, dirs: [] } })).not.toContain('docs_mentioning')
  expect(names({ ...DEFAULT_SETTINGS, enabled: false })).toEqual([])
  expect(shownTools(DEFAULT_SETTINGS, false).map(each => each.name)).toEqual(['shift_start'])
  expect(TOOLS.filter(each => each.writes).map(each => each.name)).toEqual([
    'shift_start',
    'shift',
    'shift_history',
    'shift_record',
    'shift_setup',
  ])
  expect(TOOLS.some(tool => tool.name.startsWith('task_'))).toBe(false)
})

test('only the main role can use privileged tools and native children cannot elevate', async () => {
  const reads = ['shift_read', 'doc_outline', 'docs_mentioning']
  const project = await memoryProject(started())
  for (const role of ['worker', 'unverified'] as const) {
    expect(shownTools(project.settings, true, role).map(tool => tool.name)).toEqual(role === 'worker' ? reads : [])
    expect(shownTools(project.settings, false, role)).toEqual([])
    expect(shownTools({ ...project.settings, enabled: false }, true, role)).toEqual([])
    for (const each of TOOLS) {
      const allowed = role === 'worker' && reads.includes(each.name)
      expect(mayUseShiftTool(each.name, role)).toBe(allowed)
      if (allowed) continue
      const load = async () => {
        throw new Error('A denied operation loaded the project.')
      }
      expect(await each.run({}, callOn(project, { role, project: load }))).toEqual({ deny: expect.stringContaining('Only the main') })
      if (!reads.includes(each.name))
        expect(await each.run({}, callOn(project, { role: 'main', subagent: true, project: load }))).toEqual({
          deny: expect.stringContaining('Only the main'),
        })
    }
  }
})

test('a run parses its arguments and refuses; only the main agent shifts, once a turn', async () => {
  const project = await memoryProject(started())
  expect(
    await tool('shift').run(
      { letter: 'l.md', after: 'wait', review: 'no_changes_needed', about: 'a' },
      callOn(project, { subagent: true }),
    ),
  ).toEqual({
    deny: 'Only the main agent shifts, not a subagent.',
  })
  expect(
    await tool('shift').run(
      { letter: 'l.md', after: 'wait', review: 'no_changes_needed' },
      callOn(project, { loop: loopAt({ ...FRESH_LOOP, pending: {} as never }) }),
    ),
  ).toEqual({
    deny: expect.stringContaining('already accepted'),
  })
  const early = await tool('shift').run(
    { letter: 'l.md', after: 'wait', review: 'no_changes_needed', about: 'a' },
    callOn(project, { cannotLetGo: async () => 'the history is 12K tokens.' }),
  )
  expect(early).toEqual({ deny: expect.stringContaining('Nothing to shift yet: the history is 12K tokens. Nothing was written.') })
  expect(await tool('shift_history').run({ count: 0 }, callOn(project))).toEqual({ deny: expect.stringContaining('count') })
  expect(await tool('doc_outline').run({}, callOn(project))).toEqual({ deny: expect.stringContaining('path') })
  expect(await tool('shift_status').run({}, callOn(project))).toEqual({ result: 'STATUS' })
})

test('a shift review is required before writing and leaves the usual record checks in force', async () => {
  const project = await memoryProject({
    [`${R}/board.md`]: '## Goal\nIncomplete board',
    [`${R}/letter.md`]: LETTER,
    [`${R}/OWNER.md`]: OWNER,
    [`${ROOT}/docs/legacy.md`]: '---\ndescription: Legacy guide\n---\n# Guide\n\n## Old section\n',
    [`${R}/knowledge/traps.md`]: TRAPS,
  })
  const call = callOn(project)
  const args = { letter: '.shift/letter.md', after: 'wait' }
  const before = [...project.files]
  for (const review of [undefined, false, 'unchanged', ' updated ']) {
    expect(await tool('shift').run({ ...args, review }, call)).toEqual({ deny: expect.stringContaining('Pass review') })
  }
  expect([...project.files]).toEqual(before)
  expect((await call.loop.read()).pending).toBeNull()
  expect(await tool('shift').run({ ...args, review: 'no_changes_needed' }, call)).toEqual({
    deny: expect.stringContaining('The board lacks sections'),
  })
  expect((await call.loop.read()).pending).toBeNull()
  await project.store.write(`${R}/board.md`, BOARD)
  expect(await tool('shift').run({ ...args, review: 'no_changes_needed' }, call)).toEqual({
    result: expect.stringContaining('Shift accepted'),
  })
})

test("a project that has not started Shift shows the start tool alone, refuses every other tool, and starts on the owner's word", async () => {
  const store = memoryStore()
  const cold = await loadProject(store, ROOT)
  expect(await startSession(cold)).toEqual({
    command: null,
    enabled: false,
    started: false,
    rows: [],
    tools: [tool('shift_start')],
    doctrine: '',
    doctrineBody: '',
  })
  for (const name of TOOLS.map(each => each.name).filter(name => name !== 'shift_start'))
    expect(await tool(name).run({}, callOn(cold))).toEqual({ deny: expect.stringContaining('not started') })
  expect(await tool('shift_start').run({}, callOn(cold, { subagent: true }))).toEqual({
    deny: 'Only the main agent starts Shift, not a subagent.',
  })
  expect(store.files.size).toBe(0)

  const begun = await tool('shift_start').run({}, callOn(cold))
  expect(begun).toMatchObject({ started: true })
  if (!('result' in begun)) throw new Error('missing result')
  expect(begun.result).toContain('Shift is started in this project')
  expect(begun.result).toContain('# Shift')
  const project = await loadProject(store, ROOT)
  expect(project.started).toBe(true)
  expect(await store.read(`${R}/board.md`)).toBe(EMPTY_BOARD)
  // A second chat that still holds the project as not started is told so, and told to bring itself up to date.
  expect(await tool('shift_start').run({}, callOn(project))).toMatchObject({
    result: expect.stringContaining('already running'),
    started: true,
  })
  expect(await tool('shift_status').run({}, callOn(project))).toEqual({ result: 'STATUS' })
  // A project with records of its own but no board is missing one of them: nothing is written.
  const own = await memoryProject({ [`${R}/OWNER.md`]: OWNER })
  expect(await tool('shift_start').run({}, callOn(own))).toMatchObject({
    result: expect.stringContaining('it has no board'),
    started: true,
  })
  expect(await own.store.read(`${R}/board.md`)).toBeNull()
  // The owner's own off switch stands.
  const off = await memoryProject({ [`${R}/settings.toml`]: 'enabled = false' })
  expect(await tool('shift_start').run({}, callOn(off))).toEqual({ deny: expect.stringContaining('enabled = false') })
  expect((await startSession(off)).tools).toEqual([])
  // A tool a harness registered while the project ran is refused once the owner turns it off.
  expect(await tool('shift_status').run({}, callOn(off))).toEqual({ deny: expect.stringContaining('enabled = false') })
})

test('a session starts with the rows for the owner, the tools shown and the doctrine listing only them', async () => {
  const broken = await startSession(await memoryProject({ [`${R}/settings.toml`]: 'enabled = nope' }))
  expect(broken.enabled).toBe(true)
  expect(broken.rows[0]).toEqual({ text: expect.stringContaining('The mod stays on.'), level: 'warning' })

  const docsOff = await startSession(
    await memoryProject({ [`${R}/settings.toml`]: '[docs]\ndirs = []', [`${R}/board.md`]: 'x' }, '/p', false),
  )
  expect(docsOff.tools.map(each => each.name)).not.toContain('doc_outline')
  expect(docsOff.doctrine).not.toContain('doc_outline')
  expect(docsOff.doctrineBody).toContain('- `shift_setup` — ')
  expect(docsOff.rows).toEqual([{ text: expect.stringContaining('the mod added ".shift/"'), level: 'info' }])

  const off = await startSession(await memoryProject({ [`${R}/settings.toml`]: 'enabled = false' }))
  expect(off).toMatchObject({ enabled: false, tools: [], rows: [] })
})

test('a doctrine built without a session start names the files where the settings put them, and only the tools shown', () => {
  const settings = {
    ...DEFAULT_SETTINGS,
    files: { ...DEFAULT_SETTINGS.files, owner: 'OWNER.md' },
    docs: { ...DEFAULT_SETTINGS.docs, dirs: [] },
  }
  const { doctrine, doctrineBody } = sessionDoctrine(settings)
  expect(doctrine).toStartWith('<shift note=')
  expect(doctrineBody).toStartWith('# Shift')
  expect(doctrineBody).toContain('`OWNER.md`')
  expect(doctrineBody).not.toContain('.shift/OWNER.md')
  expect(doctrineBody).not.toContain('doc_outline')
})

test('size table shows only sizes and the three newest available letters', async () => {
  const project = await memoryProject(started())
  for (const key of ['one', 'two', 'three', 'four']) {
    const id = await archiveCall<string>(project, {
      action: 'begin',
      key,
      about: key,
      files: { 'board.md': key, 'letter.md': 'Private sample' },
    })
    await archiveCall(project, { action: 'finish', id, state: 'complete', about: key, limit: 30 })
  }
  const report = await tool('shift_sizes').run({}, callOn(project))
  expect(report).toHaveProperty('result')
  if (!('result' in report)) throw Error('missing report')
  expect(report.result.match(/^\s*4 {2}s-[a-f0-9]{16}$/gm)).toHaveLength(3)
  expect(report.result).not.toContain('Private sample')
  expect(report.result).not.toContain('s-0000000000000001')
  expect(report.result).toContain('Session + continue')
  for (const section of ['flow', 'records']) {
    const result = await tool('shift_guide').run({ section }, callOn(project))
    if (!('result' in result)) throw Error('missing guide')
    expect(result.result.includes('## How to shift')).toBe(section === 'flow')
    expect(result.result.includes('## What goes where')).toBe(section === 'records')
  }
})

test('only a confirmed local task command can be recommended on startup, setup or task listing', async () => {
  const project = await memoryProject(started())
  let probes = 0
  let answer = './.shift/bin/shift-task.exe'
  project.store.beads = async (_root, args) => {
    probes++
    expect(args).toEqual(['shift-install-task'])
    if (answer === '') throw new Error('foreign executable')
    return answer
  }
  const setup = () => tool('shift_setup').run({ section: 'tasks' }, callOn(project))
  expect((await startSession(project)).doctrine).toContain('shift_setup(section="tasks")')
  expect(probes).toBe(0)
  expect(await setup()).toEqual({ result: expect.stringContaining('./.shift/bin/shift-task.exe prime') })
  expect(probes).toBe(1)
  project.settings.tasks.prepare = 'on_start'
  expect((await startSession(project)).doctrine).toContain('./.shift/bin/shift-task.exe prime')
  expect(await tasksView(project)).toContain('./.shift/bin/shift-task.exe list')
  expect(await setup()).toEqual({ result: expect.stringContaining('./.shift/bin/shift-task.exe prime') })
  for (answer of ['', './unrelated']) {
    const start = await startSession(project)
    expect(start.command).toBeNull()
    expect(start.doctrine).not.toContain('./.shift/bin/shift-task prime')
    expect(start.doctrine).toContain('shift_setup(section="tasks")')
    expect(await setup()).toHaveProperty('deny')
    expect(await tasksView(project)).not.toContain('./.shift/bin/shift-task list')
  }
})

test('a knowledge-only project delivers topics at startup and reads an entry without the tracker', async () => {
  const project = await memoryProject({ [`${R}/settings.toml`]: '[docs]\ndirs = []', [`${R}/knowledge/traps.md`]: TRAPS })
  project.store.beads = async () => {
    throw new Error('tracker offline')
  }
  const map = (await sessionFiles(project)).find(file => file.path === '.shift/SHIFT.md')?.text
  expect(map).toContain('## Knowledge')
  expect(map).toContain('  - Edits')
  expect(map).not.toContain('third replacement')
  const read = (path: string, section?: string) => tool('shift_read').run({ path, section }, callOn(project))
  const entry = await read('knowledge/traps.md', 'The script stopped on the third replacement')
  expect(entry).toEqual({ result: expect.stringContaining('### The script stopped') })
  expect(await read('.shift/knowledge/traps.md', 'Edits')).toEqual({ result: expect.stringContaining('## Edits') })
  expect(await read('knowledge/traps.md')).toEqual({ result: TRAPS })
  expect(await read('knowledge/../OWNER.md')).toHaveProperty('deny')
  expect(await read('docs/manual.md')).toHaveProperty('deny')
})

test('workers read the active map and its sections from the archive without opening private records', async () => {
  const disk = memoryStore({
    [`${R}/settings.toml`]: '[docs]\ndirs = ["docs", ".shift/docs"]\n',
    [`${R}/docs/ref.md`]: '# Configured reference',
    [`${R}/SHIFT.md`]: '# Loose map',
    [`${R}/OWNER.md`]: '# Private owner',
  })
  disk.nativeRecords = true
  const map = '# Shift\n\n## Documents\nCurrent map.\n\n## Knowledge\nSeparate section.\n'
  const p = await loadProject(disk, ROOT)
  await p.working?.put({
    'SHIFT.md': { text: map, revision: '' },
    'letter.md': { text: '# Private letter', revision: '' },
  })
  const before = [...disk.files]
  const project = await loadProject(disk, ROOT)
  const read = (path: string, section?: string) => tool('shift_read').run({ path, section }, callOn(project, { role: 'worker' }))
  expect(await readWorkerMap(project)).toContain(map.trim())
  expect(await readWorkerMap(project)).not.toContain('Private')
  expect(await read('.shift/SHIFT.md')).toEqual({ result: map })
  expect(await read('.shift/SHIFT.md', 'Documents')).toEqual({ result: '## Documents\nCurrent map.' })
  expect(await read('.shift/docs/ref.md')).toEqual({ result: '# Configured reference' })
  for (const path of ['.shift/letter.md', '.shift/OWNER.md', '.shift/board.md', '.shift/GLOSSARY.md', '.shift//OWNER.md'])
    expect(await read(path)).toHaveProperty('deny')
  expect([...disk.files]).toEqual(before)
})
