import { expect, test } from 'bun:test'
import { acceptShift, sessionFiles } from '../src/flows'
import { atPlaces, EMPTY_BOARD } from '../src/layout'
import { loadProject, startProject } from '../src/project'
import { readSaved, retention } from '../src/saved'
import { DEFAULT_SETTINGS, parseSettings, SETTING_KEYS } from '../src/settings'
import { renderWork, unassistedInstructions } from '../src/texts/prompts'
import { startSession, TOOLS } from '../src/tools'
import { BOARD, LETTER, R, ROOT } from './fixtures'
import { memoryStore, started } from './memory'

test('settings parse the keys, comments and tables; a missing key keeps its default', () => {
  expect(parseSettings('')).toEqual({ settings: DEFAULT_SETTINGS, set: new Set() })
  expect(parseSettings('# off here\nenabled = false  # for now\n')).toEqual({
    settings: { ...DEFAULT_SETTINGS, enabled: false },
    set: new Set(['enabled']),
  })
  expect(parseSettings("knowledge = 'split'")).toMatchObject({ settings: { ...DEFAULT_SETTINGS, knowledge: 'split' } })
  expect(DEFAULT_SETTINGS.history).toEqual({ full: 1, brief: 9 })
  expect(parseSettings('history_limit = 40')).toMatchObject({ settings: { history: { full: 1, brief: 9 } } })
  expect(parseSettings('commit = true')).toMatchObject({ settings: { ...DEFAULT_SETTINGS, commit: true } })
  expect(parseSettings('knowledge = "a # b"')).toContain('`knowledge` is one of')
})

test('a wrong value, an unknown key or a broken line is named', () => {
  expect(parseSettings('enabled = "no"')).toContain('`enabled` is true or false')
  expect(parseSettings('enable = false')).toContain('unknown key `enable`')
  expect(parseSettings('[hints]\nsoft = 3')).toContain('true or false')
  expect(parseSettings('history_limit = 100000000000000000000')).toContain('safe whole number')
  expect(parseSettings('enabled false')).toContain('line 1')
})

test('no file and no record is a project that has not started: off at the defaults, nothing written; a broken file leaves the mod on and says why', async () => {
  const store = memoryStore()
  for (const lifecycle of [undefined, 'start' as const]) {
    expect(await loadProject(store, ROOT, undefined, undefined, lifecycle)).toMatchObject({
      settings: { ...DEFAULT_SETTINGS, enabled: false },
      problem: null,
      settingsText: null,
      started: false,
    })
  }
  expect(store.files.size).toBe(0)
  const off = await loadProject(memoryStore({ [`${R}/settings.toml`]: 'enabled = false' }), ROOT)
  expect(off.settings.enabled).toBe(false)
  expect(off.set).toEqual(new Set(['enabled']))
  const broken = await loadProject(memoryStore({ [`${R}/settings.toml`]: 'enabled = nope' }), ROOT)
  expect(broken.settings.enabled).toBe(true)
  expect(broken.problem).toContain('line 1')
  expect(broken.settingsText).toBe('enabled = nope')
})

test('a shift snapshots the settings and is refused while they do not parse', async () => {
  const call = {
    input: { letter: '.shift/letter.md', after: 'wait' as const, review: 'no_changes_needed' as const, about: 'a' },
    at: 0,
    sessionId: 's',
  }
  const files = {
    [`${R}/letter.md`]: LETTER,
    [`${R}/BOARD.md`]: BOARD,
    [`${R}/USER.md`]: '# Owner decisions\n\nnone',
  }
  const broken = await acceptShift(await loadProject(memoryStore({ ...files, [`${R}/settings.toml`]: 'knowledge = "docs"' }), ROOT), call)
  expect(broken).toEqual({ deny: expect.stringContaining('`knowledge` is one of') })

  const store = memoryStore({ ...files, [`${R}/settings.toml`]: 'knowledge = "split"' })
  const project = await loadProject(store, ROOT)
  const accepted = await acceptShift(project, call)
  if ('deny' in accepted) throw new Error(accepted.deny)
  expect((await readSaved(project, accepted.shift.dir)).files['settings.toml']).toBe('knowledge = "split"')
})

