import { expect, test } from 'bun:test'
import { atPlaces, EMPTY_BOARD } from '../src/layout'
import { readSaved, retention } from '../src/project/archive'
import { loadProject, startProject } from '../src/project/load'
import { DEFAULT_SETTINGS, parseSettings, SETTING_KEYS } from '../src/project/settings'
import { acceptShift } from '../src/shift/flows'
import { renderWork, unassistedInstructions } from '../src/texts/prompts'
import { startSession, TOOLS } from '../src/tools/registry'
import { BOARD, LETTER, R, ROOT } from './fixtures'
import { memoryStore, started } from './memory'

test('settings parse the keys, comments and tables; a missing key keeps its default', () => {
  expect(parseSettings('schema_version = 4')).toEqual({ settings: DEFAULT_SETTINGS, set: new Set() })
  expect(parseSettings('schema_version = 4\n# off here\nenabled = false  # for now\n')).toEqual({
    settings: { ...DEFAULT_SETTINGS, enabled: false },
    set: new Set(['enabled']),
  })
  expect(parseSettings("schema_version = 4\nknowledge = 'split'")).toMatchObject({ settings: { ...DEFAULT_SETTINGS, knowledge: 'split' } })
  expect(DEFAULT_SETTINGS.history).toEqual({ full: 1, brief: 9 })
  expect(parseSettings('schema_version = 4\ncommit = true')).toMatchObject({ settings: { ...DEFAULT_SETTINGS, commit: true } })
  expect(parseSettings('schema_version = 4\nknowledge = "a # b"')).toContain('`knowledge` is one of')
})

test('a wrong value, an unknown key or a broken line is named', () => {
  expect(parseSettings('schema_version = 4\nenabled = "no"')).toContain('`enabled` is true or false')
  expect(parseSettings('schema_version = 4\nenable = false')).toContain('unknown key `enable`')
  expect(parseSettings('schema_version = 4\n[hints]\nsoft = 3')).toContain('true or false')
  expect(parseSettings('enabled false')).toContain('line 1')
})

test('no file and no record is a project that has not started: off at the defaults, nothing written; a broken file disables Shift and says why', async () => {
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
  const off = await loadProject(memoryStore({ [`${R}/settings.toml`]: 'schema_version = 4\nenabled = false' }), ROOT)
  expect(off.settings.enabled).toBe(false)
  expect(off.set).toEqual(new Set(['enabled']))
  const broken = await loadProject(memoryStore({ [`${R}/settings.toml`]: 'schema_version = 4\nenabled = nope' }), ROOT)
  expect(broken.settings.enabled).toBe(false)
  expect(broken.problem).toContain('line 2')
  expect(broken.settingsText).toBe('schema_version = 4\nenabled = nope')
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
  const broken = await acceptShift(
    await loadProject(memoryStore({ ...files, [`${R}/settings.toml`]: 'schema_version = 4\nknowledge = "docs"' }), ROOT),
    call,
  )
  expect(broken).toEqual({ deny: expect.stringContaining('`knowledge` is one of') })

  const store = memoryStore({ ...files, [`${R}/settings.toml`]: 'schema_version = 4\nknowledge = "split"' })
  const project = await loadProject(store, ROOT)
  const accepted = await acceptShift(project, call)
  if ('deny' in accepted) throw new Error(accepted.deny)
  expect((await readSaved(project, accepted.shift.dir)).files['settings.toml']).toBe('schema_version = 4\nknowledge = "split"')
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
  expect(renderWork(work, null)).toBe(renderWork(work, 'local'))
  expect(renderWork(work, null)).not.toContain('ask')
  expect(renderWork(work, 'project')).toContain('Knowledge placement: project.')
  expect(renderWork(work, 'split')).toContain('decisions')
})
test('decisions retain their name after relocation: in refusals, the doctrine, the guide and the summarizer', async () => {
  const seed = {
    [`${R}/settings.toml`]: 'schema_version = 4\n[files]\nowner = "docs/USER.md"',
    [`${R}/letter.md`]: LETTER,
    [`${R}/BOARD.md`]: BOARD,
  }
  const call = {
    input: { letter: '.shift/letter.md', after: 'wait' as const, review: 'no_changes_needed' as const, about: 'a' },
    at: 0,
    sessionId: 's',
  }
  const project = await loadProject(memoryStore(seed), ROOT)
  expect(await acceptShift(project, call)).toEqual({ deny: expect.stringContaining('No decisions: create it') })
  const start = await startSession(project)
  expect(start.doctrine).toContain('`decisions` holds project-wide user rules.')
  expect(start.doctrine).not.toContain('.shift/USER.md')
  const guide = await TOOLS.find(tool => tool.name === 'shift_guide')?.run({}, {
    role: 'main',
    project: async () => project,
    status: async () => '',
  } as never)
  expect(guide && 'result' in guide && guide.result).not.toContain('.shift/USER.md')
  expect(unassistedInstructions()).toContain('shift_read(name="decisions")')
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
    docs: { ...DEFAULT_SETTINGS.docs, sources: ['docs'] },
    files: { ...DEFAULT_SETTINGS.files, glossary: 'GLOSSARY.md' },
  })
  expect(begun.settingsText).toContain('schema_version = 4')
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
  expect(begun.project.settingsText).toContain('schema_version = 4')
  expect(await raced.read(`${R}/BOARD.md`)).toBe(BOARD)
  expect(await raced.read(`${R}/USER.md`)).toBeNull()
  const other = memoryStore({ [`${R}/BOARD.md`]: BOARD })
  const already = await startProject(await loadProject(other, ROOT))
  expect(already).toEqual({ deny: expect.stringContaining('explicit upgrade') })
  expect(other.files.has(settingsPath)).toBe(false)
  expect(await other.read(`${R}/BOARD.md`)).toBe(BOARD)
  const foreign = memoryStore({ [`${R}/sessions/example`]: '' })
  expect(await startProject(await loadProject(foreign, ROOT))).toEqual({ deny: expect.stringContaining("the shift skill's") })
  expect(foreign.files.has(settingsPath)).toBe(false)
})

