import { expect, test } from 'bun:test'
import { countTokens } from 'gpt-tokenizer/encoding/o200k_base'
import { sessionDoctrine } from '../src/context/instructions'
import { CONTEXT_HOSTS } from '../src/context/observations'
import { readWorkerContext, sessionFiles, workerMemory } from '../src/context/session'
import { contextSizes } from '../src/context/sizes'
import { tasksView } from '../src/context/tasks'
import { ABOUT_MAX, BOARD_MAX_LINES, BOARD_SECTIONS, EMPTY_BOARD, LETTER_SECTIONS } from '../src/layout'
import { archiveCall } from '../src/project/archive'
import type { Project } from '../src/project/load'
import { loadProject } from '../src/project/load'
import { DEFAULT_SETTINGS } from '../src/project/settings'
import { FRESH_LOOP, type Loop, type LoopState } from '../src/shift/loop'
import { mayUseShiftTool, shownTools, startSession, type ToolCall, TOOLS } from '../src/tools/registry'
import { BOARD, DECISIONS, EDIT_NOTE, LETTER, R, ROOT } from './fixtures'
import { memoryProject, memoryStore, started } from './memory'

const loopAt = (state: LoopState): Loop => ({
  read: async () => state,
  update: async change => {
    state = change(state)
  },
  tell: () => {},
})

const callOn = (project: Project, extra: Partial<Extract<ToolCall, { loop: Loop }>> = {}): Extract<ToolCall, { loop: Loop }> => ({
  project: async () => project,
  sessionId: async () => 's1',
  now: async () => 0,
  role: 'main',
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
  for (const each of TOOLS) expect(each.description.length * each.label.length).toBeGreaterThan(0)
  const names = (settings: typeof DEFAULT_SETTINGS) => shownTools(settings).map(each => each.name)
  expect(names(DEFAULT_SETTINGS)).toContain('doc_outline')
  expect(names({ ...DEFAULT_SETTINGS, docs: { ...DEFAULT_SETTINGS.docs, sources: [] } })).not.toContain('docs_mentioning')
  expect(names({ ...DEFAULT_SETTINGS, enabled: false })).toEqual([])
  expect(shownTools(DEFAULT_SETTINGS, false).map(each => each.name)).toEqual(['shift_start'])
  expect(TOOLS.filter(each => each.writes).map(each => each.name)).toEqual([
    'shift_start',
    'shift',
    'shift_history',
    'shift_record',
    'shift_tasks',
    'shift_setup',
  ])
  expect(TOOLS.some(tool => tool.name.startsWith('task_'))).toBe(false)
})

test('simplified schemas keep old inputs out of new menus', async () => {
  const properties = (name: string) => tool(name).schema.properties as Record<string, { enum?: string[] }>
  for (const hidden of ['terms', 'board', 'letter', 'records']) expect(properties('shift_guide').section?.enum).not.toContain(hidden)
  expect(properties('shift_setup').section?.enum).toEqual(['backup', 'migration'])
  expect(properties('shift').action?.enum).toEqual(['prepare'])
  expect(properties('shift')).not.toHaveProperty('letter')
  expect(properties('shift')).not.toHaveProperty('about')
  expect(properties('docs_mentioning')).not.toHaveProperty('file')
  const call = callOn(await memoryProject(started()))
  const setup = tool('shift_setup')
  for (const section of ['tasks', 'runtime', 'sbd']) expect(await setup.run({ section }, call)).toHaveProperty('deny')
})

test('docs_mentioning scans once per batch and lists matching documents only once', async () => {
  const project = await memoryProject(
    started({
      [`${R}/settings.toml`]: 'schema_version = 4\n[docs]\nsources = ["docs", "README.md", "missing.md"]\nexclude = ["docs/old.md"]',
      [`${ROOT}/README.md`]: 'fetch.js, fetch.js and docs/a.md',
      [`${ROOT}/docs/a.md`]: 'a.md, fetch.js, fetchXjs, prefetch.js, old-file.ts',
      [`${ROOT}/docs/b.md`]: 'docs/a.md and prefetch.js',
      [`${ROOT}/docs/old.md`]: 'fetch.js',
    }),
  )
  const read = project.store.read
  const reads: string[] = []
  project.store.read = async path => {
    reads.push(path)
    return read(path)
  }
  const mentions = tool('docs_mentioning')
  const call = callOn(project)
  const files = [' src/fetch.js ', 'lib/fetch.js', 'src/fetch.js', `${ROOT}/docs/a.md`, 'file.ts', 'absent.ts']
  expect(await mentions.run({ files }, call)).toEqual({
    result: 'docs/a.md\ndocs/b.md\nREADME.md',
  })
  expect(reads).toHaveLength(new Set(reads).size)
  expect(reads).not.toContain(`${ROOT}/docs/old.md`)
  expect(await mentions.run({ files: ['file.ts', 'fetchxjs'] }, call)).toEqual({ result: 'No matches.' })
  expect(await mentions.run({ file: './docs/a.md' }, call)).toHaveProperty('deny')
  expect(await mentions.run({ files: ['docs/a.md', 'docs/./a.md', 'docs//a.md', `${ROOT}/docs/sub/../a.md`] }, call)).toEqual({
    result: 'docs/b.md\nREADME.md',
  })
  expect(await mentions.run({ files: ['docs/a.md', 'other/a.md'] }, call)).toEqual({
    result: 'docs/a.md\ndocs/b.md\nREADME.md',
  })
  for (const raw of [{}, { files: [] }, { files: 'a' }, { files: ['a', ' '] }, { files: [42] }, { file: 'b', files: ['a'] }]) {
    expect(await mentions.run(raw, call)).toHaveProperty('deny')
  }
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
  expect(await tool('shift').run({ after: 'wait', review: 'no_changes_needed' }, callOn(project, { subagent: true }))).toEqual({
    deny: 'Only the main agent shifts, not a subagent.',
  })
  expect(
    await tool('shift').run(
      { after: 'wait', review: 'no_changes_needed' },
      callOn(project, { loop: loopAt({ ...FRESH_LOOP, pending: {} as never }) }),
    ),
  ).toEqual({
    deny: expect.stringContaining('already accepted'),
  })
  const early = await tool('shift').run(
    { after: 'wait', review: 'no_changes_needed' },
    callOn(project, { cannotLetGo: async () => 'the history is 12K tokens.' }),
  )
  expect(early).toEqual({ deny: expect.stringContaining('Nothing to shift yet: the history is 12K tokens. Nothing was written.') })
  expect(early).toHaveProperty('deny', expect.not.stringContaining('after the first hint'))
  expect(await tool('shift_history').run({ count: 0 }, callOn(project))).toEqual({ deny: expect.stringContaining('count') })
  expect(await tool('doc_outline').run({}, callOn(project))).toEqual({ deny: expect.stringContaining('path') })
  expect(await tool('shift_status').run({}, callOn(project))).toEqual({ result: 'Shift Full + Exp.\nSTATUS' })
})

test('removed shift arguments never accept a different letter or description', async () => {
  const input = { after: 'wait', review: 'updated' }
  const project = await memoryProject(started({ [`${R}/letter`]: LETTER, [`${R}/decisions`]: DECISIONS }))
  const call = callOn(project)
  for (const extra of [{ about: '' }, { about: 'Override' }, { letter: 'other.md' }, { action: 'execute' }]) {
    expect(await tool('shift').run({ ...input, ...extra }, call)).toHaveProperty('deny')
    expect((await call.loop.read()).pending).toBeNull()
  }
  expect(await tool('shift').run(input, call)).toHaveProperty('result')
  expect((await call.loop.read()).pending?.about).toBe('fixing tests')
})