test('the restored board defaults to local knowledge without asking for a choice', () => {
  const work = {
    board: BOARD,
    owner: null,
    knowledge: [],
    glossary: null,
    shift: null,
  }
  expect(DEFAULT_SETTINGS.knowledge).toBe('local')
  expect(renderWork(work, null, '.shift/USER.md')).toBe(renderWork(work, 'local', '.shift/USER.md'))
  expect(renderWork(work, null, '.shift/USER.md')).not.toContain('ask')
  expect(renderWork(work, 'project', '.shift/USER.md')).toContain('Knowledge placement: project.')
  expect(renderWork(work, 'split', 'docs/policy.md')).toContain('docs/policy.md')
})

test('a moved USER.md is named where it is: in refusals, the doctrine, the guide and the summarizer', async () => {
  const seed = {
    [`${R}/settings.toml`]: '[files]\nowner = "docs/USER.md"',
    [`${R}/letter.md`]: LETTER,
    [`${R}/BOARD.md`]: BOARD,
  }
  const call = {
    input: { letter: '.shift/letter.md', after: 'wait' as const, review: 'no_changes_needed' as const, about: 'a' },
    at: 0,
    sessionId: 's',
  }
  const project = await loadProject(memoryStore(seed), ROOT)
  expect(await acceptShift(project, call)).toEqual({ deny: expect.stringContaining('No docs/USER.md: create it') })
  const start = await startSession(project)
  expect(start.doctrine).toContain('`docs/USER.md` holds project-wide user rules.')
  expect(start.doctrine).not.toContain('.shift/USER.md')
  const guide = await TOOLS.find(tool => tool.name === 'shift_guide')?.run({}, {
    role: 'main',
    project: async () => project,
    status: async () => '',
  } as never)
  expect(guide && 'result' in guide && guide.result).not.toContain('.shift/USER.md')
  expect(unassistedInstructions(project.settings.files)).toContain('decisions at docs/USER.md')
})

test('a moved path is moved once, even when it holds a default inside it', () => {
  const files = { owner: 'pkg/.shift/USER.md', glossary: '.shift/USER.md', shift: '.shift/SHIFT.md' }
  expect(atPlaces('see .shift/USER.md and .shift/GLOSSARY.md', files)).toBe('see pkg/.shift/USER.md and .shift/USER.md')
})

const settingsPath = `${R}/settings.toml`
const open = (store: ReturnType<typeof memoryStore>) => loadProject(store, ROOT, 'session', undefined, 'start')

const begin = async (store: ReturnType<typeof memoryStore>) => {
  const begun = await startProject(await loadProject(store, ROOT))
  if ('deny' in begun) throw new Error(begun.deny)
  return begun.project
}

test('a start selects a new project glossary and an empty board once; a session start writes nothing', async () => {
  const store = memoryStore()
  const begun = await begin(store)
  expect(begun.problem).toBeNull()
  expect(begun.started).toBe(true)
  expect(begun.settings).toEqual({
    ...DEFAULT_SETTINGS,
    docs: { ...DEFAULT_SETTINGS.docs, dirs: [], shadow: ['docs'] },
    files: { ...DEFAULT_SETTINGS.files, glossary: 'GLOSSARY.md' },
  })
  expect(begun.settingsText).toContain('schema_version = 3')
  for (const key of SETTING_KEYS) expect(begun.settingsText).toContain(`# Shift: ${key.about}\n`)
  expect(begun.set.has('knowledge')).toBe(false)
  expect(begun.set.has('files.owner')).toBe(false)
  expect(begun.set.has('files.glossary')).toBe(true)
  expect(await store.read(`${ROOT}/GLOSSARY.md`)).toBeNull()
  expect(await store.read(`${R}/BOARD.md`)).toBe(EMPTY_BOARD)
  const owner = await store.read(`${R}/USER.md`)
  expect(owner).toContain('Вести решения на языке пользователя до прямой отмены этого решения.\n  Permanent')
  const stamps = await store.stamps(R)
  expect((await open(store)).settingsText).toBe(begun.settingsText)
  expect(await store.stamps(R)).toEqual(stamps)
  // Neither a session start nor a second explicit start restores a revoked rule.
  await store.write(`${R}/USER.md`, 'none')
  await open(store)
  const again = await begin(store)
  expect(again.settingsText).toBe(begun.settingsText)
  expect(await store.read(`${R}/USER.md`)).toBe('none')
  expect(await store.read(`${R}/BOARD.md`)).toBe(EMPTY_BOARD)
})