test('a settings file or a record identifies an existing project', async () => {
  const seeds: Record<string, string>[] = [
    { [settingsPath]: 'schema_version = 4\nenabled = false' },
    { [settingsPath]: 'schema_version = 4\nknowledge = "local"' },
    { [`${R}/BOARD.md`]: BOARD },
    // A key the generated file leaves commented is a choice even at the default path; a key this Shift does not know
    // is the owner's own file, and its problem is told.
    { [settingsPath]: 'schema_version = 4\n[files]\nowner = ".shift/USER.md"' },
    { [settingsPath]: 'schema_version = 4\nenabld = false' },
  ]
  for (const seed of seeds) expect((await loadProject(memoryStore(seed), ROOT)).started).toBe(true)
  expect((await loadProject(memoryStore({ [settingsPath]: 'schema_version = 4\nenabld = false' }), ROOT)).problem).toContain('enabld')
  // A folder named like a record is not one.
  expect((await loadProject(memoryStore({ [`${R}/BOARD.md/notes.txt`]: 'x' }), ROOT)).started).toBe(false)
})

test('a start refuses when the user turned Shift off since the project was loaded, and a failed board write is not a start', async () => {
  const off = memoryStore()
  const cold = await loadProject(off, ROOT)
  off.files.set(settingsPath, 'schema_version = 4\nenabled = false')
  expect(await startProject(cold)).toEqual({ deny: expect.stringContaining('enabled = false') })
  // Nothing was written for the refusal: not the settings, not the board, not the Git exclude.
  expect(off.files.get(settingsPath)).toBe('schema_version = 4\nenabled = false')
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
  expect((await open(failed)).settings.docs.sources).toEqual(['docs'])
  expect(await failed.read(`${R}/BOARD.md`)).toBe(EMPTY_BOARD)
  expect(failed.files.get(`${ROOT}/.git/info/exclude`)).toContain('.shift/')

  // A database left where the board should be is a project that runs without one: nothing is written for it.
  const remains = memoryStore({ [settingsPath]: 'schema_version = 4', [`${R}/history.db`]: '' }, false)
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
    return ++reads <= 2 ? null : 'schema_version = 4\nenabled = false\n'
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
      if (fault === 'owner') store.files.set(path, 'schema_version = 4\nenabled = false')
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
      expect(await store.read(settingsPath)).toBe('schema_version = 4\nenabled = false')
      continue
    }
    expect((await loadProject(store, ROOT)).started).toBe(false)
    expect(await startProject(await loadProject(store, ROOT), 'en', [])).toMatchObject({ created: true })
    expect((await open(store)).settings.docs).toMatchObject({ sources: [] })
  }
})