test('preparation is a repeatable main-only review, not consent to a shift', async () => {
  const p = await memoryProject(
    started({
      [`${R}/settings.toml`]: 'schema_version = 4\n[docs]\nsources=["docs"]\nexclude=["docs/private.md"]',
      [`${ROOT}/docs/private.md`]: 'Not in the map',
      [`${ROOT}/RUNBOOK.md`]: 'Outside',
      ...Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`${ROOT}/docs/${i}.md`, '# Topic'])),
    }),
  )
  const shift = tool('shift')
  const call = callOn(p)
  const before = [...p.files]
  for (const remaining of [19_999, 20_000, 55_000, -1]) {
    const reply = await shift.run(
      { action: 'prepare' },
      { ...call, reading: async () => ({ tokens: 80_000 - remaining, window: 200_000, threshold: 80_000 }) },
    )
    if ('deny' in reply) throw Error(reply.deny)
    expect(reply.result).toContain(`~${Math.max(0, remaining)} tokens`)
    expect(reply.result).toContain(remaining < 20_000 ? 'Prioritize the letter' : 'Take time')
    expect(reply.result).toContain('Board: empty')
    expect(reply.result).toMatch(/Without description: 7\..*find the right document next time\?/)
    expect(reply.result).toContain('Review: 0 documents')
    expect(reply.result).toContain('even if you edited no docs')
  }
  for (const [threshold, tokens] of [
    [undefined, 0],
    [null, 40_000],
    [300_000, 1],
    [90_000, undefined],
  ] as const) {
    const reply = await shift.run({ action: 'prepare' }, { ...call, reading: async () => ({ tokens, window: 200_000, threshold }) })
    if ('deny' in reply) throw Error(reply.deny)
    expect(reply.result).not.toMatch(/compaction|tokens|threshold|working context/i)
  }
  for (const extra of [{ letter: 'letter' }, { after: 'wait' }, { review: 'updated' }, { about: 'old' }])
    expect(await shift.run({ action: 'prepare', ...extra }, call)).toHaveProperty('deny')
  expect(await shift.run({ action: 'prepare' }, { ...call, level: 1 })).toHaveProperty('deny')
  expect(await shift.run({ action: 'prepare' }, { ...call, role: 'worker' })).toHaveProperty('deny')
  expect(await call.loop.read()).toEqual(FRESH_LOOP)
  expect([...p.files]).toEqual(before)
  const list = p.store.list
  p.store.list = async (dir, kind) => (dir === `${ROOT}/docs` ? [] : list(dir, kind))
  const empty = await shift.run({ action: 'prepare' }, call)
  expect(empty).toMatchObject({ result: expect.stringContaining('Without description: 0.\nReview: 0 documents') })
  p.store.listing = async dir => (dir === ROOT ? 'ok' : 'denied')
  const denied = await shift.run({ action: 'prepare' }, call)
  if ('deny' in denied) throw Error(denied.deny)
  expect(denied.result).toContain('Document check unavailable')
  expect(denied.result).not.toContain('Review: 0')
  p.settings.docs.sources = ['private/docs']
  p.store.realPath = async path => (path === ROOT ? path : null)
  expect(await shift.run({ action: 'prepare' }, call)).toMatchObject({ result: expect.stringContaining('Document check unavailable') })
  p.settings.docs.exclude = ['private/docs']
  expect(await shift.run({ action: 'prepare' }, call)).toMatchObject({ result: expect.stringContaining('Review: 0 documents') })
  p.settings.docs.exclude = []
  p.store.listing = async () => 'missing'
  expect(await shift.run({ action: 'prepare' }, call)).toMatchObject({ result: expect.stringContaining('Review: 0 documents') })
  delete p.store.realPath
  p.settings.docs.sources = ['README.md']
  expect(await shift.run({ action: 'prepare' }, call)).toMatchObject({ result: expect.stringContaining('Documents: 0') })
  await p.store.write(`${ROOT}/README.md`, '# Private')
  const read = p.store.read
  p.store.read = async path => (path === `${ROOT}/README.md` ? Promise.reject(Error('EACCES')) : read(path))
  expect(await shift.run({ action: 'prepare' }, call)).toMatchObject({ result: expect.stringContaining('Document check unavailable') })
})

test('the shift schema, refusal and preparation share the same scope for review', async () => {
  const call = callOn(await memoryProject(started()))
  const shift = tool('shift')
  const schema = shift.schema as { properties: { review: { description: string; enum: string[] } } }
  const review = schema.properties.review
  expect(review.enum).toEqual(['updated', 'no_changes_needed'])
  expect(review.description).toContain('user decisions and knowledge')
  expect(review.description).toContain('skills and annotations')
  expect(review.description).toContain('this stretch')
  expect(await shift.run({ after: 'wait' }, call)).toEqual({
    deny: expect.stringContaining(review.description),
  })
  for (const host of CONTEXT_HOSTS) {
    const context = { ...call, host, level: 2 as const }
    const flow = await tool('shift_guide').run({ section: 'flow' }, context)
    const prepared = await shift.run({ action: 'prepare' }, context)
    if ('deny' in prepared || 'deny' in flow) throw Error('Missing shift guidance')
    expect(prepared.result).toContain('Where I am')
    expect(prepared.result).not.toContain('letter="letter"')
    expect(prepared.result).toContain(review.description)
    expect(prepared.result).not.toContain('shift_guide')
    expect(prepared.result).toContain('Shift Full + Exp')
    for (const text of [prepared.result, flow.result]) expect(text.includes('after="continue"')).toBe(host !== 'omp')
    expect(flow.result).not.toContain('Where I am')
    expect(flow.result).toContain('shift_history')
    expect(flow.result).not.toContain('action="prepare"')
  }
})

test('a shift review is required before writing and leaves the usual record checks in force', async () => {
  const project = await memoryProject({
    [`${R}/board`]: '## Goal\nIncomplete board',
    [`${R}/letter`]: LETTER,
    [`${R}/decisions`]: DECISIONS,
    [`${ROOT}/docs/legacy.md`]: '---\ndescription: Legacy guide\n---\n# Guide\n\n## Old section\n',
    [`${R}/annotations/1.md`]: EDIT_NOTE,
  })
  const call = callOn(project)
  const args = { after: 'wait' }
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
  await project.store.write(`${R}/board`, BOARD)
  expect(await tool('shift').run({ ...args, review: 'no_changes_needed' }, call)).toEqual({
    result: expect.stringContaining('Shift accepted'),
  })
})