test('a start keeps a board someone else created meanwhile, and changes nothing in a project that has records', async () => {
  const raced = memoryStore()
  const write = raced.write
  raced.write = async (path, text, expected) => {
    if (path !== `${R}/BOARD.md`) return write(path, text, expected)
    raced.files.set(path, BOARD)
    throw new Error('File changed during initialization.')
  }
  const begun = await startProject(await loadProject(raced, ROOT))
  if ('deny' in begun) throw new Error(begun.deny)
  expect(begun).toMatchObject({ created: false })
  expect(begun.project.started).toBe(true)
  expect(begun.project.settingsText).toContain('schema_version = 3')
  expect(await raced.read(`${R}/BOARD.md`)).toBe(BOARD)
  expect(await raced.read(`${R}/USER.md`)).toBeNull()
  const other = memoryStore({ [`${R}/BOARD.md`]: BOARD })
  const already = await startProject(await loadProject(other, ROOT))
  if ('deny' in already) throw new Error(already.deny)
  expect(already).toMatchObject({ created: false })
  expect(other.files.has(settingsPath)).toBe(false)
  expect(await other.read(`${R}/BOARD.md`)).toBe(BOARD)
  const foreign = memoryStore({ [`${R}/sessions/example`]: '' })
  expect(await startProject(await loadProject(foreign, ROOT))).toEqual({ deny: expect.stringContaining("the shift skill's") })
  expect(foreign.files.has(settingsPath)).toBe(false)
})

test('settings at their defaults with no record are a project that has not started; any choice or record starts it', async () => {
  const cold = memoryStore({ [settingsPath]: 'schema_version = 2\nenabled = true\n' })
  expect((await loadProject(cold, ROOT)).started).toBe(false)
  expect((await open(cold)).started).toBe(false)
  expect(cold.files.get(settingsPath)).toBe('schema_version = 2\nenabled = true\n')
  const seeds: Record<string, string>[] = [
    { [settingsPath]: 'enabled = false' },
    { [settingsPath]: 'knowledge = "local"' },
    { [`${R}/BOARD.md`]: BOARD },
    // A key the generated file leaves commented is a choice even at the default path; a key this Shift does not know
    // is the owner's own file, and its problem is told.
    { [settingsPath]: '[files]\nowner = ".shift/USER.md"' },
    { [settingsPath]: 'enabld = false' },
  ]
  for (const seed of seeds) expect((await loadProject(memoryStore(seed), ROOT)).started).toBe(true)
  expect((await loadProject(memoryStore({ [settingsPath]: 'enabld = false' }), ROOT)).problem).toContain('enabld')
  // A folder named like a record is not one.
  expect((await loadProject(memoryStore({ [`${R}/BOARD.md/notes.txt`]: 'x' }), ROOT)).started).toBe(false)
})