test('a project of its own without a board is not completed by a start, and settings that need the user stop it', async () => {
  const own: Record<string, string>[] = [
    // The owner put the owner record somewhere else.
    { [settingsPath]: 'schema_version = 4\n[files]\nowner = "rules.md"', [`${ROOT}/rules.md`]: 'none' },
    // File-backed records by the owner's choice.
    { [settingsPath]: 'schema_version = 4\ncommit = true' },
    // A database with a record in it.
    {
      [settingsPath]: 'schema_version = 4',
      [`${R}/history.db`]: JSON.stringify({ working: { 'letter.md': { revision: '1', text: LETTER } }, entries: [], waiting: {} }),
    },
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
    ["the user's choice", store => void store.files.set(settingsPath, 'schema_version = 4\ncommit = true')],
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
    else if (what === 'a record') expect(answer).toEqual({ deny: expect.stringContaining('explicit upgrade') })
    else expect(answer).toEqual({ project: expect.objectContaining({ started: true }), noBoard: true })
    expect(store.files.has(`${R}/BOARD.md`)).toBe(false)
    expect(store.files.has(`${ROOT}/.git/info/exclude`)).toBe(false)
    expect(store.files.get(settingsPath)).toBe(what === "the user's choice" ? 'schema_version = 4\ncommit = true' : undefined)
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
  expect(await created('schema_version = 2\nenabled = true\n')).toMatchObject({
    started: true,
    problem: expect.stringContaining('explicit upgrade'),
  })
  expect(await created('schema_version = 4\nenabled = false')).toMatchObject({ started: true, problem: null, settings: { enabled: false } })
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
  const source = 'schema_version = 4\nenabled = false\n[history]\nfull = 2\nbrief = 18'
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

test('progress estimates require explicit opt-in independently of early reminders', () => {
  expect(DEFAULT_SETTINGS.hints).toEqual({ soft: true, progress: false })
  expect(parseSettings('schema_version = 4\n[hints]\nsoft = false')).toMatchObject({
    settings: { hints: { soft: false, progress: false } },
  })
  expect(parseSettings('schema_version = 4\n[hints]\nprogress = true')).toMatchObject({
    settings: { hints: { soft: true, progress: true } },
  })
  expect(parseSettings('schema_version = 4\n[hints]\nprogress = 50000')).toContain('true or false')
})

test.each([
  'schema_version = 3\n[docs]\ndirs = []\nshadow = ["docs"]',
  'schema_version = 3\nenabled = false',
  'schema_version = 4\n[docs]\ndirs = []',
  'schema_version = 4\n[docs]\nshadow = []',
  'schema_version = 4\n[docs]\nsources = [".shift/docs"]',
  'schema_version = 4\n[unknown]',
  'schema_version = 5',
  'enabled = true',
  '',
])('incompatible settings stay untouched through startup and explicit initialization: %s', async text => {
  const store = memoryStore(started({ [settingsPath]: text, [ROOT + '/docs/example.md']: '# Example' }), false)
  const before = new Map(store.files)
  const writes: string[] = []
  store.write = async path => {
    writes.push(path)
  }
  store.archive = async (_, input) => {
    writes.push(input)
    throw Error('Unexpected archive request')
  }
  store.nativeRecords = true
  const project = await open(store)
  expect(project.problem).toBeTruthy()
  expect(project.settings.enabled).toBe(false)
  expect((await startSession(project)).tools).toEqual([])
  expect(await startProject(project)).toEqual({ deny: project.problem! })
  expect(writes).toEqual([])
  expect(store.files).toEqual(before)
})

test('current sparse settings are not rewritten on startup', async () => {
  for (const sources of [[], ['docs'], ['manual', 'guide.md']]) {
    const text = 'schema_version = 4\r\n# Keep this layout\r\n[docs]\r\nsources=' + JSON.stringify(sources)
    const store = memoryStore(started({ [settingsPath]: text }))
    expect((await open(store)).settings.docs.sources).toEqual(sources)
    expect(store.files.get(settingsPath)).toBe(text)
  }
})