test("a project that has not started Shift shows the start tool alone, refuses every other tool, and starts on the user's word", async () => {
  const store = memoryStore()
  const cold = await loadProject(store, ROOT)
  expect(await startSession(cold)).toEqual({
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
  expect(begun.result).toContain('Вести решения на языке пользователя')
  const english = await tool('shift_start').run({ language: 'en' }, callOn(await loadProject(memoryStore(), ROOT)))
  expect(english).toMatchObject({ result: expect.stringContaining("Write decisions in the user's language") })
  const project = await loadProject(store, ROOT)
  expect(project.started).toBe(true)
  expect(await store.read(`${R}/board`)).toBe(EMPTY_BOARD)
  // A second chat that still holds the project as not started is told so, and told to bring itself up to date.
  expect(await tool('shift_start').run({}, callOn(project))).toMatchObject({
    result: expect.stringContaining('already running'),
    started: true,
  })
  expect(await tool('shift_status').run({}, callOn(project))).toEqual({ result: 'Shift Full + Exp.\nSTATUS' })
  // A project with records of its own but no board is missing one of them: nothing is written.
  const own = await memoryProject({ [`${R}/decisions`]: DECISIONS })
  expect(await tool('shift_start').run({}, callOn(own))).toMatchObject({
    result: expect.stringContaining('it has no board'),
    started: true,
  })
  expect(await own.store.read(`${R}/board`)).toBeNull()
  // The owner's own off switch stands.
  const off = await memoryProject({ [`${R}/settings.toml`]: 'schema_version = 4\nenabled = false' })
  expect(await tool('shift_start').run({}, callOn(off))).toEqual({ deny: expect.stringContaining('enabled = false') })
  expect((await startSession(off)).tools).toEqual([])
  // A tool a harness registered while the project ran is refused once the owner turns it off.
  expect(await tool('shift_status').run({}, callOn(off))).toEqual({ deny: expect.stringContaining('enabled = false') })
})

test('a session starts with the rows for the user, the tools shown and instructions for available tools', async () => {
  const broken = await startSession(await memoryProject({ [`${R}/settings.toml`]: 'schema_version = 4\nenabled = nope' }))
  expect(broken.enabled).toBe(false)
  expect(broken.rows[0]).toEqual({ text: expect.stringContaining('The mod stays off.'), level: 'warning' })

  const docsOff = await startSession(
    await memoryProject({ [`${R}/settings.toml`]: 'schema_version = 4\n[docs]\nsources = []', [`${R}/board`]: 'x' }, '/p', false),
  )
  expect(docsOff.tools.map(each => each.name)).not.toContain('doc_outline')
  expect(docsOff.doctrine).not.toContain('doc_outline')
  expect(docsOff.tools.map(each => each.name)).toContain('shift_setup')
  expect(docsOff.doctrineBody).not.toContain('## Tools')
  expect(docsOff.doctrineBody).not.toContain('docs_mentioning')
  expect(docsOff.rows).toEqual([{ text: expect.stringContaining('the mod added ".shift/"'), level: 'info' }])

  const off = await startSession(await memoryProject({ [`${R}/settings.toml`]: 'schema_version = 4\nenabled = false' }))
  expect(off).toMatchObject({ enabled: false, tools: [], rows: [] })
})

test('automatic workspace startup requires a started, opted-in project and a startup event', async () => {
  const flag = `${ROOT}/.shift/web.enabled`
  for (const [seed, startup, expected] of [
    [started(), true, []],
    [{ [flag]: '' }, true, []],
    [started({ [flag]: '' }), false, []],
    [started({ [flag]: '', [`${ROOT}/.shift/settings.toml`]: 'enabled = false' }), true, []],
    [started({ [flag]: '' }), true, [ROOT]],
  ] as const) {
    const project = await memoryProject(seed)
    const opened: string[] = []
    project.store.openWorkspace = async root => {
      opened.push(root)
    }
    await startSession(project, false, startup)
    expect(opened).toEqual([...expected])
  }
})

test('a doctrine built without a session start names the files where the settings put them, and only the tools shown', () => {
  const settings = {
    ...DEFAULT_SETTINGS,
    files: { ...DEFAULT_SETTINGS.files, owner: 'decisions' },
    docs: { ...DEFAULT_SETTINGS.docs, sources: [] },
  }
  const { doctrine, doctrineBody } = sessionDoctrine(settings)
  expect(doctrine).toStartWith('<shift note=')
  expect(doctrineBody).toStartWith('# Shift')
  expect(doctrineBody).toContain('`decisions`')
  expect(doctrineBody).not.toContain('.shift/decisions')
  expect(doctrineBody).not.toContain('doc_outline')
})

test('the main session and guides name the effective knowledge placement before the first shift', async () => {
  for (const mode of [undefined, 'local', 'project', 'split']) {
    const settings = mode ? `schema_version = 4\nknowledge = "${mode}"\n` : 'schema_version = 4\n'
    const p = await memoryProject({ ...started(), [`${R}/settings.toml`]: settings })
    const expected = `Knowledge placement: ${mode ?? 'local'}.`
    const start = await startSession(p)
    const call = callOn(p)
    const immediate = await tool('shift_start').run({}, call)
    if ('deny' in immediate) throw Error(immediate.deny)
    for (const text of [start.doctrine, start.doctrineBody, immediate.result]) expect(text).toContain(expected)
    {
      const guide = await tool('shift_guide').run({}, call)
      if ('deny' in guide) throw Error(guide.deny)
      expect(guide.result).toContain(expected)
      if (mode === 'split') expect(guide.result).toContain('decisions')
    }
  }
})

test('a fresh project supplies Shift terms once to every role without writing a project glossary', async () => {
  const store = memoryStore()
  const first = await tool('shift_start').run({}, callOn(await loadProject(store, ROOT)))
  if ('deny' in first) throw Error(first.deny)
  const project = await loadProject(store, ROOT)
  const main = await startSession(project)
  const terms = main.doctrine.split('## Shift terms\n')[1]?.split('\n\n')[0]
  if (!terms) throw Error('Missing Shift terms')
  for (const cue of [
    'fresh context',
    'stretch',
    'letter',
    'Hold',
    'Shadow Docs',
    'private description',
    'Shadow Code',
    'skills for procedures',
    'optional source bindings',
  ])
    expect(terms.toLowerCase()).toContain(cue.toLowerCase())
  for (const text of [first.result, main.doctrine, main.doctrineBody]) {
    expect(text.split(terms)).toHaveLength(2)
    expect(text.split('Keeping Shift records current is your responsibility.')).toHaveLength(2)
    expect(text).toContain('shift_guide()')
    expect(text.split('## Working with Shift')).toHaveLength(2)
  }
  const advice = await tool('shift_guide').run({}, callOn(project))
  expect(advice).toEqual({ result: main.doctrineBody })
  expect(first.result.indexOf(main.doctrineBody)).toBeGreaterThanOrEqual(0)
  expect(first.result.indexOf(main.doctrineBody)).toBeLessThan(first.result.indexOf('<shift-record'))
  for (const options of [{ tools: false }, { tools: true }, { tools: true, editShared: true }]) {
    const helper = (await readWorkerContext(project, undefined, options))!
    expect(helper.text.split(terms)).toHaveLength(2)
    expect(helper.observation.doctrine).toContain('Save yourself a second investigation')
    expect(helper.observation.doctrine.includes('Make routine updates without asking the user')).toBe(!!options.editShared)
    expect(helper.observation.doctrine.includes('Do not save Shift records yourself.')).toBe(!options.editShared)
    expect(helper.observation.files).not.toContain('## Working with Shift')
    expect(helper.text).not.toMatch(/shift_guide|call shift with|after="|final hint|letter\.md/)
  }
  expect(await store.read(`${ROOT}/GLOSSARY.md`)).toBeNull()
  expect((await sessionFiles(project)).some(file => file.path.endsWith('glossary'))).toBe(false)
})

test('the introduction matches the current documentation mode and shift level', async () => {
  for (const docs of ['sources = ["docs"]', 'sources = []']) {
    const project = await memoryProject(started({ [`${R}/settings.toml`]: `schema_version = 4\nknowledge = "split"\n[docs]\n${docs}` }))
    const shadow = !!project.settings.docs.sources.length
    for (const level of [1, 2] as const) {
      const { doctrine, doctrineBody } = sessionDoctrine(project.settings, level)
      expect(doctrine).toContain('Save yourself a second investigation')
      expect(doctrine.includes('shift_read(path=')).toBe(!!project.settings.docs.sources.length || shadow)
      const call = callOn(project, { level })
      const full = await tool('shift_guide').run({}, call)
      if ('deny' in full) throw Error(full.deny)
      for (const section of ['terms', 'records', 'user', 'owner', 'board', 'letter', 'glossary', 'mechanism', 'knowledge'])
        expect(await tool('shift_guide').run({ section }, call)).toHaveProperty('deny')
      for (const heading of BOARD_SECTIONS) expect(full.result).toContain(`## ${heading}`)
      expect(full.result).toContain(`${BOARD_MAX_LINES} lines`)
      expect(full.result).toContain(`${ABOUT_MAX} characters`)
      expect(full.result).toContain('When delegating work on a tracked case, give the helper its ID.')
      expect(full.result).toContain('sft web --no-open')
      expect(full.result).toContain('lines="all"')
      expect(full.result).not.toMatch(/section="(terms|board|records|letter|runtime|tasks)"|letter="letter"|action="execute"/)
      if (level > 1) expect(full.result).toContain('shift(after="wait", review="updated")')
      expect(full.result).toBe(doctrineBody)
      expect(full.result.includes('shift(action="prepare")')).toBe(level !== 1)
      expect(full.result.includes('after="continue"')).toBe(level === 2)
      expect(full.result.includes('shift_record(action="prepare", path=')).toBe(shadow)
      expect(full.result).toContain('shift_record(action="prepare", entry=')
      expect(full.result).toContain('correct outdated descriptions')
      expect(full.result).toContain('annotation="graph"')
      expect(full.result).toContain('Would the description still help if the answer changed?')
      expect(full.result.includes('1a, not 1ba')).toBe(shadow)
      expect(/section="[^"]+ → [^"]+"/.test(full.result)).toBe(shadow)
      expect(full.result.includes('builds the map from selected files')).toBe(shadow)
      expect(full.result.includes('Do not call shift')).toBe(level === 1)
      expect(full.result.includes('no_changes_needed')).toBe(level > 1)
      expect(full.result.includes('Shift Full + Exp')).toBe(level === 2)
      for (const heading of LETTER_SECTIONS) expect(full.result).toContain(heading)
    }
  }
})

test('role instructions explain Shift access without any project decisions', async () => {
  const project = await memoryProject({ [`${R}/board`]: 'Current work' })
  for (const options of [{ tools: false }, { tools: true }, { tools: true, editShared: true }]) {
    const { doctrine } = (await readWorkerContext(project, undefined, options))!.observation
    expect(doctrine).toContain('Only the main chat can shift.')
    expect(doctrine).toContain('After resume or context restoration')
    expect(doctrine.includes('Your Shift access is read-only.')).toBe(!options.editShared)
    expect(doctrine).not.toContain('When delegating work on a tracked case')
    expect(doctrine).not.toContain('Would the description still help if the answer changed?')
    expect(doctrine).toContain('Only main manages asset and manual path descriptions')
    expect(doctrine).toContain('Report the annotation ID and evidence to main.')
    expect(doctrine).not.toContain('sft links --review')
    expect(doctrine).toContain('Cases and epics are read-only')
    expect(doctrine).toContain('Never comment, reply, move')
    expect(doctrine.includes('shift_read(case="list")')).toBe(options.tools)
    expect(doctrine.includes('sft case show ID --json')).toBe(!options.tools)
    expect(doctrine).not.toMatch(/sft case (edit|comment|create)/)
    if (!options.editShared) {
      expect(doctrine).toContain('report the locations and why they matter together')
      expect(doctrine).not.toContain('shared symptom')
    }
    expect(doctrine.includes('shift_record')).toBe(!!options.editShared)
    for (const format of ['Means:', 'Free Markdown', 'A working route alone']) expect(doctrine.includes(format)).toBe(!!options.editShared)
    expect(doctrine).not.toMatch(/Permanent worker|shift_guide|action="confirm"/)
    expect(doctrine.includes('shift_read')).toBe(options.tools)
  }
  const guide = await tool('shift_guide').run({}, callOn(project))
  if ('deny' in guide) throw Error(guide.deny)
  expect(guide.result).toContain('Keep built-in rules and Shift defaults out.')
  expect(guide.result).toContain('only if its condition names that closure')
})

test('Shadow Docs explains the map at startup and teaches navigation on demand', async () => {
  const project = await memoryProject(started({ [`${R}/settings.toml`]: 'schema_version = 4\n[docs]\nsources = ["docs"]' }))
  const { doctrine } = sessionDoctrine(project.settings)
  const worker = (await readWorkerContext(project, undefined, { editShared: true }))!.observation.doctrine
  const sub = (await readWorkerContext(project))!.observation.doctrine
  for (const text of [doctrine, worker, sub]) {
    expect(text).toContain('builds the map from selected files')
    expect(text).toContain('across shifts')
    expect(text).toContain('skip the search')
    expect(text).not.toContain('docs/auth.md')
  }
  for (const text of [doctrine, worker]) {
    expect(text).toContain('action="prepare"')
    expect(text).toContain('path alone for a description')
    expect(text).toContain('full=true')
    expect(text).toContain('action="pin"')
    expect(text).not.toMatch(/action="(selective|automatic)"|nested hints/)
  }
  const context = (await readWorkerContext(project, undefined, { tools: false }))!.observation.doctrine
  for (const text of [doctrine, worker, sub, context]) {
    expect(text).toContain('Each #ID is a single annotation')
  }
  for (const text of [doctrine, worker, sub]) {
    expect(text).toContain('shift_read(case="CASE-1")')
    expect(text).toContain('missing="docs/"')
    expect(text).toContain('Numbered reads omit these warnings')
    expect(text).toContain('shift_read(annotation="#42")')
    expect(text.indexOf('shift_read(name="#42")')).toBeGreaterThanOrEqual(0)
    expect(text.indexOf('shift_read(name="#42")')).toBeLessThan(text.indexOf('shift_read(annotation="#42")'))
    expect(text).toContain('every numbered place')
    expect(text).toContain('doc_outline(path="./")')
  }
  expect(context).not.toMatch(/shift_read|doc_outline|shift_record/)
  expect(worker).toContain('report the reason and locations to the main agent')
  for (const text of [doctrine, worker]) {
    expect(text).not.toContain('add the same symptom')
    expect(text).not.toContain('In Managed docs')
  }
  expect(sub).toContain('Report missing descriptions')
  expect(sub).not.toMatch(/annotate|action="pin"|action="selective"/)
  expect(doctrine).toContain('shift_guide(section="docs")')
  const reply = await tool('shift_guide').run({ section: 'docs' }, callOn(project))
  if ('deny' in reply) throw Error(reply.deny)
  expect(reply.result).toContain('without a background watcher')
  expect(reply.result).toContain('sections=["Users → Refresh"]')
  expect(reply.result).not.toContain('selective')
  expect(reply.result).toContain('lines="remove"')
  expect(reply.result).not.toContain('links to managed docs')
})

test('line edit guidance distinguishes a single batch from consecutive saves', async () => {
  expect(tool('shift_record').description).toContain('reread with numbered=true')
  for (const settings of ['[docs]\nsources = []', '[docs]\nsources = ["docs"]']) {
    const project = await memoryProject(started({ [`${R}/settings.toml`]: 'schema_version = 4\n' + settings }))
    const reply = await tool('shift_guide').run({ section: 'editing' }, callOn(project))
    if ('deny' in reply) throw Error(reply.deny)
    expect(reply.result).toContain('reread with numbered=true')
    const writer = (await readWorkerContext(project, undefined, { editShared: true }))!.observation.doctrine
    expect(writer).toContain('report the reason and locations to the main agent')
    expect(writer.includes('Describe when to open the file')).toBe(!!project.settings.docs.sources.length)
    expect(reply.result).toContain('old line 12 is now 14')
    expect(reply.result).toContain('same original text')
  }
})

test('the copied history cursor selects the previous page across a hex digit boundary', async () => {
  const project = await memoryProject(started())
  for (let i = 1; i <= 16; i++) {
    await archiveCall(project, { action: 'begin', key: String(i), about: '---\nafter: wait\n---', files: { letter: `Letter ${i}` } })
  }
  const call = (args: Record<string, unknown>) => tool('shift_history').run(args, callOn(project))
  expect(await call({ count: 1 })).toMatchObject({ result: expect.stringContaining('before="s-10"') })
  for (const before of ['s-10', 's-0000000000000010']) {
    expect(await call({ before, count: 1 })).toMatchObject({ result: expect.stringContaining('before="s-f"') })
  }
  expect(await call({ before: 's-010' })).toHaveProperty('deny')
  expect(await call({ action: 'read', id: 's-10' })).toMatchObject({ result: 'Letter 16' })
  expect(await call({ action: 'compare', id: 's-f', other: 's-10' })).toMatchObject({
    result: expect.stringContaining('--- s-f · letter\n+++ s-10 · letter'),
  })
  expect(await call({ action: 'delete', id: 's-010' })).toHaveProperty('deny')
  expect(await call({ action: 'read', id: 's-10' })).toMatchObject({ result: 'Letter 16' })
})

test('size table shows only sizes and the three newest available letters', async () => {
  const project = await memoryProject(started())
  for (const key of ['one', 'two', 'three', 'four']) {
    const id = await archiveCall<string>(project, {
      action: 'begin',
      key,
      about: `---\ndescription: ${key}\nafter: wait\n---`,
      files: { board: key, letter: 'Private sample' },
    })
    await archiveCall(project, { action: 'finish', id, state: 'complete', about: `---\ndescription: ${key}\nafter: wait\n---`, limit: 30 })
  }
  const report = await tool('shift_sizes').run({}, callOn(project))
  expect(report).toHaveProperty('result')
  if (!('result' in report)) throw Error('missing report')
  expect(report.result.match(/^\s*4 +s-[2-4]$/gm)).toHaveLength(3)
  expect(report.result).not.toContain('Private sample')
  expect(report.result).not.toMatch(/s-0|s-1\b/)
  expect(report.result).toContain('Session + native recovery')
  const flow = await tool('shift_guide').run({ section: 'flow' }, callOn(project))
  expect(flow).toMatchObject({ result: expect.stringContaining('## Recovery and saved shifts') })
})

test('the standing instructions route to small topics without repeating the catalog or requiring a full guide', async () => {
  const project = await memoryProject(started())
  const { doctrine } = sessionDoctrine(project.settings)
  expect(doctrine).toContain('short working letter')
  expect(doctrine).toContain('user decisions and knowledge')
  expect(doctrine).not.toContain('worker instructions')
  expect(doctrine).not.toContain('## Tools')
  expect(doctrine).toContain('docs_mentioning')
  expect(doctrine).toContain('annotation="new"')
  expect(doctrine).not.toMatch(/shift:summary|runbook:|experience:|mechanism:|sft links|action="extract"/)
  expect(doctrine).toContain('reread the record')
  expect(doctrine).toContain('Read it in full before editing')
  expect(doctrine).toContain('When Shift asks you to save progress')
  expect(doctrine).not.toMatch(/soft reminder|final reminder/)
  const guide = tool('shift_guide')
  for (const text of [doctrine, guide.description, tool('shift').description]) {
    expect(text).not.toMatch(/once per project|before your first shift/i)
  }
  const publicSections = ['docs', 'editing', 'flow', 'migration']
  const schema = guide.schema as { properties: { section: { enum: string[] } } }
  expect(schema.properties.section.enum).toEqual(publicSections)
  for (const section of publicSections) {
    expect(guide.description).toContain(section)
    expect(doctrine).toContain(`shift_guide(section="${section}")`)
  }
  expect(doctrine).not.toMatch(/shift_guide\(section="(user|glossary|knowledge|mechanism)"/)
  for (const format of [
    'Permanent worker',
    'Until <observable outcome>',
    'Means:',
    'Unconfirmed:',
    'annotation="new"',
    'Free Markdown',
    'action="bind",name="#42",revision="r-a"',
    'Repeat with its s- revision',
    'action="label"',
    'sources="map"',
  ])
    expect(doctrine).toContain(format)
  const topics = {
    docs: 'Advanced Shadow Docs',
    editing: 'lines="7-12"',
  }
  for (const [section, detail] of Object.entries(topics)) {
    const result = await guide.run({ section }, callOn(project))
    if (!('result' in result)) throw Error(result.deny)
    expect(result.result).toContain(detail)
    if (section === 'docs') {
      expect(result.result).toContain('### Shared marks')
      expect(result.result).toContain('current r- revision at prepare')
      expect(result.result).toContain('omit replacement')
    }
    expect(countTokens(result.result)).toBeLessThanOrEqual(section === 'docs' ? 1300 : 300)
  }
  const intro = await guide.run({}, callOn(project))
  if (!('result' in intro)) throw Error(intro.deny)
  expect(intro.result).not.toMatch(/## Recovery and saved shifts|## What goes where|## Upgrading an existing project/)
  expect(await guide.run({ section: 'invalid' }, callOn(project))).toHaveProperty('deny')
  expect(await guide.run({ section: 'owner' }, callOn(project, { role: 'worker' }))).toHaveProperty('deny')
})

test('complex failures point main to the relevant guide and leave ordinary corrections inline', async () => {
  const project = await memoryProject(started({ [`${R}/settings.toml`]: 'schema_version = 4\n[docs]\nsources = ["docs"]' }))
  const call = callOn(project)
  const record = tool('shift_record')
  for (const [name, args, section] of [
    ['shift_record', { action: 'pin' }, 'docs'],
    ['shift_record', { action: 'inspect', targets: [{ path: 'docs/a.md', section: 'Checks' }] }, 'docs'],
    ['shift_record', { action: 'replace', targets: [] }, 'editing'],
    ['shift_record', { action: 'apply' }, 'editing'],
    ['shift_history', { action: 'compare' }, 'flow'],
  ] as const)
    expect(await tool(name).run(args, call)).toMatchObject({ deny: expect.stringContaining(`shift_guide(section="${section}")`) })
  for (const args of [{ action: 'replace' }, { action: 'prepare', section: 'Missing' }])
    expect(await record.run(args, call)).toMatchObject({ deny: expect.not.stringContaining('shift_guide') })
  const memory = callOn(project, { level: 1 })
  const flow = await tool('shift_guide').run({ section: 'flow' }, memory)
  if ('deny' in flow) throw Error(flow.deny)
  expect(flow.result).toContain('Do not call shift.')
  expect(flow.result).toContain('shift_history(action="take"')
  expect(await tool('shift_guide').run({}, memory)).toMatchObject({ result: expect.stringContaining('for a missed restore') })
  const editor = callOn(project, { role: 'worker', editShared: true })
  expect(await record.run({ action: 'pin' }, editor)).toMatchObject({ deny: expect.not.stringContaining('shift_guide') })
  expect(await tool('shift_setup').run({ section: 'migration' }, call)).toMatchObject({
    result: expect.stringContaining('shift_guide(section="migration")'),
  })
})

test('opening task help leaves legacy task data alone', async () => {
  const project = await memoryProject(started())
  const start = await startSession(project)
  expect(start.doctrine).not.toContain('shift-task')
  expect(start.doctrine).toContain('sft case show ID --json')
  expect(start.doctrine).toContain('shift_tasks(args=["settings"])')
  expect(start.doctrine).toContain('sft case edit --help')
  expect(start.doctrine).toContain('sft settings --json')
  const help = await tasksView(project)
  expect(help).toContain('sft case list')
  expect(help).toContain('sft web')
  expect(help).toContain('sft idea --help')
  for (const text of [help, start.doctrine]) expect(text).not.toMatch(/chosen tracker|without a tracker|## Case —/i)
  expect(project.files.has('/p/.shift/bin/shift-task')).toBe(false)
})

test('a filtered knowledge outline leads to the same nested entry for either role', async () => {
  const name = '#2'
  const project = await memoryProject(
    started({
      [R + '/annotations/2.md']: [
        '---',
        'kind: experience',
        'about: Retry diagnostics.',
        '---',
        '# Recovery',
        '## Before',
        '<!-- shift:summary Inspect timeouts. -->',
        '### Retry',
        'Earlier attempt.',
        '## After',
        '<!-- shift:summary Inspect receipts. -->',
        '### Retry ##',
        'Latest attempt.',
        '###',
        'Unrelated text.',
        '## Before → Retry',
        'Literal arrow.',
        '## Other',
        '### Repeat',
        'One.',
        '### Repeat',
        'Two.',
        '### Retry',
        'Another retry.',
      ].join('\n'),
    }),
  )
  for (const role of ['main', 'worker'] as const) {
    const caller = callOn(project, { role })
    const outline = (options: Record<string, unknown>) => tool('doc_outline').run({ name, ...options }, caller)
    const read = (raw: Record<string, unknown>) => tool('shift_read').run(raw, caller)
    const section = 'Recovery → After → Retry'
    expect(await outline({})).toMatchObject({ result: expect.stringContaining('After') })
    expect(await outline({ section: 'After', filter: 'RETRY' })).toMatchObject({
      result: expect.stringContaining('1 result · page 1/1\n12  ' + section),
    })
    expect(await outline({ filter: 'receipts' })).toMatchObject({ result: expect.stringContaining('0 results') })
    expect(await outline({ filter: 'attempt' })).toMatchObject({ result: expect.stringContaining('0 results') })
    expect(await read({ name, section })).toMatchObject({ result: expect.stringMatching(/### Retry ##\nLatest attempt\.\s*$/) })
    expect(await read({ name, section: 'Before → Retry' })).toMatchObject({ result: expect.stringContaining('Literal arrow.') })
    expect(await read({ name, section: 'Recovery → Before → Retry' })).toHaveProperty('deny')
    expect(await read({ name, sections: [section, 'After → Retry'], numbered: true })).toMatchObject({
      result: expect.stringMatching(/12 \| ### Retry ##\n13 \| Latest attempt\.\s*$/),
    })
    for (const sections of [
      ['Retry ##', section],
      [section, 'Retry ##'],
    ]) {
      const reply = await read({ name, sections })
      if ('deny' in reply) throw Error(reply.deny)
      expect(reply.result.split('Latest attempt.')).toHaveLength(2)
      expect(reply.result).not.toContain('Unrelated text.')
    }
    expect(
      await read({
        reads: [
          { name, section },
          { name, section: 'Other → Repeat' },
        ],
        partial: true,
      }),
    ).toMatchObject({
      result: expect.stringMatching(/Latest attempt\.[\s\S]*ERROR[\s\S]*ambiguous/),
    })
    expect(await read({ name, section: 'Recovery → Other → Repeat' })).toHaveProperty('deny')
    expect(await read({ name, section: 'Retry' })).toHaveProperty('deny')
  }
})

test('a knowledge path cannot reach past a new parent or an unnamed boundary', async () => {
  for (const boundary of ['##\tAfter', '##']) {
    const project = await memoryProject(
      started({ [R + '/annotations/2.md']: '# Root\n## Before\nFirst\n' + boundary + '\n### Retry\nSecond' }),
    )
    const read = (section: string) => tool('shift_read').run({ name: '#2', section }, callOn(project))
    expect(await read('Root → Before → Retry')).toHaveProperty('deny')
    expect(await read('Before')).toMatchObject({ result: expect.stringMatching(/## Before\nFirst\s*$/) })
    expect(await read('Root → Before')).toMatchObject({ result: expect.stringMatching(/## Before\nFirst\s*$/) })
    expect(await read(boundary === '##' ? 'Root → Retry' : 'Root → After → Retry')).toMatchObject({
      result: expect.stringContaining('Second'),
    })
  }
  const project = await memoryProject(started({ [R + '/annotations/2.md']: '# Root\n## A\n~~~\n## B\none\n## C\ntwo' }))
  for (const numbered of [false, true]) {
    const reply = await tool('shift_read').run({ name: '#2', section: 'B', numbered }, callOn(project))
    if ('deny' in reply) throw Error(reply.deny)
    expect(reply.result).toContain('one')
    expect(reply.result).not.toContain('two')
  }
})

test('a project with only annotations delivers an index at startup and reads an entry without the tracker', async () => {
  const project = await memoryProject({
    [`${R}/settings.toml`]: 'schema_version = 4\n[docs]\nsources = []',
    [`${R}/annotations/1.md`]: EDIT_NOTE,
  })
  project.store.archive = async () => {
    throw new Error('tracker offline')
  }
  const map = (await sessionFiles(project)).find(file => file.path === '.shift/map')?.text
  expect(map).toContain('## Annotations')
  expect(map).not.toContain('third replacement')
  expect(map).toContain('- #1 ')
  expect(map).not.toContain('.shift/knowledge/')
  const read = (name: string, section?: string) => tool('shift_read').run({ name, section }, callOn(project))
  const entry = await read('#1', 'The script stopped on the third replacement')
  expect(entry).toEqual({ result: expect.stringContaining('### The script stopped') })
  expect(await read('#1', 'Edits')).toEqual({ result: expect.stringContaining('## Edits') })
  expect(await read('#1')).toEqual({ result: expect.stringContaining(EDIT_NOTE) })
  const reads = [
    { name: '#1', section: 'Edits' },
    { name: 'map', section: 'Annotations' },
  ]
  for (const role of ['main', 'worker'] as const) {
    const batch = (raw: Record<string, unknown>) => tool('shift_read').run(raw, callOn(project, { role }))
    const found = await batch({ reads })
    if (!('result' in found)) throw Error(found.deny)
    expect(found.result).toContain('### The script stopped')
    expect(found.result).toStartWith('--- [1/2] #1 → Edits ---\n')
    expect(found.result).toContain('## Edits')
    expect(found.result).toContain('\n\n--- [2/2] map → Annotations ---\n## Annotations')
    const repeated = await batch({ reads: [reads[0], reads[1], reads[0]] })
    if (!('result' in repeated)) throw Error(repeated.deny)
    expect(repeated.result.match(/^--- \[.*$/gm)).toEqual([
      '--- [1/3] #1 → Edits ---',
      '--- [2/3] map → Annotations ---',
      '--- [3/3] #1 → Edits ---',
    ])
    expect(await batch({ reads: [reads[0]] })).toEqual({
      result: expect.stringMatching(/^#1\n(?:File-backed record: [^\n]+\n)?## Edits/),
    })
    expect(await batch({ reads, path: 'annotations/1.md' })).toHaveProperty('deny')
    expect(await batch({ reads: [...reads, { path: '.shift/letter', numbered: true }] })).toHaveProperty('deny')
    expect(await batch({ reads: [] })).toHaveProperty('deny')
  }
  expect(await read('knowledge/../USER.md')).toHaveProperty('deny')
  expect(await read('docs/manual.md')).toHaveProperty('deny')
})

test('workers receive shared records without extra files, board, letter or direct access to internal records', async () => {
  const disk = memoryStore({
    [`${R}/settings.toml`]: 'schema_version = 4\n[docs]\nsources = []\n[files]\nalways = ["extra.md"]\n',
    [`${ROOT}/extra.md`]: 'Private extra',
    [`${R}/docs/ref.md`]: '# Configured reference',
    [`${R}/map`]: '# Loose map',
    [`${R}/decisions`]: '# Loose owner',
  })
  disk.nativeRecords = true
  const map = '# Shift\n\n## Documents\nCurrent map.\n\n## Annotations\nSeparate section.\n'
  const p = await loadProject(disk, ROOT)
  await p.working?.put({
    map: { text: map, revision: '' },
    decisions: { text: 'Owner rule', revision: '' },
    glossary: { text: 'Project term', revision: '' },
    board: { text: 'Private board', revision: '' },
    letter: { text: '# Private letter', revision: '' },
  })
  const before = [...disk.files]
  const project = await loadProject(disk, ROOT)
  const read = (name: string, section?: string) => tool('shift_read').run({ name, section }, callOn(project, { role: 'worker' }))
  const byPath = (path: string) => tool('shift_read').run({ path }, callOn(project, { role: 'worker' }))
  const block = await readWorkerContext(project)
  expect(block?.observation.role).toBe('worker')
  for (const part of [map.trim(), 'Owner rule', 'Project term', 'worker instructions', 'Tell the main agent what you found'])
    expect(block?.text).toContain(part)
  for (const part of ['Loose', 'Private', 'When to shift']) expect(block?.text).not.toContain(part)
  expect((await sessionFiles(project, { refresh: false })).map(file => file.path)).toContain('extra.md')
  expect(await read('map')).toEqual({ result: expect.stringContaining(map.trim()) })
  expect(await read('map', 'Documents')).toEqual({ result: '## Documents\nCurrent map.\n\n' })
  expect(await byPath('.shift/docs/ref.md')).toHaveProperty('deny')
  expect(await read('decisions')).toEqual({ result: 'Owner rule' })
  expect(await read('glossary')).toEqual({ result: 'Project term' })
  for (const path of ['.shift/letter', '.shift/board', '.shift//USER.md']) expect(await byPath(path)).toHaveProperty('deny')
  for (const name of ['letter', 'board']) expect(await read(name)).toHaveProperty('deny')
  expect([...disk.files]).toEqual(before)
})

test('named worker decisions cannot be confused with knowledge paths', async () => {
  for (const owner of ['knowledge/rules.md', '.shift/knowledge/rules.md']) {
    const project = await memoryProject({
      [R + '/settings.toml']: 'schema_version = 4',
      [R + '/knowledge/rules.md']: 'Other note',
      [R + '/decisions']: '- Shared\n  Permanent\n- Hidden\n  Permanent main',
    })
    const read = tool('shift_read')
    const worker = callOn(project, { role: 'worker', editShared: true })
    expect(await read.run({ name: 'decisions' }, worker)).toEqual({ result: '- Shared\n  Permanent' })
    expect(await read.run({ name: 'decisions', path: owner }, worker)).toHaveProperty('deny')
    expect(await read.run({ reads: [{ name: 'decisions' }, { name: 'board' }] }, worker)).toHaveProperty('deny')
    const partial = await read.run({ reads: [{ name: 'decisions' }, { name: 'letter' }], partial: true }, worker)
    if ('deny' in partial) throw Error(partial.deny)
    expect(partial.result).toContain('Shared')
    expect(partial.result).toContain('ERROR')
    expect(partial.result).not.toMatch(/Hidden|Other note/)
  }
})

test('worker context includes shared records without a map and stays absent when inactive', async () => {
  const settings = 'schema_version = 4'
  const files = {
    [`${R}/board`]: 'Private board',
    [`${R}/decisions`]: 'Project rule',
    [`${R}/glossary`]: 'Shared term',
  }
  const context = async (config: string) =>
    readWorkerContext(await loadProject(memoryStore({ ...files, [`${R}/settings.toml`]: config }), ROOT))
  const block = await context(settings)
  expect(block?.text).toContain('<shift-record name="decisions">')
  expect(block?.text).toContain('Shared term')
  expect(await context('schema_version = 4\nenabled = false')).toBeNull()
  expect(await readWorkerContext(await loadProject(memoryStore({}), ROOT))).toBeNull()
})

test('permanent rules are delivered to their recipient while edits retain the complete user record', async () => {
  const text =
    '# Rules\r\n\r\n## Private\r\n- Only lead\r\n  [tasks CASE-1] · Permanent main\r\n\r\n## Shared\r\n- Only helper\r\n  Permanent worker\r\n- Everyone\r\n  Permanent\r\n- Temporary\r\n  Until approved'
  const disk = memoryStore({
    [`${R}/board`]: 'Stage',
    [`${R}/settings.toml`]: 'schema_version = 4',
    [`${R}/decisions`]: text,
  })
  const project = await loadProject(disk, ROOT)
  const main = (await sessionFiles(project, { refresh: false })).find(file => file.path === '.shift/decisions')?.text
  const worker = await readWorkerContext(project)
  for (const target of [main, worker?.text, worker?.observation.files]) {
    expect(target).toContain('Everyone')
    expect(target).toContain('Temporary')
  }
  expect(main).toContain('Only lead')
  expect(main).not.toContain('Only helper')
  expect(worker?.text).toContain('Only helper')
  expect(worker?.text).not.toContain('Only lead')
  expect(worker?.text).not.toContain('## Private')
  const read = await tool('shift_read').run({ name: 'decisions' }, callOn(project, { role: 'worker' }))
  expect(read).toEqual({ result: expect.stringContaining('Only helper') })
  expect(JSON.stringify(read)).not.toContain('Only lead')
  expect(await disk.read(`${R}/decisions`)).toBe(text)
})

test('mapping private files cannot expose them in a worker map, outline, read, references or change notice', async () => {
  const hidden = ['.shift/board', '.shift/letter', '.shift/drafts/tmp.md', 'docs/private.md']
  const path = 'docs/manual.md'
  const secret = '# Document\n\n## Hidden topic\n\n> [!IMPORTANT]\n> Private notice about needle.ts'
  const old = hidden.map(file => `- \`${file}\` — Private description\n\n  - Hidden topic\n\n  pinned:\n    · Private pin`).join('\n')
  const map =
    `# Shared map\n\n<!-- shift:docs — old -->\n## Documents\n${old}\n- \`docs/manual.md\` — Shared page\n<!-- /shift:docs -->`.replaceAll(
      '\n',
      '\r\n',
    )
  const seed = {
    [`${R}/settings.toml`]: 'schema_version = 4\n[docs]\nsources = ["docs"]\n[files]\nalways = ["docs/private.md"]',
    [`${R}/map`]: map,
    [`${R}/decisions`]: '## Hidden rules\n- Read needle.ts\n  Permanent main\n\n## Shared rules\n- Use the handbook\n  Permanent',
    [`${ROOT}/${path}`]: '# Guide\n\n## Visible topic\n',
    ...Object.fromEntries(hidden.map(file => [`${ROOT}/${file}`, secret])),
  }
  const project = await memoryProject(seed, ROOT)
  const prior = await readWorkerContext(project)
  expect(prior?.text).toContain(path)
  expect(prior?.text).not.toContain('Visible topic')
  expect(prior?.text).toContain('Shared rules')
  expect(prior?.text).not.toMatch(/Hidden|Private notice|needle|(?:board|BOARD)\.md|letter\.md|private\.md/)
  const copied = await tool('shift_read').run({ name: 'map' }, callOn(project, { role: 'worker' }))
  expect(JSON.stringify(copied)).not.toMatch(/Hidden|Private/)
  const files = await sessionFiles(project)
  expect(files.find(file => file.path === 'docs/private.md')?.text).toContain('Private notice')
  expect(project.files.get(`${R}/board`)).toBe(secret)
  for (const extra of [{ role: 'worker' as const }, { role: 'main' as const, subagent: true }]) {
    const args = callOn(project, extra)
    for (const file of [...hidden, '.shift/./BOARD.md', 'docs//private.md', 'docs/../.shift/letter']) {
      for (const name of ['shift_read', 'doc_outline']) expect(await tool(name).run({ path: file }, args)).toHaveProperty('deny')
      expect(await tool('shift_read').run({ path: file, numbered: true }, args)).toHaveProperty('deny')
    }
    for (const name of ['shift_read', 'doc_outline']) {
      const read = async (file: string) => JSON.stringify(await tool(name).run({ path: file }, args))
      expect(await read('.shift/map')).not.toMatch(/Hidden|Private notice|needle|(?:board|BOARD)\.md|letter\.md|private\.md/)
      expect(await read('.shift/decisions')).toContain('deny')
      expect(await read('.shift/decisions')).not.toContain('Hidden rules')
      expect(await read(path)).toContain('Visible topic')
    }
    expect(JSON.stringify(await tool('docs_mentioning').run({ file: 'needle.ts' }, args))).not.toMatch(
      /DECISIONS|(?:board|BOARD)\.md|letter\.md|private\.md|tmp\.md/,
    )
    expect(await tool('docs_mentioning').run({ files: ['needle.ts', 'Visible'] }, args)).toEqual({
      result: 'docs/manual.md',
    })
  }
  await project.store.write(`${ROOT}/docs/private.md`, `${secret} changed`)
  await project.store.write(`${R}/board`, `${secret} changed`)
  const next = await readWorkerContext(project, prior?.watch)
  expect(next?.notice).toBe('')
  expect(JSON.stringify(next?.watch)).not.toMatch(/Hidden|(?:board|BOARD)\.md|letter\.md|private\.md/)
})

test('Empty sources remove project documents, retaining standalone notes for both roles', async () => {
  const path = `${R}/annotations/3.md`
  const text = '# Letter delivery\n\nRetry safety\n## Entry points\n- `secret-path.ts` — run\n## Verification\nRetry once.'
  const store = memoryStore(
    started({
      [path]: text,
      [`${ROOT}/docs/old.md`]: '# Team notes\n## Obsolete\n',
      [`${R}/settings.toml`]: 'schema_version = 4\n[docs]\nsources = ["docs"]\ntoc = true',
    }),
  )
  const mapped = await loadProject(store, ROOT)
  const map = (await sessionFiles(mapped)).find(file => file.name === 'map')?.text ?? ''
  expect(map).toContain('docs/old.md')
  expect(map.match(/#3/g)).toHaveLength(1)
  expect(store.files.get(path)).toBe(text)
  const teamDoc = store.files.get(`${ROOT}/docs/old.md`)
  expect(sessionDoctrine(mapped.settings).doctrine).toContain('Shadow Docs')
  store.files.set(`${R}/settings.toml`, 'schema_version = 4\n[docs]\nsources = []\ntoc = true')
  const p = await loadProject(store, ROOT)
  const worker = await readWorkerContext(p)
  const native = await tool('shift_read').run({ name: 'map' }, callOn(p))
  if ('deny' in native) throw Error(native.deny)
  for (const block of [worker?.text, native.result, (await sessionFiles(p)).find(file => file.name === 'map')?.text]) {
    expect(block).toContain('## Annotations')
    expect(block).toContain('Letter delivery — Retry safety')
    expect(block).not.toMatch(/secret-path|Entry points|Verification|old.md|Obsolete/)
  }
  expect(store.files.get(`${ROOT}/docs/old.md`)).toBe(teamDoc)
  const doctrine = sessionDoctrine(p.settings).doctrine
  expect(doctrine).toContain('No automatic document sources')
  expect(doctrine).not.toContain('docs_mentioning')
  expect(doctrine).toContain('annotation="new"')
  expect(worker?.text).toContain('Tell the main agent what you found')
  for (const section of ['docs', undefined]) {
    const reply = await tool('shift_guide').run({ section }, callOn(p))
    if ('deny' in reply) throw Error(reply.deny)
    expect(reply.result).toContain('No automatic document sources')
    expect(reply.result).not.toContain('Give each mapped document')
  }
  const guide = await tool('shift_guide').run({}, callOn(p))
  if ('deny' in guide) throw Error(guide.deny)
  expect(guide.result).toContain('Free Markdown')
  const setup = await tool('shift_setup').run({}, callOn(p))
  if ('deny' in setup) throw Error(setup.deny)
  expect(setup.result).not.toContain('Sections missing a map summary')
  for (const action of ['inspect', 'confirm'])
    expect(await tool('shift_record').run({ action }, callOn(p, { subagent: true }))).toHaveProperty('deny')
})

test('migration setup reports SQLite and invalid records without exposing their contents', async () => {
  const p = await memoryProject(started({ [`${R}/decisions`]: 'none', [`${R}/glossary`]: '## Term\nprivate invalid terms' }))
  const setup = tool('shift_setup')
  const section = { section: 'migration' }
  const result = await setup.run(section, callOn(p))
  if ('deny' in result) throw Error(result.deny)
  expect(result.result).toContain('SQLite')
  expect(result.result).toContain('Review glossary')
  expect(result.result).not.toContain('private invalid terms')
  for (const extra of [{ subagent: true }, { role: 'worker' as const }])
    expect(await setup.run(section, callOn(p, extra))).toHaveProperty('deny')
})

test('size reports separate the private draft, mapped files and role-specific context', async () => {
  const project = await memoryProject(
    started({
      [`${R}/map`]: '# Map\n<!-- shift:docs — generated -->\n- `docs/guide.md` — Guide\n<!-- /shift:docs -->',
      [`${R}/letter`]: 'Private draft',
      [`${ROOT}/docs/guide.md`]: 'Unrequested file body'.repeat(40),
    }),
  )
  const web = await contextSizes(project)
  expect(web.method).toBe('estimate')
  expect(web.total).toBe(web.included.reduce((n, row) => n + row.tokens, 0))
  expect(web.included[1]?.children?.some(row => row.kind === 'missing')).toBe(true)
  expect(web.outside[0]?.tokens).toBe(210)
  expect(JSON.stringify(web)).not.toMatch(/Private draft|Unrequested file body/)
  const agent = { ...project, actor: 'chat' }
  const result = await tool('shift_sizes').run({ details: true }, callOn(agent))
  if (!('result' in result)) throw Error('missing sizes')
  expect(result.result).toContain('Working letter')
  expect(result.result).toContain('docs/guide.md')
  expect(result.result).not.toMatch(/Private draft|Unrequested file body/)
  const worker = await contextSizes(agent, { role: 'worker' })
  expect(worker.included.map(row => row.kind)).toEqual(['session'])
  expect(worker.outside.map(row => row.kind)).toEqual(['available'])
  expect((await contextSizes(agent, { details: false })).total).toBe((await contextSizes(agent)).total)
})

test('startup rules survive empty decisions and follow effective worker permissions on resume', async () => {
  const path = `${R}/decisions`
  const project = await memoryProject({ [`${R}/board`]: BOARD })
  const writable = await workerMemory(project, undefined, { tools: true, editShared: true, notifyChanges: true })
  if (!writable) throw Error('Missing worker')
  expect(writable.text).not.toContain('<shift-record name="decisions">')
  expect(writable.text).toContain('Update only shared material')
  expect(await project.store.read(path)).toBeNull()
  const read = await workerMemory(project, writable.memory)
  expect(read?.text).toContain('Tell the main agent what you found')
  expect(read?.text).not.toContain('Update only shared material')
  expect(read?.notice).toBe('')
  const context = await workerMemory(project, read?.memory, { tools: false, editShared: true })
  expect(context?.text).toContain('Check the supplied project context')
  expect(context?.text).not.toMatch(/shift_record|shift_read|Update only shared material/)
  await project.store.write(path, '- Local choice\n  Permanent')
  const main = async () => (await sessionFiles(project)).find(file => file.path === '.shift/decisions')!.text
  expect(await main()).toBe('- Local choice\n  Permanent')
  await project.store.write(path, 'none')
  expect(await main()).toBe('none')
  expect(await project.store.read(path)).toBe('none')
})

test('a worker rebuilds both the map and instructions when the session format differs', async () => {
  const project = await memoryProject(started())
  const prior = (await workerMemory(project))!.memory
  const stale = {
    ...prior,
    version: prior.version - 1,
    observation: { ...prior.observation, files: 'Stale map', doctrine: 'Stale instructions' },
  }
  const fresh = await workerMemory(project, stale)
  expect(fresh?.changed).toBe(true)
  expect(fresh?.text).not.toContain('Stale')
  expect(fresh?.memory.version).toBe(prior.version)
  expect((await workerMemory(project, fresh!.memory))?.text).toBe(fresh!.text)
})

test('every main level maintains project knowledge even when shifts are restricted', async () => {
  const project = await memoryProject(started())
  for (const level of [1, 2] as const) {
    const call = callOn(project, { level })
    const start = await startSession(project, false, false, level)
    const rules = start.doctrineBody
    expect(rules).toContain('Save yourself a second investigation')
    expect(rules).toContain('Within your role, decide what to update and when.')
    expect(rules).toContain('Make routine updates without asking the user unless explicit approval is required.')
    expect(rules).toContain('when it applies and how to check it')
    expect(rules.includes('before the host replaces history')).toBe(level === 1)
    expect(rules.includes('between major stages')).toBe(level === 2)
    expect(rules).toContain('keep working')
    expect(rules).toContain('When Shift asks you to save progress, update the board and save your private working letter now')
    expect(rules).toContain('shift_read(name="board") and shift_read(name="letter") before resuming')
    expect(rules.includes('after="continue"')).toBe(level === 2)
    expect(start.doctrine.includes('Only the main chat can shift.')).toBe(level !== 1)
    expect(start.doctrine).toMatch(/Workers and subagents.*filtered map.*limited Shift tools.*resume/)
    expect(start.doctrine).toContain('Subagents are read-only in Shift')
    const shift = start.tools.find(t => t.name === 'shift')
    expect(start.tools.some(t => t.name === 'shift_record')).toBe(true)
    expect(!!shift).toBe(level !== 1)
    const guide = await tool('shift_guide').run({}, call)
    if (!('result' in guide)) throw Error(guide.deny)
    expect(guide.result).toContain('Where I am')
    expect(start.doctrine).toContain(guide.result)
    expect(start.doctrine).toContain(level === 1 ? 'Shift Full.' : 'Shift Full + Exp.')
    const input = { review: 'updated', after: 'continue' }
    if (level === 1) {
      expect(await tool('shift').run(input, call)).toHaveProperty('deny', expect.stringContaining('Shift Full'))
      expect(start.doctrine).not.toContain('final hint shift now')
      expect(await tool('shift').run({ ...input, after: 'wait' }, call)).toHaveProperty('deny', expect.stringContaining('Shift Full'))
    } else {
      expect(shift?.schema).toMatchObject({ properties: { after: { enum: ['wait', 'continue'] } } })
      expect(await shift?.run(input, { ...call, host: 'omp' })).toHaveProperty('deny', expect.stringContaining('wait'))
    }
    expect((await call.loop.read()).pending).toBeNull()
  }
})

test('shift_start maps only the selected sources and leaves an occupied glossary and project files intact', async () => {
  for (const sources of [undefined, [], ['./manual/', 'manual', 'read me#1.txt']]) {
    const files = {
      [`${ROOT}/docs/test.md`]: '# Default document',
      [`${ROOT}/manual/example.mdx`]: '# Selected document',
      [`${ROOT}/read me#1.txt`]: 'Plain text',
      [`${ROOT}/GLOSSARY.md`]: 'Reserved',
    }
    const store = memoryStore(files)
    const result = await tool('shift_start').run({ sources }, callOn(await loadProject(store, ROOT)))
    if ('deny' in result) throw Error(result.deny)
    const project = await loadProject(store, ROOT)
    expect(project.settings.docs).toMatchObject({
      sources: sources === undefined ? ['docs'] : sources.length ? ['manual', 'read me#1.txt'] : [],
    })
    expect(project.set.has('files.glossary')).toBe(false)
    expect(result.result).not.toMatch(/Default document|Selected document/)
    expect(result.result.includes('docs/test.md')).toBe(sources === undefined)
    expect(result.result.includes('manual/example.mdx')).toBe(!!sources?.length)
    expect(result.result.includes('read me#1.txt')).toBe(!!sources?.length)
    expect((await startSession(project)).tools.some(row => row.name === 'doc_outline')).toBe(sources?.length !== 0)
    for (const [path, text] of Object.entries(files)) expect(await store.read(path)).toBe(text)
    await tool('shift_start').run({ sources: ['elsewhere'] }, callOn(project))
    expect((await loadProject(store, ROOT)).settingsText).toBe(project.settingsText)
  }
})

test('invalid start sources leave a cold project untouched', async () => {
  for (const sources of [
    null,
    'docs',
    [false],
    ['.'],
    ['../manual'],
    ['docs/../test'],
    ['/tmp'],
    ['.shift/docs'],
    ['.git'],
    ['C:/docs'],
    ['bad"key'],
    ['bad\nkey'],
  ]) {
    const store = memoryStore()
    expect(await tool('shift_start').run({ sources }, callOn(await loadProject(store, ROOT)))).toMatchObject({
      deny: expect.stringContaining('sources'),
    })
    expect(store.files.size).toBe(0)
  }
})

test('usage observes a dispatch once, keeps only registered actions and leaves failures out of tool output', async () => {
  const project = await memoryProject(started())
  const counted: unknown[] = []
  const archive = project.store.archive
  project.store.archive = async (root, body) => {
    const request = JSON.parse(body)
    if (request.action === 'usage-count') {
      counted.push(request)
      throw Error('counter offline')
    }
    if (!archive) throw Error('no archive')
    return archive(root, body)
  }
  const call = callOn(project)
  expect(await tool('shift_status').run({}, call)).toHaveProperty('result')
  await tool('shift_read').run({ reads: [{ path: 'secret.md' }, { path: 'hidden.md' }], partial: true }, call)
  await tool('shift_read').run({ name: 'board' }, call)
  await tool('shift_record').run({ action: 'arbitrary value' }, call)
  await tool('docs_mentioning').run({ files: ['one.ts', 'two.ts'] }, call)
  await tool('doc_outline').run({ path: 'secret.md' }, call)
  expect(counted).toEqual(
    ['shift_status', 'shift_read', 'shift_read', 'shift_record', 'docs_mentioning', 'doc_outline'].map((label, i) => ({
      action: 'usage-count',
      label,
      items: i === 1 || i === 4 ? 2 : 1,
    })),
  )
})