test('a start refuses when the user turned Shift off since the project was loaded, and a failed board write is not a start', async () => {
  const off = memoryStore()
  const cold = await loadProject(off, ROOT)
  off.files.set(settingsPath, 'enabled = false')
  expect(await startProject(cold)).toEqual({ deny: expect.stringContaining('enabled = false') })
  // Nothing was written for the refusal: not the settings, not the board, not the Git exclude.
  expect(off.files.get(settingsPath)).toBe('enabled = false')
  expect(off.files.has(`${R}/BOARD.md`)).toBe(false)
  expect(off.files.has(`${ROOT}/.git/info/exclude`)).toBe(false)

  // A failed write is not a start: the answer says why, and the project is still not started. A retry goes through.
  const failed = memoryStore({}, false)
  const write = failed.write
  failed.write = async (path, text, expected) => {
    if (path !== `${R}/BOARD.md`) return write(path, text, expected)
    throw new Error('Storage process failed.')
  }
  expect(await startProject(await loadProject(failed, ROOT))).toEqual({ deny: expect.stringContaining('Storage process failed.') })
  expect((await loadProject(failed, ROOT)).started).toBe(false)
  expect(failed.files.has(`${R}/BOARD.md`)).toBe(false)
  failed.write = write
  expect(await startProject(await loadProject(failed, ROOT))).toEqual({
    project: expect.objectContaining({ started: true }),
    created: true,
  })
  expect((await open(failed)).settings.docs.shadow).toEqual(['docs'])
  expect(await failed.read(`${R}/BOARD.md`)).toBe(EMPTY_BOARD)
  expect(failed.files.get(`${ROOT}/.git/info/exclude`)).toContain('.shift/')

  // A database left where the board should be is a project that runs without one: nothing is written for it.
  const remains = memoryStore({ [`${R}/history.db`]: '' }, false)
  expect(await startProject(await loadProject(remains, ROOT))).toEqual({
    project: expect.objectContaining({ started: true }),
    noBoard: true,
  })
  expect(remains.files.has(`${R}/BOARD.md`)).toBe(false)
  expect(remains.files.has(`${ROOT}/.git/info/exclude`)).toBe(false)

  // A folder where the board goes is not a board either.
  const folder = memoryStore({ [`${R}/BOARD.md/notes.txt`]: 'x' })
  const writeBoard = folder.write
  folder.write = async (path, text, expected) => {
    if (path !== `${R}/BOARD.md`) return writeBoard(path, text, expected)
    throw new Error('EEXIST')
  }
  expect(await startProject(await loadProject(folder, ROOT))).toEqual({ deny: expect.stringContaining('Could not create') })

  const blocked = memoryStore({ [`${R}/USER.md/notes.txt`]: 'x' })
  expect(await startProject(await loadProject(blocked, ROOT))).toEqual({
    deny: expect.stringContaining('Could not create .shift/USER.md'),
  })
  expect(blocked.files.has(`${R}/BOARD.md`)).toBe(false)
  expect((await loadProject(blocked, ROOT)).started).toBe(false)

  // Off written after the project was read cold and before the start reads it again: no migration, no write at all.
  const between = memoryStore()
  const read = between.read
  let reads = 0
  between.read = async path => {
    if (path !== settingsPath) return read(path)
    return ++reads <= 2 ? null : 'enabled = false\n'
  }
  expect(await startProject(await loadProject(between, ROOT))).toEqual({ deny: expect.stringContaining('enabled = false') })
  expect(between.files.size).toBe(0)
})

test('interrupted settings publication stays retryable and preserves concurrent edits', async () => {
  for (const fault of ['read', 'cleanup', 'owner']) {
    const store = memoryStore()
    const { read, write } = store
    let published = false
    store.write = async (path, text, expected) => {
      await write(path, text, expected)
      if (path !== settingsPath || published) return
      published = true
      if (fault === 'owner') store.files.set(path, 'enabled = false')
      if (fault === 'cleanup') throw Error('Failed to remove temporary file')
    }
    store.read = async path => {
      if (published && path === settingsPath && fault === 'read') {
        store.read = read
        return null
      }
      return read(path)
    }
    expect(await startProject(await loadProject(store, ROOT), 'en', [])).toHaveProperty('deny')
    expect(await store.read(`${R}/BOARD.md`)).toBeNull()
    if (fault === 'owner') {
      expect(await store.read(settingsPath)).toBe('enabled = false')
      continue
    }
    expect((await loadProject(store, ROOT)).started).toBe(false)
    expect(await startProject(await loadProject(store, ROOT), 'en', [])).toMatchObject({ created: true })
    expect((await open(store)).settings.docs).toMatchObject({ dirs: [], shadow: [] })
  }
})

test('a project of its own without a board is not completed by a start, and settings that need the user stop it', async () => {
  const own: Record<string, string>[] = [
    // The owner put the owner record somewhere else.
    { [settingsPath]: '[files]\nowner = "rules.md"', [`${ROOT}/rules.md`]: 'none' },
    // File-backed records by the owner's choice.
    { [settingsPath]: 'commit = true' },
    // A database with a record in it.
    { [`${R}/history.db`]: JSON.stringify({ working: { 'letter.md': { revision: '1', text: LETTER } }, entries: [], waiting: {} }) },
  ]
  for (const files of own) {
    const store = memoryStore(files)
    expect(await startProject(await loadProject(store, ROOT))).toEqual({
      project: expect.objectContaining({ started: true }),
      noBoard: true,
    })
    expect(store.files.get(`${R}/BOARD.md`)).toBeUndefined()
  }
  // Settings that do not parse stop a start, with or without a board.
  const broken: Record<string, string>[] = [
    { [settingsPath]: 'schema_version = 999' },
    { [settingsPath]: 'schema_version = 999', [`${R}/BOARD.md`]: BOARD },
  ]
  for (const files of broken) {
    expect(await startProject(await loadProject(memoryStore(files), ROOT))).toEqual({ deny: expect.stringContaining('schema 999') })
  }
})

test('what appears between the first read and the initialization decides: no board, no settings, no exclude', async () => {
  const cases: [string, (store: ReturnType<typeof memoryStore>) => void][] = [
    ['a record', store => void store.files.set(`${R}/USER.md`, 'none')],
    ["the user's choice", store => void store.files.set(settingsPath, 'commit = true')],
    ["another tool's folder", store => void store.files.set(`${R}/sessions/example`, '')],
  ]
  for (const [what, appear] of cases) {
    const store = memoryStore()
    const { read } = store
    let reads = 0
    store.read = async path => {
      // The third read is the initialization's own: the second is the one before it.
      if (path === settingsPath && ++reads === 3) appear(store)
      return read(path)
    }
    const answer = await startProject(await loadProject(store, ROOT))
    if (what === "another tool's folder") expect(answer).toEqual({ deny: expect.stringContaining("the shift skill's") })
    else expect(answer).toEqual({ project: expect.objectContaining({ started: true }), noBoard: true })
    expect(store.files.has(`${R}/BOARD.md`)).toBe(false)
    expect(store.files.has(`${ROOT}/.git/info/exclude`)).toBe(false)
    expect(store.files.get(settingsPath)).toBe(what === "the user's choice" ? 'commit = true' : undefined)
  }
})

test('a project that lost its records while the board was being written is not a start', async () => {
  const store = memoryStore()
  const { read } = store
  let reads = 0
  store.read = async path => {
    // The sixth read is the one after the board was written.
    if (path === settingsPath && ++reads === 6) for (const key of store.files.keys()) if (key !== settingsPath) store.files.delete(key)
    return read(path)
  }
  expect(await startProject(await loadProject(store, ROOT))).toEqual({ deny: expect.stringContaining('did not survive') })
  expect((await loadProject(store, ROOT)).started).toBe(false)
})

test('settings another writer creates between the two reads are read before the project is classified', async () => {
  const created = (text: string) => {
    const store = memoryStore()
    const { exists, read } = store
    let first = true
    store.exists = async (path, mode) => (path === settingsPath ? true : exists(path, mode))
    store.read = async path => {
      if (path !== settingsPath) return read(path)
      if (first) {
        first = false
        return null
      }
      return text
    }
    return loadProject(store, ROOT)
  }
  // The defaults another start writes are still a project without records; the owner's own choice starts it.
  expect(await created('schema_version = 2\nenabled = true\n')).toMatchObject({ started: false, problem: null })
  expect(await created('enabled = false')).toMatchObject({ started: true, problem: null, settings: { enabled: false } })
})

test.each(['', 'schema_version = 0\n'])('upgrade from schema zero retains choices and removes retired keys', async version => {
  const store = memoryStore({
    [settingsPath]:
      version +
      '# Private rules\nknowledge = "split" # keep\nenabled = false\n[retired]\nvalue = 4\n[files]\nowner = ".shift/USER.md"\nshift = "docs/rules.md"\n[docs]\nmax_chars = 1\ndirs = ["docs", "AGENTS.md"]\ntoc = true',
    [`${ROOT}/docs/rules.md`]: 'Owner rules',
  })
  const current = await open(store)
  expect(current.problem).toBeNull()
  expect(current.settings).toMatchObject({
    enabled: false,
    knowledge: 'split',
    docs: { dirs: ['docs', 'AGENTS.md'], exclude: ['docs/rules.md'], toc: true },
  })
  expect(current.set.has('files.owner')).toBe(true)
  expect(current.settingsText).toContain('knowledge = "split" # keep')
  expect(current.settingsText).not.toMatch(/max_chars|\[retired\]|^shift =/m)
  expect(store.files.get(`${R}/SHIFT.md`)).toBe('Owner rules')
  expect((await open(store)).settingsText).toBe(current.settingsText)
})

test('a current sparse file keeps its layout and leaves newly unsupported entries until startup', async () => {
  const text = 'schema_version = 3\r\nenabled = false # keep\r\n'
  const store = memoryStore({ [settingsPath]: text })
  const annotated = (await open(store)).settingsText
  expect(annotated).toContain('enabled = false # keep\r\n')
  expect(annotated).not.toContain('[history]')
  store.files.set(settingsPath, `${annotated}retired = 5\r\n`)
  await loadProject(store, ROOT)
  expect(store.files.get(settingsPath)).toContain('retired')
  expect((await open(store)).settingsText).toBe(annotated)
})

test.each([
  'schema_version = 4\nfuture = 5',
  'schema_version = -1',
  'schema_version = 1.5',
  'enabled = "no"',
  'enabled false',
  '[files]\nshift = "/outside.md"',
  'schema_version = 1\nschema_version = 1',
])('a refused migration preserves the original file: %s', async source => {
  const store = memoryStore({ [settingsPath]: source })
  expect((await open(store)).problem).toBeTruthy()
  expect(store.files.get(settingsPath)).toBe(source)
})

test('initialization skips the previous skill layout and preserves unreadable files', async () => {
  const foreign = memoryStore({ [`${R}/sessions/example`]: '' })
  await open(foreign)
  expect(foreign.files.has(settingsPath)).toBe(false)
  const store = memoryStore({ [settingsPath]: 'private' })
  store.read = async () => null
  expect((await open(store)).problem).toContain('Cannot read')
  expect(store.files.get(settingsPath)).toBe('private')
})

test('inaccessible settings defer rotation and startup writes until access returns', async () => {
  const source = 'enabled = false\n[history]\nfull = 2\nbrief = 18'
  const store = memoryStore({ [settingsPath]: source })
  const { exists, read } = store
  store.read = async path => (path === settingsPath ? null : read(path))
  store.exists = async (path, mode) => {
    if (path !== settingsPath) return exists(path, mode)
    if (mode === 'checked') throw new Error('EACCES')
    return false
  }
  for (const project of [await loadProject(store, ROOT), await open(store)]) {
    expect(project.problem).toContain('EACCES')
    expect(retention(project)).toEqual({ deferRotation: true })
  }
  expect(store.files.get(settingsPath)).toBe(source)
  store.read = read
  store.exists = exists
  const recovered = await open(store)
  expect(recovered.settings.enabled).toBe(false)
  expect(retention(recovered)).toEqual({ limit: 20, expireWait: true })
})

test('a failed map import retries from the original schema and an existing internal map takes priority', async () => {
  const source = '[files]\nshift = "docs/former.md"'
  const former = `${ROOT}/docs/former.md`
  const store = memoryStore({ [settingsPath]: source, [former]: 'former rules' })
  const read = store.read
  store.read = path => (path === former ? Promise.resolve(null) : read(path))
  expect((await open(store)).problem).toContain('Cannot read the former map')
  store.files.set(settingsPath, `enabled = false\nretired = true\n${source}`)
  const disabled = await open(store)
  expect(disabled.problem).toContain('Cannot read the former map')
  expect((await startSession(disabled)).enabled).toBe(false)
  expect((await loadProject(store, ROOT)).settings.enabled).toBe(false)
  store.files.set(settingsPath, source)
  expect(store.files.get(settingsPath)).toBe(source)
  store.read = read
  store.files.set(`${R}/SHIFT.md`, 'current rules')
  expect((await open(store)).problem).toBeNull()
  expect(store.files.get(`${R}/SHIFT.md`)).toBe('current rules')
  expect(store.files.get(former)).toBe('former rules')
})

test.each([1, 4, 40])('schema 1 migrates the effective history limit %i and annotates existing optional examples once', async limit => {
  const store = memoryStore(
    started({
      [settingsPath]: `schema_version = 1\nhistory_limit = ${limit} # project choice\n# knowledge = "local"\n[files]\n# owner = ".shift/USER.md"\n`,
    }),
  )
  const opened = await open(store)
  expect(opened.settings.history).toEqual({ full: 1, brief: Math.min(10, limit) - 1 })
  expect(opened.settingsText).not.toContain('history_limit')
  expect(opened.settingsText).toContain('# project choice')
  expect(opened.settingsText?.match(/^# knowledge =/gm)).toHaveLength(1)
  expect(opened.settingsText?.match(/^# owner =/gm)).toHaveLength(1)
  expect((await open(store)).settingsText).toBe(opened.settingsText)
})

test('a failed map upgrade can retry after a full session start with project documents', async () => {
  const store = memoryStore({
    [settingsPath]: '[files]\nshift = "docs/old.md"',
    [`${ROOT}/docs/old.md`]: '# Local user rules',
    [`${ROOT}/docs/topic.md`]: '# Topic',
  })
  const read = store.read
  store.read = path => (path.endsWith('/docs/old.md') ? Promise.resolve(null) : read(path))
  const failed = await open(store)
  expect(failed.problem).toContain('Cannot read the former map')
  await startSession(failed)
  await sessionFiles(failed)
  expect(store.files.has(`${R}/SHIFT.md`)).toBe(false)
  store.read = read
  const retried = await open(store)
  expect(retried.problem).toBeNull()
  expect((await sessionFiles(retried)).find(f => f.path.endsWith('/SHIFT.md'))?.text).toContain('# Local user rules')
})

test('settings migration keeps owner comments, including notes on removed keys', async () => {
  const store = memoryStore(
    started({
      [settingsPath]:
        '# Shift: team convention\nschema_version = 1 # owned by team 1\nretired = true # former option\n[unused] # table note\n# additional note\nold = 1 # trailing note',
    }),
  )
  const text = (await open(store)).settingsText
  for (const comment of [
    '# Shift: team convention',
    'schema_version = 3 # owned by team 1',
    '# former option',
    '# table note',
    '# additional note',
    '# trailing note',
  ])
    expect(text).toContain(comment)
  expect((await open(store)).settingsText).toBe(text)
})

for (const [key, value, old] of [
  [
    'dirs',
    '[] # keep Native',
    '# Shift: List of project-relative directories or individual Markdown files to map and maintain. [] disables project documentation.',
  ],
  [
    'max_pinned',
    '750 # custom limit',
    '# Shift: Combined character budget for pinned blocks (integer >= 1). Excess produces a remark. All pins still appear.',
  ],
] as const) {
  test(`the old ${key} hint is replaced once even if a previous startup already added the new hint`, async () => {
    const note = `${old} Team note.`
    const current = `# Shift: ${SETTING_KEYS.find(setting => setting.key === `docs.${key}`)?.about}`
    const setting = `${key} = ${value}`
    for (const hints of [[old], [old, current]]) {
      const source = ['schema_version = 3', old, '[docs]', note, ...hints, setting, ''].join('\r\n')
      const store = memoryStore(started({ [settingsPath]: source }))
      const next = (await open(store)).settingsText
      expect(next).toEndWith([old, '', '[docs]', note, current, setting, ''].join('\r\n'))
      expect((await open(store)).settingsText).toBe(next)
    }
  })
}

test('a project note inserted next to generated help survives once with the help at its setting', async () => {
  const store = memoryStore()
  const first = (await begin(store)).settingsText ?? ''
  const help = first.split('\n').find(line => line.startsWith('# Shift: true enables Shift'))
  store.files.set(settingsPath, first.replace('enabled = true', '# Shift: needed for delivery\nenabled = true'))
  const next = (await open(store)).settingsText ?? ''
  expect(next).toContain(`# Shift: needed for delivery\n${help}\nenabled = true`)
  expect(next.split(help ?? 'unexpected')).toHaveLength(2)
  expect((await open(store)).settingsText).toBe(next)
})

test('a retry imports the newly selected source after settings change during the map write', async () => {
  const source = '[files]\nshift = "docs/a.md"'
  const store = memoryStore({
    [settingsPath]: source,
    [`${ROOT}/docs/a.md`]: 'rules A',
    [`${ROOT}/docs/b.md`]: 'rules B',
    [`${R}/BOARD.md`]: BOARD,
    [`${R}/letter.md`]: LETTER,
    [`${R}/USER.md`]: '# Owner decisions\n\nnone',
  })
  const write = store.write
  store.write = async (path, text, expected) => {
    await write(path, text, expected)
    if (path === `${R}/SHIFT.md`) store.files.set(settingsPath, source.replace('a.md', 'b.md'))
  }
  expect((await open(store)).problem).toContain('Settings changed')
  store.write = write
  const between = await loadProject(store, ROOT)
  expect((await sessionFiles(between)).map(file => file.path)).not.toContain('.shift/SHIFT.md')
  const accepted = await acceptShift(between, {
    input: { letter: '.shift/letter.md', after: 'wait', review: 'no_changes_needed' },
    sessionId: 'session',
    at: 0,
  })
  if ('deny' in accepted) throw new Error(accepted.deny)
  expect((await readSaved(between, accepted.shift.dir)).files['SHIFT.md']).toBeUndefined()
  expect((await open(store)).problem).toBeNull()
  expect(store.files.get(`${R}/SHIFT.md`)).toBe('rules B')
  expect(store.files.get(settingsPath)).toContain('docs/b.md')
})

test('a restart finishes publishing the rules after the settings upgrade committed', async () => {
  const store = memoryStore({ [settingsPath]: '[files]\nshift = "docs/map.md"', [`${ROOT}/docs/map.md`]: 'saved rules' })
  const write = store.write
  store.write = async (path, text, expected) => {
    if (path === `${R}/SHIFT.md` && text === 'saved rules') throw new Error('interrupted')
    await write(path, text, expected)
  }
  expect((await open(store)).problem).toContain('interrupted')
  expect(store.files.get(settingsPath)).toContain('schema_version = 3')
  store.write = write
  expect((await open(store)).problem).toBeNull()
  expect(store.files.get(`${R}/SHIFT.md`)).toBe('saved rules')
})

test('progress estimates require explicit opt-in independently of early reminders', () => {
  expect(DEFAULT_SETTINGS.hints).toEqual({ soft: true, progress: false })
  expect(parseSettings('schema_version = 3\n[hints]\nsoft = false')).toMatchObject({
    settings: { hints: { soft: false, progress: false } },
  })
  expect(parseSettings('[hints]\nprogress = true')).toMatchObject({ settings: { hints: { soft: true, progress: true } } })
  expect(parseSettings('[hints]\nprogress = 50000')).toContain('true or false')
})

test('a start and an upgrade retain existing roots, disabled maps and implicit Managed defaults', async () => {
  for (const [source, dirs, shadow] of [
    [null, ['docs'], []],
    ['schema_version = 3', ['docs'], []],
    ['[docs]\ndirs = []', [], []],
    ['[docs]\ndirs = [".shift/docs"]\ntoc = true', ['.shift/docs'], []],
    ['[docs]\ndirs = []\nshadow = ["public"]', [], ['public']],
  ] as const) {
    const store = memoryStore({ [`${R}/BOARD.md`]: BOARD, ...(source === null ? {} : { [settingsPath]: source }) })
    const current = await loadProject(store, ROOT)
    await startProject(current, 'en', ['replacement'])
    expect(await store.read(settingsPath)).toBe(source)
    expect((await open(store)).settings.docs).toMatchObject({ dirs, shadow, toc: source?.includes('toc = true') ?? false })
  }
  const explicit = memoryStore({ [settingsPath]: '[docs]\ndirs = ["docs"] # keep' })
  expect((await begin(explicit)).settings.docs).toMatchObject({ dirs: ['docs'], shadow: [] })
  const commented = memoryStore({ [settingsPath]: 'schema_version = 3\r\n[docs] # keep\r\n# Notes\r\n' })
  const selected = await begin(commented)
  expect(selected.settings.docs).toMatchObject({ dirs: [], shadow: ['docs'] })
  expect(selected.settingsText).toContain('[docs] # keep\r\n')
  expect(selected.settingsText).toContain('# Notes')
})

test('startup updates only generated decision examples and respects explicitly selected files', async () => {
  const path = R + '/settings.toml'
  const original = '# Shift: Project-relative path to the owner Markdown file. Unset uses the project record store.'
  const store = memoryStore({
    ...started(),
    [path]: '[files]\n' + original + '\n# owner = ".shift/OWNER.md"\nowner = ".shift/OWNER.md" # custom\n',
    [R + '/OWNER.md']: '- First\n  Permanent',
  })
  const project = await loadProject(store, ROOT, undefined, undefined, 'start')
  expect(project.settingsText).not.toContain(original)
  expect(project.settingsText).toContain('# owner = ".shift/USER.md"')
  expect(project.settingsText).toContain('owner = ".shift/OWNER.md" # custom')
  expect(project.settings.files.owner).toBe('.shift/OWNER.md')
  expect((await sessionFiles(project)).find(row => row.path === '.shift/OWNER.md')?.text).toContain('First')
})
