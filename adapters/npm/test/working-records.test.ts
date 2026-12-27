import { afterAll, beforeAll, expect, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmod, link, mkdir, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  acceptShift,
  acknowledgeWorkerWrite,
  acknowledgeWrite,
  afterToolRecords,
  beforeTool,
  changedRecords,
  contextSizes,
  currentMap,
  FRESH_LOOKS,
  initialMap,
  loadProject,
  type Looks,
  nativeContext,
  nativeShift,
  parseShiftInput,
  type Project,
  readMapped,
  readWorkerContext,
  type RecordCourier,
  registerShift,
  registerSub,
  resumeShift,
  sessionFiles,
  sessionSnapshot,
  settingsDocument,
  settleShift,
  SHADOW_PATH_ERROR,
  startProject,
  startSession,
  TOOLS,
} from '../../../core/src'
import { mechanismStatus, sourceInventory } from '../../../core/src/records/mechanisms'
import { agentName } from '../../../core/src/records/names'
import { saveSources, sourceReports } from '../../../core/src/records/sources'
import { prepareShift } from '../../../core/src/shift/preparation'
import { BOARD, EXPERIENCE_EDITS, LETTER } from '../../../core/test/data'
import { nodeStore, runArchive } from '../store'
import { historyRuntime } from './native-history'
import { cleanup, isolateWorkspace, outsideTerminalEnv, scratch } from './scratch'

let native: Awaited<ReturnType<typeof historyRuntime>>
beforeAll(isolateWorkspace)
beforeAll(async () => {
  native = await historyRuntime()
}, 60000)
afterAll(cleanup)

function project(root: string, actor = 'first') {
  return loadProject({ ...nodeStore, archive: async (dir, input) => native.run(dir, input) }, root, actor)
}
function main(project: () => Promise<Project>) {
  return { project, role: 'main' as const, level: 1 as const, loaded: async () => null, status: async () => '' }
}
async function edit(root: string, raw: Record<string, unknown>, actor = 'first') {
  const tool = TOOLS.find(t => t.name === (raw.action === undefined ? 'shift_read' : 'shift_record'))
  if (!tool) throw new Error('Missing working records tool')
  const result = await tool.run(
    raw,
    main(() => project(root, actor)),
  )
  if ('deny' in result) throw new Error(result.deny)
  return result.result
}
// A scratch project starts Shift the way an agent does: on the owner's word.
async function begin(root: string) {
  const tool = TOOLS.find(t => t.name === 'shift_start')
  if (!tool) throw new Error('Missing start tool')
  const result = await tool.run(
    {},
    main(() => project(root)),
  )
  if ('deny' in result) throw new Error(result.deny)
  return result.result
}
async function applyText(root: string, name: string, body: string) {
  const draft = JSON.parse(await edit(root, { action: 'checkout', name }))
  await writeFile(draft.path, body)
  await edit(root, { action: 'apply', name, revision: draft.revision })
  return draft
}
test('the staged archive and its CLI share records and reject unknown requests', async () => {
  const root = await scratch('archive-port')
  await mkdir(join(root, '.shift'))
  const id = native.seed(root, LETTER, BOARD)
  const request = { action: 'read', id }
  const saved = native.query(root, request)
  expect(saved).toMatchObject({ id, files: { board: BOARD } })
  expect(await native.run(root, JSON.stringify(request))).toBe(`${JSON.stringify(saved)}\n`)

  const input = JSON.stringify({ action: 'unknown' })
  const child = spawnSync('bun', [join(native.plugin, 'archive/cli.mjs'), join(root, '.shift/history.db')], { input, encoding: 'utf8' })
  expect(child.status).toBe(1)
  expect(child.stdout).toBe('')
  expect(child.stderr.trim()).toBe('unknown archive operation')
  await expect(native.run(root, input)).rejects.toThrow('unknown archive operation')
})

test('a fresh start publishes roots once and retries without turning defaults into explicit choices', async () => {
  for (const seed of [null, '', '  \n']) {
    const root = await scratch('start-roots')
    const path = join(root, '.shift/settings.toml')
    await mkdir(join(root, 'docs'))
    await writeFile(join(root, 'docs/manual.md'), '# Manual')
    if (seed !== null) {
      await mkdir(join(root, '.shift'))
      await writeFile(path, seed)
    }
    let attempts = 0
    let fail = seed !== null
    const store = {
      ...nodeStore,
      async write(file: string, text: string, expected?: string | null) {
        if (file === path && !fail && ++attempts > 1) throw Error('Second settings write')
        await nodeStore.write(file, text, expected)
      },
      async archive(dir: string, input: string) {
        if (fail && JSON.parse(input).action === 'working-write') throw Error('Interrupted start')
        return native.run(dir, input)
      },
    }
    const start = async () => startProject(await loadProject(store, root), 'en', [])
    if (fail) {
      expect(await start()).toMatchObject({ deny: expect.stringContaining('Interrupted start') })
      expect((await project(root)).started).toBe(false)
      expect(await readFile(path, 'utf8')).toBe(seed ?? '')
      fail = false
    }
    expect(await start()).toMatchObject({ created: true })
    expect(await start()).toMatchObject({ created: false })
    expect(attempts).toBe(1)
    const opened = await project(root)
    expect(opened.settings.docs).toMatchObject({ sources: [] })
    expect(JSON.stringify(await sessionFiles(opened))).not.toContain('docs/manual.md')
  }
}, 15000)

test('a losing starter cannot undo identical settings published by another starter', async () => {
  const root = await scratch('start-race')
  const path = join(root, '.shift/settings.toml')
  await mkdir(join(root, '.shift'))
  await writeFile(path, '')
  const publishing = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const loser = {
    ...nodeStore,
    async write(file: string, text: string, expected?: string | null) {
      if (file === path) {
        publishing.resolve()
        await resume.promise
      }
      return nodeStore.write(file, text, expected)
    },
  }
  const competing = startProject(await loadProject(loser, root), 'en', [])
  await publishing.promise
  const winner = {
    ...nodeStore,
    async archive(dir: string, input: string) {
      if (JSON.parse(input).action === 'working-write') {
        resume.resolve()
        expect(await competing).toHaveProperty('deny')
      }
      return native.run(dir, input)
    },
  }
  expect(await startProject(await loadProject(winner, root), 'en', [])).toMatchObject({ created: true })
  expect((await project(root)).settings.docs).toMatchObject({ sources: [] })
})

test('a fresh archive initializes the board and shared language rule together and respects revocation', async () => {
  const root = await scratch('owner-language')
  const first = await begin(root)
  const rule = 'Вести решения на языке пользователя до прямой отмены этого решения.'
  expect(first).toContain(rule)
  const records = await (await project(root)).working?.all()
  expect(records?.['board']).toBeDefined()
  expect(records?.['decisions']?.text).toContain(rule)
  expect((await readWorkerContext(await project(root)))?.text).toContain(rule)
  await applyText(root, 'decisions', 'none')
  expect(await begin(root)).not.toContain(rule)
  expect((await (await project(root)).working?.all())?.['decisions']?.text).toBe('none')
  expect(await readdir(join(root, '.shift'))).not.toContain('decisions')
})
test('fresh records survive a shift with the task workspace offline and no loose Markdown', async () => {
  const root = await scratch('working-records')
  await begin(root)
  await applyText(root, 'board', BOARD)
  await applyText(root, 'letter', LETTER)
  await applyText(root, 'decisions', 'none')
  await writeFile(join(root, '.shift/beads'), 'offline')
  const p = await project(root)
  const accepted = await acceptShift(p, {
    input: { after: 'wait', review: 'no_changes_needed' },
    sessionId: 'first',
    at: 1,
  })
  if (!('shift' in accepted)) throw new Error(accepted.deny)
  await settleShift(p, { shift: accepted.shift, before: 100, after: 1 })
  expect((await resumeShift(await project(root))).prompt).toContain('HOLD-THIS')
  expect((await readdir(join(root, '.shift'))).filter(n => n.endsWith('.md'))).toEqual([])
  expect(await readdir(join(root, '.shift/drafts'))).toEqual([])
  expect(await edit(root, { name: 'letter' }, 'other')).toContain('Record missing')
}, 15_000)
test('native snapshots are private, atomic and restorable without a waiting receipt', async () => {
  const root = await scratch('native-letter')
  await begin(root)
  await applyText(root, 'board', BOARD)
  await applyText(root, 'letter', LETTER)
  const first = await project(root)
  const saved = await nativeShift(first, 'first-cut')
  expect(saved?.id).toBeTruthy()
  expect(await nativeShift(await project(root), 'first-cut')).toBeUndefined()
  expect(await nativeShift(await project(root), 'next-cut')).toBeUndefined()
  expect(await nativeShift(await project(root, 'second'), 'first-cut')).toBeUndefined()
  expect(await nativeContext(await project(root, 'second'), saved)).toBeUndefined()
  expect(await nativeContext({ ...first, deliveryKey: 'another-branch' }, saved)).toBeUndefined()
  expect(await nativeContext(first, saved)).toContain('HOLD-THIS')
  expect(native.query(root, { action: 'waiting', session: 'first' })).toBe('')
  const resume = await resumeShift(await project(root, 'new'))
  expect(resume.restored).toBe(saved?.id)
  expect(resume.prompt).toContain('HOLD-THIS')
  expect(resume.waiting).toBeUndefined()
  await applyText(root, 'letter', LETTER.replace('HOLD-THIS', 'HOLD-LATER'))
  expect(await nativeContext(first, saved)).toBeUndefined()
  expect(await nativeShift(await project(root), 'first-cut')).toBeUndefined()
  const second = await nativeShift(await project(root), 'later-cut')
  expect(second?.id).not.toBe(saved?.id)
  expect(await nativeContext(await project(root), second)).toContain('HOLD-LATER')
  const stale = await project(root)
  await stale.working?.all()
  await applyText(root, 'board', BOARD + '\n- Revised')
  expect(await nativeContext(stale, second)).toBeUndefined()
  await applyText(root, 'letter', LETTER)
  const next = await project(root)
  const chosen = await acceptShift(next, { input: { after: 'wait', review: 'updated' }, at: 7, sessionId: 'first' })
  if ('deny' in chosen) throw Error(chosen.deny)
  expect(await nativeShift(await project(root), 'pending-cut')).toBeUndefined()
  await settleShift(next, { shift: chosen.shift, before: 90, after: 10 })
  await applyText(root, 'letter', LETTER.replace('HOLD-THIS', 'edit'))
  expect(await nativeShift(await project(root), 'wait-cut')).toBeUndefined()
  expect((await resumeShift(await project(root))).waiting).toBe(chosen.shift.dir)
}, 15000)

test('another chat rotating out a native snapshot cannot reuse its letter as a new step', async () => {
  const root = await scratch('native-rotation')
  await begin(root)
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[history]\nfull=1\nbrief=0\n')
  await applyText(root, 'board', BOARD)
  await applyText(root, 'letter', LETTER)
  const save = (actor: string, cut: string) => project(root, actor).then(p => nativeShift(p, cut))
  const first = await save('first', 'a')
  expect(first?.id).toBeTruthy()
  await edit(root, { name: 'letter', action: 'replace', revision: 'new', lines: 'all', replacement: LETTER }, 'second')
  const second = await save('second', 'b')
  expect(second?.id).toBeTruthy()
  expect(native.query(root, { action: 'list' })).toMatchObject([{ id: second?.id }])
  expect(await save('first', 'c')).toBeUndefined()
  expect(native.query(root, { action: 'letter-state', session: 'first' })).toBe('unknown')
  await applyText(root, 'letter', LETTER.replace('HOLD-THIS', 'after rotation'))
  expect(await save('first', 'a')).toBeUndefined()
  expect((await save('first', 'd'))?.id).toBeTruthy()
}, 15000)

test('omitting the letter uses the active chat even when another chat saved more recently', async () => {
  const root = await scratch('private-letters')
  await begin(root)
  await applyText(root, 'board', BOARD)
  const input = parseShiftInput({ after: 'wait', review: 'updated' })
  if (typeof input === 'string') throw Error(input)
  for (const actor of ['first', 'second']) {
    await edit(
      root,
      { action: 'replace', name: 'letter', revision: 'new', lines: 'all', replacement: LETTER.replace('HOLD-THIS', actor) },
      actor,
    )
  }
  for (const actor of ['first', 'second']) {
    const p = await project(root, actor)
    const accepted = await acceptShift(p, { input, sessionId: actor, at: 1 })
    if ('deny' in accepted) throw Error(accepted.deny)
    expect(accepted.shift.hold).toBe(actor)
    await settleShift(p, { shift: accepted.shift, before: 100, after: 1 })
  }
})

test('retired storage switches fail before any startup writes', async () => {
  const root = await scratch('no-file-store')
  await mkdir(join(root, '.shift'))
  for (const setting of ['commit = true', 'commit = false', '[files]\nowner = "rules.md"', '[files]\nglossary = "glossary.md"']) {
    await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n' + setting)
    const p = await project(root)
    expect(p.problem).toContain('unknown key')
    expect((await startSession(p)).tools).toEqual([])
    expect(await readdir(join(root, '.shift'))).toEqual(['settings.toml'])
  }
})
test('a missing selection explains how to create a record and leaves all targets untouched', async () => {
  const root = await scratch('new-knowledge')
  await begin(root)
  const name = 'experience:batch-network'
  const replacement =
    '---\nkind: experience\nabout: Interrupted batches\n---\n# Batches\n## Response lost\n### Retry\n**Why.** The request may have succeeded.\n**Do.** Check its receipt before retrying.\n'
  const target = { name, replacement, revision: 'new' }
  const create = { action: 'replace', ...target }
  const board = await edit(root, { name: 'board' })
  const other = { name: 'board', revision: board.split('\n')[0], lines: 'all', replacement: BOARD }
  for (const request of [create, { action: 'replace', targets: [other, target] }]) {
    await expect(edit(root, request)).rejects.toThrow('revision="new", lines="all" and replacement')
    expect(await edit(root, { name: 'board' })).toBe(board)
    expect(await edit(root, { action: 'list', name })).toBe(name + ' new')
  }
  const saved = await edit(root, { ...create, lines: 'all' })
  const revision = saved.split(/\s+/)[1]
  expect(await edit(root, { name })).toBe(revision + '\n' + replacement)
  expect((await (await project(root)).working?.all())?.[name]?.text).toBe(replacement)
  await expect(edit(root, { ...create, revision })).rejects.toThrow('Choose lines')
})

test('line edits use the observed revision, return a receipt and validate the complete record', async () => {
  const root = await scratch('working-lines')
  await begin(root)
  const name = 'letter'
  const replace = { action: 'replace', name, lines: 'all', replacement: LETTER, revision: 'new' }
  const receipt = await edit(root, replace)
  expect(receipt).toMatch(/^letter r-[\da-f]+$/)
  expect(await edit(root, { action: 'list' })).toContain(receipt)
  const revision = receipt.slice(name.length + 1)
  const read = { name }
  expect(await edit(root, { ...read, numbered: true })).toContain(`${revision}\n1 | ## Where I am\n2 | fixing tests`)
  await expect(edit(root, replace)).rejects.toThrow('changed')
  const change = { ...replace, revision, lines: '2-4', replacement: 'Testing.\n## Next\nCheck the result.' }
  await expect(edit(root, { ...change, find: 'fixing tests' })).rejects.toThrow('without find')
  await expect(edit(root, { ...change, section: 'Next' })).rejects.toThrow('without find')
  await expect(edit(root, { ...change, replacement: '' })).rejects.toThrow('Next')
  const saved = await edit(root, change)
  expect(saved).toMatch(/^letter r-[\da-f]+$/)
  await expect(edit(root, change)).rejects.toThrow('changed')
  await expect(edit(root, { ...replace, revision })).rejects.toThrow('changed')
  const next = LETTER.replace(/fixing tests[\s\S]*?plugin test/, change.replacement)
  expect(await edit(root, read)).toBe(`${saved.slice(name.length + 1)}\n${next}`)
  expect(await edit(root, read, 'other')).toContain('Record missing')
}, 15000)

test('short record revisions round-trip through reads, writes and batches without changing the archive', async () => {
  const root = await scratch('short-revisions')
  await mkdir(join(root, '.shift'))
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4')
  let revision = ''
  for (let i = 1; i <= 12; i++) {
    const saved = native.query<{ board: { revision: string } }>(root, {
      action: 'working-write',
      changes: { board: { revision, text: BOARD.replace('none', 'Task ' + i) } },
    })
    revision = saved.board.revision
  }
  expect(revision).toBe('r-000000000000000c')
  const letter = { name: 'letter', revision: 'new', lines: 'all', replacement: LETTER }
  expect(await edit(root, { action: 'replace', ...letter })).toBe('letter r-d')
  const board = { name: 'board', revision: 'r-c', lines: '4', replacement: 'Updated' }
  expect(await edit(root, { action: 'list' })).toContain('board r-c\nletter r-d')
  expect(await edit(root, { action: 'list', name: 'letter' })).toBe('letter r-d')
  const reads = [
    { name: 'board', numbered: true },
    { name: 'letter', section: 'Next' },
  ]
  const before = await edit(root, { reads })
  expect(before).toContain('r-c\n1 | ## Goal')
  expect(before).toContain('r-d\n## Next')

  const typo = { ...letter, revision: 'r-0000000000000000d', replacement: LETTER.replace('fixing tests', 'Changed') }
  await expect(edit(root, { action: 'replace', ...typo })).rejects.toThrow(/Invalid record revision.*shift_read.*letter/)
  await expect(edit(root, { action: 'replace', ...board, revision: 'r-0000000000000000c' })).rejects.toThrow('Invalid record revision')
  expect(await edit(root, { reads })).toBe(before)
  const result = await edit(root, { action: 'replace', targets: [typo, board] })
  expect(result).toContain('1 updated, 1 failed')
  expect(result).toMatch(/ERROR \[1\] letter: .*Invalid record revision/)
  expect(result).toContain('board r-e')
  expect(await edit(root, { name: 'letter' })).toBe('r-d\n' + LETTER)
  for (const stale of ['r-c', revision]) {
    await expect(edit(root, { action: 'replace', ...board, revision: stale })).rejects.toThrow('Record changed')
  }
  expect(await edit(root, { action: 'replace', ...typo, revision: 'r-000000000000000d' })).toBe('letter r-f')
  const records = await (await project(root)).working!.all()
  expect(records.board).toMatchObject({ revision: 'r-000000000000000e', text: BOARD.replace('none', 'Updated') })
  expect(records.letter).toMatchObject({ revision: 'r-000000000000000f', text: typo.replacement })
}, 15000)

test('drafts keep their own base revision and original path across edits', async () => {
  const root = await scratch('draft-revisions')
  await begin(root)
  const name = 'experience:edits'
  const draft = async () => JSON.parse(await edit(root, { action: 'checkout', name }))
  const list = async () => JSON.parse(await edit(root, { action: 'drafts', name }))
  const first = await draft()
  expect(await list()).toEqual({ new: first.path })
  await writeFile(first.path, EXPERIENCE_EDITS)
  await edit(root, { action: 'apply', name, revision: 'new' })
  const old = await draft()
  expect(old.revision).toMatch(/^r-[1-9a-f][0-9a-f]*$/)
  await writeFile(old.path, EXPERIENCE_EDITS + '\n')
  const saved = await edit(root, { action: 'replace', name, revision: old.revision, find: 'twice', replacement: 'again' })
  const current = await draft()
  expect(saved).toStartWith(name + ' ' + current.revision)
  expect(await list()).toEqual({ [old.revision]: old.path, [current.revision]: current.path })
  const recovery = old.path.replace(/\.md$/, '.recovery-' + crypto.randomUUID() + '.md')
  await writeFile(recovery, 'Interrupted cleanup')
  const listing = await list()
  const key = Object.keys(listing).find(base => base.includes('.recovery-'))!
  expect(listing[key]).toBe(recovery)
  await expect(edit(root, { action: 'discard', name, revision: key })).rejects.toThrow('Invalid draft revision')
  for (const action of ['apply', 'discard']) {
    await expect(edit(root, { action, name, revision: 'r-0d' })).rejects.toThrow(/Invalid draft revision.*drafts/)
  }
  await expect(edit(root, { action: 'apply', name, revision: old.revision })).rejects.toThrow('changed')
  await edit(root, { action: 'discard', name, revision: old.revision })
  expect(await list()).toEqual({ [current.revision]: current.path, [key]: recovery })
  await edit(root, { action: 'apply', name, revision: current.revision })
  expect(await list()).toEqual({ [key]: recovery })
  expect(await readFile(recovery, 'utf8')).toBe('Interrupted cleanup')
  await expect(edit(root, { action: 'delete', name, revision: old.revision })).rejects.toThrow('changed')
  await edit(root, { action: 'delete', name, revision: current.revision })
  expect(await edit(root, { action: 'list', name })).toBe(name + ' new')
}, 15000)

test('a start keeps the private records out of git even when the settings file is already there', async () => {
  const root = await scratch('start-git')
  execFileSync('git', ['init', '-q', root])
  await mkdir(join(root, '.shift'))
  // What an earlier version wrote by itself: the settings need no migration, so nothing else would check the exclusion.
  const document = settingsDocument('', true)
  if (typeof document === 'string') throw new Error(document)
  await writeFile(join(root, '.shift/settings.toml'), document.next)
  await startSession(await project(root))
  expect(execFileSync('git', ['-C', root, 'status', '--porcelain', '--untracked-files=all']).toString()).toBe('')
  expect(spawnSync('git', ['-C', root, 'check-ignore', '-q', '.shift/history.db']).status).toBe(0)
})

test('a start decides on the project as it is, not on a view a caller still holds', async () => {
  const root = await scratch('start-stale')
  await begin(root)
  const stale = await project(root)
  // The caller read the board through this project: its view is warm.
  expect(await stale.store.read(join(root, '.shift/board'))).toContain('none')
  await rm(join(root, '.shift'), { recursive: true, force: true })
  const tool = TOOLS.find(t => t.name === 'shift_start')
  if (!tool) throw new Error('Missing start tool')
  const result = await tool.run(
    {},
    main(async () => stale),
  )
  if ('deny' in result) throw new Error(result.deny)
  expect(result.result).toContain('Shift is started')
  expect(await (await project(root)).store.read(join(root, '.shift/board'))).toContain('none')
})

test('a board in a folder that cannot be listed is still a board', async () => {
  const root = await scratch('start-unlistable')
  await mkdir(join(root, '.shift'))
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4')
  await writeFile(join(root, '.shift/board'), BOARD)
  // Searchable, not listable: the board can be opened by its name.
  await chmod(join(root, '.shift'), 0o311)
  try {
    const tool = TOOLS.find(t => t.name === 'shift_start')
    if (!tool) throw new Error('Missing start tool')
    const result = await tool.run(
      {},
      main(() => project(root)),
    )
    if ('deny' in result) throw new Error(result.deny)
    expect(result.result).toContain('already running')
    expect(await readFile(join(root, '.shift/board'), 'utf8')).toBe(BOARD)
  } finally {
    await chmod(join(root, '.shift'), 0o755)
  }
})

test('loose Markdown never replaces a missing or deleted SQLite record', async () => {
  const root = await scratch('memory-only')
  await begin(root)
  await mkdir(join(root, '.shift/knowledge'))
  await writeFile(join(root, '.shift/knowledge/experience-edits.md'), EXPERIENCE_EDITS)
  await writeFile(join(root, '.shift/glossary'), '## Loose\nMeans: ignored')
  await writeFile(join(root, 'GLOSSARY.md'), '## External\nMeans: ignored')
  expect(await edit(root, { name: 'glossary' })).toContain('Record missing')
  const name = 'experience:edits'
  expect(await edit(root, { name })).toContain('Record missing')
  await applyText(root, name, EXPERIENCE_EDITS)
  const revision = (await edit(root, { name })).split('\n')[0]
  await edit(root, { action: 'delete', name, revision })
  expect(await edit(root, { name })).toContain('Record missing')
  expect(await readFile(join(root, '.shift/knowledge/experience-edits.md'), 'utf8')).toBe(EXPERIENCE_EDITS)
})
test('apply reports the saved revision and preserves an edit made during cleanup', async () => {
  const root = await scratch('draft-cleanup')
  await begin(root)
  const name = 'board'
  const draft = JSON.parse(await edit(root, { action: 'checkout', name }))
  await writeFile(draft.path, BOARD)
  const tool = TOOLS.find(t => t.name === 'shift_record')
  if (!tool) throw new Error('Missing working records tool')
  const store = {
    ...nodeStore,
    archive: async (dir: string, input: string) => {
      if (input && JSON.parse(input).action === 'draft-remove') await writeFile(draft.path, `${BOARD}\n`)
      return native.run(dir, input)
    },
  }
  const result = await tool.run(
    { action: 'apply', name, revision: draft.revision },
    main(() => loadProject(store, root, 'first')),
  )
  if ('deny' in result) throw new Error(result.deny)
  const read = await edit(root, { name })
  expect(result.result).toContain(`board ${read.split('\n')[0]}`)
  expect(result.result).toContain('The record was saved')
  expect(await readFile(draft.path, 'utf8')).toBe(`${BOARD}\n`)
})

test('numbered document edits share a revision with the workspace, keep CRLF and do not leak a new token on conflict', async () => {
  const root = await scratch('versioned-docs')
  const path = 'docs/edit.md'
  await mkdir(join(root, 'docs'))
  await begin(root)
  const source = '# Guide\r\n\r\n## Rules\r\nfirst\r\nsecond\r\n## Other\r\nend\r\n'
  await writeFile(join(root, path), source)
  const tool = TOOLS.find(t => t.name === 'shift_read')
  if (!tool) throw Error('missing read tool')
  const open = async (role: 'main' | 'worker' = 'main') => {
    const response = await tool.run({ path, numbered: true, section: 'Rules' }, { project: () => project(root), role })
    if ('deny' in response) throw Error(response.deny)
    return response.result
  }
  const worker = await open('worker')
  expect(worker).toBe('3 | ## Rules\r\n4 | first\r\n5 | second\r\n')
  expect(await readdir(join(root, '.shift'))).not.toContain('documents.db')
  const read = await open()
  const revision = read.split('\n')[0]
  expect(read).toBe(`${revision}\n${worker}`)
  const command = { action: 'replace', path, revision, lines: '4-5', replacement: 'next\nlast' }
  const result = await edit(root, command)
  expect(result.split('\n')[0]).toMatch(/^docs\/edit\.md d-[a-f0-9-]+$/)
  expect(await readFile(join(root, path), 'utf8')).toBe(source.replace('first\r\nsecond', 'next\r\nlast'))
  const latest = (await open()).split('\n')[0]
  expect(result.split('\n')[0]).toBe(`${path} ${latest}`)
  expect(result).toContain('~1a Guide → Rules')
  await writeFile(join(root, path), `${source}Independent change.`)
  await expect(edit(root, { ...command, revision: latest })).rejects.toThrow(
    /^Error: Revision conflict: reread the whole document[^\n]*needed\.$/,
  )
  expect(await readFile(join(root, path), 'utf8')).toBe(`${source}Independent change.`)
  for (const invalid of ['docs/../secret.md', '.shift/board', 'unmapped.md', '/outside.md'])
    await expect(edit(root, { ...command, path: invalid })).rejects.toThrow('Choose a visible Shadow Docs path.')
}, 15000)

test('reconciling a document conflict leaves the main and each worker their own notice', async () => {
  const root = await scratch('document-observers')
  const path = 'docs/rules.md'
  await mkdir(join(root, 'docs'))
  await begin(root)
  await writeFile(join(root, path), '# Guide\n\n## Rules\nFirst.\n')
  const main = await project(root)
  const baseline = await initialMap(main, await sessionSnapshot(main))
  const workers = await Promise.all(['left', 'right'].map(async id => (await readWorkerContext(await project(root, id)))?.watch))
  const read = TOOLS.find(t => t.name === 'shift_read')
  if (!read) throw Error('missing read tool')
  const opened = await read.run({ path, numbered: true }, { project: () => project(root), role: 'main' })
  if ('deny' in opened) throw Error(opened.deny)
  const revision = opened.result.split('\n')[0]
  await writeFile(join(root, path), '# Guide\n\n## Rules\nIndependent change.\n')
  await expect(edit(root, { action: 'replace', path, lines: '4', replacement: 'Stale.', revision })).rejects.toThrow('Revision conflict')
  const next = await currentMap(await project(root), baseline)
  expect(next.note).toContain(path)
  expect(next.note).toContain('Rules')
  expect(next.note).not.toMatch(/Independent change|d-[0-9a-f]{8}-/)
  expect((await currentMap(await project(root), next.prints)).note).toBe('')
  for (const [i, id] of ['left', 'right'].entries()) {
    const worker = await project(root, id)
    const update = await readWorkerContext(worker, workers[i])
    expect(update?.notice).toContain('~ docs/rules.md — Guide → Rules')
    expect(update?.notice).not.toMatch(/Independent change|d-[0-9a-f]{8}-/)
    expect((await readWorkerContext(worker, update?.watch))?.notice).toBe('')
  }
}, 15000)

test.skipIf(process.platform === 'win32')(
  'a worker skips a mapped alias of a private record and can still read an ordinary alias',
  async () => {
    const root = await scratch('worker-links')
    await mkdir(join(root, 'docs'))
    await mkdir(join(root, '.shift'))
    await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["docs"]\n[files]\nalways = ["extra.md"]\n')
    await writeFile(join(root, 'docs/confidential.md'), '# Data\n\n## Private details\n')
    await symlink('docs/confidential.md', join(root, 'extra.md'))
    await writeFile(join(root, '.shift/board'), '# Board\n## Private heading\n\n> [!IMPORTANT]\n> Private usage of sensitive.ts')
    await writeFile(join(root, 'guide.md'), '# Guide\n\n## Public heading\n')
    await symlink('../.shift/board', join(root, 'docs/alias.md'))
    await writeFile(join(root, 'docs/ok.md'), '# Public heading')
    const p = await project(root)
    await sessionFiles(p)
    const worker = await readWorkerContext(p)
    expect(worker?.text).toContain('ok.md')
    expect(worker?.text).not.toMatch(/Private details|alias\.md|sensitive\.ts/)
    expect(worker?.watch?.files['docs/alias.md']).toBeUndefined()
    const run = async (name: string, path: string) => {
      const tool = TOOLS.find(entry => entry.name === name)
      if (!tool) throw Error(name)
      return tool.run({ path, file: path }, { project: async () => p, role: 'worker' })
    }
    expect(await run('shift_read', 'docs/confidential.md')).toHaveProperty('deny')
    expect(await run('shift_read', 'docs/alias.md')).toHaveProperty('deny')
    expect(await run('doc_outline', 'docs/alias.md')).toHaveProperty('deny')
    expect(await run('shift_read', 'docs/ok.md')).toHaveProperty('result')
    expect(JSON.stringify(await run('docs_mentioning', 'sensitive.ts'))).not.toContain('alias.md')
  },
)

test('explicitly mapped hidden folders support edits without reclassifying file-backed knowledge', async () => {
  const repo = await scratch('hidden-docs')
  execFileSync('git', ['init', '--quiet', repo])
  const root = join(repo, 'app')
  for (const dir of ['.shift/knowledge', '.github']) await mkdir(join(root, dir), { recursive: true })
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = [".github"]\n')
  const knowledge = '.shift/knowledge/experience-edits.md'
  const path = '.github/CONTRIBUTING.md'
  await writeFile(join(root, knowledge), '# Traps\n')
  await writeFile(join(root, path), '# Guide\n')
  const tool = TOOLS.find(t => t.name === 'shift_read')
  if (!tool) throw Error('missing read tool')
  const open = (file: string) => tool.run({ path: file, numbered: true }, { project: () => project(root), role: 'main' })
  expect(await open(knowledge)).toHaveProperty('deny')
  await expect(
    edit(root, { action: 'replace', path: knowledge, lines: 'all', revision: 'unused', replacement: 'invalid' }),
  ).rejects.toThrow('visible Shadow Docs path')
  const read = await open(path)
  if ('deny' in read) throw Error(read.deny)
  await edit(root, { action: 'replace', path, lines: '1', revision: read.result.split('\n')[0], replacement: '# Updated' })
  expect(await readFile(join(root, path), 'utf8')).toBe('# Updated\n')
  for (const file of ['documents.db', 'documents.db-lock']) execFileSync('git', ['check-ignore', '-q', `.shift/${file}`], { cwd: root })
})

test('private knowledge directories cannot become document sources', async () => {
  const root = await scratch('nested-knowledge')
  await mkdir(join(root, '.shift/knowledge/sub'), { recursive: true })
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=[".shift/knowledge"]\n')
  const p = await project(root)
  expect(p.problem).toContain('outside .git and .shift')
  expect(await sessionFiles(p)).toEqual([])
})

const mechanism =
  '---\nkind: mechanism\nabout: Why retries stop\n---\n# Delivery\n## Entry points\n- `src.ts` — deliver\n## Flow\nA receipt stops retries.\n## Verification\nRetry twice. Expect one receipt.\n'
const mechanismName = 'mechanism:delivery'
const mechanismPath = '.shift/knowledge/mechanism-delivery.md'
async function readMechanism(root: string, extra: Record<string, unknown> = {}, worker = false) {
  const tool = TOOLS.find(t => t.name === 'shift_read')
  if (!tool) throw Error('missing shift_read')
  const result = await tool.run(
    { name: mechanismName, ...extra },
    {
      project: () => project(root),
      subagent: worker,
      role: 'main',
    },
  )
  if ('deny' in result) throw Error(result.deny)
  return result.result
}

test('mechanism names must be usable in the map and by verification before a record is created', async () => {
  const root = await scratch('mechanism-name')
  await begin(root)
  for (const suffix of ['', 'a:b', 'a`b']) {
    const name = `mechanism:${suffix}`
    await expect(edit(root, { action: 'replace', name, revision: 'new', lines: 'all', replacement: mechanism })).rejects.toThrow()
    await expect(edit(root, { action: 'inspect', name })).rejects.toThrow('Shift name')
    expect((await (await project(root)).working?.all())?.[`knowledge/mechanism-${suffix}.md`]).toBeUndefined()
  }
})

test('mechanism verification fences both the record and actual sources across branches', async () => {
  const root = await scratch('mechanism')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'first')
  const source = join(root, 'src.ts')
  await writeFile(source, 'a')
  git('add', 'src.ts')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'first')
  await begin(root)
  const name = mechanismName
  const save = (text: string, revision = 'new') => edit(root, { action: 'replace', name, revision, lines: 'all', replacement: text })
  const inspect = async () => (await edit(root, { action: 'inspect', name })).split('\n')[0] ?? ''
  const confirm = (revision: string) => edit(root, { action: 'confirm', name, revision })
  const version = (await save(mechanism)).split(/\s+/)[1] ?? ''
  expect(await readMechanism(root)).toContain('Unverified')
  const token = await inspect()
  await writeFile(source, 'b')
  await expect(confirm(token)).rejects.toThrow('changed')
  await writeFile(source, 'a')
  await confirm(await inspect())
  expect(await readMechanism(root)).toBe(version + '\n' + mechanism)
  const legacy = await sourceInventory(await project(root), 'src.ts')
  expect(legacy.map(row => [row.path, row.state])).toEqual([[mechanismPath, 'match']])
  git('switch', '-qc', 'other')
  expect(await readMechanism(root)).toBe(version + '\n' + mechanism)
  await writeFile(source, 'c')
  expect(await readMechanism(root, { section: 'Flow' }, true)).toContain('Changed: src.ts')
  expect(await readMechanism(root, { numbered: true })).toStartWith(version + '\n1 | ---')
  expect(await readMechanism(root)).toContain('Changed: src.ts')
  await confirm(await inspect())
  expect(await readMechanism(root)).toBe(version + '\n' + mechanism)
  const old = await inspect()
  await save(mechanism.replace('one receipt', 'one acknowledgement'), version)
  await expect(confirm(old)).rejects.toThrow('changed')
  expect(await readMechanism(root)).toContain('Unverified')
  await confirm(await inspect())
  await rm(source)
  expect(await readMechanism(root)).toContain('Unavailable: src.ts')
  await symlink(join(root, '.shift/history.db'), source)
  await expect(inspect()).rejects.toThrow('linked')
}, 20000)

test('preparation distinguishes unmeasured mechanism sources from checked paths', async () => {
  const { prepareShift } = await import('../../../core/src/shift/preparation')
  const root = await scratch('unmeasured-sources')
  await begin(root)
  const save = async (name: string, path: string) => {
    const text = mechanism.replace('src.ts', path)
    await writeFile(join(root, path), 'A')
    const saved = await edit(root, { action: 'replace', name, revision: 'new', lines: 'all', replacement: text })
    const revision = (await edit(root, { action: 'inspect', name })).split('\n')[0]
    await edit(root, { action: 'confirm', name, revision })
    return saved.split(/\s+/)[1]
  }
  const revision = await save(mechanismName, 'src.ts')
  await edit(root, {
    action: 'replace',
    name: mechanismName,
    revision,
    lines: 'all',
    replacement: mechanism.replace('Retry twice', 'Retry three times'),
  })
  await rm(join(root, 'src.ts'))
  const unchecked = await prepareShift(await project(root))
  expect(unchecked).toContain('Unmeasured source paths: 1')
  expect(unchecked).not.toContain('0 changed, 0 unavailable')
  await save('mechanism:other', 'other.ts')
  await writeFile(join(root, 'other.ts'), 'B')
  const mixed = await prepareShift(await project(root))
  expect(mixed).toContain('Unmeasured source paths: 1')
  expect(mixed).toContain('Measured sources only: 1 changed, 0 unavailable')
}, 10000)

test('record reads preserve whole sections and absolute lines, section writes are atomic', async () => {
  const root = await scratch('record-sections')
  await begin(root)
  const name = 'letter'
  const list = { action: 'list', name }
  expect(await edit(root, list)).toBe(`${name} new`)
  const text = LETTER.replace('HOLD-THIS', '### Nested\nHOLD-THIS').replaceAll('\n', '\r\n')
  const create = await edit(root, { action: 'replace', name, lines: 'all', replacement: text, revision: 'new' })
  const revision = create.split(/\s+/)[1]
  expect(await edit(root, list)).toEqual(create)
  const reads = [
    { name, section: 'Hold' },
    { name: 'board', section: 'Goal' },
  ]
  const batch = await edit(root, { reads })
  expect(batch).toStartWith(`--- [1/2] letter → Hold ---\n${revision}\n## Hold\r\n`)
  expect(batch).toContain('\n\n--- [2/2] board → Goal ---\nr-')
  expect(batch).toContain('HOLD-THIS')
  expect(batch).toContain('## Goal')
  expect(batch).not.toContain('## Current focus')
  await expect(edit(root, { reads: [...reads, { name: 'board', action: 'delete' }] })).rejects.toThrow('Each read')
  const read = { name }
  expect(await edit(root, { ...read, section: 'Hold' })).toBe(`${revision}\n## Hold\r\n### Nested\r\nHOLD-THIS`)
  expect(await edit(root, { ...read, sections: ['Nested', 'Next', 'Hold', 'Next'], numbered: true })).toBe(
    `${revision}\n--- [1/2] Next ---\n3 | ## Next\r\n4 | claude plugin test\r\n\n--- [2/2] Hold ---\n7 | ## Hold\r\n8 | ### Nested\r\n9 | HOLD-THIS`,
  )
  expect(await edit(root, { ...read, sections: ['Nested', 'Hold'] })).toBe(await edit(root, { ...read, section: 'Hold' }))
  await expect(edit(root, { ...read, section: 'Absent' })).rejects.toThrow('ambiguous')
  const patch = (...edits: object[]) => edit(root, { action: 'replace', name, revision, edits })
  const next = { section: 'Next', replacement: 'Verify output.' }
  await expect(patch(next, { section: 'Hold', replacement: 'overwrite' })).rejects.toThrow('nested')
  await expect(patch(next, next)).rejects.toThrow('only once')
  await expect(patch(next, { section: 'Unverified', replacement: '' })).rejects.toThrow('empty')
  await expect(patch(next, { section: 'Nested', append: '## Lost' })).rejects.toThrow('headings')
  expect(await edit(root, read)).toBe(`${revision}\n${text}`)
  const updated = await patch(next, { section: 'Nested', append: 'Another line.' })
  expect(await edit(root, read)).toBe(
    `${updated.split(/\s+/)[1]}\n${text.replace('claude plugin test', 'Verify output.')}\r\nAnother line.`,
  )
  await expect(patch(next)).rejects.toThrow('changed')
}, 15000)

test('a document batch reads numbered topics and commits only a whole valid edit at its revision', async () => {
  const root = await scratch('batch-docs')
  const path = 'docs/topics.md'
  await mkdir(join(root, 'docs'))
  await begin(root)
  const source = '## One\n<!-- shift:summary Start here. -->\nold\n## Two\nkeep\n'
  await writeFile(join(root, path), source)
  const tool = TOOLS.find(t => t.name === 'shift_read')
  if (!tool) throw Error('missing read tool')
  const reads = [
    { path, section: 'One', numbered: true },
    { path, section: 'Two' },
  ]
  const response = await tool.run({ reads }, { project: () => project(root), role: 'main' })
  if ('deny' in response) throw Error(response.deny)
  const revision = response.result.split('\n')[1]
  expect(revision).toMatch(/^d-/)
  expect(response.result).toContain('3 | old')
  expect(response.result).toStartWith('--- [1/2] docs/topics.md → One ---\n')
  expect(response.result).toContain('--- [2/2] docs/topics.md → Two ---\n## Two\nkeep')
  const patch = (edits: object[]) => edit(root, { action: 'replace', path, revision, edits })
  const first = { section: 'One', replacement: 'new' }
  await expect(patch([first, { section: 'Missing', append: 'fail' }])).rejects.toThrow('ambiguous')
  expect(await readFile(join(root, path), 'utf8')).toBe(source)
  const saved = await patch([first, { section: 'Two', append: 'end' }])
  expect(saved).toMatch(/^docs\/topics\.md d-/)
  await expect(patch([first])).rejects.toThrow('Revision conflict')
  const next = {
    action: 'replace',
    path,
    revision: saved.split(/\s+/)[1],
    edits: [
      { lines: '3', replacement: 'line one\nline two' },
      { lines: '6', replacement: 'done' },
    ],
  }
  await edit(root, next)
  expect(await readFile(join(root, path), 'utf8')).toBe(`${source.replace('old', 'line one\nline two')}done\n`)
}, 15000)

test('DECISIONS writes return a single role budget notice and preserve full delivery over 150 lines', async () => {
  const root = await scratch('decision-budget')
  await begin(root)
  const save = async (n: number) => {
    const name = 'decisions'
    const revision = (await (await project(root)).working?.all())?.['decisions']?.revision
    const replacement = Array.from({ length: n }, (_, i) => `- OwnerOnlyRule ${i}${' word'.repeat(30)}\n  Permanent main`).join('\n')
    return edit(root, { action: 'replace', name, revision, lines: 'all', replacement })
  }
  expect(await save(90)).toContain('Decisions · main')
  expect(await save(91)).not.toContain('tokens')
  expect(await save(150)).toContain('Decisions · main')
  expect((await readWorkerContext(await project(root)))?.text).not.toContain('OwnerOnlyRule')
  expect((await sessionFiles(await project(root))).find(f => f.path.endsWith('decisions'))?.text).toContain('OwnerOnlyRule 149')
  expect(await save(80)).not.toContain('tokens')
  expect(await save(150)).toContain('Decisions · main')
}, 15000)

test('notices identify only a single observed internal change after filtering each role', async () => {
  const root = await scratch('origin')
  await begin(root)
  const read = () => project(root, 'observer')
  let main = (await changedRecords(await read(), null, 'other')).seen
  let worker = (await readWorkerContext(await read()))?.watch
  async function save(rule: string, via: 'Web' | 'CLI' | 'Main', secret = 'Private') {
    const current = (await project(root)).working
    const revision = (await current?.all())?.['decisions']?.revision
    if (!current || !revision) throw Error('Missing internal rules')
    await current.put(
      { decisions: { revision, text: `# Owner\n\n## Shared\n\n- ${rule}\n  Permanent\n\n## Hidden\n\n- ${secret}\n  Permanent main` } },
      undefined,
      via,
    )
  }
  for (const [channel, label] of [
    ['Web', 'via Web'],
    ['CLI', 'via CLI'],
    ['Main', 'by Main'],
  ] as const) {
    await save(channel, channel)
    const next = await changedRecords(await read(), main, 'other')
    const visible = await readWorkerContext(await read(), worker)
    expect(next.body).toContain(label)
    expect(visible?.notice).toContain(label)
    expect(visible?.notice).not.toContain('Private')
    main = next.seen
    worker = visible?.watch
  }
  await save('Main', 'Web', 'Only for main')
  const invisible = await readWorkerContext(await read(), worker)
  expect(invisible?.notice).toBe('')
  expect(invisible?.persistWatch).toBe(true)
  await save('Changed', 'CLI')
  expect((await changedRecords(await read(), main, 'other')).body).not.toContain('via CLI')
  expect((await readWorkerContext(await read(), worker))?.notice).not.toContain('via CLI')
  expect((await readWorkerContext(await read(), invisible?.watch))?.notice).toContain('via CLI')
}, 15000)

test('standalone workers edit only shared records and mapped documents at their observed revisions', async () => {
  const root = await scratch('shared-writes')
  await begin(root)
  await mkdir(join(root, 'docs'))
  const path = 'docs/example.md'
  await writeFile(join(root, path), '# Example\nBefore\n')
  await writeFile(join(root, 'docs/private.md'), 'Private contents')
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\n[files]\nalways=["docs/private.md"]\n')
  const worker = () => project(root, 'helper')
  const sub = registerSub(await worker(), true)
  const record = TOOLS.find(t => t.name === 'shift_record')!
  const read = TOOLS.find(t => t.name === 'shift_read')!
  const name = 'glossary'
  const create = { action: 'replace', name, lines: 'all', revision: 'new', replacement: '## Test\nMeans: Working' }
  expect((await sub.tools()).map(t => t.name)).toContain(record.name)
  const child = registerShift({ knowledge: { role: 'worker', project: worker, tools: true, editShared: true, subagent: true } })
  for (const restricted of [child, registerSub(await worker())]) {
    expect((await restricted.tools()).map(t => t.name)).not.toContain(record.name)
    expect(await restricted.run(record, create)).toHaveProperty('deny')
  }
  let watch = (await sub.context())?.memory.watch
  const editor = registerShift({
    knowledge: {
      role: 'worker',
      project: worker,
      tools: true,
      editShared: true,
      workerReceipt: async (...args) => {
        watch = acknowledgeWorkerWrite(watch, ...args)
      },
    },
  })
  async function run(raw: Record<string, unknown>, tool = record) {
    const done = await editor.run(tool, raw)
    if ('deny' in done) throw Error(done.deny)
    return done.result
  }
  const revision = (await run(create)).split(/\s+/)[1]
  expect(revision).toMatch(/^r-[1-9a-f][0-9a-f]*$/)
  expect(await run({ name, numbered: true }, read)).toStartWith(revision + '\n')
  expect((await readWorkerContext(await worker(), watch))?.notice).toBe('')
  const seen = (await changedRecords(await project(root), null, 'other')).seen
  const update = { ...create, revision, lines: '2', replacement: 'Means: Updated' }
  await run(update)
  expect((await changedRecords(await project(root), seen, 'other')).body).toContain('by Worker')
  await expect(edit(root, update)).rejects.toThrow('changed')
  await expect(run(update)).rejects.toThrow('changed')
  const knowledge = 'experience:demo'
  const missing = await run({ name: knowledge }, read)
  expect(missing).toContain('replace with revision="new", lines="all"')
  expect(missing).not.toContain('checkout')
  expect(await child.run(read, { name: knowledge })).toHaveProperty('deny')
  expect(await edit(root, { name: knowledge })).toContain('checkout')
  await run({ ...create, name: knowledge, replacement: EXPERIENCE_EDITS })
  expect(await run({ reads: [{ name }, { name: knowledge }] }, read)).toContain(EXPERIENCE_EDITS.trim())
  const doc = (await run({ path, numbered: true }, read)).split('\n')[0]
  expect(doc).toMatch(/^d-/)
  const change = { action: 'replace', path, revision: doc, lines: '2', replacement: 'After' }
  await run(change)
  await expect(run(change)).rejects.toThrow('Revision conflict')
  expect(await readFile(join(root, path), 'utf8')).toContain('After')
  for (const action of ['import', 'checkout', 'discard', 'drafts', 'apply', 'delete', 'inspect', 'confirm'])
    await expect(run({ action, name })).rejects.toThrow()
  await expect(run({ action: 'list' })).rejects.toThrow()
  for (const target of ['decisions', 'board', 'letter', 'map']) {
    await expect(run({ ...create, name: target })).rejects.toThrow('Workers can')
  }
  for (const target of ['board', 'letter', 'knowledge/../USER.md']) {
    await expect(run({ reads: [{ name }, { name: target }] }, read)).rejects.toThrow()
  }
  for (const target of ['docs/private.md', '.shift/board', 'docs/../.shift/decisions']) {
    await expect(run({ ...change, path: target })).rejects.toThrow('Workers can')
    await expect(run({ reads: [{ path }, { path: target }] }, read)).rejects.toThrow()
  }
  expect(await readFile(join(root, 'docs/private.md'), 'utf8')).toBe('Private contents')
}, 15000)

test('Shadow Docs keeps Git clean and fences private annotations by source, revision, role and worktree', async () => {
  const root = await scratch('shadow')
  const path = 'documentation/backend/auth.md'
  const source = '# Auth\n## Users\n### Refresh\nSee [guide].\n## Devices\n### Refresh\nRun it.\n\n[guide]: prod.md\n'
  const file = join(root, path)
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' })
  git('init', '-q')
  await mkdir(join(root, 'documentation/backend'), { recursive: true })
  await writeFile(file, source)
  await writeFile(join(root, 'documentation/hidden.md'), '## Hidden')
  await writeFile(join(root, 'documentation/private.md'), '## Private')
  git('add', 'documentation')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'Fixture')
  const other = await scratch('shadow-other')
  git('worktree', 'add', '--detach', '-q', other, 'HEAD')
  const config =
    'schema_version = 4\n[files]\nalways = ["documentation/private.md", ".shift/local-notes.md"]\n[docs]\nsources = ["documentation"]\nexclude = ["documentation/hidden.md"]\ntoc = true\n'
  const state = () => [git('status', '--porcelain'), git('ls-files', '--stage'), git('diff')]
  const before = state()
  for (const dir of [root, other]) {
    await begin(dir)
    await writeFile(join(dir, '.shift/settings.toml'), config)
  }
  const map = async (dir = root) => (await sessionFiles(await project(dir))).find(row => row.path === '.shift/map')?.text
  const inspect = async (dir = root) => JSON.parse(await edit(dir, { action: 'prepare', path, full: true, details: true }))
  const annotate = (revision: string, replacement: string, section?: string) =>
    edit(root, { action: 'annotate', path, section, revision, replacement })
  const worker = async (name: string, raw: Record<string, unknown>, editable = true) => {
    const tool = TOOLS.find(row => row.name === name)!
    return registerSub(await project(root, 'child'), editable).run(tool, raw)
  }
  expect(await map()).not.toMatch(/Users|Refresh|doc_outline/)
  expect(await edit(root, { name: 'map', full: true })).toMatch(/    - [a-z]+ Users\n      - [a-z]+ Refresh/)
  await writeFile(join(root, 'constructor'), '## Private')
  expect(await worker('doc_outline', { path: 'constructor' }, false)).toHaveProperty('deny')
  const protectedRead = await project(root)
  const original = protectedRead.store.read
  protectedRead.store.read = async name => (name === file ? 'Unverified replacement' : original(name))
  expect(await readMapped(protectedRead, path, undefined, 'worker')).toBe(source)
  await rm(join(root, 'constructor'))
  expect(await map()).not.toContain('hidden.md')
  expect(await map()).toContain('documentation/private.md')
  await writeFile(join(root, '.shift/local-notes.md'), 'Private note')
  const extras = await sessionFiles(await project(root))
  expect(extras.find(row => row.path === '.shift/local-notes.md')?.text).toBe('Private note')
  expect(await map()).not.toContain('local-notes.md')
  expect((await readWorkerContext(await project(root)))?.text).not.toContain('Private note')
  expect((await readWorkerContext(await project(root)))?.text).not.toContain('private.md')
  expect(await worker('shift_read', { path, numbered: true, section: 'Devices → Refresh' })).toMatchObject({
    result: expect.stringContaining('6 | ### Refresh'),
  })
  const first = await inspect()
  expect((await inspect(other)).revision).not.toBe(first.revision)
  const claim = { action: 'annotate', path, revision: first.revision, replacement: 'Token lifecycle' }
  expect(await worker('shift_record', claim, false)).toHaveProperty('deny')
  expect(await worker('shift_record', claim)).toHaveProperty('result')
  await expect(annotate(first.revision, 'Stale')).rejects.toThrow('Revision conflict')
  const second = await inspect()
  await expect(annotate(second.revision, 'Wrong', 'Refresh')).rejects.toThrow('description')
  await edit(root, { action: 'annotate', path, section: 'Rotation', lines: '4', revision: second.revision, replacement: 'Check rotation' })
  expect(await map()).toContain('Token lifecycle')
  expect(await map(other)).not.toContain('Token lifecycle')
  expect((await readWorkerContext(await project(root)))?.text).not.toContain('Check rotation')
  expect(await worker('doc_outline', { path })).toMatchObject({ result: expect.stringContaining('Check rotation') })
  const last = await inspect()
  expect(last).not.toHaveProperty('digest')
  await applyText(root, 'letter', LETTER)
  const p = await project(root)
  const accepted = await acceptShift(p, {
    input: { after: 'wait', review: 'no_changes_needed' },
    sessionId: 'first',
    at: 1,
  })
  if (!('shift' in accepted)) throw Error(accepted.deny)
  await settleShift(p, { shift: accepted.shift, before: 100, after: 1 })
  expect((await resumeShift(await project(root))).prompt).not.toContain('without `description:`')
  expect(await edit(root, { name: 'map', full: true })).toContain('Check rotation')
  expect(await readFile(file, 'utf8')).toBe(source)
  expect(state()).toEqual(before)
  git('switch', '-qc', 'sandbox')
  await writeFile(file, source.replace('prod.md', 'sandbox.md'))
  await expect(annotate(last.revision, 'Old')).rejects.toThrow('Revision conflict')
  expect(await edit(root, { name: 'map', full: true })).not.toContain('Check rotation')
  const changed = await inspect()
  expect(changed.unverified[0].description).toBe('Token lifecycle')
  await annotate(changed.revision, 'Sandbox')
  git('add', path)
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'Sandbox')
  git('switch', '-q', '-')
  expect(await edit(root, { name: 'map', full: true })).toContain('Check rotation')
  expect(await map()).not.toContain('Sandbox')
  await writeFile(join(root, 'documentation/copy.md'), source)
  expect((await edit(root, { name: 'map', full: true }))?.match(/Check rotation/g)).toHaveLength(1)
  if (process.platform !== 'win32') {
    await symlink('private.md', join(root, 'documentation/alias.md'))
    await link(join(root, 'documentation/hidden.md'), join(root, 'documentation/hard.md'))
    expect(await map()).not.toMatch(/alias.md|hard.md/)
    for (const name of ['alias', 'hard', 'private', 'hidden']) {
      const target = 'documentation/' + name + '.md'
      const denied = { deny: SHADOW_PATH_ERROR }
      expect(await worker('shift_read', { path: target })).toEqual(denied)
      const numbered = { path: target, numbered: true }
      expect(await worker('shift_read', numbered)).toEqual(denied)
      expect(
        await TOOLS.find(row => row.name === 'shift_read')!.run(
          numbered,
          main(() => project(root)),
        ),
      ).toEqual(name === 'private' ? { result: '1 | ## Private' } : denied)
      expect(await worker('shift_record', { action: 'inspect', path: target })).toHaveProperty('deny')
    }
  }
  const document = await worker('shift_read', { path, numbered: true })
  if (!('result' in document)) throw Error(document.deny)
  await edit(root, { action: 'replace', path, revision: document.result.split('\n')[0], lines: '4', replacement: 'New instructions' })
  expect(await readFile(file, 'utf8')).toBe(source.replace('See [guide].', 'New instructions'))
}, 30000)

test('a copied startup block and a second checkpoint keep the delivered Shadow Docs version', async () => {
  const root = await scratch('map-snapshot')
  await begin(root)
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\n')
  await mkdir(join(root, 'docs'))
  const file = join(root, 'docs/example.md')
  await writeFile(file, '# Guide\n## Before\nBody')
  const p = await project(root)
  const archive = p.store.archive!
  let scans = 0
  p.store.archive = async (root, request) => {
    if (JSON.parse(request).action === 'shadow-list') scans++
    return archive(root, request)
  }
  const delivered = await sessionSnapshot(p)
  expect(delivered.files.find(row => row.name === 'map')?.text).not.toContain('Before')
  expect(delivered.presentation?.full).toContain('Before')
  await writeFile(file, '# Guide\n## After\nNew text')
  const baseline = await initialMap(p, { ...delivered, files: structuredClone(delivered.files) })
  expect(await initialMap(p, delivered)).toEqual(baseline)
  expect(await initialMap(p, delivered)).toEqual(baseline)
  expect(scans).toBe(1)
  const changed = await currentMap(await project(root), baseline)
  expect(changed.note).toContain('After')
  expect((await currentMap(await project(root), changed.prints)).note).toBe('')
})

test('Shadow Docs projects private hints without Git and notifies each reader on an annotation alone', async () => {
  const root = await scratch('shadow-files')
  const path = 'manual.md'
  const file = join(root, path)
  const source = '# Auth\n## Tokens\nBody'
  await mkdir(join(root, '.shift'))
  await writeFile(join(root, '.shift/board'), BOARD)
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["manual.md"]\n')
  const rules = join(root, '.shift/map')
  await applyText(root, 'map', 'Rules\n')
  await writeFile(file, source)
  const inspect = async () => JSON.parse(await edit(root, { action: 'prepare', path, full: true, details: true }))
  const annotate = (revision: string, replacement: string) => edit(root, { action: 'annotate', path, revision, replacement })
  const { revision } = await inspect()
  await expect(annotate(revision, '<!-- /shift:docs -->')).rejects.toThrow('marker')
  const race = await Promise.allSettled([annotate(revision, 'One'), annotate(revision, 'Two')])
  expect(race.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  expect(race.filter(r => r.status === 'rejected')).toHaveLength(1)
  const p = await project(root)
  const delivered = await sessionSnapshot(p)
  const worker = await readWorkerContext(p)
  await annotate((await inspect()).revision, 'Replacement hint')
  const prints = await initialMap(p, { ...delivered, files: [...delivered.files] })
  expect(await initialMap(p, delivered)).toEqual(prints)
  const main = await currentMap(await project(root), prints)
  expect(main.note).toContain(path)
  expect((await currentMap(await project(root), main.prints)).note).toBe('')
  const changed = await readWorkerContext(await project(root), worker?.watch)
  expect(changed?.notice).toContain(path)
  expect(changed?.notice).not.toContain('Replacement hint')
  expect(changed?.text).toContain('Replacement hint')
  expect((await readWorkerContext(await project(root), changed?.watch))?.notice).toBe('')
  expect(await (await project(root)).store.read(rules)).toBe('Rules\n')
  await writeFile(file, '\0')
  await expect(inspect()).rejects.toThrow('UTF-8')
  const unreadable = await readWorkerContext(await project(root), changed?.watch)
  expect(unreadable?.text).not.toContain('Replacement hint')
  expect(unreadable?.notice).toBe('')
  expect((await currentMap(await project(root), main.prints)).note).toBe('')
  await writeFile(file, source)
  expect((await inspect()).description).toBe('Replacement hint')
  const after = source + ' changed'
  await writeFile(file, after)
  const updated = acknowledgeWrite({ seen: {}, running: 0, map: main.prints }, p, path, source, after)
  const written = acknowledgeWorkerWrite(changed?.watch, p, path, source, after)
  // The write receipt covers the source edit, but not a change in the validity of private advice.
  for (const notice of [
    (await currentMap(await project(root), updated.map!)).note,
    (await readWorkerContext(await project(root), written))?.notice,
  ]) {
    expect(notice).toContain('File description — needs review')
    expect(notice).not.toMatch(/Text \(changed|Tokens \(changed|Replacement hint/)
  }
  await annotate((await inspect()).revision, 'New navigation')
  expect((await currentMap(await project(root), updated.map!)).note).toContain('description (changed)')
  expect((await readWorkerContext(await project(root), written))?.notice).toContain('description (changed)')
}, 30000)

test('Shadow Docs saves one canonical knowledge link even when given a short name', async () => {
  const { changeLink, linkView } = await import('../../../workspace/knowledge-links')
  const root = await scratch('shadow-links')
  await begin(root)
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["manual.md"]\n')
  await applyText(root, 'experience:demo', EXPERIENCE_EDITS)
  const document = 'manual.md'
  const row = { file: '.shift/knowledge/experience-demo.md', topic: 'Edits', document }
  await writeFile(join(root, document), '# Auth\n## Users\n')
  const first = await changeLink(await project(root), 'add', { ...row, section: 'Users' })
  expect(first).toMatchObject({ section: 'Auth → Users' })
  expect(await changeLink(await project(root), 'add', { ...row, section: 'Auth → Users' })).toEqual(first)
  await writeFile(join(root, document), '# Billing\n## Users\n')
  const { links } = await linkView(await project(root))
  expect(links).toHaveLength(1)
  expect(links[0]?.problem).toContain('Missing')
  expect(await readMapped(await project(root), '.shift/map')).not.toContain('← manual.md')
})

test('ordinary document reads group visible links by topic after selecting the requested passage', async () => {
  const { changeLink } = await import('../../../workspace/knowledge-links')
  const { root, path, write } = await addressing('reading-links')
  const file = '.shift/knowledge/experience-demo.md'
  await applyText(
    root,
    'experience:demo',
    EXPERIENCE_EDITS + '\n\n## Other\n\n### Different case\n\n**Why.** Data changed.\n\n**Do.** Retry.',
  )
  await write('# Manual\n## A\nStart\n## B\nRetry\n## C\nStop\n## D\nCheck')
  for (const section of ['A', 'B', 'C', 'D'])
    await changeLink(await project(root), 'add', { file, topic: section === 'D' ? 'Other' : 'Edits', document: path, section })
  const all = await edit(root, { path })
  expect(all).toContain('k-1, k-2, k-3 experience:demo → Edits')
  expect(all.match(/experience:demo → Edits/g)).toHaveLength(1)
  expect(all).toContain('k-4 experience:demo → Other')
  const part = await edit(root, { path, section: 'B' })
  expect(part).toContain('k-2 experience:demo → Edits')
  expect(part).not.toMatch(/k-[134]/)
  expect(await edit(root, { path, numbered: true })).not.toContain('Related knowledge')
})

test('a Managed knowledge link keeps its ID when added again by its Shadow Docs address', async () => {
  const { changeLink, linkView } = await import('../../../workspace/knowledge-links')
  const root = await scratch('shadow-managed-link')
  await begin(root)
  const settings = join(root, '.shift/settings.toml')
  await writeFile(settings, 'schema_version = 4\n[docs]\nsources = ["manual.md"]\n')
  await applyText(root, 'experience:demo', EXPERIENCE_EDITS)
  const row = { file: '.shift/knowledge/experience-demo.md', topic: 'Edits', document: 'manual.md' }
  await writeFile(join(root, row.document), '# Auth\n## Users\n')
  const first = await changeLink(await project(root), 'add', { ...row, section: 'Users' })
  await writeFile(settings, 'schema_version = 4\n[docs]\nsources = ["manual.md"]\n')
  const again = await changeLink(await project(root), 'add', { ...row, section: 'Auth → Users' })
  expect(again).toMatchObject({ ...(first as object), section: 'Auth → Users' })
  expect((await linkView(await project(root))).links).toHaveLength(1)
  expect((await readMapped(await project(root), '.shift/map'))?.match(/← manual.md/g)).toHaveLength(1)
  const p = await project(root)
  const map = (await sessionFiles(p)).find(file => file.name === 'map')!.text
  expect(map.indexOf('## Knowledge')).toBeLessThan(map.indexOf('## Documents'))
  const visible = map.slice(map.indexOf('## Documents'), map.indexOf('<!-- /shift:docs -->')).trimEnd()
  expect(visible).not.toContain('←')
  expect(map).toContain('← manual.md → Auth → Users · k-')
  expect(await edit(root, { path: row.document, section: 'Users' })).toContain('Related knowledge: k-')
  expect(await edit(root, { path: row.document, numbered: true })).not.toContain('Related knowledge')
  expect(await edit(root, { path: row.document })).toContain('experience:demo → Edits')
  const sizes = await contextSizes(p)
  expect(sizes.documents?.startup.characters).toBe(Array.from(visible).length)
  expect(sizes.documents?.full.characters).toBeGreaterThan(Array.from(visible).length)
})
test('Shadow Docs virtual sections read the same numbered range for main, editable worker and read-only Sub', async () => {
  const root = await scratch('shadow-ranges')
  const path = 'manual.md'
  const file = join(root, path)
  const source = 'Introduction\nStep one.\nStep two.\nConclusion.\n'
  await begin(root)
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["manual.md"]\n')
  await writeFile(file, source)
  const inspect = async () => JSON.parse(await edit(root, { action: 'prepare', path, full: true, details: true }))
  const call = async (name: string, raw: Record<string, unknown>, editable = false) =>
    registerSub(await project(root, 'child'), editable).run(
      TOOLS.find(row => row.name === name)!,
      raw,
    )
  const section = 'Procedure'
  const claim = { action: 'annotate', path, section, lines: '2-3', revision: (await inspect()).revision, replacement: 'Use for recovery' }
  expect(await call('shift_record', claim)).toHaveProperty('deny')
  expect(await call('shift_record', claim, true)).toHaveProperty('result')
  await expect(edit(root, claim)).rejects.toThrow('Revision conflict')
  expect(await readMapped(await project(root), path, section)).toBe('Step one.\nStep two.')
  expect((await readWorkerContext(await project(root)))?.text).not.toContain('Use for recovery')
  expect(await call('doc_outline', { path })).toMatchObject({ result: expect.stringContaining('2  Procedure — Use for recovery') })
  await writeFile(file, 'Extra\n' + source)
  for (const editable of [true, false])
    expect(await call('shift_read', { path, section, numbered: true }, editable)).toMatchObject({
      result: expect.stringContaining('3 | Step one.\n4 | Step two.'),
    })
  expect((await inspect()).sections[0]).toMatchObject({ location: 'moved', state: 'verified', lines: '3-4' })
  await writeFile(file, source + 'Step one.\nStep two.\n')
  expect((await inspect()).sections[0]).toMatchObject({ location: 'ambiguous', state: 'review', summary: '' })
  expect(await call('shift_read', { path, section })).toHaveProperty('deny')
  await writeFile(file, source)
  await edit(root, { ...claim, revision: (await inspect()).revision, replacement: '' })
  expect((await inspect()).sections[0].state).toBe('empty')
  await edit(root, { ...claim, revision: (await inspect()).revision, lines: 'remove', replacement: '' })
  expect((await inspect()).sections).toEqual([])
  expect(await readFile(file, 'utf8')).toBe(source)
}, 15000)

test('legacy archive-only addresses retire on delete, map refresh and failed read without a disk lookup', async () => {
  const root = await scratch('archive-only-addresses')
  await begin(root)
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["manual.md"]\n')
  await writeFile(join(root, 'manual.md'), '# Manual')
  const file = 'experience:api%3av2'
  const name = 'experience:api%3av2'
  const create = (marker: string) =>
    native.query<any>(root, { action: 'working-write', changes: { [file]: { text: EXPERIENCE_EDITS + '\n' + marker, revision: '' } } })[
      file
    ].revision
  const map = async () => (await sessionFiles(await project(root))).find(f => f.name === 'map')!.text
  let revision = create('First')
  for (const mode of ['delete', 'map', 'read']) {
    const id = (await map()).match(/- (\d+) `experience:api%3av2`/)![1]!
    const ids = [id, id + 'a']
    expect(await edit(root, { ids })).toContain('Edits')
    expect(
      await registerSub(await project(root)).run(
        TOOLS.find(t => t.name === 'shift_read')!,
        { ids },
      ),
    ).toHaveProperty('deny')
    if (mode === 'delete') await edit(root, { action: 'delete', name, revision })
    else {
      native.query(root, { action: 'working-delete', file, revision })
      if (mode === 'map') expect(await map()).not.toContain(name)
      else await expect(edit(root, { ids })).rejects.toThrow('unavailable')
    }
    revision = create('New copy after ' + mode)
    for (const old of ids) await expect(edit(root, { ids: [old] })).rejects.toThrow('unavailable')
    expect(await edit(root, { name })).toContain('New copy after ' + mode)
  }
}, 20000)

test('names from a legacy knowledge list round-trip without shadowing an always file', async () => {
  const root = await scratch('knowledge-names')
  await begin(root)
  await mkdir(join(root, 'knowledge'))
  await writeFile(join(root, 'knowledge/experience-edits.md'), 'Project file')
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[files]\nalways=["knowledge/experience-edits.md"]\n')
  const files = [
    'knowledge/experience-api:v2.md',
    'knowledge/experience-api%3av2.md',
    'knowledge/experience-edits.md',
    'knowledge/experience-a`b.md',
  ]
  const originals = Object.fromEntries(files.map((file, i) => [agentName(file), { text: EXPERIENCE_EDITS + '\nEntry ' + i, revision: '' }]))
  native.query(root, { action: 'working-write', changes: originals })
  const list = await edit(root, { action: 'list' })
  const keys = list
    .split('\n')
    .map(row => row.split(' ')[0]!)
    .filter(key => key.startsWith('experience:'))
  expect(new Set(keys)).toEqual(new Set(['experience:api%3av2', 'experience:api%253av2', 'experience:edits', 'experience:a%60b']))
  for (const [i, name] of ['experience:api%3av2', 'experience:api%253av2', 'experience:edits', 'experience:a%60b'].entries())
    expect(await edit(root, { name })).toEndWith('Entry ' + i)
  const map = (await sessionFiles(await project(root))).find(file => file.name === 'map')!.text
  expect(map).toContain('`experience:a%60b`')
  expect(map).not.toContain('.shift/knowledge/')
  expect(await edit(root, { path: 'knowledge/experience-edits.md' })).toBe('Project file')
  await expect(edit(root, { name: 'experience:..%2fletter' })).rejects.toThrow('Shift name')
})

test('missing records without a session only suggest actions available to this reader', async () => {
  const root = await scratch('missing-records')
  await mkdir(join(root, '.shift'))
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n')
  expect(await edit(root, { action: 'list' }, '')).toBe('No current records.')
  const missing = await edit(root, { name: 'experience:demo' }, '')
  expect(missing).toContain('session identity')
  expect(missing).not.toMatch(/checkout|replace/)
  const name = 'glossary'
  expect(await edit(root, { name }, '')).toContain('session identity')
})

test('a fresh map points both readers to unresolved hints after the change notice leaves history', async () => {
  const root = await scratch('review-history')
  await begin(root)
  const path = 'manual.md'
  const file = join(root, path)
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["manual.md"]\n')
  const version = (value: string) => '## Recovery\n\n' + value
  await writeFile(file, version('First policy'))
  const save = async (replacement: string) => {
    const { revision } = JSON.parse(await edit(root, { action: 'prepare', path }))
    await edit(root, { action: 'annotate', path, revision, replacement })
  }
  await save('Old advice')
  const p = await project(root)
  const start = await sessionSnapshot(p)
  const main = await initialMap(p, start)
  const worker = await readWorkerContext(p)
  const original = start.files.find(f => f.name === 'map')!.text
  const id = original.match(/- (\d+) `manual.md`/)![1]!
  expect(original).toContain('Old advice')
  await writeFile(file, version('Second policy'))
  const notice = await currentMap(p, main)
  expect(notice.note).toContain('needs review')
  // A cancelled delivery leaves the old checkpoint in place.
  expect((await currentMap(p, main)).note).toBe(notice.note)
  expect((await currentMap(p, notice.prints)).note).toBe('')
  expect((await readWorkerContext(p, worker?.watch))?.notice).toContain('needs review')
  const fresh = await sessionSnapshot(p)
  const block = fresh.files.find(f => f.name === 'map')!.text
  for (const text of [block, (await readWorkerContext(p))?.text, await readMapped(p, '.shift/map', undefined, 'worker')]) {
    expect(text).toMatch(/Review hints|Hints to review/)
    expect(text).not.toMatch(/Old advice|First policy|Second policy/)
  }
  expect((await currentMap(p, await initialMap(p, fresh))).note).toBe('')
  for (const editable of [true, false]) {
    const sub = registerSub(await project(root, 'child'), editable)
    const run = (name: string, input: Record<string, unknown>) =>
      sub.run(
        TOOLS.find(row => row.name === name)!,
        input,
      )
    expect(await run('doc_outline', { path })).toMatchObject({ result: expect.stringContaining('File description — needs review') })
    expect(await run('shift_read', { ids: [id] })).toMatchObject({ result: expect.stringContaining('Second policy') })
  }
  expect((await readWorkerContext(p))?.text).toContain('Review hints')
  await save('Updated advice')
  const checked = await readWorkerContext(p)
  expect(checked?.text).not.toContain('Review hints')
  await writeFile(file, version('Third policy'))
  const again = await readWorkerContext(p, checked?.watch)
  expect(again?.notice).toContain('needs review')
  expect(again?.text).not.toContain('Updated advice')
  expect(original).toContain('Old advice')
}, 15000)

test('a context-only child can report pending hints without Shift tools after history replacement', async () => {
  const { root, write, annotate } = await addressing('context-review')
  await write('# Guide\n## Start\nRun this')
  await annotate()
  const child = registerShift({ knowledge: { role: 'worker', tools: false, notifyChanges: true, project: () => project(root) } })
  expect(await child.tools()).toEqual([])
  const initial = await child.context()
  await write('# Guide\n## Start\nStop here')
  execFileSync('git', ['init', '-q', root])
  const same = await child.context(structuredClone(initial?.memory))
  expect(same?.text).toBe(initial?.text)
  expect(same?.notice).toContain('needs review')
  expect(same?.notice).not.toMatch(/doc_outline|shift_read/)
  expect(same?.notice).toContain('main agent')
  const fresh = await child.context()
  expect(fresh?.text).toContain('Review hints')
  expect(fresh?.text).not.toMatch(/doc_outline|shift_read|See details/)
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\nstartup_tokens=64\n')
  await write('# Guide\n## Start\nStop here\n' + Array.from({ length: 80 }, (_, i) => '## Section ' + i).join('\n'))
  const folded = await child.context()
  expect(folded?.text).toContain('main agent')
  expect(folded?.text).toMatch(/Review hints|Hints to review/)
  expect(folded?.text).not.toMatch(/doc_outline|shift_read|See details|Section 79/)
}, 15000)

test('Shadow Docs keeps review candidates separate from reads and notifies each observer once', async () => {
  const root = await scratch('shadow-review')
  await begin(root)
  const path = 'manual.txt'
  const file = join(root, path)
  const passage =
    'Read this long example before changing how the application handles the first page of the report, then compare the rows with those on the last page of the report.'
  const source = '# Procedure\n' + passage + '\nEnd'
  const section = 'Procedure'
  await writeFile(file, source)
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["manual.txt"]\n')
  const inspect = async () => JSON.parse(await edit(root, { action: 'prepare', path, full: true, details: true }))
  const annotate = async (changes: Record<string, unknown>) =>
    edit(root, { action: 'annotate', path, revision: (await inspect()).revision, ...changes })
  await annotate({ replacement: 'Report help' })
  await annotate({ section, lines: '2', replacement: 'Compare report pages' })
  const p = await project(root)
  let prints = await initialMap(p, await sessionSnapshot(p))
  let worker = await readWorkerContext(p)
  const observe = async () => {
    const current = await currentMap(await project(root), prints)
    prints = current.prints
    worker = await readWorkerContext(await project(root), worker?.watch)
    return [current.note, worker?.notice]
  }
  const sub = registerSub(p)
  const run = (name: string, args: Record<string, unknown>) =>
    sub.run(
      TOOLS.find(row => row.name === name)!,
      args,
    )
  await writeFile(file, 'Before\n' + source)
  for (const notice of await observe()) {
    expect(notice).toContain('File description — needs review')
    expect(notice).not.toContain('Procedure — needs review')
  }
  expect(await readMapped(p, path, section)).toBe(passage)
  const changed = 'Before\n' + source.replace('first page', 'third page')
  await writeFile(file, changed)
  for (const notice of await observe()) {
    expect(notice).toContain('Procedure — needs review (changed, candidate line 3)')
    expect(notice).not.toMatch(/Compare report|Report help|File description/)
  }
  expect(await observe()).toEqual(['', ''])
  expect(await run('doc_outline', { path })).toMatchObject({ result: expect.stringContaining('candidate line 3') })
  for (const numbered of [true, false]) {
    const result = await run('shift_read', { path, section, numbered })
    expect(result).toMatchObject({ deny: expect.stringContaining('candidate line 3') })
    expect(JSON.stringify(result)).not.toMatch(/third page|Compare report|shift_record/)
  }
  expect(await readMapped(p, path, undefined, 'worker')).toBe(changed)
  expect(worker?.text).not.toMatch(/Compare report|Report help|candidate line/)
  await writeFile(file, source + '\n' + passage)
  expect(await run('shift_read', { path, section })).toMatchObject({ deny: expect.stringContaining('needs review (ambiguous)') })
  for (const notice of await observe()) expect(notice).not.toContain('needs review')
  await writeFile(file, source)
  for (const notice of await observe()) {
    expect(notice).toContain('Procedure — verified')
    expect(notice).toContain('File description — verified')
  }
  expect(await observe()).toEqual(['', ''])
  await writeFile(file, changed)
  await observe()
  await annotate({ section, lines: '3', replacement: 'Read the third page' })
  expect((await inspect()).descriptionState).toBe('review')
  expect(await readMapped(p, path, section)).toContain('third page')
  for (const notice of await observe()) {
    expect(notice).toContain('Procedure — verified')
    expect(notice).not.toContain('navigation changed')
    expect(notice?.split(path)).toHaveLength(2)
  }
  await annotate({ replacement: 'New description' })
  for (const notice of await observe()) expect(notice).toContain('File description — verified')
  expect(await observe()).toEqual(['', ''])
  await writeFile(file, changed.replace('third page', 'fourth page'))
  await annotate({ replacement: 'Report details' })
  for (const notice of await observe()) expect(notice).toContain('Procedure — needs review')
  const previous = structuredClone(worker!.watch!)
  delete previous.files[path]!.descriptionHash
  const retained = await readWorkerContext(await project(root), structuredClone(previous))
  expect(retained?.notice).toBe('')
  expect(retained?.watch?.files[path]?.descriptionHash).toBeDefined()
  expect(retained?.persistWatch).toBe(true)
  await annotate({ replacement: 'Compare report pages' })
  await annotate({ section, lines: '3', replacement: 'Read the fourth page' })
  const resumed = await readWorkerContext(await project(root), previous)
  expect(resumed?.notice).toContain('navigation changed')
  expect(resumed?.notice).toContain('Procedure — verified')
  for (const notice of await observe()) {
    expect(notice).toContain('Procedure — verified')
    expect(notice).toContain('description (changed)')
    expect(notice?.split(path)).toHaveLength(2)
  }
  expect(await observe()).toEqual(['', ''])
}, 30000)

test('Shadow Docs reads, annotates and edits MDX and literal replacement characters without changing source layout', async () => {
  const root = await scratch('shadow-mdx')
  await begin(root)
  const path = 'page.mdx'
  const source = '\uFEFF# Title\r\n<Card>\r\n## Intro\r\nOne \uFFFD\r\n</Card>\r\n'
  await writeFile(join(root, path), source)
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["page.mdx"]')
  const p = await project(root)
  const inspect = async () => JSON.parse(await edit(root, { action: 'prepare', path, full: true, details: true }))
  await edit(root, { action: 'annotate', path, revision: (await inspect()).revision, replacement: 'See example' })
  expect((await readWorkerContext(p))?.text).toContain('`page.mdx` — See example')
  expect(await edit(root, { name: 'map', full: true })).toMatch(/  - [a-z]+ Title\n    - [a-z]+ Intro/)
  const result = await TOOLS.find(row => row.name === 'shift_read')!.run(
    { path, section: 'Intro', numbered: true },
    main(() => project(root)),
  )
  if ('deny' in result) throw Error(result.deny)
  expect(result.result).toContain('4 | One \uFFFD')
  const revision = result.result.split('\n')[0]
  await expect(edit(root, { action: 'replace', path, revision, edits: [{ section: 'Intro', replacement: 'Two' }] })).rejects.toThrow(
    'Use line ranges',
  )
  await edit(root, { action: 'replace', path, revision, lines: '4', replacement: 'Two \uFFFD' })
  expect(await readFile(join(root, path), 'utf8')).toBe(source.replace('One', 'Two'))
  expect(await readMapped(p, path, 'Intro')).toContain('Two \uFFFD')
  expect((await inspect()).descriptionState).toBe('review')
  const first = await TOOLS.find(row => row.name === 'shift_read')!.run(
    { path, numbered: true },
    main(() => project(root)),
  )
  if ('deny' in first) throw Error(first.deny)
  await edit(root, { action: 'replace', path, revision: first.result.split('\n')[0], lines: '1', replacement: '# New title' })
  expect(await readFile(join(root, path), 'utf8')).toBe(source.replace('Title', 'New title').replace('One', 'Two'))
}, 15000)

test('a Shadow pin quotes only verified source lines across roles, moves, review and removal', async () => {
  const root = await scratch('shadow-pin')
  const path = 'manual.md'
  const file = join(root, path)
  const section = 'Recovery'
  const quote = 'Keep the verified backup.\n\n- Restore once.\n<!-- /shift:docs -->'
  const source = '# Steps\n' + quote + '\n## Later\nBody\n'
  await begin(root)
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources = ["manual.md"]\nmax_pinned = 5\n')
  await writeFile(file, source)
  const p = await project(root)
  const inspect = async () => JSON.parse(await edit(root, { action: 'prepare', path, full: true, details: true }))
  const request = { action: 'pin', path, section, lines: '2-5', revision: (await inspect()).revision }
  const tool = TOOLS.find(row => row.name === 'shift_record')!
  const child = await project(root, 'child')
  expect(await registerSub(child).run(tool, request)).toHaveProperty('deny')
  await expect(edit(root, { ...request, lines: 'remove' })).rejects.toThrow('Pin a passage')
  await expect(edit(root, { ...request, section: 'Steps' })).rejects.toThrow('unique virtual')
  expect(await registerSub(child, true).run(tool, request)).toHaveProperty('result')
  await expect(edit(root, request)).rejects.toThrow('Revision conflict')
  const map = async () => (await sessionFiles(p)).find(row => row.path === '.shift/map')!.text
  const shown = await map()
  const recipient = await readWorkerContext(child)
  const { included } = await contextSizes(p, { details: true })
  const mapSizes = included
    .flatMap(row => row.children ?? [])
    .flatMap(row => row.children ?? [])
    .find(row => row.kind === 'map')
  const cost = mapSizes?.children?.find(row => row.kind === 'documentation')?.children?.find(row => row.path === path)
  expect(cost?.characters).toBeGreaterThan(quote.length)
  const refresh = await mapReader(root, 'pin-reader')
  expect(await refresh()).toBe('Map is up to date.')
  expect(await refresh({ missing: path })).toContain('No missing')
  for (const text of [
    shown,
    recipient!.text,
    (await readWorkerContext(child, undefined, { editShared: true }))!.text,
    await readMapped(p, '.shift/map'),
  ]) {
    if (text.includes('## Pinned')) {
      expect(text).toContain('- From `manual.md` · Recovery\n    · Keep the verified backup.')
      expect(text).toContain('Over max_pinned')
      expect(text).not.toContain('pinned:')
    } else {
      expect(text).toMatch(/  - [a-z]+ Recovery\n/)
      expect(text).toContain('max_pinned = 5')
    }
    expect(text).toContain('    · - Restore once.\n    · <!-- /shift:docs -->')
    expect(text.match(/Keep the verified backup/g)).toHaveLength(1)
  }
  expect(recipient!.text).not.toContain('action="pin"')
  expect(await map()).toBe(shown)
  expect((await inspect()).sections).toContainEqual(expect.objectContaining({ title: section, pin: true, state: 'verified' }))
  expect(
    await registerSub(child).run(
      TOOLS.find(row => row.name === 'doc_outline')!,
      { path },
    ),
  ).toMatchObject({ result: expect.stringContaining('2  Recovery — pinned') })
  await writeFile(file, 'Intro\n' + source)
  expect((await inspect()).sections).toContainEqual(expect.objectContaining({ title: section, pin: true, location: 'moved', lines: '3-6' }))
  expect(await readMapped(p, path, section)).toBe(quote)
  expect(await map()).toContain('Keep the verified backup.')
  for (const changed of [source.replace('Keep', 'Delete'), source + quote + '\n']) {
    await writeFile(file, changed)
    expect(await map()).not.toMatch(/Recovery|verified backup/)
    expect((await inspect()).sections).toContainEqual(expect.objectContaining({ title: section, pin: true, state: 'review' }))
  }
  await writeFile(file, source)
  expect(await map()).toBe(shown)
  const annotate = async (lines: string, replacement: string) =>
    edit(root, { ...request, action: 'annotate', revision: (await inspect()).revision, lines, replacement })
  await annotate('2-5', 'When restoring')
  expect(await readMapped(p, '.shift/map')).toContain('When restoring')
  expect(await map()).not.toContain('verified backup')
  await edit(root, { ...request, revision: (await inspect()).revision, replacement: 'Check backups' })
  expect(await map()).toContain('verified backup')
  await annotate('remove', '')
  expect(await map()).not.toMatch(/Recovery|verified backup/)
  expect(await readFile(file, 'utf8')).toBe(source)
}, 30000)

test('Short addresses span Shadow Docs and knowledge, survive folding and reject old or invisible targets', async () => {
  const root = await scratch('addresses')
  await begin(root)
  const path = 'docs/guide.md'
  await mkdir(join(root, 'docs'))
  const source = '# Guide\n## Start\nStart here\n## Secrets\nVisible text\n## Fixes\nOld\n## Fixes\nNew'
  await writeFile(join(root, path), source)
  const shadow = async (exclude = false) =>
    writeFile(
      join(root, '.shift/settings.toml'),
      'schema_version = 4\n[docs]\nsources=["docs"]\n' + (exclude ? 'exclude=["docs/guide.md"]\n' : ''),
    )
  await shadow()
  const map = async () => (await sessionFiles(await project(root))).find(f => f.path === '.shift/map')!.text
  const tool = async (name: string, raw: Record<string, unknown>) =>
    registerSub(await project(root, 'helper')).run(
      TOOLS.find(t => t.name === name)!,
      raw,
    )
  const read = (...ids: string[]) => tool('shift_read', { ids })
  const outline = (id: string) => tool('doc_outline', { id })
  const inspect = async () => JSON.parse(await edit(root, { action: 'inspect', path }))
  const revision = (await inspect()).revision
  const select = { action: 'selective', path, revision, sections: ['Start'] }
  await expect(edit(root, select)).rejects.toThrow()
  expect(await tool('shift_record', select)).toHaveProperty('deny')
  await expect(edit(root, { action: 'automatic', path, revision })).rejects.toThrow()
  expect((await inspect()).revision).toBe(revision)
  const first = await map()
  expect(first).toContain('1 `guide.md`')
  expect(first).not.toMatch(/sections ·|hidden|selective/)
  expect(first).not.toContain('Secrets')
  expect(first).not.toContain('a Guide → Start')
  expect(native.query<any>(root, { action: 'address-view', paths: [path] }).rows[0].slots).toHaveLength(0)
  expect(await tool('doc_outline', { path, filter: 'Start' })).toMatchObject({ result: expect.stringContaining('1a  2  Guide → Start') })
  await map()
  expect(await read('1a')).toMatchObject({ result: expect.stringContaining('Start here') })
  expect(native.query<any>(root, { action: 'address-view', paths: [path] }).rows[0].slots.length).toBe(1)
  await applyText(root, 'experience:demo', EXPERIENCE_EDITS)
  const whole = await outline('1')
  if ('deny' in whole) throw Error(whole.deny)
  expect(whole.result).toContain('1c  4  Guide → Secrets')
  if ('result' in whole) expect(whole.result).not.toMatch(/^1[a-z]+ .*Fixes/m)
  expect(await outline('1a')).toMatchObject({ result: expect.stringContaining('Guide → Start') })
  const pair = await read('1a', '2a')
  if ('deny' in pair) throw Error(pair.deny)
  expect(pair.result).toStartWith('--- [1/2] 1a docs/guide.md — Guide → Start — lines 2-3 ---\n## Start\nStart here')
  expect(pair.result).toContain('\n\n--- [2/2] 2a experience:demo')
  expect(pair.result).toContain('pattern matched twice')
  const reads = [{ id: '1a' }, { path, section: 'Secrets', numbered: true }, { id: '1a1' }, { id: '2a' }]
  expect(await tool('shift_read', { reads })).toHaveProperty('deny')
  const partial = await tool('shift_read', { reads, partial: true })
  if ('deny' in partial) throw Error(partial.deny)
  expect(partial.result).toStartWith('--- [1/4] 1a docs/guide.md')
  expect(partial.result).toContain('Start here\n\n--- [2/4] docs/guide.md → Secrets ---\n')
  expect(partial.result).toContain('5 | Visible text')
  expect(partial.result).toMatch(/--- \[3\/4\] ERROR ---\n.*Address unavailable/)
  expect(partial.result).toContain('\n\n--- [4/4] 2a experience:demo')
  expect(partial.result).toContain('pattern matched twice')
  for (const invalid of [{ id: '1a', path }, { id: '1a', section: 'Start' }, { id: '1a', numbered: true }, {}])
    expect(await tool('shift_read', { reads: [{ path }, invalid], partial: true })).toHaveProperty('deny')
  const ids = ['1a', '1a1', '2a', '1a']
  expect(await tool('shift_read', { ids, partial: true })).toEqual(
    await tool('shift_read', { reads: ids.map(id => ({ id })), partial: true }),
  )
  expect(await tool('shift_read', { ids, partial: false })).toHaveProperty('deny')
  for (const invalid of [{ ids, reads }, { ids, section: 'Start' }, { ids: ['1a', 42] }, { ids: [] }])
    expect(await tool('shift_read', { ...invalid, partial: true })).toHaveProperty('deny')
  expect(await tool('shift_read', { ids, partial: 'yes' })).toHaveProperty('deny')
  expect(await tool('shift_read', { reads: [{ id: '1a', section: 'Start' }] })).toMatchObject({
    deny: expect.stringContaining('use path with section'),
  })
  expect(await read('1a', '1a1')).toHaveProperty('deny')
  expect(await tool('shift_read', { ids: ['1a'], path })).toHaveProperty('deny')
  await rm(join(root, '.shift/documents.db'), { force: true })
  expect(await read('1c')).toMatchObject({ result: expect.stringContaining('Visible text') })
  await shadow(true)
  expect(await read('1c')).toEqual(await read('9999'))
  expect(await outline('1')).toEqual(await outline('9999'))
  await shadow()
  expect(await read('1c')).toMatchObject({ result: expect.stringContaining('Visible text') })
  expect(await map()).not.toContain('c Secrets')
  expect(await edit(root, { name: 'map', full: true })).toContain('c Secrets')
  await writeFile(join(root, path), source + '\n## Start\nOther')
  expect(await read('1a')).toHaveProperty('deny')
  await writeFile(join(root, path), source)
  expect(await read('1a')).toHaveProperty('deny')
  expect(await edit(root, { name: 'map', full: true })).toContain('d Start')
}, 30000)

test('Short addresses accompany edits and navigation receipts without acknowledging another observer', async () => {
  const root = await scratch('address-notice')
  await begin(root)
  const path = 'docs/guide.md'
  await mkdir(join(root, 'docs'))
  await writeFile(join(root, path), '# Guide\n## Start\nFirst')
  await edit(root, { name: 'map', full: true })
  const p = await project(root)
  let map = await initialMap(p, await sessionSnapshot(p))
  const worker = (await readWorkerContext(p))!
  const inspect = async () => JSON.parse(await edit(root, { action: 'prepare', path, full: true, details: true }))
  const tool = TOOLS.find(t => t.name === 'shift_record')!
  const change = await tool.run(
    { action: 'annotate', path, section: 'Opening', lines: '3', revision: (await inspect()).revision, replacement: 'First step' },
    {
      ...main(() => project(root)),
      receipt: async (p, path, before, after, budget, navigation) => {
        map = acknowledgeWrite({ map, seen: {}, running: 0 }, p, path, before, after, undefined, budget, navigation).map!
      },
    },
  )
  expect(change).toMatchObject({ result: expect.stringContaining('1c Opening') })
  expect((await currentMap(await project(root), map)).note).toBe('')
  const update = await readWorkerContext(await project(root), worker.watch)
  expect(update?.notice).toContain('1c Opening')
  expect((await readWorkerContext(await project(root), update?.watch))?.notice).toBe('')
  await writeFile(join(root, path), '# Guide\n## Next\nSecond')
  const next = await currentMap(await project(root), map)
  expect(next.note).toContain('-1b Guide → Start')
  expect(next.note).toContain('+1d Guide → Next')
  expect((await currentMap(await project(root), next.prints)).note).toBe('')
}, 20000)

async function addressing(name: string, path = 'docs/guide.md') {
  const root = await scratch(name)
  await begin(root)
  await mkdir(join(root, 'docs'))
  const file = join(root, path)
  async function tool(name: string, args: Record<string, unknown>) {
    const reply = await registerSub(await project(root, 'reader')).run(
      TOOLS.find(t => t.name === name)!,
      args,
    )
    if ('deny' in reply) throw Error(reply.deny)
    return reply.result
  }
  return {
    root,
    file,
    path,
    write: (text: string) => writeFile(file, text),
    read: (...ids: string[]) => tool('shift_read', { ids }),
    outline: (id?: string, page?: number) => tool('doc_outline', { ...(id ? { id } : { path }), page }),
    map: async () => (await sessionFiles(await project(root))).find(f => f.path === '.shift/map')!.text,
    annotate: async (section?: string, lines?: string) =>
      edit(root, {
        action: 'annotate',
        path,
        section,
        lines,
        revision: JSON.parse(await edit(root, { action: 'prepare', path, full: true })).revision,
        replacement: 'See details',
      }),
    registry: () => native.query<any>(root, { action: 'address-view', paths: [path] }),
  }
}

test('filtered outlines issue addresses only for returned headings and respect the selected subtree', async () => {
  const { root, path, write, registry, read, annotate } = await addressing('filtered-outline')
  const checks = Array.from({ length: 51 }, (_, i) => '### Check ' + i + '\nResult ' + i).join('\n')
  await write('# Guide\n## First\n' + checks + '\n## Second\n### Check 50\nOther')
  const sub = registerSub(await project(root, 'reader'))
  const outline = (args: Record<string, unknown>) =>
    sub.run(
      TOOLS.find(t => t.name === 'doc_outline')!,
      args,
    )
  const last = await outline({ path, filter: 'check', page: 2, section: 'First' })
  if ('deny' in last) throw Error(last.deny)
  expect(last.result).toContain('51 results · page 2/2')
  expect(last.result).not.toMatch(/Check 49|Second/)
  const id = /^(\d+[a-z]+) +\d+ +Guide → First → Check 50$/m.exec(last.result)![1]!
  expect(registry().rows[0].slots).toHaveLength(1)
  expect(await read(id)).toContain('Result 50')
  expect(await outline({ id, filter: 'second' })).toMatchObject({ result: expect.stringContaining('0 results') })
  expect(await outline({ path, filter: 'First', page: 3 })).toHaveProperty('deny')
  expect(registry().rows[0].slots).toHaveLength(1)
  await annotate('First result', '102')
  await annotate('Second result', '107')
  await write('# Guide\n## First\n' + checks.replace('Result 49', 'Changed') + '\n## Second\n### Check 50\nOther')
  const first = await outline({ path, filter: 'check', section: 'First' })
  expect(first).toMatchObject({ result: expect.stringContaining('Check 49') })
  const second = await outline({ path, filter: 'check', section: 'First', page: 2 })
  expect(second).toEqual(last)
  expect(await outline({ path, filter: 'DETAILS' })).toMatchObject({ result: expect.stringContaining('Second result — See details') })
  await write('# Guide\n## Second\n### Check 50\nUpdated')
  expect(await outline({ path, filter: 'details' })).toMatchObject({ result: expect.stringContaining('0 results') })
  expect(await outline({ path })).toMatchObject({ result: expect.stringContaining('Second result — needs review') })
  await expect(read(id)).rejects.toThrow('Address unavailable')
  const name = 'experience:retry'
  await applyText(root, name, EXPERIENCE_EDITS)
  const entry = await registerSub(await project(root)).run(
    TOOLS.find(t => t.name === 'doc_outline')!,
    { name, filter: 'third replacement' },
  )
  if ('deny' in entry) throw Error(entry.deny)
  const [, code, section] = /^(\d+[a-z]+) +\d+ +(.+third replacement)$/m.exec(entry.result)!
  const body = (await edit(root, { name, section })).split('\n').slice(1).join('\n').trim()
  expect(body).toStartWith('### The script stopped')
  expect(await read(code!)).toContain(body)
}, 20000)

test('knowledge link review distinguishes a new break from an old one after a map refresh', async () => {
  const { changeLink } = await import('../../../workspace/knowledge-links')
  const { root, path, write } = await addressing('review-links')
  const file = '.shift/knowledge/experience-demo.md'
  const name = 'experience:demo'
  const topic = 'Edits'
  const nested = 'The script stopped on the third replacement'
  await applyText(root, name, EXPERIENCE_EDITS + '\n\n## Other\n\n### Another case\n\n**Why.** Another.\n\n**Do.** Retry.')
  await write('# Guide\n## First\n## Second')
  const add = async (section: string) =>
    ((await changeLink(await project(root), 'add', { file, topic, document: path, section })) as { id: string }).id
  const first = await add('First')
  const second = await add('Second')
  await write('# Guide\n## Second')
  const p = await project(root)
  let prints = await initialMap(p, await sessionSnapshot(p))
  let cursor = prints.cursor
  const updateMap: import('../../../core/src').MapUpdate = async change => {
    cursor = change(cursor)
  }
  const prepare = async () => {
    const tool = TOOLS.find(row => row.name === 'shift')!
    const reply = await tool.run({ action: 'prepare' }, { ...main(() => project(root)), level: 2, updateMap })
    if ('deny' in reply) throw Error(reply.deny)
    return reply.result
  }
  const sub = await readWorkerContext(p)
  const expected = 'Knowledge links: 1 unresolved, 0 new since startup. experience:demo (1)'
  expect(await prepare()).toContain(expected)
  expect(await prepareShift(p)).not.toContain('new since startup')
  const map = TOOLS.find(row => row.name === 'shift_read')!
  const refresh = async (full: boolean) => map.run({ name: 'map', full }, { ...main(() => project(root)), updateMap })
  await refresh(true)
  expect(await prepare()).toContain(expected)

  await write('# Guide\n## First')
  const now = await currentMap(await project(root), prints)
  prints = now.prints
  const worker = await readWorkerContext(await project(root), sub!.watch)
  for (const notice of [now.note, worker!.notice]) {
    expect(notice).toContain('Knowledge links unresolved: ' + second)
    expect(notice).toContain('Knowledge links resolve again: ' + first)
  }
  expect(now.note).toContain('sft links ' + second)
  expect(worker!.notice).not.toContain('sft links')
  expect((await currentMap(await project(root), prints)).note).toBe('')
  expect((await readWorkerContext(await project(root), worker!.watch))!.notice).toBe('')
  await refresh(false)
  for (let i = 0; i < 2; i++) expect(await prepare()).toContain('1 unresolved, 1 new since startup')
  const warning = 'Unresolved knowledge links: ' + second
  const warned = await edit(root, { name, section: topic })
  expect(warned).toContain(warning)
  expect(warned).toContain('shift_read(link="' + second + '")')
  expect(await edit(root, { link: second })).toContain('Missing or ambiguous document section')
  expect(await edit(root, { link: first })).toContain('Resolved')
  for (const extra of [{ name }, { case: 'list' }, { annotation: 'review' }, { reads: [{ name }] }, { link: 'k-xyz' }])
    expect(
      await map.run(
        { link: second, ...extra },
        main(() => project(root)),
      ),
    ).toHaveProperty('deny')
  expect(await edit(root, { name, section: nested })).toContain(warning)
  expect(await edit(root, { name, section: 'Other' })).not.toContain(warning)
  expect(await edit(root, { name, sections: [topic, 'Other'] })).toContain(warning)
  expect(await edit(root, { name, numbered: true })).not.toContain(warning)
  const addresses = native.query<any>(root, { action: 'address-view', paths: [file] })
  const record = addresses.rows.find((row: { path: string }) => row.path === file)
  const id = record.number + String.fromCharCode(97 + record.slots.findIndex((slot: { title: string }) => slot?.title === topic))
  expect(await edit(root, { ids: [id] })).toContain(warning)
  const replacement = await project(root)
  const fresh = await initialMap(replacement, await sessionSnapshot(replacement))
  cursor = fresh.cursor
  expect(await prepare()).toContain(expected)

  const cli = (...args: string[]) =>
    execFileSync('bun', [join(import.meta.dir, '../../../workspace/cli.mjs'), 'links', ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...outsideTerminalEnv(), HOME: root, USERPROFILE: root },
    })
  expect(cli('--review')).toContain(path + ' · links: 1 · topics: 1')
  expect(cli('--review', path)).toContain(second)
  expect(cli('--review', second)).toEqual(cli(second))
  expect(cli(second)).toContain(name)
  expect(cli('--review', first)).toContain(first + ' resolves')
  expect(cli('--review', 'k-dead')).toContain('Unknown knowledge link')
  expect(cli('--review', 'docs/another.md')).toContain('No knowledge links match')
  expect(JSON.parse(cli('--review', first, '--json'))).toEqual([])
  expect(JSON.parse(cli('--review', second, '--json'))).toEqual([expect.objectContaining({ id: second, file: name, document: path })])
  expect(cli('--review', name)).not.toContain(first + ' ')
  expect(JSON.parse(cli('--review', '--json'))).toEqual(JSON.parse(cli('--json')).filter((row: { problem: string }) => row.problem))
  await changeLink(await project(root), 'remove', { id: second })
  expect(await prepare()).not.toContain('Knowledge links:')
  expect(cli('--review')).toContain('No unresolved knowledge links.')
  expect((await currentMap(await project(root), prints)).note).not.toContain('resolve again')
}, 20000)

test('link commands accept map names at both ends and match dotted paths even after removal', async () => {
  const { root, file, path, write } = await addressing('link-names', 'docs/k-12.md')
  await write('# Guide\n## Check')
  await applyText(
    root,
    'experience:build',
    '---\nkind: experience\nabout: Build fails.\n---\n# Build tools\n## Build\n<!-- shift:summary Build fails. -->\n\n### Failed\n**Why.** Cache.\n**Do.** Retry.',
  )
  await applyText(
    root,
    'runbook:checks',
    '---\nkind: runbook\nabout: Run checks.\n---\n# Guide\n## Use\n<!-- shift:summary Check a task. -->\nRun it.',
  )
  const cli = (...args: string[]) =>
    execFileSync('bun', [join(import.meta.dir, '../../../workspace/cli.mjs'), ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...outsideTerminalEnv(), HOME: root, USERPROFILE: root },
    })
  const from = '.shift/knowledge/experience-build.md'
  const to = '.shift/knowledge/runbook-checks.md'
  const add = (a: string, b: string, section: string) => JSON.parse(cli('link', a, 'Build', b, section, '--json'))
  const topic = add('experience:build', 'runbook:checks', 'Use')
  expect(topic).toMatchObject({ file: 'experience:build', document: 'runbook:checks' })
  expect(() => add(from, to, 'Use')).toThrow('knowledge name')
  const doc = add('experience:build', './' + path, 'Check')
  expect(add('experience:build', path, 'Check')).toEqual(doc)
  expect(JSON.parse(cli('links', '--json'))).toHaveLength(2)
  expect(cli('links', './' + path)).toEqual(cli('links', path))
  expect(cli('links', topic.id)).toContain('runbook:checks')
  expect(await edit(root, { link: topic.id })).toContain('experience:build → Build')
  const escaped = 'experience:a%09b'
  const key = 'knowledge/experience-a\tb.md'
  native.query(root, { action: 'working-write', changes: { [escaped]: { text: EXPERIENCE_EDITS, revision: '' } } })
  expect(() => cli('link', '.shift/' + key, 'Edits', path)).toThrow('knowledge name')
  const legacy = cli('link', escaped, 'Edits', path)
  expect(cli('link', escaped, 'Edits', path)).toEqual(legacy)
  expect(cli('links', escaped)).toContain(escaped)
  expect(() => add('experience:absent', path, 'Check')).toThrow('sft map')
  expect(() => add('mechanism:build', path, 'Check')).toThrow('Mechanisms are standalone')
  expect(() => add('experience:build', 'docs/../' + path, 'Check')).toThrow('project-relative')
  await rm(file)
  for (const args of [[], ['--review'], ['--json'], ['--review', '--json']])
    expect(cli('links', './' + path, ...args)).toEqual(cli('links', path, ...args))
  expect(cli('links', '--review', doc.id)).toContain('Missing or inactive document')
  expect(cli('links', '--review', escaped)).toContain(JSON.parse(legacy).id)
  expect(() => cli('links', './')).toThrow('project-relative')
  expect(() => cli('links', './/etc/file.md')).toThrow('project-relative')
}, 20000)

test('a knowledge read checks only linked Shadow documents and skips the scan for a runbook target', async () => {
  const { changeLink } = await import('../../../workspace/knowledge-links')
  const { root, path, write } = await addressing('link-scope')
  const name = 'experience:demo'
  await applyText(root, name, EXPERIENCE_EDITS)
  await applyText(
    root,
    'runbook:check',
    '---\nkind: runbook\nabout: A procedure.\n---\n# Guide\n## Use\n<!-- shift:summary Check a task. -->\nRun it.',
  )
  await write('# Guide')
  await writeFile(join(root, 'docs/other.md'), '# Other')
  const add = async (document: string) =>
    changeLink(await project(root), 'add', { file: '.shift/knowledge/experience-demo.md', topic: 'Edits', document })
  await add('.shift/knowledge/runbook-check.md')
  const paths: string[][] = []
  const read = async () => {
    const p = await loadProject(
      {
        ...nodeStore,
        archive: async (dir, input) => {
          const request = JSON.parse(input)
          if (request.action === 'shadow-list') paths.push(request.paths)
          return native.run(dir, input)
        },
      },
      root,
      'observer',
    )
    const reply = await registerSub(p).run(
      TOOLS.find(t => t.name === 'shift_read')!,
      { name },
    )
    expect(reply).toMatchObject({ result: expect.stringContaining('## Edits') })
  }
  await read()
  expect(paths).toEqual([])
  await add(path)
  await read()
  expect(paths).toEqual([[path]])
}, 10000)

test('knowledge link notices respect helper visibility and recover after a missing file returns', async () => {
  const { changeLink } = await import('../../../workspace/knowledge-links')
  const { root, path, file, write } = await addressing('link-visibility')
  const name = 'experience:demo'
  await applyText(root, name, EXPERIENCE_EDITS)
  await write('# Guide')
  const { id } = (await changeLink(await project(root), 'add', {
    file: '.shift/knowledge/experience-demo.md',
    topic: 'Edits',
    document: path,
  })) as { id: string }
  const profile = { tools: false, notifyChanges: true }
  const context = await readWorkerContext(await project(root), undefined, profile)
  await rm(file)
  const missing = await readWorkerContext(await project(root), context!.watch, profile)
  expect(missing?.notice).toContain('Knowledge links unresolved: ' + id)
  expect(missing?.notice).not.toMatch(/shift_setup|sft links|shift_read/)
  const detail = async (link: string) =>
    registerSub(await project(root)).run(
      TOOLS.find(row => row.name === 'shift_read')!,
      { link },
    )
  expect(await detail(id)).toMatchObject({ result: expect.stringContaining(path) })
  const read = async () =>
    await registerSub(await project(root)).run(
      TOOLS.find(row => row.name === 'shift_read')!,
      { name },
    )
  expect(await read()).toMatchObject({ result: expect.stringContaining('Unresolved knowledge links: ' + id) })
  const settings = join(root, '.shift/settings.toml')
  const initial = await readFile(settings, 'utf8')
  await writeFile(settings, 'schema_version = 4\n[docs]\nsources=["docs"]\nexclude=["' + path + '"]\n')
  const hidden = await readWorkerContext(await project(root), missing!.watch, profile)
  expect(hidden?.notice).not.toContain(id)
  expect(await detail(id)).toEqual({ deny: 'Knowledge link unavailable.' })
  expect(await detail(id)).toEqual(await detail('k-ff'))
  expect(await read()).toMatchObject({ result: expect.not.stringContaining(id) })
  await writeFile(settings, initial)
  await write('# Guide')
  const back = await readWorkerContext(await project(root), missing!.watch, profile)
  expect(back?.notice).toContain('Knowledge links resolve again: ' + id)
  expect(await read()).toMatchObject({ result: expect.not.stringContaining(id) })
}, 10000)

test('Shadow notices abbreviate a collapsed document without changing its address or checkpoint', async () => {
  const { root, path, write, read, outline } = await addressing('long-notice')
  const original = '# Guide\n\n' + 'Details 🐙 '.repeat(2000) + 'PrivateTail379\n\n## Checks\nVerify'
  const collapsed = original.replaceAll('\n', '\\n')
  await write(original)
  const p = await project(root)
  let main = await initialMap(p, await sessionSnapshot(p))
  const profiles = [{ editShared: true }, {}, { tools: false }].map(profile => ({ ...profile, notifyChanges: true }))
  const watches = await Promise.all(profiles.map(async profile => (await readWorkerContext(p, undefined, profile))!.watch))
  async function observe(text: string) {
    await write(text)
    const update = await currentMap(await project(root), main)
    main = update.prints
    const notices = [update.note]
    for (const [i, profile] of profiles.entries()) {
      const next = await readWorkerContext(await project(root), watches[i], profile)
      watches[i] = next!.watch
      notices.push(next!.notice)
    }
    return notices
  }

  const broken = await observe(collapsed)
  const id = broken[0]!.match(/\+(\d+[a-z]+\d*) Guide/)![1]!
  expect(await outline()).toContain('PrivateTail379')
  expect(await read(id)).toContain(collapsed)
  const restored = await observe(original)
  for (const notice of [...broken, ...restored]) {
    expect(notice).toContain(path)
    expect(notice.length).toBeLessThan(1200)
    expect(notice).toContain('Guide\\n')
    expect(notice).toContain('…')
    expect(notice).not.toContain('PrivateTail379')
  }
  expect(restored[0]).toContain('-' + id)
  await expect(read(id)).rejects.toThrow('unavailable')
  expect(await observe(original)).toEqual(['', '', '', ''])
}, 20000)

test('long headings keep distinct review targets even when their previews match', async () => {
  const { prepareShift } = await import('../../../core/src/shift/preparation')
  const { root, path, write, annotate, read, map } = await addressing('long-review')
  const prefix = '🐙'.repeat(119)
  const first = prefix + '…'
  const second = '🐙'.repeat(1000)
  const source = `# ${first}\nFirst\n# ${second}\nSecond`
  await write(source)
  await map()
  await edit(root, { name: 'map', full: true })
  await annotate(second + ' range', '4')
  const p = await project(root)
  const baseline = await initialMap(p, await sessionSnapshot(p))
  await write(source.replace('First', 'Changed first').replace('Second', 'Changed second'))
  const changed = await currentMap(await project(root), baseline)
  expect(changed.note).toContain(`~1a ${first}`)
  expect(changed.note).toContain(`~1b ${prefix}…`)
  expect(changed.note).toContain(`${prefix}… — needs review`)
  expect(changed.note).not.toContain(second)
  expect(await prepareShift(await project(root))).toContain(`${path} → ${prefix}…`)
  expect(await read('1a')).toContain(first)
  expect(await read('1b')).toContain(second)
  await write(source)
  const restored = await currentMap(await project(root), changed.prints)
  expect(restored.note).toContain(`${prefix}… — verified`)
  expect(restored.note).not.toContain(second)
}, 10000)

test('a confirmed deletion retires every local version once, even for an identical replacement', async () => {
  const { root, file, path, write, map, annotate } = await addressing('retire-document')
  const body = '# Guide\n## Start\nRead the instructions.'
  await write(body)
  await annotate('Procedure', '3')
  const revision = async () => JSON.parse(await edit(root, { action: 'prepare', path, full: true })).revision
  await edit(root, { action: 'annotate', path, revision: await revision(), replacement: 'Old introduction' })
  await edit(root, { action: 'pin', path, revision: await revision(), section: 'Pin', lines: '3' })
  const stale = await revision()
  const changed = body.replace('instructions', 'new procedure')
  await write(changed)
  await annotate('Procedure', '3')
  await write(body)
  const p = await project(root)
  const first = await sessionSnapshot(p)
  expect(first.files.find(f => f.name === 'map')?.text).toContain('Old introduction')
  const main = await initialMap(p, first)
  const worker = await readWorkerContext(p)
  await rm(file)
  const deleted = await currentMap(await project(root), main)
  expect(deleted.note).toContain('`docs/guide.md` (deleted)')
  expect((await currentMap(await project(root), deleted.prints)).note).toBe('')
  const other = await readWorkerContext(await project(root), worker?.watch)
  expect(other?.notice).toContain('- docs/guide.md')
  expect((await readWorkerContext(await project(root), other?.watch))?.notice).toBe('')
  for (const text of [body, changed]) {
    await write(text)
    const restored = await map()
    expect(restored).toContain('guide.md')
    expect(restored).not.toMatch(/See details|Old introduction|pinned:|needs review/)
    const inspect = JSON.parse(await edit(root, { action: 'inspect', path }))
    expect(inspect.counts).toMatchObject({ hints: 0, pins: 0, virtual: 0, review: 0 })
    expect(inspect.description).toBe('')
  }
  await write(body)
  await expect(edit(root, { action: 'annotate', path, revision: stale, replacement: 'Stale' })).rejects.toThrow(/conflict/i)
}, 20000)

test('a fresh observer distinguishes deletion from exclusion, a broken scan and unavailable content', async () => {
  const { root, file, write, map, annotate } = await addressing('shadow-return')
  const body = '# Guide\nKeep this.'
  await write(body)
  await annotate()
  const settings = join(root, '.shift/settings.toml')
  const saved = await readFile(settings, 'utf8')
  await rm(file)
  await writeFile(settings, 'schema_version = 4\n[docs]\nsources=["docs"]\nexclude=["docs/guide.md"]')
  expect(await map()).not.toContain('guide.md')
  await writeFile(settings, saved)
  await sessionFiles(await project(root), { refresh: false })
  await write(body)
  expect(await map()).toContain('See details')
  const p = await project(root)
  p.store.list = async () => []
  expect((await sessionFiles(p)).find(f => f.name === 'map')?.text).not.toContain('guide.md')
  await writeFile(file, Buffer.from([0xff, 0]))
  expect(await map()).not.toContain('See details')
  if (process.platform !== 'win32') {
    await rm(file)
    await symlink('nonexistent', file)
    expect(await map()).not.toContain('See details')
    await rm(file)
  }
  await write(body)
  expect(await map()).toContain('See details')
  await rm(file)
  expect(await map()).toContain('No documents yet.')
  await write(body)
  expect(await map()).not.toContain('See details')
}, 20000)

test('a different branch and an uncertain checkout preserve hints; a deletion on the original branch retires them', async () => {
  const root = await scratch('branch-absence')
  const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'core.hooksPath=/dev/null', ...args])
  git('init', '-q', '-b', 'original')
  await begin(root)
  const path = 'docs/guide.md'
  const file = join(root, path)
  const body = '# Guide\nRestore me'
  await mkdir(join(root, 'docs'))
  await writeFile(file, body)
  const revision = JSON.parse(await edit(root, { action: 'prepare', path, full: true })).revision
  await edit(root, { action: 'annotate', path, revision, replacement: 'Original branch hint' })
  const map = async () => (await sessionFiles(await project(root))).find(f => f.name === 'map')!.text
  await rm(file)
  git('symbolic-ref', 'HEAD', 'refs/heads/other')
  expect(await map()).not.toContain('Original branch hint')
  git('symbolic-ref', 'HEAD', 'refs/heads/original')
  const lock = join(root, '.git/index.lock')
  await writeFile(lock, '')
  await map()
  await rm(lock)
  await writeFile(file, body)
  expect(await map()).toContain('Original branch hint')
  await rm(file)
  await map()
  await writeFile(file, body)
  expect(await map()).not.toContain('Original branch hint')
}, 20000)

test('a checkout can remove the tracked file from the index before HEAD switches branches', async () => {
  const root = await scratch('index-before-head')
  const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'core.hooksPath=/dev/null', ...args])
  git('init', '-q', '-b', 'original')
  await begin(root)
  await mkdir(join(root, 'docs'))
  const path = 'docs/guide.md'
  const file = join(root, path)
  const body = '# Guide\nKeep this.'
  await writeFile(file, body)
  git('add', path)
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'Fixture')
  const revision = JSON.parse(await edit(root, { action: 'prepare', path })).revision
  await edit(root, { action: 'annotate', path, revision, replacement: 'Read before starting' })
  const map = async () => (await sessionFiles(await project(root))).find(f => f.name === 'map')!.text
  git('rm', '-q', path)
  await map()
  git('restore', '--source=HEAD', '--staged', '--worktree', '--', path)
  expect(await map()).toContain('Read before starting')
  for (const flag of ['skip-worktree', 'assume-unchanged']) {
    git('update-index', '--' + flag, path)
    await rm(file)
    await map()
    await writeFile(file, body)
    git('update-index', '--no-' + flag, path)
    expect(await map()).toContain('Read before starting')
  }
  git('switch', '--quiet', '--detach')
  await rm(file)
  await map()
  await writeFile(file, body)
  git('switch', '--quiet', 'original')
  expect(await map()).toContain('Read before starting')
  await rm(file)
  await map()
  await writeFile(file, body)
  expect(await map()).not.toContain('Read before starting')
}, 15000)

test('editing a sibling on another branch does not transfer ownership of an identical version', async () => {
  const root = await scratch('mixed-branches')
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args])
  git('init', '-q', '-b', 'first')
  await begin(root)
  const path = 'docs/guide.md'
  const file = join(root, path)
  const body = '# Start\nOne\n# Finish\nTwo'
  await mkdir(join(root, 'docs'))
  await writeFile(file, body)
  const annotate = async (section: string) => {
    const revision = JSON.parse(await edit(root, { action: 'prepare', path, full: true })).revision
    await edit(root, {
      action: 'annotate',
      path,
      section: section + ' detail',
      lines: section === 'Start' ? '2' : '4',
      revision,
      replacement: 'Advice for ' + section,
    })
  }
  await annotate('Start')
  git('symbolic-ref', 'HEAD', 'refs/heads/second')
  await annotate('Finish')
  await rm(file)
  await sessionFiles(await project(root))
  git('symbolic-ref', 'HEAD', 'refs/heads/first')
  await writeFile(file, body)
  expect(await edit(root, { name: 'map', full: true })).toContain('Advice for Start')
}, 15000)

test('nested checkouts and broken root links are not ordinary empty sources', async () => {
  const { root, file, write, map, annotate } = await addressing('nested-checkout')
  const docs = join(root, 'docs')
  execFileSync('git', ['-C', docs, 'init', '-q', '-b', 'first'])
  await write('# Guide')
  await annotate()
  execFileSync('git', ['-C', docs, 'symbolic-ref', 'HEAD', 'refs/heads/other'])
  await rm(file)
  await map()
  execFileSync('git', ['-C', docs, 'symbolic-ref', 'HEAD', 'refs/heads/first'])
  await write('# Guide')
  expect(await map()).toContain('See details')
  if (process.platform !== 'win32') {
    await rm(docs, { recursive: true })
    await symlink('missing', docs)
    expect(await map()).not.toMatch(/maps `docs\/`|No documents yet/)
    await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs/start.md"]')
    expect(await map()).not.toMatch(/docs\/start.md|No documents yet/)
  }
}, 15000)

test('Short addresses retire on a fresh map, direct read and outline without a watch', async () => {
  const { write, read, outline, map, file, annotate } = await addressing('direct-address')
  await write('# A\nFirst\n#\nOutside\n# B\n## A\nNested\n## Setup — Linux\nInstall')
  await outline()
  expect(await read('1a')).toEndWith('First')
  await annotate('Linux install', '9')
  expect(await outline('1')).toContain('1d  8  B → Setup — Linux')
  expect(await outline('1')).toContain('1e  9  Linux install — See details')
  await write('# A\nOne\n# A\nOther')
  await expect(outline('1a')).rejects.toThrow('unavailable')
  await write('# A\nOther')
  await expect(read('1a')).rejects.toThrow('unavailable')
  expect(await map()).toContain('1 `guide.md`')
  await rm(file)
  await map()
  await write('# A\nSecond')
  await expect(read('1')).rejects.toThrow('unavailable')
  expect(await outline()).toContain('2a  1  A')
  await rm(file)
  await expect(read('2a')).rejects.toThrow('unavailable')
  await write('# A\nThird')
  await expect(read('2a')).rejects.toThrow('unavailable')
  expect(await outline()).toContain('3a  1  A')
}, 20000)

test('Short addresses distinguish explicit reassignment from moving a verified passage', async () => {
  const { write, annotate, read, outline } = await addressing('virtual-address', 'docs/help.txt')
  const first = 'Open the account settings before you start the recovery procedure.'
  await write(first + '\nAnother procedure')
  expect(await annotate('Recovery', '1')).toContain('1a Recovery')
  await write('Notes\n' + first + '\nAnother procedure')
  expect(await read('1a')).toEndWith(first)
  expect(await annotate('Recovery', '2')).toContain('1a Recovery')
  expect(await annotate('Recovery', '3')).toContain('1b Recovery')
  await expect(outline('1a')).rejects.toThrow('unavailable')
  await expect(read('1a')).rejects.toThrow('unavailable')
  expect(await read('1b')).toEndWith('Another procedure')
}, 20000)

test('Short addresses issue one page concurrently, reuse only after two changes and preserve the generation', async () => {
  const { write, read, outline, registry } = await addressing('reused-address')
  const lines = Array.from({ length: 55 }, (_, i) => '# Topic ' + i + '\nText ' + i)
  await write(lines.join('\n'))
  const [left, right] = await Promise.all([outline(undefined, 1), outline(undefined, 1)])
  expect(left).toBe(right)
  expect(left).toContain('No file description.')
  expect(registry().rows[0].slots.length).toBe(49)
  const revision = registry().revision
  await outline('1', 1)
  expect(registry().revision).toBe(revision)
  lines.shift()
  await write(lines.join('\n'))
  await expect(read('1a')).rejects.toThrow('unavailable')
  lines.unshift('# Intro')
  await write(lines.join('\n'))
  expect(await outline('1', 1)).toContain('1ax  1  Intro')
  lines.unshift('# Change')
  await write(lines.join('\n'))
  expect(await outline('1', 1)).toContain('1a2  1  Change')
  expect(await read('1a2')).toEndWith('# Change')
  await expect(read('1a2', '1a')).rejects.toThrow('unavailable')
}, 20000)

test("Short addresses use each knowledge observer's own heading fingerprints", async () => {
  const { root } = await addressing('knowledge-address')
  const name = 'experience:demo'
  const body = EXPERIENCE_EDITS.split('## Edits')[0] + '# Runbook\n## A\nFirst\n## B\nSecond'
  await applyText(root, name, body)
  const start = await changedRecords(await project(root), null, 'other')
  const worker = (await readWorkerContext(await project(root)))!
  await applyText(root, name, body + ' updated\n## C\nThird')
  const main = await changedRecords(await project(root), start.seen, 'other')
  const next = await readWorkerContext(await project(root), worker.watch)
  for (const note of [main.body, next?.notice]) {
    expect(note).toMatch(/~1[a-z]+ Runbook → B/)
    expect(note).toMatch(/\+1[a-z]+ Runbook → C/)
    expect(note).not.toContain('Runbook → A')
  }
}, 20000)

test('Short addresses fall back to paths when a reader would have to edit Git exclusions', async () => {
  const { root, write, outline, registry } = await addressing('read-only-address')
  await write('# Guide\nText')
  execFileSync('git', ['init', '-q', root])
  const exclude = join(root, '.git/info/exclude')
  const before = await readFile(exclude, 'utf8')
  expect(await outline()).toStartWith('docs/guide.md —')
  expect(registry().rows).toEqual([])
  expect(await readFile(exclude, 'utf8')).toBe(before)
}, 10000)

test('preparation and change notices omit issued addresses when Git no longer protects the registry', async () => {
  const { root, path, write, read, map, annotate } = await addressing('review-address')
  const { prepareShift } = await import('../../../core/src/shift/preparation')
  await write('# Guide\n## Start\nRun this')
  await map()
  await edit(root, { name: 'map', full: true })
  await annotate('Opening', '3')
  expect(await read('1b')).toContain('Run this')
  const p = await project(root)
  execFileSync('git', ['init', '-q', root])
  const exclude = join(root, '.git/info/exclude')
  const before = await readFile(exclude, 'utf8')
  const editor = registerSub(p, true)
  const worker = await editor.context()
  await write('# Guide\n## Start\nStop here')
  await expect(read('1b')).rejects.toThrow('unavailable')
  const notice = await editor.context(worker?.memory)
  expect(notice?.notice).toContain(path + ' — Guide → Start · Opening — needs review')
  expect(notice?.notice.split(path)).toHaveLength(2)
  expect(notice?.notice).toContain('Refresh doc_outline for current addresses.')
  expect(notice?.notice).not.toContain('IDs ')
  for (const role of ['main', 'worker'] as const) {
    const full = await readMapped(p, '.shift/map', undefined, role)
    expect(full).toContain('Hints to review: 1 · doc_outline')
    expect(full).not.toContain('See details')
  }
  const report = await prepareShift(p)
  expect(report).toContain('docs/guide.md → Opening')
  expect(report).not.toContain('1b docs/guide.md')
  expect(await readFile(exclude, 'utf8')).toBe(before)
}, 10000)

test('Short addresses reconcile confirmed edits, failed batches and folder views independently of delivery', async () => {
  const { root, file, write, read, map } = await addressing('retire-silently')
  const other = join(root, 'docs/other.md')
  await write('# A\nOne')
  await writeFile(other, '# Other')
  const p = await project(root)
  const start = await initialMap(p, await sessionSnapshot(p))
  await edit(root, { name: 'map', full: true })
  await write('# B')
  const own = await currentMap(await project(root), start, { evidence: () => () => true })
  expect(own.note).toContain('Edited: docs/guide.md')
  expect(own.note).not.toContain('(changed)')
  await write('# A\nChanged')
  await expect(read('1a')).rejects.toThrow('unavailable')
  expect(await edit(root, { name: 'map', full: true })).toContain('b A')
  await write('# A\nChanged\n# A\nNew')
  await rm(other)
  await expect(read('1b', '2a')).rejects.toThrow('unavailable')
  await write('# A\nNew')
  await expect(read('1b')).rejects.toThrow('unavailable')
  await writeFile(other, '# Other')
  await map()
  await rm(file)
  const folder = await registerSub(await project(root)).run(
    TOOLS.find(t => t.name === 'doc_outline')!,
    { path: 'docs/' },
  )
  expect(folder).toMatchObject({ result: expect.stringContaining('other.md') })
  await write('# A\nAgain')
  await expect(read('1')).rejects.toThrow('unavailable')
}, 20000)

test('Short addresses keep a repeated knowledge title on the mapped H2 and paths without Git exclusions', async () => {
  const { root, path, write, read, map } = await addressing('mapped-title')
  await write('# A\nOne\n# B\nTwo')
  await applyText(root, 'experience:demo', EXPERIENCE_EDITS.split('## Edits')[0] + '# Deploy\n## Deploy\nShip\n## Rollback\nUndo')
  const view = await map()
  const id = view.match(/- (\d+) `experience:demo`/)![1]!
  const code = view.match(/^  - ([a-z]+) Deploy$/m)![1]!
  const result = await read(id + code)
  expect(result).toContain('Deploy → Deploy')
  expect(result).not.toContain('Undo')
  const revision = JSON.parse(await edit(root, { action: 'inspect', path })).revision
  await expect(edit(root, { action: 'selective', revision, path, sections: ['A'] })).rejects.toThrow()
  execFileSync('git', ['init', '-q', root])
  await writeFile(join(root, 'docs/new.md'), '# Next')
  const fallback = await map()
  expect(fallback).toContain('`docs/guide.md`')
  expect(fallback).not.toMatch(/selective|hidden/)
  expect(fallback).not.toContain('  - B')
  await expect(read(id + code)).rejects.toThrow('unavailable')
}, 15000)

test('Short addresses return only affected hints and the latest retired generation to both observers', async () => {
  const { root, write, path, outline, annotate } = await addressing('generation-notice')
  const lines = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', letter => '# ' + letter + '\nDetails')
  await write(lines.join('\n'))
  await outline()
  lines.shift()
  await write(lines.join('\n'))
  await outline()
  const last = lines.pop()!
  await write(lines.join('\n'))
  await outline()
  await write([...lines, last].join('\n'))
  expect(await outline()).toContain('1a2  49  Z')
  expect(await annotate('Details B', '1-2')).toContain('Details B')
  const saved = native.query<any>(root, { action: 'document-read', file: path, shadow: true })
  const reply = await edit(root, { action: 'replace', path, revision: saved.revision, lines: '4', replacement: 'Changed' })
  expect(reply).toContain('~1c C')
  expect(reply).not.toContain('1b B')
  const p = await project(root)
  const previous = await initialMap(p, await sessionSnapshot(p))
  const worker = (await readWorkerContext(await project(root)))!
  await write(lines.join('\n'))
  expect((await currentMap(await project(root), previous)).note).toContain('-1a2 Z')
  expect((await readWorkerContext(await project(root), worker.watch))?.notice).toContain('-1a2 Z')
}, 20000)

test('Short addresses retire even when the requested outline is ambiguous', async () => {
  const { root, write, read, outline, registry } = await addressing('ambiguous-outline')
  await write('# A\nFirst')
  await outline()
  await write('# A\nFirst\n# A\nSecond\n# Extra')
  const result = await registerSub(await project(root)).run(
    TOOLS.find(t => t.name === 'doc_outline')!,
    { id: '1', section: 'A' },
  )
  expect(result).toHaveProperty('deny')
  expect(registry().rows[0].slots).toHaveLength(1)
  await write('# A\nSecond')
  await expect(read('1a')).rejects.toThrow('unavailable')
}, 15000)

test('Short addresses keep virtual pins attached to their own rows on an archived page', async () => {
  const { root, path, write, map, read } = await addressing('archived-pin')
  await write('---\narchived: true\ndescription: History\n---\n# Old\nFirst\nRecover the account here.')
  // The archive already carries the import receipt from the previous release.
  const archive = (file: string) => import(pathToFileURL(join(native.plugin, 'archive', file)).href)
  const { openStore } = await archive('store.mjs')
  const { contentID } = await archive('records.mjs')
  const db = openStore(join(root, '.shift/history.db'))
  try {
    const managed = [contentID(await realpath(root))]
    db.transactionSync(() => db.putSync('shadow:' + contentID(path), { path, versions: [], revision: 'imported', managed }))
  } finally {
    db.close()
  }
  expect(await map()).toContain('[archived]')
  const revision = async () => JSON.parse(await edit(root, { action: 'prepare', path, full: true })).revision
  await edit(root, { action: 'pin', path, revision: await revision(), section: 'Recovery', lines: '7' })
  const check = async () => {
    expect(await map()).toContain('· Recovery')
    const view = await edit(root, { name: 'map', full: true })
    const code = view.match(/^  - ([a-z]+) Recovery$/m)?.[1]
    expect(code).toBeDefined()
    const text = await read('1' + code)
    expect(text).toContain('Recovery — lines 7-7')
    expect(text).not.toContain('First')
  }
  await check()
  await expect(edit(root, { action: 'selective', path, revision: await revision(), sections: [] })).rejects.toThrow()
  await check()
}, 15000)

test('Short address removals refer to the generation observed by each reader', async () => {
  const { root, write, outline } = await addressing('lagging-reader')
  await write('# A')
  await outline()
  const p = await project(root)
  const main = await initialMap(p, await sessionSnapshot(p))
  const worker = (await readWorkerContext(p))!
  for (const title of ['B', 'A', 'B']) {
    await write('# ' + title)
    await outline()
  }
  for (const message of [
    (await currentMap(await project(root), main)).note,
    (await readWorkerContext(await project(root), worker.watch))?.notice,
  ]) {
    expect(message).toContain('-1a A')
    expect(message).not.toContain('-1c A')
    expect(message).toContain('+1d B')
  }
}, 15000)

test('Short addresses observe plain and numbered path reads without issuing codes', async () => {
  const { root, path, write, read, outline, file, registry } = await addressing('path-observation')
  const tool = TOOLS.find(t => t.name === 'shift_read')!
  const call = async (numbered: boolean, sub: boolean) =>
    sub
      ? registerSub(await project(root)).run(tool, { path, numbered })
      : tool.run(
          { path, numbered },
          main(() => project(root)),
        )
  for (const [i, sub] of [true, true, false].entries()) {
    const id = String(i + 1)
    await write('# A\nFirst')
    expect(await outline()).toContain(id + 'a  1  A')
    const version = registry().revision
    expect(await call(i > 0, sub)).toHaveProperty('result')
    expect(registry().revision).toBe(version)
    await write('# A\nFirst\n# A\nSecond\n# Extra')
    expect(await call(i > 0, sub)).toMatchObject({ result: expect.stringContaining('Second') })
    expect(registry().rows[0].slots).toHaveLength(1)
    await write('# A\nSecond')
    await expect(read(id + 'a')).rejects.toThrow('unavailable')
    await rm(file)
    expect(await call(i > 0, sub)).toHaveProperty('deny')
    await write('# A\nFirst')
    await expect(read(id)).rejects.toThrow('unavailable')
  }
}, 30000)

test('Short address receipts advance the writer across multiple heading changes', async () => {
  const { root, path, write } = await addressing('writer-generation')
  await write('# A')
  await edit(root, { name: 'map', full: true })
  const p = await project(root)
  let map = await initialMap(p, await sessionSnapshot(p))
  let watch = (await readWorkerContext(p))!.watch
  const tool = TOOLS.find(t => t.name === 'shift_record')!
  for (const title of ['B', 'A']) {
    const saved = native.query<any>(root, { action: 'document-read', file: path, shadow: true })
    const change = await tool.run(
      { action: 'replace', path, revision: saved.revision, lines: 'all', replacement: '# ' + title },
      {
        ...main(() => project(root)),
        receipt: async (p, path, before, after, budget, navigation) => {
          map = acknowledgeWrite({ map, seen: {}, running: 0 }, p, path, before, after, undefined, budget, navigation).map!
          watch = acknowledgeWorkerWrite(watch, p, path, before, after, budget, navigation)
        },
      },
    )
    expect(change).toMatchObject({ result: expect.stringContaining(title === 'A' ? '+1c A' : '+1b B') })
  }
  await write('# C')
  for (const message of [
    (await currentMap(await project(root), map)).note,
    (await readWorkerContext(await project(root), watch))?.notice,
  ]) {
    expect(message).toContain('-1c A')
    expect(message).not.toContain('-1a A')
  }
}, 20000)

test('Short addresses retire missing files on a rejected folder selection', async () => {
  const { root, file, write, outline, read } = await addressing('rejected-folder')
  await Promise.all(Array.from({ length: 50 }, (_, i) => writeFile(join(root, 'docs', i + '.md'), '# Other')))
  for (const [i, query] of [{ page: 2 }, { section: 'A' }].entries()) {
    await write('# A\nFirst')
    const id = (await outline()).split(' ')[0]!
    await rm(file)
    const result = await registerSub(await project(root)).run(
      TOOLS.find(t => t.name === 'doc_outline')!,
      { path: 'docs/', ...query },
    )
    expect(result).toHaveProperty('deny')
    await write('# A\nOther ' + i)
    await expect(read(id)).rejects.toThrow('unavailable')
  }
}, 15000)

test('Short addresses distinguish a literal arrow from the separator between headings', async () => {
  const { write, outline, read, map } = await addressing('literal-arrow')
  await write('# A\n## B\nFirst')
  expect(await outline()).toContain('1b  2  A → B')
  await write('# A\n# A → B\nSecond')
  await expect(read('1b')).rejects.toThrow('unavailable')
  expect(await outline()).toContain('1c  2  A → B')
  expect(await read('1c')).toEndWith('Second')
  await write('# A\n## B\nThird')
  await map()
  await expect(read('1c')).rejects.toThrow('unavailable')
}, 15000)

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'preparation reports a readable directory without search permission',
  async () => {
    const { root, write } = await addressing('search-denied')
    await write('# Start')
    const { prepareShift } = await import('../../../core/src/shift/preparation')
    const dir = join(root, 'docs')
    const p = await project(root)
    await chmod(dir, 0o400)
    try {
      expect(await readdir(dir)).toContain('guide.md')
      expect(await prepareShift(p)).toContain('Document check unavailable')
    } finally {
      await chmod(dir, 0o700)
    }
    expect(await prepareShift(p)).toContain('Documents: 1')
  },
)

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'preparation labels partial counts and never reports an unreadable file as reviewed',
  async () => {
    const { root, write, path, map, annotate } = await addressing('unreadable')
    const { prepareShift } = await import('../../../core/src/shift/preparation')
    await write('# Guide\n## Start\nOriginal')
    await map()
    await annotate()
    await write('# Guide\n## Start\nChanged')
    const file = join(root, path)
    await chmod(file, 0)
    try {
      const unknown = await prepareShift(await project(root))
      expect(unknown).toContain('review counts unavailable')
      expect(unknown).not.toMatch(/Review: 0|Without description: 0/)
      await writeFile(join(root, 'docs/other.md'), '# Other')
      const mixed = await prepareShift(await project(root))
      expect(mixed).toContain('readable documents only')
      expect(mixed).toContain('Without description: 1')
    } finally {
      await chmod(file, 0o600)
    }
    expect(await prepareShift(await project(root))).toContain('Review: 1 documents')
  },
)

test('a blocked sibling cannot hide a subsequent edit and a read cannot consume its review', async () => {
  const { root, write, path, map, annotate } = await addressing('late-review')
  const initial =
    '# Guide\n## Start\nThis first passage is long enough to identify independently when the next section changes.\n## Next\nOther'
  await write(initial)
  await map()
  await annotate('Opening', '3')
  const p = await project(root)
  let looks: Looks = { ...FRESH_LOOKS, map: await initialMap(p, await sessionSnapshot(p)) }
  const courier: RecordCourier = {
    project: async () => p,
    looks: async () => looks,
    updateLooks: async change => {
      looks = change(looks)
    },
  }
  const read = { own: false, readOnly: true }
  await beforeTool(courier)
  await beforeTool(courier)
  await afterToolRecords(courier, [], read)
  await afterToolRecords(courier, [], null)
  expect(looks.mapNotes).toBeUndefined()
  const before = await beforeTool(courier)
  const content = initial.replace('Other', 'Changed')
  await write(content)
  const notes = await afterToolRecords(courier, before, { own: false, readOnly: false, written: join(root, path), content })
  expect(notes.map(n => n.body).join('')).toContain('Edited: ' + path)
  const opening = await beforeTool(courier)
  await write(content.replace('first passage', 'new text'))
  const first = await afterToolRecords(courier, opening, read)
  expect(first).toEqual([])
  const next = await afterToolRecords(courier, await beforeTool(courier), read)
  const notice = next.map(n => n.body).join('')
  expect(notice).toContain('needs review')
  expect(notice).toContain('Compare the flagged hints')
  expect(await afterToolRecords(courier, await beforeTool(courier), read)).toEqual([])
})

test('partial reads warn once about affected sources without consuming pending hints', async () => {
  const { root, write, path, map, annotate } = await addressing('prepare-review')
  await write('# Guide\n## Start\nRun this\n## Next\nKeep this')
  await map()
  await edit(root, { name: 'map', full: true })
  await annotate('Opening', '3')
  await annotate('Follow-up', '5')
  await writeFile(join(root, 'src.ts'), 'export const limit = 2')
  const binding = { path, section: 'Guide → Start', reason: 'Checked limit.', sources: [{ path: 'src.ts' }] }
  const preview = await saveSources(await project(root), binding)
  await saveSources(await project(root), binding, preview.revision)
  await writeFile(join(root, 'src.ts'), 'export const limit = 3')
  await write('# Guide\n## Start\nStop here\n## Next\nChange this')
  const p = await project(root)
  const { prepareShift } = await import('../../../core/src/shift/preparation')
  const { archiveCall } = await import('../../../core/src/project/archive')
  const registry = () => archiveCall(p, { action: 'address-view', paths: [path] })
  const before = await registry()
  const report = await prepareShift(p)
  expect(report).toContain('Review: 1 documents, 0 descriptions, 2 named passages')
  expect(report).toContain('docs/guide.md → Opening')
  expect(report).toContain('1 records to check')
  expect(report).toContain('Sources: 1 changed')
  expect(await registry()).toEqual(before)
  let cursor = await initialMap(p, await sessionSnapshot(p))
  const reader = TOOLS.find(t => t.name === 'shift_read')!
  const call = main(async () => p)
  const batch = { reads: [{ id: '1b' }, { path: 'docs/absent.md' }, { path }] }
  expect(await reader.run(batch, call)).toHaveProperty('deny')
  const reply = await reader.run({ ...batch, partial: true }, call)
  if ('deny' in reply) throw Error(reply.deny)
  expect(reply.result).toContain('Stop here')
  expect(reply.result).toContain('ERROR')
  expect(reply.result).not.toMatch(/Hints to review|Compare the flagged hints|section not located/)
  expect(reply.result.match(/Recheck sources/g)).toHaveLength(1)
  expect(reply.result).toContain('Recheck sources for docs/guide.md → Guide → Start')
  expect(await reader.run({ path }, call)).toEqual({ result: expect.not.stringContaining('Hints to review') })
  expect(await prepareShift(p)).toEqual(report)
  const editor = registerSub(p, true)
  const worker = await editor.context()
  expect((await editor.context(worker?.memory))?.notice).toBe('')
  await annotate('Opening', '3')
  cursor = (await currentMap(await project(root), cursor)).prints
  expect(await reader.run({ path }, call)).toEqual({ result: expect.not.stringContaining('Hints to review') })
  await write('# Guide\n## Start\nRestart\n## Next\nChange this')
  const later = await currentMap(await project(root), cursor)
  expect(later.note.match(/needs review/g)).toHaveLength(1)
  expect(later.note).toContain('Compare the flagged hints')
  expect(later.note).not.toContain('Do the hints still help')
  expect((await currentMap(await project(root), later.prints)).note).toBe('')
}, 20000)

test('explicit project sections show starting points without consuming change notices', async () => {
  const { root, write, read, map, path, annotate } = await addressing('source-reader')
  await write('# Guide\n## Start\nStart here\n## Details\nSearch here')
  await writeFile(join(root, 'src.ts'), 'export function run() { return true }')
  const source = { path: 'src.ts', symbol: 'run', focus: true }
  const draft = { path, section: 'Guide → Start', reason: 'Checked run.', sources: [source] }
  await expect(saveSources(await project(root), { ...draft, sources: [source, source] })).rejects.toThrow('once')
  const preview = await saveSources(await project(root), draft)
  await saveSources(await project(root), draft, preview.revision)
  expect(await map()).not.toContain('src.ts')
  await edit(root, { name: 'map', full: true })
  expect((await read('1b', '1c')).match(/src\.ts L1 run/g)).toHaveLength(1)
  expect(await read('1c')).not.toContain('src.ts')
  await annotate('Header only', '1-2')
  const result = await registerSub(await project(root, 'reader')).run(
    TOOLS.find(t => t.name === 'shift_read')!,
    {
      reads: [
        { path, section: 'Start' },
        { path, section: 'Header only' },
        { path, section: 'Details' },
        { path, numbered: true },
      ],
    },
  )
  if ('deny' in result) throw Error(result.deny)
  expect(result.result).toContain('Start here')
  expect(result.result.match(/src\.ts L1 run/g)).toHaveLength(1)
  expect(await edit(root, { path, section: 'Start', numbered: true })).not.toContain('src.ts')
  await writeFile(join(root, 'src.ts'), '\nexport function run() { return true }')
  const seen = (await changedRecords(await project(root), null, 'other')).seen
  expect(await read('1b')).toContain('src.ts L2 run')
  await writeFile(join(root, 'src.ts'), 'export function run() { return false }')
  const stale = await read('1b')
  expect(stale).toContain('Recheck sources')
  expect(stale).toContain('src.ts (recheck) run')
  expect(await read('1c')).not.toMatch(/src\.ts|Recheck sources/)
  const change = await changedRecords(await project(root), structuredClone(seen), 'other')
  expect(change.body).toContain('sources need review')
  expect((await changedRecords(await project(root), structuredClone(change.seen), 'other')).body).toBeNull()
  const remove = { ...draft, sources: [] }
  await saveSources(await project(root), remove, (await saveSources(await project(root), remove)).revision)
  expect(await read('1b')).not.toContain('src.ts')
}, 15000)

test('mechanism inspection preserves the selected entry point and verifies the other dependencies', async () => {
  const root = await scratch('source-focus')
  await begin(root)
  const path = mechanismPath
  await writeFile(join(root, 'src.ts'), 'export function deliver() { return true }')
  await writeFile(join(root, 'other.txt'), 'one')
  await edit(root, { action: 'replace', name: mechanismName, revision: 'new', lines: 'all', replacement: mechanism })
  const draft = { path, reason: 'Checked retry.', sources: [{ path: 'other.txt' }, { path: 'src.ts', symbol: 'deliver', focus: true }] }
  const preview = await saveSources(await project(root), draft)
  await saveSources(await project(root), draft, preview.revision)
  const inspect = () => edit(root, { action: 'inspect', name: mechanismName })
  const [revision, json] = (await inspect()).split('\n')
  expect(JSON.parse(json!).sources).toEqual(draft.sources)
  await edit(root, { action: 'confirm', name: mechanismName, revision })
  expect((await sourceReports(await project(root)))[0]?.sources.map(s => !!s.focus)).toEqual([false, true])
  const output = await readMechanism(root, {}, true)
  expect(output).toContain('[Shadow Code] src.ts · deliver')
  const source = output.match(/sources="([^"]+)"/)?.[1]
  expect(await readMechanism(root, { sources: source }, true)).toContain('return true')
  expect(await readMechanism(root, { numbered: true })).not.toContain('Shadow Code')
  await writeFile(join(root, 'other.txt'), 'two')
  expect(await readMechanism(root)).toContain('Changed: other.txt')
}, 15000)

test('source bindings narrow mechanism checks, verify explicitly and notify each reader once', async () => {
  const root = await scratch('source-notices')
  await begin(root)
  const path = mechanismPath
  const src = join(root, 'src.ts')
  const text = 'export function deliver() { return true }'
  await writeFile(src, text)
  const saved = await edit(root, { action: 'replace', name: mechanismName, revision: 'new', lines: 'all', replacement: mechanism })
  const version = saved.split(/\s+/)[1]
  const binding = { path, reason: 'Tested a retry after delivery.', sources: [{ path: 'src.ts', symbol: 'deliver' }] }
  await expect(saveSources(await project(root), { ...binding, sources: [{ path: 'else.ts' }] })).rejects.toThrow('every mechanism')
  const preview = await saveSources(await project(root), binding)
  expect(await readMechanism(root)).toContain('Unverified')
  await saveSources(await project(root), binding, preview.revision)
  expect((await sourceInventory(await project(root), 'src.ts')).map(row => row.reason)).toEqual([binding.reason])
  await writeFile(src, text + '\nexport const version = 2')
  expect(await readMechanism(root)).toBe(
    version +
      '\n' +
      mechanism +
      '\n\n[Shadow Code] Code map (no selected starting point) → shift_read(name="mechanism:delivery", sources="map")',
  )
  const main = (await changedRecords(await project(root), null, 'other')).seen
  const worker = (await readWorkerContext(await project(root)))?.watch
  expect(worker?.sources).toBeDefined()
  const inspect = async () => (await edit(root, { action: 'inspect', name: mechanismName })).split('\n')[0]!
  const confirm = (revision: string) => edit(root, { action: 'confirm', name: mechanismName, revision })
  const old = await inspect()
  await writeFile(src, text.replace('true', 'false'))
  await expect(confirm(old)).rejects.toThrow('changed')
  expect(await readMechanism(root)).toContain('Changed: src.ts')
  const changed = await changedRecords(await project(root), structuredClone(main), 'other')
  const seen = await readWorkerContext(await project(root), structuredClone(worker))
  expect(changed.body).toContain('sources need review')
  expect(seen?.notice).toContain('sources need review')
  expect((await changedRecords(await project(root), structuredClone(changed.seen), 'other')).body).toBeNull()
  expect((await readWorkerContext(await project(root), structuredClone(seen?.watch)))?.notice).toBe('')
  await confirm(await inspect())
  expect((await changedRecords(await project(root), structuredClone(changed.seen), 'other')).body).toContain('sources match again')
  expect((await readWorkerContext(await project(root), structuredClone(seen?.watch)))?.notice).toContain('sources match again')
  expect(await readMechanism(root)).toBe(
    version +
      '\n' +
      mechanism +
      '\n\n[Shadow Code] Code map (no selected starting point) → shift_read(name="mechanism:delivery", sources="map")',
  )
}, 30000)

function noticeReaders(root: string) {
  let seen: Looks['seen'] = null
  let helper: Awaited<ReturnType<typeof readWorkerContext>>
  return async () => {
    const current = await changedRecords(await project(root), structuredClone(seen), 'other')
    seen = current.seen
    helper = await readWorkerContext(await project(root), structuredClone(helper?.watch))
    return [current.body ?? '', helper!.notice]
  }
}

test('shared mark notices separate edits, silent moves, pending places and actual recovery', async () => {
  const root = await scratch('mark-notices')
  await begin(root)
  const first = join(root, 'one.txt')
  const other = join(root, 'two.txt')
  const original = 'Before\nA unique passage long enough to relocate reliably.\nAfter'
  await writeFile(first, original)
  await writeFile(other, 'other')
  const save = async (input: Record<string, unknown>) => {
    const { revision } = JSON.parse(await edit(root, { action: 'prepare', ...input }))
    return JSON.parse(await edit(root, { action: 'annotate', ...input, revision }))
  }
  const observe = noticeReaders(root)
  await observe()
  const { id } = await save({
    annotation: 'new',
    places: [{ path: 'one.txt', lines: '2' }, { path: 'two.txt' }],
    replacement: 'Check both.',
  })
  expect(await observe()).toEqual(['#1 — new annotation.', '#1 — new annotation.'])
  await writeFile(first, 'Moved\n' + original)
  expect(await observe()).toEqual(['', ''])
  await save({ annotation: id, replacement: 'Check both after a restart.' })
  expect(await observe()).toEqual(['#1 — annotation updated.', '#1 — annotation updated.'])
  await writeFile(other, 'changed')
  await save({ annotation: id, replacement: 'Check which value survived.' })
  for (const notice of await observe()) expect(notice).toBe('#1 — annotation updated. Check two.txt (changed).')
  await writeFile(first, original)
  expect(await observe()).toEqual(['', ''])
  await writeFile(other, 'other')
  for (const notice of await observe()) expect(notice).toBe('#1 — annotation sources match again.')
  expect(await observe()).toEqual(['', ''])
})

test('source notices distinguish review from unverified even while a check stays open', async () => {
  const { root, path, write } = await addressing('review-state')
  await write('# Guide\n## Check\nAdvice')
  const file = join(root, 'code.txt')
  await writeFile(file, 'first')
  const section = 'Guide → Check'
  const bind = (routeOnly: boolean) =>
    publishBinding(root, { action: 'bind', path, section, reason: 'Check the value.', sources: [{ path: 'code.txt', routeOnly }] })
  await bind(false)
  const observe = noticeReaders(root)
  expect(await observe()).toEqual(['', ''])
  await writeFile(file, 'next')
  for (const text of await observe()) expect(text).toContain('sources need review')
  await bind(true)
  const old = (await changedRecords(await project(root), null, 'other')).seen
  const [claim] = await sourceReports(await project(root))
  old[':sources'] = JSON.stringify({ [claim!.id]: true })
  const resumed = await changedRecords(await project(root), structuredClone(old), 'other')
  expect(resumed.body).toBeNull()
  expect(JSON.parse(resumed.seen[':sources']!)[claim!.id]).toBe('unverified')
  for (const text of await observe()) expect(text).toContain('unverified')
  expect(await observe()).toEqual(['', ''])
  expect(await edit(root, { path, section })).toContain('Unverified claims:')
  expect(await edit(root, { path, section, numbered: true })).not.toContain('Unverified')
  expect(await edit(root, { sources: 'review' })).toContain('[unverified]')
  expect(await prepareShift(await project(root))).toContain('1 unverified bindings')
  await bind(false)
  await writeFile(file, 'third')
  for (const text of await observe()) expect(text).toContain('sources need review')
  expect(await edit(root, { sources: 'review' })).toContain('[review]')
  await bind(true)
  await observe()
  await bind(false)
  for (const text of await observe()) expect(text).toBe(path + ' → ' + section + ' — sources now match.')
  expect(await observe()).toEqual(['', ''])
})

test('a shared issue counts visible claims once and leaves independent causes identifiable', async () => {
  const { root, path, write } = await addressing('shared-source-issue')
  const titles = ['One', 'Two', 'Three', 'Mixed', 'Hidden']
  await write('# Guide\n' + titles.map(t => '## ' + t + '\nAdvice').join('\n'))
  const file = 'shared data.json'
  await writeFile(join(root, file), '{"a":1,"b":1}')
  for (const other of ['second', 'private']) await writeFile(join(root, other), 'original')
  for (const title of titles) {
    const sources = [
      { path: file, pointer: '/a' },
      { path: file, pointer: '/b' },
    ]
    const extra = title === 'Hidden' ? 'private' : title === 'Mixed' ? 'second' : ''
    await publishBinding(root, {
      action: 'bind',
      path,
      section: 'Guide → ' + title,
      reason: 'Check both settings.',
      sources: extra ? [...sources, { path: extra }] : sources,
    })
  }
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[files]\nalways=["private"]\n[docs]\nsources=["docs"]\n')
  const observe = noticeReaders(root)
  await observe()
  await writeFile(join(root, file), '{"a":2,"b":3}')
  await writeFile(join(root, 'second'), 'changed')
  for (const message of await observe()) {
    expect(message).toContain('Sources need review for 3 claims.')
    expect(message).toContain('Guide → Mixed — sources need review.')
    expect(message).not.toContain('Hidden')
  }
  const current = await edit(root, { sources: 'review', path: './' + file })
  expect(current).toContain('4 pending source checks')
  expect(current).toContain('Guide → Mixed')
  expect(current).not.toMatch(/Hidden|private/)
  expect(await edit(root, { sources: 'review', path: 'second' })).toContain('1 pending source check\n')
  await expect(edit(root, { sources: 'review', path: '../outside' })).rejects.toThrow()
  await expect(edit(root, { sources: 'review', name: mechanismName })).rejects.toThrow()
  const blocked = await TOOLS.find(t => t.name === 'shift_read')!.run(
    { sources: 'review', path: file },
    {
      ...main(() => project(root)),
      checkRead: async target => {
        if (target === 'second') throw Error('Denied')
      },
    },
  )
  expect(blocked).toHaveProperty('deny', expect.stringContaining('Denied'))
  expect(await observe()).toEqual(['', ''])
})

test('grouped route failures retain each claim in a batch and mark historical lines', async () => {
  const { root, path, write } = await addressing('route-groups')
  const titles = ['One', 'Two', 'Three']
  await write('# Guide\n' + titles.map(title => '## ' + title + '\nAdvice').join('\n'))
  await writeFile(join(root, 'code.txt'), 'evidence')
  await writeFile(join(root, 'route.txt'), 'Before\nDestination\nAfter')
  const sources = [{ path: 'code.txt' }, { path: 'route.txt', lines: '2', routeOnly: true }]
  const reads = titles.map(title => ({ path, section: 'Guide → ' + title }))
  for (const target of reads) await publishBinding(root, { ...target, action: 'bind', reason: 'Check the example.', sources })
  const observe = noticeReaders(root)
  await observe()
  await rm(join(root, 'route.txt'))
  for (const message of await observe()) {
    expect(message).toContain('Code routes unavailable for 3 claims.')
    expect(message).not.toContain('sources need review')
  }
  const batch = await edit(root, { reads: [...reads, reads[0]] })
  expect(batch.match(/Code route unavailable: route.txt \(was L2\)/g)).toHaveLength(3)
  const details = await edit(root, { sources: 'review', path: 'route.txt' })
  expect(details.match(/\[code route unavailable\]/g)).toHaveLength(3)
})

test('source recoveries share one line per reader and leave new problems visible', async () => {
  const { root, path, write } = await addressing('source-recoveries')
  const titles = Array.from({ length: 27 }, (_, i) => 'Check ' + i)
  await write('# Guide\n' + [...titles, 'Other'].map(title => '## ' + title + '\nAdvice').join('\n'))
  for (const file of ['shared', 'other', 'route', 'example', 'test']) await writeFile(join(root, file), 'original')
  for (const title of [...titles, 'Other']) {
    const routes = title === 'Other' ? ['test'] : title === 'Check 0' ? ['route', 'example'] : []
    const sources = [{ path: title === 'Other' ? 'other' : 'shared' }, ...routes.map(path => ({ path, routeOnly: true }))]
    const binding = { path, section: 'Guide → ' + title, reason: 'Checked the advice.', sources }
    const preview = await saveSources(await project(root), binding)
    await saveSources(await project(root), binding, preview.revision)
  }

  const main = await changedRecords(await project(root), null, 'other')
  const worker = await readWorkerContext(await project(root))
  await writeFile(join(root, 'shared'), 'changed')
  await rm(join(root, 'route'))
  await rm(join(root, 'example'))
  const pending = await changedRecords(await project(root), structuredClone(main.seen), 'other')
  const helper = await readWorkerContext(await project(root), structuredClone(worker?.watch))
  for (const text of [pending.body, helper?.notice]) {
    expect(text).toContain('Sources need review for 27 claims. See shift_read(sources="review", path="shared").')
    expect(text).not.toContain('Check 26')
    expect(text).toContain('Guide → Check 0 — code route unavailable.')
  }
  const restricted = await readWorkerContext(await project(root), structuredClone(worker?.watch), { tools: false, notifyChanges: true })
  expect(restricted?.notice).toContain('27 claims')
  expect(restricted?.notice).not.toContain('shift_read')
  expect(restricted?.notice).toContain('Report these checks to main.')
  const details = { path: 'shared', sources: 'review' }
  const page = await edit(root, details)
  expect(page).toContain('27 pending source checks')
  expect(page).toContain('[review, code route unavailable]')
  expect(page).not.toContain('Guide → Other')
  const sub = registerSub(await project(root, 'helper'))
  expect(
    await sub.run(
      TOOLS.find(t => t.name === 'shift_read')!,
      details,
    ),
  ).toHaveProperty('result', page)
  const more = { path: 'shared', sources: page.match(/Next: shift_read\(sources="([^"]+)"/)![1] }
  const last = await edit(root, more)
  expect(last).not.toContain('Next:')
  expect((page + last).match(/sources="map"/g)).toHaveLength(27)
  await expect(edit(root, { ...more, path: 'other' })).rejects.toThrow('changed')
  await expect(edit(root, { ...details, section: 'Check' })).rejects.toThrow()
  expect(await edit(root, { path })).toContain('Sources need review for 27 claims')

  await writeFile(join(root, 'route'), 'back')
  const partial = await changedRecords(await project(root), structuredClone(pending.seen), 'other')
  expect(partial.body).toBeNull()
  await writeFile(join(root, 'example'), 'back')
  await writeFile(join(root, 'shared'), 'original')
  await expect(edit(root, more)).rejects.toThrow('changed')
  expect(await edit(root, details)).toContain('No matching')
  const recovery = 'Sources match again for 27 claims. Code routes are available again for 1 claim.'
  const restored = await changedRecords(await project(root), structuredClone(partial.seen), 'other')
  const resumed = await readWorkerContext(await project(root), structuredClone(helper?.watch))
  expect(restored.body).toBe(recovery)
  expect(resumed?.notice).toBe(recovery)
  expect(resumed?.persistWatch).toBe(true)
  expect((await changedRecords(await project(root), structuredClone(restored.seen), 'other')).body).toBeNull()
  expect((await readWorkerContext(await project(root), structuredClone(resumed?.watch)))?.notice).toBe('')

  // Another pair of readers observes the recoveries together with two new problems.
  await writeFile(join(root, 'other'), 'changed')
  await rm(join(root, 'test'))
  const mixed = await changedRecords(await project(root), structuredClone(pending.seen), 'other')
  const mixedWorker = await readWorkerContext(await project(root), structuredClone(helper?.watch))
  const warnings = ['code route unavailable.', 'sources need review.'].map(problem => path + ' → Guide → Other — ' + problem)
  expect(mixed.body?.split('\n')).toEqual([...warnings, recovery])
  expect(mixedWorker?.notice.split('\n')).toEqual([...warnings, 'Report these checks to main.', recovery])
  expect(await edit(root, { path, section: 'Other' })).toContain('Code route unavailable: test')
  await writeFile(join(root, 'other'), 'original')
  await writeFile(join(root, 'test'), 'back')
  const single = path + ' → Guide → Other — sources match again and code routes are available again.'
  expect((await changedRecords(await project(root), structuredClone(mixed.seen), 'other')).body).toBe(single)
  expect((await readWorkerContext(await project(root), structuredClone(mixedWorker?.watch)))?.notice).toBe(single)
}, 15000)

test('source recoveries distinguish matching evidence, working routes and removed routes', async () => {
  const { root, path, write } = await addressing('source-route-recovery')
  await write('# Guide\n## Start\nAdvice')
  const evidence = join(root, 'check.txt')
  const route = join(root, 'example.txt')
  await writeFile(evidence, 'original')
  await writeFile(route, 'example')
  const claim = { path, section: 'Guide → Start', reason: 'Check the starting condition.' }
  const sources = [{ path: 'check.txt' }]
  await publishBinding(root, { ...claim, action: 'bind', sources: [...sources, { path: 'example.txt', routeOnly: true }] })
  let state = await changedRecords(await project(root), null, 'other')
  async function next() {
    state = await changedRecords(await project(root), structuredClone(state.seen), 'other')
    return state.body
  }
  const label = path + ' → ' + claim.section
  await writeFile(evidence, 'changed')
  expect(await next()).toBe(label + ' — sources need review.')
  await writeFile(evidence, 'original')
  await rm(route)
  expect(await next()).toBe(label + ' — code route unavailable.\n' + label + ' — sources match again.')
  const seen = structuredClone(state.seen)
  const saved = JSON.parse(seen[':sources']!)
  const key = 'route:' + (await sourceReports(await project(root)))[0]!.id
  const [fingerprint] = JSON.parse(saved[key + ':targets'])
  delete saved[key + ':targets']
  await writeFile(route, 'example')
  for (const exact of [false, true]) {
    if (exact) saved[key + ':' + fingerprint] = true
    seen[':sources'] = JSON.stringify(saved)
    const resumed = await changedRecords(await project(root), structuredClone(seen), 'other')
    expect(resumed.body).toBe(exact ? label + ' — code routes available again.' : null)
  }
  expect(await next()).toBe(label + ' — code routes available again.')
  await rm(route)
  expect(await next()).toBe(label + ' — code route unavailable.')
  await publishBinding(root, { ...claim, action: 'bind', sources })
  expect(await next()).toBeNull()
})

test('removing a lost route leaves the other recovered claim identifiable', async () => {
  const { root, path, write } = await addressing('source-route-removal')
  await write('# Guide\n## First\nAdvice\n## Second\nOther advice')
  const config = join(root, 'options.json')
  const other = join(root, 'other.txt')
  await writeFile(config, '{"x":1,"y":2}')
  await writeFile(other, 'original')
  const first = { path, section: 'Guide → First', action: 'bind', reason: 'Check the first setting.' }
  const shared = { path: 'options.json', pointer: '/y', routeOnly: true }
  const sources = [{ path: 'first.txt' }, shared]
  await writeFile(join(root, 'first.txt'), 'original')
  await publishBinding(root, { ...first, sources: [...sources, { ...shared, pointer: '/x' }] })
  await publishBinding(root, { ...first, section: 'Guide → Second', sources: [{ path: 'other.txt' }] })
  await writeFile(config, '{"y":2}')
  await writeFile(other, 'changed')
  const main = await changedRecords(await project(root), null, 'other')
  const worker = await readWorkerContext(await project(root))

  await publishBinding(root, { ...first, sources })
  await writeFile(other, 'original')
  const single = path + ' → Guide → Second — sources match again.'
  expect((await changedRecords(await project(root), structuredClone(main.seen), 'other')).body).toBe(single)
  expect((await readWorkerContext(await project(root), structuredClone(worker?.watch)))?.notice).toBe(single)
})

test.skipIf(process.platform === 'win32')(
  'source bindings check the displayed text and private aliases on each read',
  async () => {
    const root = await scratch('source-access')
    const path = mechanismPath
    await mkdir(join(root, '.shift/knowledge'), { recursive: true })
    await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[files]\nalways = ["extra.md"]\n')
    await applyText(root, mechanismName, mechanism)
    await writeFile(join(root, 'src.ts'), 'source')
    await writeFile(join(root, 'hidden.md'), 'internal')
    const binding = { path, reason: 'Checked the retry.', sources: [{ path: 'src.ts' }, { path: 'hidden.md' }] }
    const preview = await saveSources(await project(root), binding)
    await saveSources(await project(root), binding, preview.revision)
    expect((await mechanismStatus(await project(root), path, mechanism)).state).toBe('match')
    expect((await mechanismStatus(await project(root), path, mechanism.replace('stops', 'allows'))).state).not.toBe('match')
    await writeFile(join(root, 'hidden.md'), 'changed')
    const pending = await changedRecords(await project(root), null, 'other')
    const worker = await readWorkerContext(await project(root))
    await symlink('hidden.md', join(root, 'extra.md'))
    await writeFile(join(root, 'hidden.md'), 'internal')
    const hidden = await changedRecords(await project(root), structuredClone(pending.seen), 'other')
    expect(hidden.body ?? '').not.toContain('match again')
    expect((await readWorkerContext(await project(root), structuredClone(worker?.watch)))?.notice).toBe('')
    await writeFile(join(root, 'hidden.md'), 'changed')
    expect(await sourceReports(await project(root))).toEqual([])
    expect(await readMechanism(root, {}, true)).not.toContain('hidden.md')
    await expect(saveSources(await project(root), binding)).rejects.toThrow('visible')
  },
  15000,
)

test('legacy mechanism confirmations reject private entry points', async () => {
  const root = await scratch('legacy-source-access')
  await begin(root)
  await writeFile(join(root, 'src.ts'), 'source')
  await edit(root, { action: 'replace', name: mechanismName, revision: 'new', lines: 'all', replacement: mechanism })
  const inspect = () => edit(root, { action: 'inspect', name: mechanismName })
  const revision = (await inspect()).split('\n')[0]
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[files]\nalways=["src.ts"]\n')
  await expect(inspect()).rejects.toThrow('visible')
  await expect(edit(root, { action: 'confirm', name: mechanismName, revision })).rejects.toThrow('visible')
  expect(await sourceInventory(await project(root), 'src.ts')).toEqual([])
}, 10000)

test('named section reads keep code links only from the selected subtrees', async () => {
  const root = await scratch('source-ranges')
  await begin(root)
  const name = 'experience:build'
  const topics = ['First', 'Middle', 'Last']
  const text =
    '---\nkind: experience\nabout: Build stages\n---\n# Build\n' +
    topics.map(title => '## ' + title + '\n### Verify\n**Why.** Changed.\n**Do.** Check it.\n').join('')
  await edit(root, { action: 'replace', name, revision: 'new', lines: 'all', replacement: text })
  for (const title of topics) {
    const file = title + '.ts'
    await writeFile(join(root, file), 'export function run() { return true }')
    const draft = {
      path: '.shift/knowledge/experience-build.md',
      section: 'Build → ' + title,
      reason: 'Verified this stage.',
      sources: [{ path: file, symbol: 'run', focus: true }],
    }
    const p = await project(root)
    await saveSources(p, draft, (await saveSources(p, draft)).revision)
  }
  expect(await edit(root, { name, sections: ['First'] })).toBe(await edit(root, { name, section: 'First' }))
  const chosen = await edit(root, { name, sections: ['Last', 'First'] })
  expect(chosen).toContain('First.ts L1 run')
  expect(chosen).toContain('Last.ts L1 run')
  expect(chosen).not.toContain('Middle.ts')
  expect(await edit(root, { name })).toContain('Middle.ts L1 run')
  await writeFile(join(root, 'Middle.ts'), 'export function run() { return false }')
  expect(await edit(root, { name, section: 'First' })).not.toContain('Recheck sources')
  expect(await edit(root, { name, sections: ['Last', 'First'] })).not.toContain('Recheck sources')
  expect(await edit(root, { name, section: 'Middle' })).toContain('Recheck sources')
  expect(await edit(root, { name, section: 'Middle', numbered: true })).not.toContain('Recheck sources')
  expect(await edit(root, { name })).toContain('Recheck sources')
})

test('source bindings for runbook and experience topics stay outside the map and warn on ordinary reads', async () => {
  const root = await scratch('source-knowledge')
  await begin(root)
  const check = 'check.txt'
  await writeFile(join(root, check), 'ready')
  const section = 'Build → Test'
  const reason = 'Private check outcome.'
  const claims = []
  for (const [kind, body] of [
    ['runbook', '**Steps.** Check the output.\n**Shows.** Ready.'],
    ['experience', '**Why.** A stale build.\n**Do.** Build again.'],
  ]) {
    const name = kind + ':build'
    const text = '---\nkind: ' + kind + '\nabout: Builds\n---\n# Build\n## Test\n### Verify\n' + body + '\n'
    await edit(root, { action: 'replace', name, revision: 'new', lines: 'all', replacement: text })
    claims.push({ path: '.shift/knowledge/' + kind + '-build.md', section, reason, sources: [{ path: check }] })
  }
  const map = async () => readMapped(await project(root), '.shift/map', undefined, 'worker')
  await sessionFiles(await project(root))
  const before = await map()
  for (const draft of claims) {
    const preview = await saveSources(await project(root), draft)
    await saveSources(await project(root), draft, preview.revision)
  }
  expect(await map()).toBe(before)
  expect((await sourceInventory(await project(root), check)).map(row => row.state)).toEqual(['match', 'match'])
  await writeFile(join(root, check), 'changed')
  const read = TOOLS.find(row => row.name === 'shift_read')!
  for (const name of ['runbook:build', 'experience:build']) {
    const result = await read.run({ name, section: 'Test' }, { project: () => project(root), role: 'worker' })
    if ('deny' in result) throw Error(result.deny)
    expect(result.result).toContain('Recheck sources for ' + name + ' → ' + section)
    expect(result.result).not.toContain(reason)
  }
}, 15000)

test('a malformed last selection leaves earlier documents and their cache untouched', async () => {
  const root = await scratch('selection-preflight')
  await mkdir(join(root, 'docs'))
  await mkdir(join(root, '.shift'))
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\n')
  await writeFile(join(root, '.shift/board'), BOARD)
  await writeFile(join(root, 'docs/first.md'), 'Original')
  const targets = [
    { path: 'docs/first.md', revision: 'stale', lines: '1', replacement: 'changed' },
    { path: 'docs/second.md', revision: 'stale', lines: '3-2', replacement: 'incorrect' },
  ]
  await expect(edit(root, { action: 'replace', targets })).rejects.toThrow('Invalid lines')
  expect(await readdir(join(root, '.shift'))).not.toContain('documents.db')
  expect(await readFile(join(root, 'docs/first.md'), 'utf8')).toBe('Original')
})

test('single and batched replacements reject malformed selections before checking a stale revision', async () => {
  const root = await scratch('replacement-selection')
  await begin(root)
  const name = 'board'
  const revision = 'stale'
  const changes = [
    { find: 'none', edits: [{ lines: '1', replacement: 'test' }] },
    { lines: '3-2', replacement: 'test' },
    { lines: '1', section: 'Goal', replacement: 'test' },
    {
      edits: [
        { lines: '1-2', replacement: '' },
        { lines: '2', replacement: '' },
      ],
    },
  ]
  const message = async (args: object) =>
    edit(root, { action: 'replace', ...args }).then(
      () => {
        throw Error('Expected invalid request')
      },
      error => String(error).split(' See shift_guide')[0],
    )
  for (const change of changes) {
    const item = { name, revision, ...change }
    const single = await message(item)
    expect(single).not.toMatch(/Record changed|conflict/i)
    expect(await message({ targets: [item] })).toBe(single)
  }
})

test('record targets prepare changes before saving and isolate stale revisions', async () => {
  const root = await scratch('record-targets')
  await begin(root)
  await applyText(root, 'board', BOARD)
  const revision = (await edit(root, { action: 'list', name: 'board' })).split(' ')[1]!
  const board = { name: 'board', revision, find: 'none', replacement: 'Test changes' }
  const knowledge = { name: 'experience:demo', revision: 'new', lines: 'all', replacement: EXPERIENCE_EDITS }
  const replace = (...targets: unknown[]) => edit(root, { action: 'replace', targets })
  await expect(replace(board, { ...board })).rejects.toThrow('one target')
  await expect(replace(board, { ...knowledge, action: 'delete' })).rejects.toThrow()
  await expect(replace(board, { ...knowledge, replacement: 'not a valid record' })).rejects.toThrow()
  expect(await edit(root, { action: 'list', name: 'board' })).toContain(revision)
  const path = 'docs/example.md'
  await mkdir(join(root, 'docs'))
  await writeFile(join(root, path), '# Example\nWelcome\n')
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\n')
  const read = await TOOLS.find(t => t.name === 'shift_read')!.run(
    { path, numbered: true },
    main(() => project(root)),
  )
  if ('deny' in read) throw Error(read.deny)
  const doc = { path, revision: read.result.split('\n')[0], edits: [{ lines: '2', replacement: 'Updated' }] }
  await expect(replace(doc, { name: 'board', revision, edits: [{ find: 'none', replacement: 'changed' }] })).rejects.toThrow(
    'outside edits',
  )
  await expect(replace(board, { ...doc, edits: [...doc.edits, { section: 'Example', append: 'text' }] })).rejects.toThrow('Do not mix')
  expect(await edit(root, { action: 'list', name: 'board' })).toContain(revision)
  expect(await readFile(join(root, path), 'utf8')).toContain('Welcome')
  const received: string[] = []
  const tool = TOOLS.find(t => t.name === 'shift_record')!
  const refused = await tool.run(
    { action: 'replace', targets: [doc, board] },
    { role: 'worker', editShared: true, project: () => project(root) },
  )
  expect(refused).toHaveProperty('deny')
  expect(await readFile(join(root, path), 'utf8')).toContain('Welcome')
  const result = await tool.run(
    { action: 'replace', targets: [board, doc] },
    {
      ...main(() => project(root)),
      receipt: async (_project, file) => {
        received.push(file)
      },
    },
  )
  expect(result).toMatchObject({ result: expect.stringMatching(/2 updated, 0 failed\nboard r-.*\ndocs\/example.md d-/) })
  expect(received).toEqual(['.shift/board', path])
  expect(await readFile(join(root, path), 'utf8')).toContain('Updated')
  for (const invalid of [
    { name: board.name, revision },
    { ...board, lines: '1' },
    { ...doc, edits: [{ lines: '1' }] },
    { ...doc, edits: [{ lines: '2-1', replacement: '' }] },
    { ...doc, edits: [{ section: 'Example', append: 'x', replacement: 'y' }] },
  ])
    await expect(replace(knowledge, invalid)).rejects.toThrow()
  const retry = await replace(doc, knowledge, board)
  expect(retry).toContain('1 updated, 2 failed')
  expect(retry).toContain('shift_guide(section="editing")')
  expect(retry).toMatch(/ERROR \[1\].*Revision conflict[\s\S]*experience:demo r-[\s\S]*ERROR \[3\].*changed/)
  expect(await edit(root, { name: 'board' })).toContain('Test changes')
}, 15000)

test('Misrouted document requests point to a safe next step without changing the source or hints', async () => {
  const root = await scratch('document-actions')
  await begin(root)
  const path = 'guide.md'
  const section = 'Tests'
  const source = '# Guide\n## Tests\nCheck the runner.'
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["guide.md"]\n')
  await writeFile(join(root, path), source)
  const inspect = async () => JSON.parse(await edit(root, { action: 'inspect', path }))
  const { revision } = await inspect()
  await expect(edit(root, { action: 'read', path, section })).rejects.toThrow('shift_read')
  await expect(edit(root, { action: 'confirm', path, section, revision })).rejects.toThrow(/mechanism.*prepare.*annotate/)
  await expect(edit(root, { action: 'prepare', ids: ['1b'] })).rejects.toThrow(/shift_read.*path.*heading/)
  await expect(edit(root, { action: 'prepare', ids: ['1b'], path })).rejects.toThrow('shift_read')
  for (const action of ['prepare', 'inspect']) {
    await expect(edit(root, { action, path, section })).rejects.toThrow('sections: ["Tests"]')
    await expect(edit(root, { action, targets: [{ path, section }] })).rejects.toThrow('sections: ["Tests"]')
    await expect(edit(root, { action, targets: [{ path, revision }] })).rejects.toThrow(
      action === 'inspect' ? 'only path, sections.' : 'only path, sections, allowLarge, full.',
    )
  }
  expect(await readFile(join(root, path), 'utf8')).toBe(source)
  expect((await inspect()).revision).toBe(revision)
  const read = await TOOLS.find(t => t.name === 'shift_read')!.run(
    { path, section },
    main(() => project(root)),
  )
  expect(read).toMatchObject({ result: expect.stringContaining('Check the runner.') })
  const prepared = JSON.parse(await edit(root, { action: 'prepare', path, sections: [section] }))
  await edit(root, {
    action: 'annotate',
    path,
    section: 'Test runner',
    lines: '3',
    revision: prepared.revision,
    replacement: 'Find runner options.',
  })
  expect((await inspect()).counts.hints).toBe(1)
}, 15000)

test('misplaced hint targets cannot save a description or a partial batch', async () => {
  const root = await scratch('hint-arguments')
  await begin(root)
  const path = 'guide.md'
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["guide.md"]\n')
  await writeFile(join(root, path), '# Guide\n## Tests\nCheck the runner.\n')
  const { revision } = JSON.parse(await edit(root, { action: 'prepare', path, full: true }))
  const action = 'annotate'
  const hints = [{ replacement: 'Test guide.' }, { section: 'Runner', lines: '3', replacement: 'Find runner options.' }]
  const targets = [{ path, revision, hints }]
  const single = { action, path, revision, replacement: 'Unintended description.' }
  for (const invalid of [
    { action, path, revision, hints },
    { ...single, hints },
    { action, targets, hints },
  ])
    await expect(edit(root, invalid)).rejects.toThrow(/replacement.*targets.*hints/)
  await expect(edit(root, { ...single, ids: ['1b'] })).rejects.toThrow(/shift_read.*path.*heading/)
  const inspect = async () => JSON.parse(await edit(root, { action: 'inspect', path, details: true }))
  await expect(
    edit(root, { action, targets: [{ path, revision, hints: [hints[0], { section: 'Tests', replacement: 'Unwanted' }] }] }),
  ).rejects.toThrow('lines')
  expect((await inspect()).description).toBe('')
  expect(await edit(root, { action, targets })).toContain('1 updated, 0 failed')
  const saved = await inspect()
  expect(saved.description).toBe('Test guide.')
  expect(saved.sections).toContainEqual(expect.objectContaining({ title: 'Runner', summary: 'Find runner options.' }))
}, 15000)

test('A late inspection cannot authorize earlier advice, even with the current navigation revision', async () => {
  const root = await scratch('prepared-hints')
  await begin(root)
  const path = 'guide.md'
  const file = join(root, path)
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["guide.md"]\n')
  const source = '# Guide\n## Tests\nRequires ENV.\n### Local\nRun once.\n## Other\nSeparate rules.\n'
  await writeFile(file, source)
  const prepare = async (sections: string[]) => JSON.parse(await edit(root, { action: 'prepare', path, sections }))
  const inspect = async () => JSON.parse(await edit(root, { action: 'inspect', path }))
  const annotate = (revision: string, replacement = 'Requires ENV.') =>
    edit(root, { action: 'annotate', path, section: 'Environment', lines: '3', revision, replacement })
  const map = async () => edit(root, { name: 'map', full: true })
  const read = async () =>
    TOOLS.find(t => t.name === 'shift_read')!.run(
      { ids: ['1b'] },
      main(() => project(root)),
    )
  expect(await map()).toContain('b Tests')
  expect(await read()).toMatchObject({ result: expect.stringContaining('Requires ENV.') })
  const old = await inspect()
  const earlier = await prepare(['Tests'])
  const current = source.replace('Requires ENV.', 'Detect automatically.')
  await writeFile(file, current)
  const late = await inspect()
  await expect(annotate(old.revision)).rejects.toThrow('Revision conflict')
  await expect(annotate(earlier.revision)).rejects.toThrow('Revision conflict')
  await expect(annotate(late.revision)).rejects.toThrow('prepare')
  const pin = { action: 'pin', path, section: 'Rule', lines: '7' }
  await expect(edit(root, { ...pin, revision: late.revision })).rejects.toThrow('prepare')
  expect(await map()).not.toContain('Requires ENV.')
  expect(await read()).toMatchObject({ result: expect.stringContaining('Detect automatically.') })
  const { revision, source: returned } = await prepare(['Local', 'Guide → Tests'])
  expect(returned).toBe('2 | ## Tests\n3 | Detect automatically.\n4 | ### Local\n5 | Run once.')
  expect((await prepare(['Tests'])).revision).toBe(revision)
  await expect(annotate(revision.split(':')[0])).rejects.toThrow('Revision conflict')
  await expect(edit(root, { ...pin, revision })).rejects.toThrow('Prepare the section')
  await expect(edit(root, { action: 'annotate', path, revision, replacement: 'File' })).rejects.toThrow('description separately')
  const save = (hints: unknown[]) => edit(root, { action: 'annotate', targets: [{ path, revision, hints }] })
  const local = { section: 'Local policy', lines: '5', replacement: 'Find local test rules.' }
  const failed = await save([local, { section: 'Other rule', lines: '7', replacement: 'See other rules.' }])
  expect(failed).toContain('0 updated, 1 failed')
  expect(failed).toContain('shift_guide(section="docs")')
  expect(await map()).not.toContain(local.replacement)
  expect((await inspect()).description).toBe('')
  const route = 'Check when browser tests run.'
  expect(await save([local, { section: 'Environment', lines: '3', replacement: route }])).toContain('1 updated')
  await expect(annotate(revision)).rejects.toThrow('Revision conflict')
  expect(await map()).toContain(route)
  await writeFile(file, 'Preface\n' + current)
  expect(await map()).toContain(route)
  await writeFile(file, '# Guide\n## Other\nSeparate rules.')
  await expect(prepare(['Tests'])).rejects.toThrow('Cannot prepare')
  const missing = await inspect()
  expect(missing.sections).toContainEqual(expect.objectContaining({ title: 'Environment', location: 'missing' }))
  await edit(root, { action: 'annotate', path, revision: missing.revision, section: 'Environment', lines: 'remove', replacement: '' })
  await writeFile(file, source.replace('Requires ENV.', 'Unrelated replacement.'))
  expect(await map()).not.toContain(route)
  expect(await read()).toHaveProperty('deny')
  await writeFile(file, current + '## Tests\nDuplicate.')
  await expect(prepare(['Tests'])).rejects.toThrow('Cannot prepare')
}, 30000)

test('A later inspection supplies a named range without extending or renewing the parent preparation', async () => {
  const root = await scratch('nested-hints')
  await begin(root)
  const path = 'guide.md'
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["guide.md"]\n')
  await writeFile(join(root, path), '# Guide\n## Users\n### Refresh\nCheck the link after a rename.\n## Roles\n')
  const prepare = async (...sections: string[]) => JSON.parse(await edit(root, { action: 'prepare', path, sections }))
  const inspect = async () => JSON.parse(await edit(root, { action: 'inspect', path, sections: ['Recovery'] }))
  const save = (revision: string, replacement: string, section = 'Recovery') =>
    edit(root, { action: 'annotate', path, section, lines: section === 'Permissions' ? '5' : '4', revision, replacement })
  const original = 'Recover after a rename.'
  await save((await prepare('Refresh')).revision, original)

  const parent = await prepare('Users')
  const both = await prepare('Users', 'Recovery')
  expect(both.source).toBe(parent.source)
  expect(both.revision).toBe(parent.revision)
  expect(both.sections[1].summary).toBe(original)
  const details = await inspect()
  expect(details.source).toBeUndefined()
  expect(details.sections[0].summary).toBe(original)
  await expect(save(details.revision, 'Find broken links.')).rejects.toThrow('prepare')
  await expect(save(parent.revision, 'Find permissions.', 'Permissions')).rejects.toThrow('Prepare the section')
  const updated = details.sections[0].summary + ' Find broken links.'
  await save(parent.revision, updated)
  expect((await inspect()).sections[0].summary).toBe(updated)
  await expect(save(both.revision, 'Overwrite the newer route.')).rejects.toThrow('Revision conflict')
  expect((await inspect()).sections[0].summary).toBe(updated)
}, 15000)

test('Preparation checks each anchor before merging ranges and never truncates a large parent', async () => {
  const root = await scratch('large-preparation')
  await begin(root)
  const path = 'manual.md'
  const other = 'other.md'
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["manual.md","other.md"]\n')
  await writeFile(join(root, other), '# Other\nIndependent.')
  const put = (text: string) => writeFile(join(root, path), text)
  const prepare = async (sections?: string[], allowLarge?: boolean) =>
    JSON.parse(await edit(root, { action: 'prepare', path, sections, allowLarge }))
  const save = (revision: string, lines?: string) =>
    edit(root, { action: 'annotate', path, section: lines ? 'Selection' : undefined, lines, revision, replacement: 'Check the limits.' })
  const exact = '# Big\n' + 'x\n'.repeat(4095)
  await put(exact)
  const first = await prepare(['Big'])
  expect(first.source).toEndWith('4096 | x')
  await save(first.revision, '1-4096')
  await put(exact + 'last\n')
  await expect(prepare(['Big'])).rejects.toThrow('4097 lines (limit 4096)')
  const [large, small] = JSON.parse(
    await edit(root, {
      action: 'prepare',
      targets: [
        { path, sections: ['Big'] },
        { path: other, full: true },
      ],
    }),
  )
  expect(large).toEqual({ path, error: expect.stringContaining('allowLarge=true') })
  expect(small.source).toBe('1 | # Other\n2 | Independent.')
  await save((await prepare()).revision)
  const limit = '# Big\r\n' + 'x'.repeat(262136) + '\u{10400}'
  await put(limit + '\r\n')
  await save((await prepare(['Big'])).revision, '1-2')
  await put(limit + 'x')
  await expect(prepare(['Big'])).rejects.toThrow('262145 UTF-16 units (limit 262144)')
  const both = '# Parent\n## First\n' + 'a\n'.repeat(2048) + '## Second\n' + 'b\n'.repeat(2048)
  await put(both)
  const pair = await prepare(['First', 'Second'])
  expect(pair.source).toStartWith('2 | ## First')
  expect(pair.source).toEndWith('4099 | b')
  await expect(prepare(['Parent', 'First'])).rejects.toThrow('4099 lines')
  const all = await prepare(['Parent'], true)
  expect(all.source).toBe('1 | # Parent\n' + pair.source)
  await expect(save(all.revision, '1-4099')).rejects.toThrow('Choose a smaller section')
  await save(all.revision, '2051-4099')
  const [parent] = JSON.parse(await edit(root, { action: 'prepare', targets: [{ path, sections: ['Parent'], allowLarge: true }] }))
  expect(parent.source).toBe(all.source)
  await save(parent.revision, '2-2050')
}, 30000)

test('A changed reference definition is visible in preparation without granting write access to its lines', async () => {
  const root = await scratch('prepare-reference')
  await begin(root)
  const path = 'guide.md'
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["guide.md"]\n')
  const put = (destination: string) =>
    writeFile(
      join(root, path),
      '# Guide\n## Tests\nSee [the procedure][steps].\n## Links\n[steps]: ' + destination + '\n[unused]: extra.md\n',
    )
  const prepare = async (sections = ['Tests']) => JSON.parse(await edit(root, { action: 'prepare', path, sections }))
  const save = (revision: string) =>
    edit(root, { action: 'annotate', path, revision, section: 'Procedure', lines: '3', replacement: 'Check the test procedure.' })
  await put('local.md')
  await save((await prepare()).revision)
  const before = await prepare()
  await put('ci.md')
  const current = await prepare()
  expect(current.source).toBe(before.source)
  expect(JSON.parse(await edit(root, { action: 'inspect', path })).sections[0].checks).toMatchObject({
    text: 'match',
    dependencies: 'changed',
  })
  expect(current.definition).toEqual({ lines: '5', text: '[steps]: ci.md' })
  expect((await prepare(['Tests', 'Links'])).definition).toBeUndefined()
  await expect(save(before.revision)).rejects.toThrow('Revision conflict')
  await expect(edit(root, { action: 'pin', path, revision: current.revision, section: 'Destination', lines: '5' })).rejects.toThrow(
    'Prepare the section',
  )
  await put('x'.repeat(600))
  expect((await prepare()).definition).toEqual({ lines: '5' })
  await put('ci.md\n[steps]: duplicate.md')
  expect((await prepare()).definition).toBeUndefined()
  const group = ['Tests', 'Other']
  const combined = '# Guide\n## Tests\nSee [the procedure][steps].\n## Other\nSee [keep].\n## Links\n[keep]: keep.md\n'
  await writeFile(join(root, path), combined)
  expect((await prepare(group)).definition).toBeUndefined()
  await writeFile(join(root, path), combined + '[steps]: current.md\n')
  expect((await prepare(group)).definition).toEqual({ lines: '8', text: '[steps]: current.md' })
}, 15000)

test('A lost heading path cannot become a shortcut to a different preparation', async () => {
  const root = await scratch('lost-heading')
  const path = 'manual.md'
  await begin(root)
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["manual.md"]\n')
  const prepare = async (sections?: string[]) => JSON.parse(await edit(root, { action: 'prepare', path, sections }))
  const save = (revision: string, section: string) =>
    edit(root, { action: 'annotate', path, revision, section, lines: '2', replacement: 'Find test settings.' })
  await writeFile(join(root, path), '# Original\nOriginal.')
  await save((await prepare(['Original'])).revision, 'Tests')
  await writeFile(join(root, path), '# Guide\n## Tests\nAnother procedure.')
  await expect(prepare(['Tests'])).rejects.toThrow('Cannot prepare')
  const current = await prepare(['Guide → Tests'])
  expect(current.source).toBe('2 | ## Tests\n3 | Another procedure.')
  await expect(save(current.revision, 'Tests')).rejects.toThrow('unique virtual')
  await save(current.revision, 'Test policy')
  const report = JSON.parse(await edit(root, { action: 'inspect', path, sections: ['Tests', 'Test policy'] }))
  expect(report.sections).toMatchObject([
    { title: 'Tests', state: 'review', location: 'ambiguous' },
    { title: 'Test policy', state: 'verified' },
  ])
}, 15000)

test('Neither a suffix nor its full heading can prepare a passage with a conflicting virtual pin', async () => {
  const root = await scratch('conflicting-pin')
  await begin(root)
  const path = 'guide.md'
  const other = 'manual.md'
  const section = 'Guide → Setup'
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["guide.md","manual.md"]\n')
  await writeFile(join(root, path), '# Guide\nOriginal rule.')
  await writeFile(join(root, other), '# Separate\nIndependent.')
  const { revision } = JSON.parse(await edit(root, { action: 'prepare', path, full: true }))
  await edit(root, { action: 'pin', path, revision, section, lines: '2', replacement: 'Old advice.' })
  await writeFile(join(root, path), '# Guide\n## Setup\nNew procedure.')
  for (const sections of [[section], ['Setup']]) {
    await expect(edit(root, { action: 'prepare', path, sections })).rejects.toThrow('Cannot prepare')
    const [conflict, ready] = JSON.parse(
      await edit(root, {
        action: 'prepare',
        targets: [
          { path, sections },
          { path: other, full: true },
        ],
      }),
    )
    expect(conflict).toEqual({ path, error: expect.stringContaining('Cannot prepare') })
    expect(ready.source).toBe('1 | # Separate\n2 | Independent.')
    expect(ready.revision).toStartWith('h-')
  }
  const inspection = JSON.parse(await edit(root, { action: 'inspect', path }))
  await edit(root, { action: 'annotate', path, revision: inspection.revision, section, lines: 'remove', replacement: '' })
  const ready = JSON.parse(await edit(root, { action: 'prepare', path, sections: ['Setup'] }))
  expect(ready.source).toBe('2 | ## Setup\n3 | New procedure.')
  expect(ready.sections).toEqual([{ title: section, summary: '' }])
}, 15000)

test('Shadow targets inspect selectively and commit all hints of a file in one revision', async () => {
  const root = await scratch('navigation-targets')
  await begin(root)
  const path = 'guide.md',
    other = 'manual.txt'
  const body = '# Guide\n## Setup\nCheck the config file before starting up.\n## FAQ\nRead more.'
  await writeFile(join(root, path), body)
  await writeFile(join(root, other), 'A long passage on how to recover the settings.')
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["guide.md","manual.txt"]\n')
  const inspect = async (...targets: unknown[]) => JSON.parse(await edit(root, { action: 'inspect', targets }))
  const annotate = (...targets: unknown[]) => edit(root, { action: 'annotate', targets })
  const prepare = async (...targets: unknown[]) => JSON.parse(await edit(root, { action: 'prepare', targets }))
  const [first, missing, second] = await prepare({ path, full: true }, { path: 'unmapped.md' }, { path: other, full: true })
  expect(missing.error).toContain('visible')
  expect(first.counts.headings).toBe(3)
  expect(first.sections).toEqual([])
  const description = { replacement: 'Installation guide' }
  const setup = { section: 'Configuration', lines: '3', replacement: 'Check the configuration' }
  const faq = { section: 'Answers', lines: '5', replacement: 'Find answers' }
  const file = { path, revision: first.revision, hints: [description, setup, faq] }
  const passage = { section: 'Recovery', lines: '1', replacement: 'Restore settings' }
  const manual = { path: other, revision: second.revision, hints: [passage] }
  await expect(annotate(file, { ...manual, hints: [passage, passage] })).rejects.toThrow('only once')
  const tool = TOOLS.find(t => t.name === 'shift_record')!
  const run = (targets: unknown[]) =>
    tool.run({ action: 'annotate', targets }, { role: 'worker', editShared: true, project: () => project(root) })
  expect(await run([file, { ...manual, path: '.shift/decisions' }])).toHaveProperty('deny')
  expect((await prepare({ path, full: true }))[0].revision).toBe(first.revision)
  const invalid = await annotate({ ...file, hints: [description, setup, { ...setup, section: 'Guide → Setup' }] }, manual)
  expect(invalid).toContain('1 updated, 1 failed')
  expect((await prepare({ path, full: true }))[0].revision).toBe(first.revision)
  const received: string[] = []
  const saved = await tool.run(
    { action: 'annotate', targets: [manual, file] },
    {
      role: 'worker',
      editShared: true,
      project: () => project(root),
      workerReceipt: async (_project, file) => {
        received.push(file)
      },
    },
  )
  expect(saved).toMatchObject({
    result: expect.stringMatching(/1 updated, 1 failed[\s\S]*ERROR \[1\][\s\S]*guide.md a-[\s\S]*Configuration.*Answers/),
  })
  expect(received).toEqual([path])
  const [current, virtual] = await inspect({ path, sections: ['Configuration', 'Gone'] }, { path: other, sections: ['Recovery'] })
  expect(current.description).toBeUndefined()
  expect((await inspect({ path }))[0].description).toBe(description.replacement)
  expect(current.counts.hints).toBe(2)
  expect(current.sections).toEqual([
    expect.objectContaining({ title: 'Configuration', summary: setup.replacement }),
    expect.objectContaining({ title: 'Gone', error: expect.any(String) }),
  ])
  expect(virtual.sections[0]).toMatchObject({ title: 'Recovery', lines: '1', state: 'verified' })
  expect(await readFile(join(root, path), 'utf8')).toBe(body)
  const p = await project(root)
  let prints = await initialMap(p, await sessionSnapshot(p))
  let worker = await readWorkerContext(p)
  const observe = async () => {
    const current = await currentMap(await project(root), prints)
    prints = current.prints
    worker = await readWorkerContext(await project(root), worker?.watch)
    return [current.note, worker?.notice]
  }
  await writeFile(join(root, path), body.replace('config', 'settings'))
  for (const notice of await observe()) expect(notice).toContain('needs review')
  const review = JSON.parse(await edit(root, { action: 'inspect', path }))
  expect(review.unverified).toBeUndefined()
  expect(review.previousDescription).toBe(description.replacement)
  expect(review.sections).toEqual([
    expect.objectContaining({
      title: 'Configuration',
      state: 'review',
      reason: 'missing',
      checks: { text: 'unknown', dependencies: 'unknown' },
      unverified: setup.replacement,
    }),
  ])
  const [focused] = await inspect({ path, sections: ['Answers'] })
  expect(focused.counts.review).toBe(2)
  expect(focused.sections).toEqual([expect.objectContaining({ title: 'Answers', summary: faq.replacement })])
  expect(JSON.stringify(focused)).not.toContain(description.replacement)
  expect(JSON.stringify(focused)).not.toContain(setup.replacement)
  const [prepared] = await prepare({ path, sections: ['Setup'] })
  expect(prepared.source).toBe('2 | ## Setup\n3 | Check the settings file before starting up.')
  expect(prepared.sections).toEqual([{ title: 'Guide → Setup', summary: '' }])
  const details = JSON.parse(await edit(root, { action: 'inspect', path, details: true }))
  expect(details.unverified[0].description).toBe(description.replacement)
  expect(details.sections.length).toBe(5)
  expect(prepared).toMatchObject({ descriptionState: 'review', previousDescription: description.replacement })
  const revised = { path, revision: (await prepare({ path, full: true }))[0].revision, hints: [{ replacement: 'Revised' }, setup] }
  expect(await annotate(revised)).toContain('1 updated')
  for (const notice of await observe()) {
    expect(notice).toContain('File description — verified')
    expect(notice).toContain('Configuration — verified')
  }
  expect(await observe()).toEqual(['', ''])
  expect((await inspect({ path }))[0]).toMatchObject({ description: 'Revised', sections: [], counts: { review: 0 } })
}, 30000)

test('partial reads isolate a stale address save and observe only delivered files', async () => {
  const root = await scratch('partial-addresses')
  await begin(root)
  await mkdir(join(root, 'docs'))
  await writeFile(join(root, 'docs/a.md'), '# A\nStable')
  await writeFile(join(root, 'docs/b.md'), '# B\nOriginal')
  await writeFile(join(root, '.shift/workspace-id'), '3ae6434e-2939-48f5-bc7d-f64660177371')
  await sessionFiles(await project(root))
  await edit(root, { name: 'map', full: true })
  await writeFile(join(root, 'docs/b.md'), '# Renamed\nNew')
  const p = await project(root)
  let changed = false
  const observed: string[] = []
  p.store.archive = async (dir, input) => {
    const request = JSON.parse(input)
    if (request.action === 'address-save' && !changed) {
      changed = true
      await writeFile(join(root, 'docs/b.md'), '# Another change')
    }
    if (request.action === 'context-put') observed.push(request.path)
    return native.run(dir, input)
  }
  const read = TOOLS.find(t => t.name === 'shift_read')!
  const result = await read.run({ reads: [{ id: '1a' }, { id: '2' }], partial: true }, { ...main(async () => p), host: 'pi' })
  expect(changed).toBe(true)
  expect(result).toMatchObject({ result: expect.stringMatching(/Stable[\s\S]*--- \[2\/2\] ERROR ---\n.*Address unavailable/) })
  expect(observed).toEqual(['docs/a.md'])
})

test('grouped navigation checks each file again under its own write lock', async () => {
  const root = await scratch('grouped-navigation')
  await begin(root)
  await mkdir(join(root, 'docs'))
  const targets = ['a', 'b', 'c'].map(name => ({ path: 'docs/' + name + '.md' }))
  for (const { path } of targets) await writeFile(join(root, path), '# Title\nOriginal')
  const p = await project(root)
  const calls: string[] = []
  p.store.archive = async (dir, input) => {
    const { action } = JSON.parse(input)
    if (action.startsWith('shadow-') || action.startsWith('address-')) calls.push(action)
    if (action === 'shadow-annotate') await writeFile(join(root, 'docs/b.md'), '# Other')
    return native.run(dir, input)
  }
  const tool = TOOLS.find(t => t.name === 'shift_record')!
  const run = async (action: string, targets: unknown[]) => {
    const done = await tool.run(
      { action, targets },
      main(async () => p),
    )
    if ('deny' in done) throw Error(done.deny)
    return done.result
  }
  const before = JSON.parse(await run('prepare', targets))
  const result = await run(
    'annotate',
    before.map(({ path, revision }: { path: string; revision: string }) => ({ path, revision, hints: [{ replacement: 'Checked' }] })),
  )
  expect(result).toMatch(/^2 updated, 1 failed[\s\S]*a.md a-[\s\S]*ERROR \[2\].*b.md.*Revision conflict[\s\S]*c.md a-/)
  expect(calls).toEqual(['shadow-inspect', 'address-view', 'shadow-inspect', 'shadow-annotate', 'address-view', 'address-save'])
  const after = JSON.parse(await run('inspect', targets))
  expect(after.map((row: { description: string }) => row.description)).toEqual(['Checked', '', 'Checked'])
})

test('navigation preserves read splits for write receipts and checks a denied registry once', async () => {
  const root = await scratch('bounded-navigation')
  await begin(root)
  await mkdir(join(root, 'docs'))
  const targets = ['a', 'b', 'c', 'd'].map(name => ({ path: 'docs/' + name + '.md' }))
  for (const { path } of targets) await writeFile(join(root, path), '# Title\nBody')
  const p = await project(root)
  const tool = TOOLS.find(t => t.name === 'shift_record')!
  const received: string[] = []
  const run = async (action: string, targets: unknown[]) => {
    const done = await tool.run(
      { action, targets },
      {
        ...main(async () => p),
        receipt: async (_p, file) => {
          received.push(file)
        },
      },
    )
    if ('deny' in done) throw Error(done.deny)
    return done.result
  }
  const inspect = async (action = 'inspect', input = targets) =>
    JSON.parse(await run(action, input)) as { path: string; revision: string }[]
  const first = await inspect(
    'prepare',
    targets.map(t => ({ ...t, sections: ['Title'] })),
  )
  const initial = first.map(({ path, revision }) => ({
    path,
    revision,
    hints: [{ section: 'Passage', lines: '2', replacement: 'x'.repeat(4096) }],
  }))
  expect(await run('annotate', initial)).toContain('4 updated')
  received.length = 0
  const writes: number[] = []
  const archive = p.store.archive
  p.store.archive = async (dir, input) => {
    const request = JSON.parse(input)
    const result = await native.run(dir, input)
    if (request.action === 'shadow-annotate') writes.push(request.targets?.length ?? 1)
    if (request.action.startsWith('shadow-') && result.length > 12000) throw Error('Output limit')
    return result
  }
  const changes = (await inspect('prepare')).map(({ path, revision }) => ({ path, revision, hints: [{ replacement: 'Revised' }] }))
  const output = await run('annotate', changes)
  expect(writes).toEqual([2, 2])
  expect(output).toContain('4 updated, 0 failed')
  expect(received).toEqual(targets.map(t => t.path))
  // Inspect the four saved revisions as a single group without the artificial output cap.
  p.store.archive = archive
  let checks = 0
  p.store.git = async () => {
    checks++
    return { code: 1, stdout: '', stderr: '' }
  }
  for (const { path, revision } of await inspect()) expect(output).toContain(path + ' ' + revision)
  expect(checks).toBe(1)
})

test('SQLite keeps the stored decisions, drafts and revision without exposing main rules to workers', async () => {
  const root = await scratch('user-alias')
  await mkdir(join(root, '.shift'))
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4')
  const text = '- Personal\n  Permanent main\n- Shared\n  Permanent'
  const old = native.query<Record<string, { revision: string }>>(root, {
    action: 'working-write',
    changes: { decisions: { revision: '', text } },
  })
  const revision = old['decisions']?.revision
  expect(revision).toBe('r-0000000000000001')
  expect(await edit(root, { action: 'list' })).toBe('decisions r-1')
  expect(await edit(root, { name: 'decisions' })).toBe('r-1\n' + text)
  const worker = (await readWorkerContext(await project(root)))?.text
  expect(worker).toContain('Shared')
  expect(worker).not.toContain('Personal')
  const draft = JSON.parse(await edit(root, { action: 'checkout', name: 'decisions' }))
  expect(draft.revision).toBe('r-1')
  expect(draft.path).toEndWith(revision + '.md')
  await writeFile(draft.path, 'none')
  await edit(root, { action: 'apply', name: 'decisions', revision })
  const stored = native.query<Record<string, { text: string }>>(root, { action: 'working-list' })
  expect(Object.keys(stored)).toEqual(['decisions'])
  expect(stored['decisions']?.text).toBe('none')
})

test('only the exact pending hint can be cleared after a heading disappears', async () => {
  const { root, path, write, annotate } = await addressing('hint-rename')
  await write('# Guide\n## Old\nBody')
  await annotate('Old passage', '3')
  await write('# Guide\n## New\nBody')
  const inspect = async () => JSON.parse(await edit(root, { action: 'inspect', path }))
  const { revision, sections } = await inspect()
  expect(sections[0].title).toBe('Old passage')
  const clear = { action: 'annotate', path, revision, replacement: '', section: 'Old passage', lines: 'remove' }
  await expect(edit(root, { ...clear, section: 'Old' })).rejects.toThrow()
  await expect(edit(root, { ...clear, replacement: 'New hint' })).rejects.toThrow()
  await edit(root, clear)
  expect((await inspect()).counts.review).toBe(0)
})

test('Short addresses keep virtual passages in the full outline only', async () => {
  const { root, path, write, annotate, map } = await addressing('hidden-passage-parent')
  await write('# Users\n# Devices\nRecover the device here.')
  await annotate('Recovery', '3')
  expect(await map()).not.toMatch(/Users|Devices|Recovery/)
  expect(await edit(root, { name: 'map', full: true })).toMatch(/^  - [a-z]+ Devices\n    - [a-z]+ Recovery/m)
  const { revision } = JSON.parse(await edit(root, { action: 'inspect', path }))
  await expect(edit(root, { action: 'selective', path, revision, sections: ['Users', 'Recovery'] })).rejects.toThrow()
  expect(await map()).not.toContain('Recovery')
})

test('a mark keeps its identity, independent evidence and unresolved places across sessions', async () => {
  const root = await scratch('shared-mark')
  await mkdir(join(root, 'docs'))
  const path = 'docs/manual.md'
  const file = join(root, path)
  const source = 'src.ts'
  const text = '# Setup\n\nCheck whether the browser tests actually ran.\n'
  await writeFile(file, text)
  await writeFile(join(root, source), 'export const check = true\n')
  await begin(root)
  const change = async (input: Record<string, unknown>) => {
    const preview = JSON.parse(await edit(root, { action: 'prepare', ...input }))
    return JSON.parse(await edit(root, { ...input, action: 'annotate', revision: preview.revision }))
  }
  const mark = await change({ annotation: 'new', places: [{ path, lines: '3' }] })
  const annotation = mark.id
  const read = () => edit(root, { annotation }, 'second')
  expect(await read()).toContain('docs/manual.md L3 · match')
  const sticky = await change({ annotation: 'new', replacement: 'No evidence yet.' })
  expect(await edit(root, { annotation: sticky.id })).toContain('No evidence yet.')
  const other = await change({ annotation: 'new', places: [{ path, lines: '3' }], replacement: 'Another purpose' })
  expect(other.id).not.toBe(annotation)
  const code = { path: source, symbol: 'check' }
  const field = { annotation, places: [code], replacement: 'Did the suite run?' }
  const stale = JSON.parse(await edit(root, { action: 'prepare', ...field }))
  await writeFile(join(root, source), 'export const check = false\n')
  await expect(edit(root, { ...field, action: 'annotate', revision: stale.revision })).rejects.toThrow('changed')
  await change(field)
  const name = 'runbook:release'
  const replacement =
    '---\nkind: runbook\nabout: How to verify releases.\n---\n# Release\n\n## Tests\n\n### Check\n**Steps.** Inspect the report.\n**Shows.** Browser coverage.'
  await edit(root, { action: 'replace', name, lines: 'all', revision: 'new', replacement })
  const withBook = await change({ annotation, places: [{ name, section: 'Release → Tests' }] })
  expect(withBook).toMatchObject({ id: annotation, places: 3 })
  expect(await read()).toContain('runbook:release → Release → Tests')
  const watch = await readWorkerContext(await project(root, 'worker'))
  expect(watch?.text).toContain('Did the suite run?')
  const sub = registerSub(await project(root, 'sub'), false)
  expect(
    await sub.run(
      TOOLS.find(t => t.name === 'shift_read')!,
      { annotation },
    ),
  ).toHaveProperty('result', expect.stringContaining('runbook:release'))
  expect(
    await registerSub(await project(root, 'writer'), true).run(
      TOOLS.find(t => t.name === 'shift_record')!,
      { action: 'prepare', annotation, places: [code] },
    ),
  ).toHaveProperty('deny')
  await rm(join(root, source))
  const update = await readWorkerContext(await project(root, 'worker'), JSON.parse(JSON.stringify(watch?.watch)))
  expect(update?.notice).toContain('#1 — check src.ts')
  expect(update?.notice).not.toContain(other.id)
  expect(await read()).toContain('unavailable')
  await change({ annotation, replacement: 'Changed question' })
  await writeFile(join(root, source), 'export const check = true\n')
  expect(await read()).toContain('changed')
  await writeFile(join(root, source), 'export const check = false\n')
  expect(await read()).not.toContain('changed')
  await expect(edit(root, { action: 'prepare', annotation, detach: [1], revision: withBook.revision })).rejects.toThrow('current revision')
  const revision = (await read()).split('\n')[0]!.split(' ')[1]
  const one = await change({ annotation, revision, detach: [2, 3] })
  expect(one.places).toBe(1)
  await rm(file)
  await sessionSnapshot(await project(root))
  expect(await read()).toContain('unavailable')
  expect(await edit(root, { annotation: sticky.id })).not.toContain('unavailable')
  await writeFile(file, text)
  expect(await read()).toContain('match')
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\nexclude=["docs/manual.md"]\n')
  await expect(read()).rejects.toThrow('unavailable')
  expect((await readWorkerContext(await project(root)))?.text).not.toContain('Changed question')
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\n')
  await edit(root, { action: 'delete', annotation, revision: one.revision })
  await expect(read()).rejects.toThrow('unavailable')
  expect((await change({ annotation: 'new', replacement: 'New topic' })).id).not.toBe(annotation)
}, 30000)

test('map collections keep text, individual descriptions, addresses and independent missing reads', async () => {
  const { prepareShift } = await import('../../../core/src/shift/preparation')
  const root = await scratch('map-entries')
  for (const dir of ['docs/icons', 'docs/covers', 'src/payments/cards']) await mkdir(join(root, dir), { recursive: true })
  const path = 'docs/icons/legend.txt'
  await writeFile(join(root, path), 'The color key')
  for (const file of ['icons/star.svg', 'icons/other.svg', 'icons/third.svg', 'covers/a.jpg', 'covers/b.jpg'])
    await writeFile(join(root, 'docs', file), Buffer.from([255, 0]))
  await writeFile(join(root, 'docs/unlabeled.md'), '# Getting started')
  await writeFile(join(root, 'src/payments/cards/read.ts'), 'export const value=1')
  await writeFile(join(root, 'src/payments/cards/private.ts'), '')
  await begin(root)
  const label = async (entry: string, replacement: string) => {
    const { revision } = JSON.parse(await edit(root, { action: 'prepare', entry }))
    return edit(root, { action: 'annotate', entry, revision, replacement })
  }
  const before = await edit(root, { name: 'map', full: true })
  const id = /^- (\d+) `legend.txt`/m.exec(before)?.[1]
  expect(id).toBeTruthy()
  await label('docs/icons/', 'Interface icons')
  await label('docs/icons/star.svg', 'Favorites')
  await label('src/payments/', 'Payments')
  await label('src/payments/cards/', 'Cards')
  await label('src/payments/cards/read.ts', 'Read cards')
  const { revision } = JSON.parse(await edit(root, { action: 'prepare', path }))
  await edit(root, { action: 'annotate', path, revision, replacement: 'Legend' })
  const p = await project(root)
  const snapshot = await sessionSnapshot(p)
  const map = snapshot.files.find(file => file.name === 'map')!.text
  const headings = map.split('\n').filter(line => line.startsWith('## '))
  expect(headings).toEqual([
    '## Documents with descriptions',
    '## Assets with descriptions',
    '## Documents without descriptions',
    '## Assets without descriptions',
  ])
  expect(map).toContain('- ' + id + ' `legend.txt` — Legend')
  expect(map).toContain('Interface icons\n  3 assets · 1 individual · 2 covered by folder')
  expect(map.match(/star.svg/g)).toHaveLength(1)
  expect(map).toContain('2 assets · 0 individual · 2 undescribed')
  expect(map).not.toMatch(/other.svg|third.svg|a.jpg|private.ts/)
  expect(map).toContain('src/payments/cards/read.ts')
  const worker = (await readWorkerContext(p, undefined, { tools: true }))!.observation.files
  expect(worker).toContain('Read cards')
  expect(worker).not.toContain('private.ts')
  await expect(edit(root, { path: 'src/payments/cards/read.ts' })).rejects.toThrow()
  const report = await prepareShift(p)
  expect(report).toContain('Without description: 1.')
  expect(report).toContain('Assets without descriptions: 2 in 1 folder')
  let cursor = (await initialMap(p, snapshot)).cursor
  const read = async (raw: Record<string, unknown> = {}) => {
    const out = await TOOLS.find(t => t.name === 'shift_read')!.run(
      { name: 'map', ...raw },
      {
        ...main(() => project(root)),
        updateMap: async change => {
          cursor = change(cursor)
        },
      },
    )
    if ('deny' in out) throw Error(out.deny)
    return out.result
  }
  expect(await read()).toStartWith('Map is up to date.\n4 folded')
  expect(await read({ missing: 'docs/icons/other.svg' })).toBe('- File `docs/icons/other.svg`')
  expect(await read({ missing: 'docs/icons/' })).toBe('- File `docs/icons/third.svg`')
  expect(await read({ missing: 'docs/icons/' })).toContain('No missing')
  expect(await read({ full: true })).toContain('docs/covers/b.jpg')
  expect(await read()).toBe('Map is up to date.')
  await label('docs/icons/', '')
  const unsigned = await prepareShift(await project(root))
  expect(unsigned).toContain('Assets without descriptions: 4 in 2 folders.')
  expect(await read()).toContain('3 assets · 1 individual · 2 undescribed')
  expect(await read()).toBe('Map is up to date.')
  expect(await read({ full: true })).toContain('Favorites')
  // A manual parent outside the inventory cannot describe assets inside a configured descendant.
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs/icons"]\n')
  await label('docs/', 'Project guide')
  const nested = await project(root)
  expect(await prepareShift(nested)).toContain('Assets without descriptions: 2 in 1 folder.')
  const shown = (await sessionFiles(nested)).find(file => file.name === 'map')!.text
  expect(shown).toContain('Path `docs/` — Project guide')
  expect(shown).toContain('Folder `docs/icons/`\n  3 assets · 1 individual · 2 undescribed')
}, 30000)

test('folder outlines partition visible assets and keep document descriptions independent across roles', async () => {
  const { prepareShift } = await import('../../../core/src/shift/preparation')
  const root = await scratch('folder-coverage')
  for (const dir of ['docs/icons/nested', 'docs/icons/light', 'docs/covers', 'src/alone']) await mkdir(join(root, dir), { recursive: true })
  const path = 'docs/icons/legend.txt'
  const asset = 'docs/icons/star.svg'
  const hidden = 'docs/icons/private.png'
  for (const file of [
    asset,
    hidden,
    'docs/icons/light/star.svg',
    'docs/icons/nested/star.svg',
    'docs/icons/nested/other.PNG',
    'docs/covers/one.jpg',
    'docs/covers/two.jpg',
    'docs/covers/three.jpg',
    'docs/icons/extra.jpg',
    'src/alone/picture.svg',
    'docs/icons/.secret.gif',
  ]) {
    await writeFile(join(root, file), Buffer.from([0, 255]))
  }
  await writeFile(join(root, path), 'Meaning of shapes')
  await writeFile(join(root, 'docs/icons/key.md'), '# Key')
  await writeFile(join(root, 'ignored.bin'), 'binary')
  await link(join(root, 'ignored.bin'), join(root, 'docs/icons/linked.bin'))
  await symlink(join(root, 'ignored.bin'), join(root, 'docs/icons/symlink.bin'))
  await begin(root)
  await writeFile(
    join(root, '.shift/settings.toml'),
    'schema_version = 4\n[docs]\nsources=["docs"]\nexclude=["docs/icons/private.png"]\n[files]\nalways=["docs/icons/extra.jpg"]\n',
  )
  const label = async (fields: Record<string, string>, replacement: string) => {
    const { revision } = JSON.parse(await edit(root, { action: 'prepare', ...fields }))
    await edit(root, { action: 'annotate', ...fields, revision, replacement })
  }
  await label({ path }, 'Legend')
  for (const [entry, caption] of [
    ['docs/icons/', 'Icons'],
    [asset, 'Favorites'],
    ['docs/icons/nested/', 'Variants'],
    ['docs/icons/nested/star.svg', 'Alternate'],
    ['docs/covers/one.jpg', 'Example'],
    ['src/alone/', 'Manual folder'],
  ] as const)
    await label({ entry }, caption)
  const tool = TOOLS.find(t => t.name === 'doc_outline')!
  async function browse(folder: string, role: 'main' | 'worker' = 'main', options: Record<string, unknown> = {}) {
    const out = await tool.run({ path: folder, ...options }, { ...main(() => project(root)), role })
    if ('deny' in out) throw Error(out.deny)
    return out.result
  }
  const overview = await browse('docs/icons/')
  expect(overview).toStartWith('docs/icons/ — Icons\n\nDocuments: 2\n  Described: 1\n  Undescribed: 1')
  expect(overview).toContain('Assets: 4\n  Individual descriptions: 2\n  Covered by folder: 2\n  Undescribed: 0')
  expect(overview).toContain('Formats: SVG 3 · PNG 1')
  expect(overview).toContain('docs/icons/nested/ — 2 assets · 1 individual · 1 covered by folder')
  expect(overview).not.toMatch(/\.svg|private|linked|secret|extra.jpg/)
  expect(await browse('docs/icons/', 'worker')).toBe(overview)
  const filtered = await browse('docs/icons/', 'worker', { filter: 'legend' })
  expect(filtered).toContain('Documents: 2')
  expect(filtered).toContain('1 result · page 1/1')
  expect(filtered).not.toContain('key.md')
  const id = /^(\d+) docs\/icons\/legend.txt/m.exec(filtered)?.[1]
  expect(id).toBeTruthy()
  expect(await edit(root, { ids: [id] })).toContain('Meaning of shapes')
  const inherited = await browse('docs/icons/light/')
  expect(inherited).toContain('Covered by folder: 1')
  expect(inherited).toContain('Parent collection: docs/icons/ — Icons')
  const loose = await browse('docs/covers/', 'worker')
  expect(loose).toContain('Documents: 0')
  expect(loose).toContain('Assets: 3\n  Individual descriptions: 1\n  Covered by folder: 0\n  Undescribed: 2')
  expect(loose).toContain('Formats: JPG 3')
  await expect(browse('docs/covers/', 'main', { page: 2 })).rejects.toThrow('page')
  await expect(browse('docs/covers/', 'main', { section: 'Contents' })).rejects.toThrow('Choose a document')
  await expect(browse('src/alone/', 'worker')).rejects.toThrow('visible')
  const all = await browse('./')
  expect(all).toContain('Assets: 7\n  Individual descriptions: 3\n  Covered by folder: 2\n  Undescribed: 2')
  expect(all).not.toContain('Manual folder')
  const p = await project(root)
  const session = (await sessionFiles(p)).find(file => file.name === 'map')!.text
  expect(session).toContain('Icons\n  2 assets · 1 individual · 1 covered by folder\n  - `star.svg` — Favorites')
  expect(session).toContain('Variants\n  2 assets · 1 individual · 1 covered by folder\n  - `star.svg` — Alternate')
  expect(session).toContain('Folder `docs/covers/`\n  3 assets · 1 individual · 2 undescribed')
  expect(session).toContain('Path `src/alone/` — Manual folder')
  expect(session).not.toContain('picture.svg')
  const report = await prepareShift(p)
  expect(report).toContain('Assets: 7 · 3 individual · 2 covered by folder.')
  expect(report).toContain('Assets without descriptions: 2 in 1 folder.')
  expect(report).toContain('Without description: 1.')
  const read = await mapReader(root, 'coverage')
  expect(await read()).toStartWith('Map is up to date.\n4 folded entries.')
  await label({ entry: asset }, 'Favorite marker')
  expect(await read()).toStartWith('Updated\n- File `docs/icons/star.svg` — Favorite marker\n4 folded')
  await label({ entry: 'docs/covers/two.jpg' }, 'Second')
  const changed = await read()
  expect(changed).toContain('3 assets · 2 individual · 1 undescribed')
  expect(changed).toContain('docs/covers/two.jpg')
  expect(await read()).toStartWith('Map is up to date.')
  await writeFile(join(root, path), 'New legend')
  const pending = await browse('docs/icons/')
  expect(pending).toContain('  Descriptions to review: 1')
  expect(pending).toContain('  Undescribed: 1')
}, 30000)

test('manual labels use visible independent paths, main access and revisions of both the label and the target', async () => {
  const root = await scratch('map-entries-access')
  await mkdir(join(root, 'docs'))
  const entry = 'code.ts'
  const file = join(root, entry)
  await writeFile(file, 'first')
  await writeFile(join(root, 'docs/page.md'), '# Page')
  await writeFile(join(root, 'shared.bin'), 'shared')
  await link(join(root, 'shared.bin'), join(root, 'alias.bin'))
  await symlink(file, join(root, 'alias.ts'))
  await begin(root)
  const prepare = { action: 'prepare', entry }
  const save = { action: 'annotate', entry, replacement: 'Purpose' }
  const tool = TOOLS.find(row => row.name === 'shift_record')!
  const call = { ...main(() => project(root)), role: 'worker' as const, editShared: true }
  expect(await tool.run(prepare, call)).toHaveProperty('deny')
  for (const path of [
    'alias.ts',
    'alias.bin',
    'docs/page.md',
    '../code.ts',
    '/code.ts',
    '.shift/history.db',
    './code.ts',
    'docs//',
    'docs',
    'code.ts/',
  ])
    await expect(edit(root, { ...prepare, entry: path })).rejects.toThrow()
  const first = JSON.parse(await edit(root, prepare))
  await writeFile(file, 'different')
  await expect(edit(root, { ...save, revision: first.revision })).rejects.toThrow('changed')
  const { revision } = JSON.parse(await edit(root, prepare))
  await expect(edit(root, { ...save, revision, replacement: 'two\nlines' })).rejects.toThrow('one-line')
  expect(await tool.run({ ...save, revision }, call)).toHaveProperty('deny')
  await edit(root, { ...save, revision })
  await expect(edit(root, { ...save, revision, replacement: '' })).rejects.toThrow('changed')
  const current = JSON.parse(await edit(root, prepare))
  expect(current.description).toBe('Purpose')
  await edit(root, { ...save, revision: current.revision, replacement: 'New purpose' })
  expect(await edit(root, { name: 'map', full: true })).toContain('New purpose')
  expect(await readFile(file, 'utf8')).toBe('different')
  const stale = await project(root)
  await stale.working!.all()
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\nexclude=["code.ts"]\n')
  const refused = await TOOLS.find(t => t.name === 'shift_read')!.run({ name: 'map', full: true }, { ...call, project: async () => stale })
  expect(refused).toHaveProperty('deny')
  expect(JSON.stringify(refused)).not.toContain('New purpose')
  await expect(edit(root, prepare)).rejects.toThrow('visible')
  expect(await edit(root, { name: 'map', full: true })).not.toContain('New purpose')
  expect((await readWorkerContext(await project(root)))!.observation.files).not.toContain('New purpose')
}, 30000)

test('a Native history sees its last manual path disappear and return without a saved map', async () => {
  const root = await scratch('manual-only')
  const entry = 'code.ts'
  await writeFile(join(root, entry), '')
  const start = await TOOLS.find(t => t.name === 'shift_start')!.run(
    { sources: [] },
    main(() => project(root)),
  )
  expect(start).toHaveProperty('result')
  const describe = async (replacement: string) => {
    const { revision } = JSON.parse(await edit(root, { action: 'prepare', entry }))
    await edit(root, { action: 'annotate', entry, revision, replacement })
  }
  await describe('Main module')
  const p = await project(root)
  let cursor = (await initialMap(p, await sessionSnapshot(p, { refresh: false }))).cursor
  const read = async (full = false) => {
    const out = await TOOLS.find(t => t.name === 'shift_read')!.run(
      { name: 'map', full },
      {
        ...main(() => project(root)),
        updateMap: async change => {
          cursor = change(cursor)
        },
      },
    )
    if ('deny' in out) throw Error(out.deny)
    return out.result
  }
  expect(await read(true)).toContain('Main module')
  await describe('')
  expect(await read()).toContain('Removed from map: code.ts')
  expect(await read()).toBe('Map is up to date.')
  await describe('Main module')
  expect(await read()).toContain('Main module')
  await describe('')
  expect(await read(true)).toBe('No map entries.')
  expect(await read()).toBe('Map is up to date.')
  await describe('Main module')
  expect(await read()).toContain('Main module')
  await rm(join(root, entry))
  expect(await read()).toContain('Removed from map: code.ts')
  await writeFile(join(root, entry), '')
  expect(await read()).toContain('Main module')
}, 30000)

async function mapReader(root: string, actor: string, role: 'main' | 'worker' = 'main') {
  const p = await project(root, actor)
  let cursor =
    role === 'worker'
      ? (await readWorkerContext(p, undefined, { tools: true }))!.freshCursor()
      : (await initialMap(p, await sessionSnapshot(p))).cursor
  return async (raw: Record<string, unknown> = {}) => {
    const out = await TOOLS.find(t => t.name === 'shift_read')!.run(
      { name: 'map', ...raw },
      {
        ...main(() => project(root, actor)),
        role,
        updateMap: async change => {
          cursor = change(cursor)
        },
      },
    )
    if ('deny' in out) throw Error(out.deny)
    return out.result
  }
}

test('a compact collection update leaves the new names available separately to each reader', async () => {
  const root = await scratch('asset-delta')
  const folder = 'docs/icons/'
  const nested = folder + 'theme/'
  const add = async (dir: string, prefix: string, count: number) => {
    await mkdir(join(root, dir), { recursive: true })
    for (let i = 0; i < count; i++) await writeFile(join(root, dir, prefix + i + '.svg'), '<svg/>')
  }
  await add(folder, 'common-', 2)
  await add(nested, 'light-', 12)
  await begin(root)
  async function label(entry: string, replacement: string) {
    const { revision } = JSON.parse(await edit(root, { action: 'prepare', entry }))
    await edit(root, { action: 'annotate', entry, revision, replacement })
  }
  await label(folder, 'Icons')
  await label(nested, 'Themes')
  await label(nested + 'light-0.svg', 'Status icon')
  const a = await mapReader(root, 'first')
  const b = await mapReader(root, 'second', 'worker')
  await add(nested + 'dark/', 'icon-', 20)
  await add(folder, 'new-', 1)
  await writeFile(join(root, nested, 'legend.txt'), 'Key')
  const first = await a()
  expect(first).toContain('Assets `docs/icons/theme/` +20')
  expect(first).toContain('missing="docs/icons/theme/dark/"')
  expect(first).not.toContain('dark/icon-')
  expect(first).toContain('33 folded entries')
  expect(first).toContain('new-0.svg')
  expect(first).toContain('legend.txt')
  expect(await a()).toStartWith('Map is up to date.\n33 folded')
  const missing = nested + 'dark/icon-3.svg'
  expect(await a({ missing })).toBe('- File `' + missing + '`')
  expect(await a({ missing })).toContain('No missing')
  expect(await a()).toStartWith('Map is up to date.\n32 folded')
  expect(await b()).toContain('Assets `docs/icons/theme/` +20')
  expect((await b({ missing: nested + 'dark/' })).match(/dark\/icon-/g)).toHaveLength(20)
  expect((await b({ full: true })).match(/theme\/light-/g)).toHaveLength(12)
  expect(await b()).toBe('Map is up to date.')
  // A helper starting after the addition has the same nested collection
  // ownership, including after a partial read and no ordinary refresh.
  const late = await mapReader(root, 'late', 'worker')
  expect(await late({ missing })).toContain(missing)
  await rm(join(root, nested, 'dark'), { recursive: true })
  expect(await late()).toContain('Assets `docs/icons/theme/` -19 unseen')
  const removed = await a()
  expect(removed).toContain('Removed from map: ' + missing)
  expect(removed.match(/Removed from map:/g)).toHaveLength(1)
  expect(removed).toContain('Assets `docs/icons/theme/` -19 unseen')
  expect(removed).not.toContain('icon-4.svg')
  expect((await b()).match(/Removed from map:/g)).toHaveLength(20)
  await label(nested + 'light-1.svg', 'High contrast')
  expect(await a()).toContain('light-1.svg` — High contrast')
}, 30000)

test('removing the last unseen asset still counts after its folder summary disappears', async () => {
  const root = await scratch('last-asset')
  const folder = join(root, 'docs/icons')
  await mkdir(folder, { recursive: true })
  // The two loose assets one level up have their own independent count.
  await writeFile(join(root, 'docs/a.svg'), '<svg/>')
  await writeFile(join(root, 'docs/b.svg'), '<svg/>')
  await begin(root)
  const read = await mapReader(root, 'first')
  const paths = Array.from({ length: 20 }, (_, i) => join(folder, 'icon-' + i + '.svg'))
  for (const file of paths) await writeFile(file, '<svg/>')
  expect(await read()).toContain('Assets `docs/icons/` +20')
  for (const file of paths.slice(1)) await rm(file)
  const single = await read()
  expect(single).toContain('Assets `docs/icons/` -19 unseen')
  expect(single).not.toContain('icon-0.svg')
  await rm(paths[0]!)
  expect(await read()).toStartWith('Assets -1 unseen\n2 folded entries.')
  expect(await read()).toStartWith('Map is up to date.\n2 folded entries.')
}, 30000)

test('map reads keep independent delivery cursors for folded entries, marks and full reads', async () => {
  const root = await scratch('map-changes')
  await mkdir(join(root, 'docs'))
  await begin(root)
  const settings = join(root, '.shift/settings.toml')
  await writeFile(settings, 'schema_version = 4\n[docs]\nsources=["docs"]\nstartup_tokens=64\n')
  const reader = (actor: string) => mapReader(root, actor)
  const empty = await reader('empty')
  await writeFile(settings, 'schema_version = 4\n[docs]\nsources=["manual"]\nstartup_tokens=64\n')
  expect(await empty()).toContain('manual/')
  await writeFile(settings, 'schema_version = 4\n[docs]\nsources=["docs"]\nstartup_tokens=64\n')
  const path = 'docs/guide.md'
  await writeFile(join(root, path), Array.from({ length: 45 }, (_, i) => '# Section ' + i).join('\n'))
  const beforeFolding = await reader('complete')
  expect(await beforeFolding()).toBe('Map is up to date.')
  expect(await beforeFolding({ missing: path })).toContain('No missing')
  const { revision } = JSON.parse(await edit(root, { action: 'prepare', path }))
  await edit(root, { action: 'annotate', path, revision, replacement: 'Review all the steps before changing the archive. '.repeat(50) })
  const a = await reader('a')
  const b = await reader('b')
  const registry = () => native.query<{ rows: { slots: unknown[] }[] }>(root, { action: 'address-view', paths: [path] })
  const single = await TOOLS.find(tool => tool.name === 'doc_outline')!.run(
    { path, section: 'Section 44' },
    main(() => project(root)),
  )
  expect(single).toHaveProperty('result')
  const before = registry()
  expect(before.rows[0]?.slots.length).toBe(1)
  expect(await a()).toContain('folded')
  await expect(a({ missing: 'docs/unknown.md' })).rejects.toThrow('No visible map entries')
  expect(registry()).toEqual(before)
  expect(await a({ missing: path })).toContain('Section 44')
  expect(registry().rows[0]?.slots.length).toBe(45)
  expect(await a({ missing: path })).toContain('No missing')
  expect(await b({ missing: 'docs/' })).toContain('Section 44')
  const input = { annotation: 'new', replacement: 'Highlight' }
  const preview = JSON.parse(await edit(root, { action: 'prepare', ...input }))
  await edit(root, { action: 'annotate', revision: preview.revision, ...input })
  expect(await a()).toBe('Added\n- #1 Highlight')
  expect(await a()).toBe('Map is up to date.')
  expect(await b()).toContain('#1 Highlight')
  expect(await a({ full: true })).toContain('Section 44')
  await rm(join(root, path))
  expect(await a()).toContain('Removed from map: docs/guide.md')
  expect(await a()).toBe('Map is up to date.')
}, 30000)

test('a moved line cannot silently replace a different place and binary labels never decode contents', async () => {
  const root = await scratch('mark-reselect')
  await mkdir(join(root, 'docs'))
  const asset = 'docs/flow.png'
  const path = 'docs/guide.txt'
  const full = join(root, path)
  const text = 'Header\nThe first independent long selection.\nThe second independent long selection.\nFooter'
  await writeFile(full, text)
  await writeFile(join(root, asset), Buffer.from([0, 1, 250, 254]))
  await writeFile(join(root, 'docs/.private.bin'), 'ignore')
  await writeFile(join(root, 'hard.bin'), 'outside')
  await link(join(root, 'hard.bin'), join(root, 'docs/hard.bin'))
  await begin(root)
  const input = {
    annotation: 'new',
    places: [{ path, lines: '2' }, { path, lines: '3' }, { path: asset }],
    replacement: 'Find the diagram.',
  }
  const plan = JSON.parse(await edit(root, { action: 'prepare', ...input }))
  expect(plan.added[2]).toEqual({ path: asset })
  const { id: annotation, revision } = JSON.parse(await edit(root, { action: 'annotate', revision: plan.revision, ...input }))
  const map = await edit(root, { name: 'map', full: true })
  expect(map).toContain('## Assets')
  expect(map).not.toContain('.private.bin')
  expect(map).not.toContain('hard.bin')
  await writeFile(full, 'Prelude\n' + text)
  const moved = await edit(root, { annotation })
  expect(moved).toContain('L3 · moved')
  expect(moved).toContain('L4 · moved')
  const selection = { annotation, places: [{ path, lines: '3' }] }
  await expect(edit(root, { action: 'prepare', ...selection })).rejects.toThrow('detach')
  expect(await edit(root, { annotation })).toBe(moved)
  await expect(edit(root, { action: 'prepare', ...selection, detach: [2] })).rejects.toThrow('revision')
  const swap = {
    annotation,
    detach: [1, 2],
    places: [
      { path, lines: '3' },
      { path, lines: '4' },
    ],
  }
  const prepared = JSON.parse(await edit(root, { action: 'prepare', ...swap, revision }))
  await edit(root, { action: 'annotate', ...swap, revision: prepared.revision })
  await writeFile(join(root, asset), Buffer.from([0, 128]))
  expect(await edit(root, { annotation })).toContain('flow.png · changed')
  expect(await edit(root, { path })).toContain('#1 (review)')
  expect(await edit(root, { path, numbered: true })).not.toContain('Annotations:')
}, 30000)

test('mark checks follow the active record store and refuse stale map snapshots', async () => {
  const root = await scratch('annotation-storage')
  await begin(root)
  const name = 'experience:switch'
  const replacement =
    '---\nkind: experience\nabout: Environment selection.\n---\n# Switch\n\n## Settings\n\n### File\n**Why.** Defaults vary.\n**Do.** Check the active mode.'
  await edit(root, { action: 'replace', name, revision: 'new', lines: 'all', replacement })
  const save = async (fields: Record<string, unknown>) => {
    const { revision } = JSON.parse(await edit(root, { action: 'prepare', ...fields }))
    return JSON.parse(await edit(root, { action: 'annotate', ...fields, revision }))
  }
  await save({ annotation: 'new', places: [{ name }] })
  const stale = await project(root)
  await stale.working?.all()
  await save({ annotation: '#1', replacement: 'Which settings?' })
  const read = TOOLS.find(tool => tool.name === 'shift_read')!
  let advanced = false
  const result = await read.run(
    { name: 'map' },
    {
      ...main(async () => stale),
      updateMap: async () => {
        advanced = true
      },
    },
  )
  expect(result).toHaveProperty('deny', expect.stringContaining('changed'))
  expect(advanced).toBe(false)
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n')
  await applyText(root, name, replacement.replace('active mode', 'current settings'))
  expect(await edit(root, { annotation: '#1' })).toContain('changed')
  expect(await edit(root, { name })).toContain('current settings')
}, 30000)

test('mark review stays scoped and missing map reads follow explicit places once', async () => {
  const root = await scratch('annotation-routing')
  await mkdir(join(root, 'docs'))
  const path = 'docs/guide.md'
  const original = '# Guide\n\n## Tests\n\nOnly run the browser tests when a browser is installed.\n\n## Color\n\nChoose a blue theme.'
  await writeFile(join(root, path), original)
  await writeFile(join(root, 'fixture.ts'), 'export const check = true')
  await begin(root)
  const save = async (annotation: string, places: object[], replacement = '') => {
    const input = { annotation, places, replacement }
    const { revision } = JSON.parse(await edit(root, { action: 'prepare', ...input }))
    return JSON.parse(await edit(root, { action: 'annotate', ...input, revision })).id
  }
  const line = { path, lines: '5' }
  const caption = 'Which conditions matter?'
  const id = await save('new', [line], caption)
  for (let k = 2; k <= 5; k++) await save('new', [], 'Memo ' + k + ' ' + 'x'.repeat(983))
  const visible = async () => (await sessionSnapshot(await project(root))).files.find(row => row.name === 'map')!.text
  const before = await visible()
  expect(before).toContain(caption)
  expect(before).not.toContain('Memo 5')
  await save(id, [], 'Which situations matter?')
  expect(await visible()).toContain('Which situations matter?')
  await save(id, [], caption)
  expect(await visible()).toBe(before)
  const name = 'runbook:release'
  await edit(root, {
    action: 'replace',
    name,
    lines: 'all',
    revision: 'new',
    replacement: '---\nkind: runbook\nabout: Suite\n---\n# Release\n\n## Tests\n\n### Verify\n**Steps.** Check.\n**Shows.** Result.',
  })
  const linked = await save('new', [line, { path: 'fixture.ts' }, { name }], 'Check all three sources. ' + 'x'.repeat(920))
  await save('new', [], 'Unrelated mention docs/guide.md ' + 'x'.repeat(930))
  for (const missing of [path, 'docs/', name, 'fixture.ts']) {
    const p = await project(root)
    let map = await initialMap(p, await sessionSnapshot(p))
    const read = async (filter: string) =>
      TOOLS.find(t => t.name === 'shift_read')!.run(
        { name: 'map', missing: filter },
        {
          ...main(() => project(root)),
          updateMap: async change => {
            map = { ...map, cursor: change(map.cursor) }
          },
        },
      )
    const reply = await read(missing)
    if ('deny' in reply) throw Error(reply.deny)
    expect(reply.result.split(linked)).toHaveLength(2)
    expect(reply.result).not.toContain('Unrelated mention')
    expect(await read(path)).toHaveProperty('result', 'No missing entries for this selection.')
    expect(await read('*')).toHaveProperty('result', expect.stringContaining('Unrelated mention'))
  }
  const heading = await save('new', [{ path, section: 'Guide → Tests' }])
  const whole = await save('new', [{ path }])
  const tenth = await save('new', [], 'Tenth')
  expect(tenth).toBe('#10')
  const ids = async () => [...(await edit(root, { name: 'map', full: true })).matchAll(/^- (#\d+) /gm)].map(match => match[1])
  expect(await ids()).toEqual(Array.from({ length: 10 }, (_, i) => '#' + (i + 1)))
  await writeFile(join(root, path), '# Preface\n\n' + original)
  expect(await edit(root, { annotation: heading })).toContain('L5-7 · moved')
  expect(await edit(root, { path, section: 'Tests' })).toContain(heading)
  expect(await edit(root, { path, section: 'Preface' })).not.toContain(heading)
  expect(await edit(root, { path, section: 'Color' })).not.toContain(id)
  await writeFile(join(root, path), original)
  await writeFile(join(root, 'fixture.ts'), 'export const check = false')
  expect((await ids())[0]).toBe(linked)
  expect(await edit(root, { path, section: 'Tests' })).toContain(linked + ' (review)')
  await writeFile(join(root, path), original.replace('Only run', 'Always run'))
  const all = await edit(root, { path })
  expect(all).toContain(id + ' (review)')
  expect(all).toContain(heading + ' (review)')
  expect(await edit(root, { path, section: 'Color' })).toBe('[Annotations: ' + whole + ' (review)]\n\n## Color\n\nChoose a blue theme.')
  const full = await edit(root, { name: 'map', full: true })
  const code = /^ +- ([a-z]+\d*) Color$/m.exec(full)![1]!
  const number = /^- (\d+) `guide.md`/m.exec(full)![1]!
  const color = await edit(root, { ids: [number + code] })
  expect(color).toContain(whole + ' (review)')
  expect(color).not.toContain(heading + ' (review)')
  expect(color).not.toContain(id + ' (review)')
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\nexclude=["fixture.ts"]\n')
  for (const role of ['main', 'worker'] as const) {
    const read = (missing: string) =>
      TOOLS.find(t => t.name === 'shift_read')!.run({ name: 'map', missing }, { ...main(() => project(root)), role })
    expect(await read('fixture.ts')).toHaveProperty('deny', expect.stringContaining('No visible map entries'))
    const visible = await read(path)
    if ('deny' in visible) throw Error(visible.deny)
    expect(visible.result).toContain(heading)
    expect(visible.result).not.toContain(linked)
    expect(visible.result).not.toContain('fixture.ts')
  }
}, 30000)

test('documented knowledge is discoverable on a fresh map independently of project sources', async () => {
  const page = await readFile(join(import.meta.dir, '../../../docs/knowledge.md'), 'utf8')
  const sample = (name: string) => {
    const start = page.indexOf('**`' + name + '`**')
    expect(start).toBeGreaterThan(0)
    return page.slice(start).match(/```md\n([\s\S]*?)\n```/)![1]!
  }
  const mechanism = 'mechanism:knowledge-topics'
  const experience = 'experience:record-format'
  for (const sources of [undefined, ['manual', 'README.md'], []]) {
    const root = await scratch('knowledge-sources')
    for (const dir of ['docs', 'manual', 'core/src/records']) await mkdir(join(root, dir), { recursive: true })
    for (const path of ['docs/guide.md', 'manual/start.md', 'README.md']) await writeFile(join(root, path), '# Start')
    for (const path of ['core/src/records/validation.ts', 'core/src/markdown.ts'])
      await writeFile(join(root, path), await readFile(join(import.meta.dir, '../../..', path)))
    const start = TOOLS.find(t => t.name === 'shift_start')!
    const call = main(() => project(root))
    expect(await start.run(sources ? { sources } : {}, call)).toHaveProperty('result')
    const settings = join(root, '.shift/settings.toml')
    const before = await readFile(settings, 'utf8')
    for (const name of [mechanism, 'runbook:guide-review', experience]) {
      await edit(root, { action: 'replace', name, revision: 'new', lines: 'all', replacement: sample(name) })
    }
    const link = { annotation: 'new', places: [{ path: 'core/src/markdown.ts' }, { name: experience }], replacement: 'Compare formatting.' }
    const { revision } = JSON.parse(await edit(root, { action: 'prepare', ...link }))
    await edit(root, { action: 'annotate', ...link, revision })
    const files = await sessionFiles(await project(root, 'fresh'))
    const map = files.find(row => row.name === 'map')!.text
    expect(map.includes('guide.md')).toBe(sources === undefined)
    expect(map.includes('start.md')).toBe(sources?.length === 2)
    expect(map.includes('README.md')).toBe(sources?.length === 2)
    expect(map).toContain('#1 Compare formatting.')
    expect(map).toContain('Runbook rejected')
    expect(map).toContain('Shift reports missing steps')
    expect(map).toContain('Before documenting a new shift_guide option.')
    expect(map).toContain('Knowledge topics on the map')
    expect(map).toContain('Which headings appear')
    expect(map).not.toMatch(/The preview shows both labels|Check the public list|Entry points| Flow\b| Verification\b/)
    expect(await edit(root, { name: mechanism })).toContain('Unverified')
    const binding = {
      action: 'bind',
      name: mechanism,
      reason: 'Checked the topic list.',
      sources: [{ path: 'core/src/records/validation.ts', note: 'Collect topics.' }, { path: 'core/src/markdown.ts' }],
    }
    await edit(root, { ...binding, revision: JSON.parse(await edit(root, binding)).revision })
    const token = (await edit(root, { action: 'inspect', name: mechanism })).split('\n')[0]
    await edit(root, { action: 'confirm', name: mechanism, revision: token })
    expect(await edit(root, { name: mechanism })).not.toContain('Unverified')
    await start.run({}, call)
    expect(await readFile(settings, 'utf8')).toBe(before)
  }
}, 30000)

test('new knowledge checks real fields, command order and mechanism guidance before publishing', async () => {
  const root = await scratch('authoring')
  await begin(root)
  const entry = (kind: string, body: string) => '---\nkind: ' + kind + '\nabout: Check status\n---\n# Report\n## Status\n### Print\n' + body
  const create = (name: string, replacement: string) => edit(root, { action: 'replace', name, replacement, lines: 'all', revision: 'new' })
  for (const [kind, body, problem] of [
    ['runbook', '**Shows.** Ready\n**Steps.** Check status.', 'after'],
    ['runbook', '**Shows.** Ready\n~~~sh\ncheck\n~~~', 'after'],
    ['runbook', 'Steps. Check\nShows. Ready', '**Shows.**'],
    ['runbook', '**Steps.** Check\n**Shows.**', '**Shows.**'],
    ['runbook', '~~~md\n**Steps.** Check\n**Shows.** Ready\n~~~', '**Shows.**'],
    ['runbook', '~~~sh\n\n~~~\n**Shows.** Ready', '**Steps.**'],
    ['experience', '**Why.**\n**Do.**', '**Why.**'],
    ['experience', '**Why.** Cache.\n**Do.** <!-- fill later -->', '**Do.**'],
    ['experience', '`**Why.**` Cache.\n**Do.** Clear.', '**Why.**'],
    ['experience', '**Why.** Cache.\nExample: `` `**Do.**` Clear. ``', '**Do.**'],
    ['experience', '**Why.** Cache.\n> ~~~md\n> **Do.** Clear.\n> ~~~', '**Do.**'],
    ['experience', '- **Why.**\n- **Do.** Clear the cache.', '**Why.**'],
    ['runbook', '1. **Steps.**\n2. **Shows.** Ready.', '**Steps.**'],
    ['experience', '**Why.** Cache.\n\n- ~~~md\n  **Do.** Clear.\n  ~~~', '**Do.**'],
    ['experience', '    **Why.** Cache.\n**Do.** Clear.', '**Why.**'],
  ] as const) {
    const name = kind + ':bad'
    const result = await create(name, entry(kind, body)).catch((error: Error) => error.message)
    expect(result).toContain('### Print')
    expect(result).toContain(problem)
    expect(await edit(root, { action: 'list', name })).toContain('new')
  }
  for (const [key, steps] of [
    ['manual', '**Steps.**\nCheck it.'],
    ['command', '~~~sh\ncheck\n~~~'],
    ['indent', '    check'],
  ] as const) {
    expect(await create('runbook:' + key, entry('runbook', steps + '\n\n**Shows.**\nReady.'))).toContain('r-')
  }
  await create('runbook:short', entry('runbook', 'Check for Ready.').replace('### Print', '<!-- shift:summary When status matters. -->'))
  const setup = await TOOLS.find(t => t.name === 'shift_setup')!.run(
    {},
    main(() => project(root)),
  )
  if ('deny' in setup) throw Error(setup.deny)
  expect(setup.result).toContain('runbook:manual')
  await create('experience:escaped', entry('experience', '**Why.** Unexpected \\` in input.\n**Do.** Remove \\` from input.'))
  await create('experience:paragraph', entry('experience', '**Why.** Unexpected ` in input.\n\n**Do.** Remove ` from input.'))
  await create('runbook:ordered', entry('runbook', '10. ~~~sh\n    check\n    ~~~\n\n**Shows.** Ready'))
  await create('runbook:spaced', entry('runbook', '-   ~~~sh\n    check\n    ~~~\n\n**Shows.** Ready'))
  await create('runbook:list', entry('runbook', '- ~~~sh\n  check\n  ~~~\n\n**Shows.** Ready'))
  await create('experience:syntax', entry('experience', '**Why.** The opener is `<!--`.\n**Do.** Close with `-->`.'))
  const placeholder = await create('mechanism:placeholder', mechanism.replace(' — deliver', ' <!-- fill later -->'))
  expect(placeholder).toContain('Describe the role of `src.ts`')
  const name = 'experience:draft'
  const draft = JSON.parse(await edit(root, { action: 'checkout', name }))
  const bad = entry('experience', '**Why.**\n**Do.** Clear it.')
  await writeFile(draft.path, bad)
  await expect(edit(root, { action: 'apply', name, revision: draft.revision })).rejects.toThrow('**Why.**')
  expect(await readFile(draft.path, 'utf8')).toBe(bad)
  const first = {
    name: 'experience:first',
    revision: 'new',
    lines: 'all',
    replacement: entry('experience', '**Why.** Stale.\n**Do.** Clear it.'),
  }
  await expect(
    edit(root, { action: 'replace', targets: [first, { ...first, name: 'experience:second', replacement: bad }] }),
  ).rejects.toThrow('**Why.**')
  expect(await edit(root, { action: 'list', name: first.name })).toBe(first.name + ' new')
  const bare = mechanism.replace(' — deliver', '').replace('## Flow\nA receipt stops retries.\n', '')
  const result = await create('mechanism:bare', bare)
  expect(result).toContain('## Flow')
  expect(result).toContain('src.ts')
  expect(await edit(root, { name: 'mechanism:bare', numbered: true })).toContain('## Verification')
  const alternate = await create('mechanism:other', mechanism.replace('## Flow', '## How delivery works'))
  expect(alternate).not.toContain('## Flow')
})

test('main sees a bounded case snapshot beside the board and checks only focus references before a shift', async () => {
  const root = await scratch('board-focus')
  await begin(root)
  const body = '## Goal\nKeep CASE-2 available.\n## Current focus\nKeep CASE-1 until verification. CASE-1, CASE-3 and CASE-99.'
  await applyText(root, 'board', body)
  await applyText(root, 'letter', LETTER)
  const board = (extra = {}) => edit(root, { name: 'board', ...extra })
  const numbered = await board({ numbered: true })
  const before = await board()
  expect(await readdir(join(root, '.shift'))).not.toContain('cases')
  const cli = (...args: string[]) =>
    JSON.parse(
      execFileSync('bun', [join(import.meta.dir, '../../../workspace/cli.mjs'), 'case', ...args, '--json'], {
        cwd: root,
        encoding: 'utf8',
        env: { ...outsideTerminalEnv(), HOME: root, USERPROFILE: root },
      }),
    )
  for (const title of ['Prior work', 'Goal only']) cli('create', title, '--status', 'Done')
  cli('create', 'On hold', '--status', 'Hold')
  for (let i = 0; i < 6; i++) cli('create', 'In flight ' + i, '--status', 'In Progress', '--description', 'Private details')
  const hidden = cli('create', 'Archived', '--status', 'In Progress')
  cli('archive', hidden.id, '--revision', String(hidden.revision))
  const live = await board()
  expect(live.startsWith(before)).toBe(true)
  expect(live).toContain('CASE-4 · In flight 0')
  expect(live.match(/In flight/g)).toHaveLength(5)
  expect(live).toContain('+1 more')
  expect(live).not.toMatch(/Prior work|On hold|Private details|Archived/)
  expect(await board({ numbered: true })).toBe(numbered)
  expect(await board({ section: 'Current focus' })).not.toContain('In flight')
  const p = await project(root)
  const review = await prepareShift(p)
  expect(review).toContain('Current focus mentions closed cards CASE-1.')
  expect(review).not.toMatch(/CASE-2|CASE-3|CASE-99|In flight/)
  const accepted = await acceptShift(p, { input: { after: 'wait', review: 'updated' }, sessionId: 'first', at: 1 })
  if ('deny' in accepted) throw Error(accepted.deny)
  const delivered = await settleShift(p, { shift: accepted.shift, before: 100, after: 10 })
  const text = delivered.note.context
  expect(text.indexOf('CASE-4 · In flight 0')).toBeGreaterThan(text.indexOf('</shift-record>'))
  expect(text.match(/case snapshot/g)).toHaveLength(1)
  expect(native.latest(root)?.files.board?.trim()).toBe(body)
  cli('edit', 'CASE-4', '--revision', '1', '--status', 'Done')
  const restored = await resumeShift(await project(root))
  expect(restored.prompt).not.toContain('In flight 0')
  expect(restored.prompt).toContain('In flight 5')
  expect(await board({ numbered: true })).toBe(numbered)
  const repeated =
    '## Goal\nKeep tests.\n## Current focus\n---\n_CASE-1_ and prefix_CASE-4\n---\n## Current focus\n__CASE-2__ and **CASE-3**.\n~~~\nCASE-4\n~~~'
  await applyText(root, 'board', repeated)
  expect(await prepareShift(await project(root))).toContain('closed cards CASE-1, CASE-2.')
  await rm(join(root, '.shift/cases'), { recursive: true })
  await writeFile(join(root, '.shift/cases'), 'unavailable')
  expect((await board()).trim()).toEndWith(repeated)
  expect(await prepareShift(await project(root))).not.toContain('mentions closed cards')
  expect((await resumeShift(await project(root))).prompt).toContain(LETTER)
}, 30000)

test('helpers read selected cases and epics without receiving a case editor or a private board', async () => {
  const root = await scratch('helper-cases')
  await begin(root)
  const read = TOOLS.find(t => t.name === 'shift_read')!
  const write = TOOLS.find(t => t.name === 'shift_record')!
  const load = () => project(root, 'helper')
  const worker = registerShift({ knowledge: { project: load, role: 'worker', tools: true, editShared: true } })
  const child = registerShift({ knowledge: { project: load, role: 'worker', tools: true, editShared: true, subagent: true } })
  const context = registerShift({ knowledge: { project: load, role: 'worker', tools: false } })
  expect(await context.run(read, { case: 'list' })).toHaveProperty('deny')
  expect(await child.run(read, { case: 'list' })).toEqual({ result: '[]' })
  expect(await child.run(read, { case: 'WORK-1' })).toHaveProperty('deny')
  expect(await readdir(join(root, '.shift'))).not.toContain('cases')
  const cli = (...args: string[]) =>
    JSON.parse(
      execFileSync('bun', [join(import.meta.dir, '../../../workspace/cli.mjs'), 'case', ...args, '--json'], {
        cwd: root,
        encoding: 'utf8',
        env: { ...outsideTerminalEnv(), HOME: root, USERPROFILE: root },
      }),
    )
  cli('prefix', 'WORK')
  const epic = cli('create', 'Improve delivery', '--kind', 'epic')
  const item = cli('create', 'Check receipts', '--parent', epic.id, '--description', 'Find the evidence', '--criteria', '- [ ] Check')
  const latest = cli('comment', item.id, 'Only show this in details')
  const archived = cli('create', 'Old card')
  cli('archive', archived.id, '--revision', String(archived.revision))
  const before = cli('show', item.id)
  for (const role of [worker, child]) {
    const get = async (value: string) => {
      const response = await role.run(read, { case: value })
      if ('deny' in response) throw Error(response.deny)
      return JSON.parse(response.result)
    }
    expect((await role.context())?.text).not.toContain('Check receipts')
    expect(await get('list')).toEqual([
      { id: epic.id, kind: 'epic', title: 'Improve delivery', status: 'To Do', parent: '' },
      { id: item.id, kind: 'case', title: 'Check receipts', status: 'To Do', parent: epic.id },
    ])
    expect(await get('archived')).toMatchObject([{ id: archived.id }])
    expect(await get(epic.id)).toMatchObject({ kind: 'epic', children: [item.id] })
    expect(await get(item.id)).toMatchObject({
      description: before.description,
      criteria: before.criteria,
      parent: epic.id,
      comments: before.comments,
    })
    expect(await get(item.id)).not.toHaveProperty('revision')
    expect(await get(archived.id)).toHaveProperty('archived', true)
    for (const extra of [
      { name: 'map' },
      { annotation: 'annotations' },
      { action: 'comment' },
      { path: 'a.md' },
      { case: '../letter' },
      { case: 'edit' },
      { case: 42 },
    ])
      expect(await role.run(read, { case: item.id, ...extra })).toHaveProperty('deny')
    for (const action of ['comment', 'edit', 'move', 'delete', 'replace'])
      expect(await role.run(write, { action, case: item.id, revision: latest.revision, replacement: 'Stop' })).toHaveProperty('deny')
    for (const name of ['letter', 'board']) expect(await role.run(read, { name })).toHaveProperty('deny')
  }
  expect(cli('show', item.id)).toEqual(before)
  expect(await edit(root, { case: epic.id })).toContain('Improve delivery')
}, 30000)

test('annotation pages continue after a retired ID without consuming the map or revealing a hidden place', async () => {
  const root = await scratch('annotation-pages')
  await mkdir(join(root, 'docs'))
  const guide = 'docs/guide.md',
    source = 'src.ts'
  await writeFile(join(root, guide), '# Guide\n\nCheck whether the browser tests actually ran.\n')
  await writeFile(join(root, source), 'export const enabled = true\n')
  await begin(root)
  const read = TOOLS.find(t => t.name === 'shift_read')!
  const worker = registerShift({ knowledge: { role: 'worker', tools: true, project: () => project(root, 'helper') } })
  const cursor = await initialMap(await project(root), await sessionSnapshot(await project(root)))
  const save = async (input: object) => {
    const { revision } = JSON.parse(await edit(root, { action: 'prepare', ...input }))
    return JSON.parse(await edit(root, { action: 'annotate', ...input, revision }))
  }
  const path = { annotation: 'at', path: guide }
  const review = { annotation: 'review' }
  const places = [
    { path: guide, lines: '3' },
    { path: source, lines: '1' },
  ]
  await save({ annotation: 'new', replacement: 'Mention only: ' + guide })
  const notes = []
  for (let n = 0; n < 21; n++) notes.push(await save({ annotation: 'new', places, replacement: 'Check ' + n }))
  await save({ annotation: '#2', replacement: 'Edited first' })
  expect(await edit(root, review)).toBe('No matching annotations.')
  await writeFile(join(root, source), 'export const enabled = false\n')
  const first = await edit(root, path)
  expect(first).toContain('21 annotations · 21 to review')
  expect(first).toContain('Next: shift_read(annotation="at", path="docs/guide.md", after="#11")')
  expect(first).toContain('src.ts (was L1) [missing]')
  expect(first.indexOf('#2 · review')).toBeLessThan(first.indexOf('#10 · review'))
  expect(first).not.toContain('Mention only')
  expect(await worker.run(read, path)).toEqual({ result: first })
  const before = await edit(root, review)
  expect(before).toContain('after="#11"')
  const check = await prepareShift(await project(root))
  expect(check).toContain('Annotations to review: 21. Inspect with shift_read(annotation="review")')
  const delta = await read.run(
    { name: 'map' },
    {
      ...main(() => project(root)),
      updateMap: async change => {
        cursor.cursor = change(cursor.cursor)
      },
    },
  )
  expect(delta).toHaveProperty('result')
  if ('result' in delta) expect(delta.result).toContain('Edited first')
  for (const { id, revision } of notes.slice(1, 10)) await edit(root, { action: 'delete', annotation: id, revision })
  const next = await edit(root, { ...review, after: '#11' })
  expect(next).toContain('#12 · review')
  expect(next).toContain('after="#21"')
  expect(await edit(root, { ...review, after: '#21' })).toContain('#22 · review')
  const cli = (...args: string[]) =>
    execFileSync('bun', [join(import.meta.dir, '../../../workspace/cli.mjs'), ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...outsideTerminalEnv(), HOME: root, USERPROFILE: root },
    })
  expect(cli('annotations', './' + guide, '--json')).toEqual(cli('annotations', guide, '--json'))
  expect(await edit(root, { ...path, path: '././' + guide, after: '#21' })).toEqual(await edit(root, { ...path, after: '#21' }))
  for (const bad of ['./', './/file', './docs/../guide.md', 'docs/./guide.md', './C:/x', './docs/\nfile'])
    expect(await worker.run(read, { ...path, path: bad })).toEqual({
      deny: 'For "at" supply one project-relative file path, e.g. src/check.ts.',
    })
  const page = JSON.parse(cli('annotations', '--review', '--after', '11', '--json'))
  expect(page.items[0].id).toBe('#12')
  expect(page.next).toBe('#21')
  const subdir = "owner's project"
  await mkdir(join(root, subdir))
  expect(cli('annotations', '--project', subdir, '--review')).toContain("--project='owner'\\''s project' --review")
  expect(cli('annotations', guide, '--after', '11')).toContain('sft annotations --after 21')
  expect(JSON.parse(cli('sources', source, '--json'))).toEqual([])
  expect(cli('sources', source)).toContain('sft annotations PATH')
  await writeFile(join(root, 'runbook'), 'Independent file.')
  await save({ annotation: 'new', places: [{ path: 'runbook' }], replacement: 'Root file' })
  expect(cli('annotations', 'runbook')).toContain('Root file')
  const book = 'runbook:checks'
  const legacy = '.shift/knowledge/runbook-checks.md'
  await edit(root, {
    action: 'replace',
    name: book,
    revision: 'new',
    lines: 'all',
    replacement:
      '---\nkind: runbook\nabout: Verify reports.\n---\n# Release\n\n## Tests\n<!-- shift:summary Check the results. -->\n\nRun the checks.\n\n## Build → Test ##\n<!-- shift:summary Verify a literal arrow. -->\n\nExact heading.',
  })
  const mark = { annotation: 'new', places: [{ name: book }], replacement: 'Check release steps.' }
  const preview = JSON.parse(await edit(root, { ...mark, action: 'prepare' }))
  expect(preview.places[0]).toEqual({ name: book })
  await edit(root, { ...mark, action: 'annotate', revision: preview.revision })
  expect(await edit(root, { annotation: 'at', name: book })).toContain('Check release steps.')
  expect(cli('annotations', book)).toContain('Check release steps.')
  await expect(edit(root, { annotation: 'at', path: legacy })).rejects.toThrow('knowledge name')
  expect(cli('document', book, 'Release → Tests')).toContain('Run the checks.')
  expect(() => cli('document', legacy)).toThrow('knowledge name')
  expect(cli('document', book)).toContain('Run the checks.')
  expect(cli('document', book, 'Build → Test ##')).toContain('Exact heading.')
  expect(cli('document', book, 'Release → Build → Test ##')).toContain('Exact heading.')
  expect(cli('document', book, 'Release → Build → Test')).toContain('Exact heading.')
  expect(cli('map')).toContain(book)
  expect(cli('map', '--json')).toContain(book)
  expect(() => cli('records', book)).toThrow('sft document')
  expect(() => cli('records', legacy)).toThrow('sft document')
  cli('link', book, 'Tests', guide)
  expect(() => cli('links', legacy, '--json')).toThrow('knowledge name')
  expect(cli('links', book)).toContain(book)
  const settings = join(root, '.shift/settings.toml')
  const prior = await readFile(settings, 'utf8')
  await writeFile(settings, 'schema_version = 4\n[docs]\nsources=["docs"]\n[files]\nalways=["runbook"]\n')
  expect(cli('document', 'runbook').trim()).toBe('Independent file.')
  await writeFile(settings, prior)
  const nineteenth = notes.find(row => row.id === '#19')!
  await edit(root, { action: 'delete', annotation: nineteenth.id, revision: nineteenth.revision })
  const resumed = await edit(root, { ...review, after: '#19' })
  expect(resumed).toContain('#20 · review')
  expect(resumed).not.toContain('#18 · review')
  await rm(join(root, source))
  expect(await edit(root, { annotation: 'at', path: source, after: '#19' })).toContain('#20 · review')
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\nexclude=["docs/guide.md"]\n')
  expect(await edit(root, { annotation: 'at', path: source })).toBe('No matching annotations.')
  expect(await edit(root, review)).toBe('No matching annotations.')
}, 60000)

test('the archive process distinguishes rejection, failure to start and a lost save reply', async () => {
  const root = await scratch('save-outcome')
  await begin(root)
  const bin = join(native.plugin, 'archive/cli.mjs')
  const runtime = (request: string) => runArchive(process.execPath, bin, root, root, request)
  await writeFile(join(root, 'temp.txt'), 'Initial source.')
  const temporary = { annotation: 'new', places: [{ path: 'temp.txt' }] }
  const token = JSON.parse(await edit(root, { ...temporary, action: 'prepare' })).revision
  await rm(join(root, 'temp.txt'))
  const missing = await TOOLS.find(t => t.name === 'shift_record')!.run(
    { ...temporary, action: 'annotate', revision: token },
    main(() => loadProject({ ...nodeStore, archive: async (_, request) => runtime(request) }, root, 'first')),
  )
  if ('deny' in missing) expect(missing.deny).toMatch(/Edit rejected.*Missing, linked or unreadable place/)
  else throw Error('Expected a missing source rejection')
  const change = { annotation: 'new', replacement: 'Check once' }
  const { revision } = JSON.parse(await edit(root, { ...change, action: 'prepare' }))
  const tool = TOOLS.find(t => t.name === 'shift_record')!
  const attempt = (save: (request: string) => Promise<string>) =>
    tool.run(
      { ...change, action: 'annotate', revision },
      main(() =>
        loadProject(
          {
            ...nodeStore,
            archive: async (_, request) => (JSON.parse(request).action === 'annotation-save' ? save(request) : runtime(request)),
          },
          root,
          'first',
        ),
      ),
    )
  const absent = await attempt(request => runArchive(join(root, 'missing-command'), bin, root, root, request))
  expect(absent).toHaveProperty('deny')
  if ('deny' in absent) expect(absent.deny).toContain('did not start')
  expect(await edit(root, { annotation: 'annotations' })).toBe('No annotations.')
  const crash = join(root, 'crash.mjs')
  await writeFile(crash, 'console.error("Annotation or evidence changed.");process.exit(1)')
  const failed = await attempt(request => runArchive(process.execPath, crash, root, root, request))
  expect(failed).toHaveProperty('deny')
  if ('deny' in failed) expect(failed.deny).toContain('Save outcome unknown')
  const malformed = await attempt(async () => '{"id":"new"}')
  expect(malformed).toHaveProperty('deny')
  if ('deny' in malformed) expect(malformed.deny).toContain('Save outcome unknown')
  const lost = await attempt(async request => {
    await runtime(request)
    throw Error('Lost reply')
  })
  if ('deny' in lost) expect(lost.deny).toContain('Retry the identical annotate call with the same revision')
  else throw Error('Expected an uncertain outcome')
  const receipt = await attempt(runtime)
  if ('deny' in receipt) throw Error(receipt.deny)
  expect(JSON.parse(receipt.result)).toMatchObject({ id: '#1', places: 0 })
  expect(await attempt(runtime)).toEqual(receipt)
  const [one, other] = await Promise.all([attempt(runtime), attempt(runtime)])
  expect(one).toEqual(receipt)
  expect(other).toEqual(receipt)
  expect(await edit(root, { annotation: 'annotations' })).toBe('- #1 Check once')
}, 30000)

test('a short description preparation binds the file and navigation without authorizing sections', async () => {
  const { root, path, write, annotate } = await addressing('description-only')
  const source = '# Guide\n## Start\nUnique passage for the description test.\n' + 'Long example paragraph.\n'.repeat(2000)
  await write(source)
  const args = { action: 'prepare', path }
  const prepare = async () => JSON.parse(await edit(root, args))
  const save = (revision: string, extra = {}) =>
    edit(root, { action: 'annotate', path, revision, replacement: 'Find setup instructions.', ...extra })
  const preview = await prepare()
  expect(preview.descriptionOnly).toBe(true)
  expect(preview.source).toBeUndefined()
  expect(JSON.stringify(preview).length).toBeLessThan(500)
  expect(JSON.parse(await edit(root, { ...args, full: false }))).toEqual(preview)
  const complete = JSON.parse(await edit(root, { ...args, full: true }))
  expect(complete.source).toContain('Long example')
  expect(complete.revision).not.toBe(preview.revision)
  await expect(edit(root, { ...args, full: true, sections: ['Start'] })).rejects.toThrow('full=true')
  await expect(edit(root, { ...args, details: true })).rejects.toThrow('full=true')
  await expect(edit(root, { ...args, full: 'true' })).rejects.toThrow('full=true')
  await expect(edit(root, { action: 'inspect', path, full: true })).rejects.toThrow('full=true')
  await expect(save(preview.revision, { section: 'Start' })).rejects.toThrow('description')
  await expect(edit(root, { path, revision: preview.revision, action: 'selective', sections: ['Start'] })).rejects.toThrow()
  await expect(save(preview.revision, { action: 'pin', section: 'Quote', lines: '3' })).rejects.toThrow('description')
  const mixed = await edit(root, {
    action: 'annotate',
    targets: [{ path, revision: preview.revision, hints: [{ replacement: 'Rejected' }, { section: 'Start', replacement: 'Mixed' }] }],
  }).catch(e => String(e))
  expect(mixed).toContain('description')
  expect((await prepare()).revision).toBe(preview.revision)
  await save(preview.revision)
  const existing = await prepare()
  expect(existing.description).toBe('Find setup instructions.')
  await write(source + 'Another paragraph.')
  await expect(save(existing.revision)).rejects.toThrow(/conflict|changed/i)
  const pending = await prepare()
  expect(pending.previousDescription).toBe(existing.description)
  expect(pending.descriptionState).toBe('review')
  await annotate('Test passage', '3')
  await expect(save(pending.revision)).rejects.toThrow(/conflict|changed/i)
  const batch = await edit(root, { action: 'prepare', targets: [{ path }] })
  expect(batch).not.toContain('Long example')
  expect(batch).toContain('descriptionOnly')
  await save((await prepare()).revision)
  const details = await edit(root, { action: 'inspect', path, details: true })
  expect(details).toContain('See details')
  await write(source + 'Different end.')
  const rev = (await prepare()).revision
  await write(source.replace('Unique', 'Replaced'))
  await expect(save(rev)).rejects.toThrow(/conflict|changed/i)
}, 20000)

test('source queries use map names and literal paths and separate review from unverified', async () => {
  const { root, path, write } = await addressing('sources-cli')
  await write('# Guide\n## Start\nCheck the configuration.')
  const key = '.shift/knowledge/experience-build.md'
  const name = 'experience:build'
  await applyText(
    root,
    name,
    '---\nkind: experience\nabout: Build checks\n---\n# Build\n## Test\n### Verify\n**Why.** Cache.\n**Do.** Retry.',
  )
  await writeFile(join(root, 'runbook'), 'export function run() { return true }')
  const cli = (args: string[], input?: object) => {
    const out = spawnSync('bun', [join(import.meta.dir, '../../../workspace/cli.mjs'), ...args], {
      cwd: root,
      input: input && JSON.stringify(input),
      env: { ...outsideTerminalEnv(), HOME: root, USERPROFILE: root },
      encoding: 'utf8',
    })
    if (out.status) throw Error(out.stderr)
    return out.stdout
  }
  const query = (...args: string[]) => JSON.parse(cli(['sources', ...args, '--json']))
  const binding = {
    path: name,
    section: 'Build → Test',
    reason: 'Compared the interface.',
    sources: [{ path: './runbook', lines: '1', focus: true }],
  }
  const draft = ['source', '--from', '-', '--json']
  const rev = JSON.parse(cli(draft, binding)).revision
  expect(() => cli(draft, { ...binding, path: key })).toThrow('knowledge name')
  cli([...draft, '--revision', rev], binding)
  const recheck = ['source', '--recheck', name, binding.section, '--json']
  const saved = JSON.parse(cli(recheck))
  expect(saved).toMatchObject({ path: name, reason: binding.reason, sources: [{ path: 'runbook', lines: '1', focus: true }] })
  expect(() => cli([...recheck, '--from', '-'], binding)).toThrow('Usage')
  expect(() => cli(['source', '--recheck', name])).toThrow('selections')
  cli([...recheck, '--revision', saved.revision])
  expect(() => cli([...recheck, '--revision', saved.revision])).toThrow('changed')
  const results = query(name)
  expect(results).toHaveLength(1)
  expect(results[0]).toMatchObject({ path: name, state: 'match', sources: [{ path: 'runbook' }] })
  for (const arg of ['./runbook', 'runbook']) expect(query(arg)).toEqual(results)
  expect(query(name, './runbook')).toEqual(results)
  expect(() => query('--focus', key)).toThrow('knowledge name')
  expect(query('--focus', name)[0].path).toBe(name)
  expect(query('--focus', name)).toHaveLength(1)
  expect(cli(['sources', name])).toContain(name)
  expect(query('--review')).toEqual([])
  expect(() => query('--review', '--focus')).toThrow('separately')
  expect(() => query('docs/../runbook')).toThrow('project-relative')
  expect(() => cli(draft, { ...binding, path: 'runbook' })).toThrow('visible record')
  const source = { path, section: 'Guide → Start', reason: 'Check.', sources: [{ path: 'runbook' }] }
  const pv = JSON.parse(cli(draft, { ...source, path: './' + path })).revision
  cli([...draft, '--revision', pv], source)
  expect(query('./' + path)).toHaveLength(1)
  const repeat = ['source', '--recheck', './' + path, source.section, '--json']
  const prior = JSON.parse(cli(repeat)).revision
  await writeFile(join(root, 'runbook'), 'The command changed completely.')
  expect(() => cli([...repeat, '--revision', prior])).toThrow('changed')
  expect(() => cli(recheck)).toThrow('selections')
  expect(query('--review', name)).toHaveLength(1)
  expect(query('--review', './runbook')).toHaveLength(2)
  expect(cli(['sources', '--review'])).toContain('Review (2)')
  await writeFile(join(root, 'src.ts'), 'export function deliver() {}')
  await applyText(root, mechanismName, mechanism)
  expect(query('--review').map((item: { state: string }) => item.state)).toEqual(['review', 'review', 'unverified'])
  expect(cli(['sources', '--review'])).toContain('Unverified (1)')
  expect(query('--review', mechanismName)[0]).toMatchObject({ path: mechanismName, id: mechanismName, state: 'unverified' })
  const verified = JSON.parse(cli(repeat))
  expect(query('--review', path)).toHaveLength(1)
  cli([...repeat, '--revision', verified.revision])
  expect(query('--review', path)).toEqual([])
  expect(query('--review', name)).toHaveLength(1)
  expect(cli(['map', '--help'])).toContain('shift_sizes')
  expect(cli(['records', '--help'])).toContain('sft map')
}, 30000)

test('document starting points prioritize direct selections across a batch and keep warnings scoped', async () => {
  const { root, path, write, read, map } = await addressing('focus-section')
  const doc =
    '# Guide\n' +
    ['Parent', 'One', 'Two', 'Three', 'Four', 'Neighbor']
      .map((s, i) => (i === 0 || i === 5 ? '## ' : '### ') + s + '\nUnique instructions for ' + s + '.\n')
      .join('')
  await write(doc)
  for (const section of ['One', 'Two', 'Three', 'Four', 'Parent']) {
    const file = section + '.ts'
    await writeFile(join(root, file), 'export function run() { return true }')
    const draft = {
      path,
      section: 'Guide → ' + (section === 'Parent' ? '' : 'Parent → ') + section,
      reason: 'Checked ' + section,
      sources: [{ path: file, symbol: 'run', focus: true }],
    }
    const rev = await saveSources(await project(root), draft)
    await saveSources(await project(root), draft, rev.revision)
  }
  const section = 'Parent'
  const result = await edit(root, { path, section })
  expect(result).toContain('Parent.ts L1 run')
  expect(result).toContain('2 more.')
  expect(result.match(/\.ts L1/g)).toHaveLength(3)
  expect(await edit(root, { path })).not.toContain('[Shadow Code]')
  expect(await edit(root, { path, section, numbered: true })).not.toContain('[Shadow Code]')
  const batch = await edit(root, {
    reads: [
      { path, section },
      { path, section: 'Four' },
      { path, section: 'Four' },
    ],
  })
  expect(batch.match(/\.ts L1/g)).toHaveLength(3)
  expect(batch.match(/Four.ts L1/g)).toHaveLength(1)
  expect(await map()).not.toContain('One.ts')
  const current = await edit(root, { name: 'map', full: true })
  const code = current.match(/- ([a-z]+) One\b/)![1]!
  expect(await read('1' + code)).toContain('One.ts L1 run')
  await writeFile(join(root, 'Parent.ts'), 'export function run() { return false }')
  const nested = await edit(root, { path, section: 'One' })
  expect(nested).toContain('Recheck sources for ' + path + ' → Guide → Parent')
  expect(nested).not.toContain('Parent.ts')
  expect(await edit(root, { path, section: 'Neighbor' })).not.toContain('Recheck')
  const changed = await edit(root, { path, section })
  expect(changed).toContain('Parent.ts (recheck)')
  expect(changed).not.toContain('Parent.ts L1')
  await write(doc.replace('Unique instructions for One', 'Revised content'))
  expect(await edit(root, { path, section: 'Neighbor' })).not.toContain('Recheck')
  expect(await edit(root, { path, section: 'One' })).toContain('Guide → Parent → One')
  await write(doc.replace('## Parent', '## Renamed'))
  expect(await edit(root, { path, section: 'Neighbor' })).toContain('section not located')
}, 30000)

test('independent mark preparations allocate IDs on save and only an identical retry reuses a receipt', async () => {
  const { root, path, write } = await addressing('mark-retry')
  const original =
    '# Guide\nRead the first paragraph before proceeding with this change.\nA different instruction describes how to finish the task.'
  await write(original)
  const fields = { annotation: 'new', places: [{ path, lines: '2' }] }
  const prepare = async (input: object) => JSON.parse(await edit(root, { action: 'prepare', ...input })).revision
  const save = (input: object, revision: string) => edit(root, { action: 'annotate', revision, ...input })
  const first = { ...fields, replacement: 'Check the conditions.' }
  const second = { ...fields, places: [{ path, lines: '3' }], replacement: 'Check the result.' }
  await expect(save(first, await prepare(fields))).rejects.toThrow('final text and places')
  const a = await prepare(first)
  const b = await prepare(second)
  const c = await prepare(first)
  expect(a).not.toBe(c)
  expect(await edit(root, { annotation: 'annotations' })).toBe('No annotations.')
  expect(JSON.parse(await save(second, b)).id).toBe('#1')
  const receipt = await save(first, a)
  expect(JSON.parse(receipt).id).toBe('#2')
  expect(JSON.parse(await save(first, c)).id).toBe('#3')
  expect(await save(first, a)).toBe(receipt)
  await expect(save(second, a)).rejects.toThrow('Edit rejected')
  await expect(save({ ...first, replacement: 'Changed.' }, a)).rejects.toThrow('Edit rejected')
  const pending = await prepare(first)
  await write(original.replace('first paragraph', 'new paragraph'))
  await expect(save(first, pending)).rejects.toThrow('Edit rejected')
  expect(await save(first, a)).toBe(receipt)
  expect(await edit(root, { annotation: 'review' })).toContain('2 annotations')
  await write(original)
  const change = { annotation: '#2', replacement: 'Updated independently.' }
  await save(change, await prepare(change))
  await expect(save(first, a)).rejects.toThrow('edited or removed')
  expect(await edit(root, { annotation: '#2' })).toContain('Updated independently.')
  const saved = JSON.parse(await save(first, c))
  await edit(root, { action: 'delete', annotation: saved.id, revision: saved.revision })
  await expect(save(first, c)).rejects.toThrow('edited or removed')
  expect(await edit(root, { annotation: 'at', path })).toContain('2 annotations')
  expect(JSON.parse(await save(first, await prepare(first))).id).toBe('#4')
}, 15000)

test('parallel archive processes publish one mark per preparation and share a retry receipt', async () => {
  const root = await scratch('mark-concurrent')
  await begin(root)
  const bin = join(native.plugin, 'archive/cli.mjs')
  const call = (args: Record<string, unknown>) =>
    TOOLS.find(t => t.name === 'shift_record')!
      .run(
        args,
        main(() =>
          loadProject(
            { ...nodeStore, archive: async (_, request) => runArchive(process.execPath, bin, root, root, request) },
            root,
            'parallel',
          ),
        ),
      )
      .then(result => {
        if ('deny' in result) throw Error(result.deny)
        return JSON.parse(result.result)
      })
  const mark = { annotation: 'new', replacement: 'Same content, separate work.' }
  const prepare = () => call({ ...mark, action: 'prepare' })
  const [a, b] = await Promise.all([prepare(), prepare()])
  const save = (revision: string) => call({ ...mark, action: 'annotate', revision })
  const [one, two, retry] = await Promise.all([save(a.revision), save(b.revision), save(a.revision)])
  expect(one).toEqual(retry)
  expect(new Set([one.id, two.id])).toEqual(new Set(['#1', '#2']))
  expect(await edit(root, { annotation: 'annotations' })).toContain('#2 Same content')
}, 30000)

test('a directly selected mechanism section precedes record-wide starting points', async () => {
  const root = await scratch('source-priority')
  await begin(root)
  await applyText(root, mechanismName, mechanism)
  const symbols = ['one', 'two', 'three', 'flow']
  await writeFile(join(root, 'src.ts'), symbols.map(name => 'export function ' + name + '() {}').join('\n'))
  for (const section of [undefined, 'Delivery → Flow']) {
    const sources = (section ? symbols.slice(3) : symbols.slice(0, 3)).map(symbol => ({ path: 'src.ts', symbol, focus: true }))
    const draft = { path: mechanismPath, section, sources, reason: 'Checked the flow.' }
    const preview = await saveSources(await project(root), draft)
    await saveSources(await project(root), draft, preview.revision)
  }
  const result = await readMechanism(root, { section: 'Flow' })
  expect(result).toContain('Delivery → Flow → src.ts L4 flow')
  expect(result.match(/src\.ts L/g)).toHaveLength(3)
  expect(result).toContain('1 more. Read ' + mechanismName + ' separately.')
  expect(result).not.toContain('Read Delivery → Flow separately')
}, 15000)

test('one stale selector shared by several child sections costs one starting point', async () => {
  const { root, path, write } = await addressing('focus-dedup')
  const sections = ['First', 'Second', 'Third', 'Fourth']
  await write('# Guide\n' + sections.map(name => '## ' + name + '\nCheck ' + name).join('\n'))
  await writeFile(join(root, 'src.ts'), 'export function run() {}\nexport function other() {}')
  for (const name of sections) {
    const symbol = name === 'Fourth' ? 'other' : 'run'
    const draft = { path, section: 'Guide → ' + name, sources: [{ path: 'src.ts', symbol, focus: true }], reason: 'Checked ' + name }
    const preview = await saveSources(await project(root), draft)
    await saveSources(await project(root), draft, preview.revision)
  }
  await writeFile(join(root, 'src.ts'), 'export function run() { return false }\nexport function other() {}')
  const result = await edit(root, { path, section: 'Guide' })
  expect(result.match(/src\.ts \(recheck\) run/g)).toHaveLength(1)
  expect(result).toContain('src.ts L2 other')
  expect(result).not.toContain('more.')
}, 15000)

test('moved starting points use current lines to distinguish and merge selections', async () => {
  const { root, path, write } = await addressing('focus-moved')
  await write('# Guide\n## First\nOld address\n## Second\nNew address\n## Third\nDifferent point')
  const file = join(root, 'text.txt')
  const original = 'Header\nA long unique paragraph that can move without changing.\nFooter'
  const bind = async (title: string, lines: string) => {
    const sources = [{ path: 'text.txt', lines, focus: true }]
    const draft = { path, section: 'Guide → ' + title, sources, reason: 'Verified ' + title }
    const preview = await saveSources(await project(root), draft)
    await saveSources(await project(root), draft, preview.revision)
  }
  await writeFile(file, original + '\nAn obsolete fourth line that will disappear completely.')
  await bind('Third', '4')
  await bind('First', '2')
  await writeFile(file, 'Introduction\nA different paragraph now occupies the old address.\n' + original)
  const moved = await edit(root, { path, section: 'Guide' })
  expect(moved).toContain('Third → text.txt (recheck)')
  expect(moved).toContain('First → text.txt L4')
  await bind('Second', '4')
  await bind('Third', '2')
  const result = await edit(root, { path, section: 'Guide' })
  expect(result.match(/text\.txt L4/g)).toHaveLength(1)
  expect(result.match(/text\.txt L2/g)).toHaveLength(1)
}, 15000)

test('a prepare batch chooses a description, numbered file or named section per target', async () => {
  const { root, path, write } = await addressing('prepare-scopes')
  const source = '# Guide\n## Start\nCheck the source.\n## Next\nMore text.'
  await write(source)
  const all = 'docs/all.md'
  const part = 'docs/part.md'
  await writeFile(join(root, all), source)
  await writeFile(join(root, part), source)
  const targets = [{ path }, { path: all, full: true }, { path: part, sections: ['Start'] }]
  const [description, full, section] = JSON.parse(await edit(root, { action: 'prepare', targets }))
  expect(description.descriptionOnly).toBe(true)
  expect(description.source).toBeUndefined()
  expect(full.source).toStartWith('1 | # Guide')
  expect(full.source).toEndWith('5 | More text.')
  expect(section.source).toBe('2 | ## Start\n3 | Check the source.')
  const hint = { section: 'First step', lines: '3', replacement: 'Where to check.' }
  const label = { replacement: 'Setup guide.' }
  const saved = await edit(root, {
    action: 'annotate',
    targets: [
      { path, revision: description.revision, hints: [label] },
      { path: all, revision: full.revision, hints: [label, hint] },
      { path: part, revision: section.revision, hints: [hint] },
    ],
  })
  expect(saved).toContain('3 updated, 0 failed')
  await expect(edit(root, { action: 'prepare', targets: [{ path, full: true, sections: ['Start'] }] })).rejects.toThrow('full=true')
}, 15000)

function queryCli(root: string, helper = false) {
  return (...args: string[]) => {
    const result = spawnSync('bun', [join(import.meta.dir, '../../../workspace/cli.mjs'), ...args], {
      cwd: root,
      env: { ...outsideTerminalEnv(), HOME: root, USERPROFILE: root, ...(helper ? { SHIFT_PROFILE: 'sub' } : {}) },
      encoding: 'utf8',
    })
    if (result.status) throw Error(result.stderr)
    return result.stdout.trimEnd()
  }
}

test('startup map previews match each role and keep the full CLI map separate', async () => {
  const { root, write } = await addressing('preview-map')
  await write('# Guide\n## Check\nOverview')
  const cli = queryCli(root)
  const helper = queryCli(root, true)
  await writeFile(join(root, 'extra.md'), 'Private extra')
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\n[files]\nalways=["extra.md"]\n')
  for (const name of ['a.svg', 'b.svg', 'c.svg']) await writeFile(join(root, 'docs', name), '<svg/>')
  for (const role of ['main', 'worker'] as const) {
    const preview = JSON.parse(cli('map', '--startup', role, '--json'))
    const file = (await sessionFiles(await project(root), { role, refresh: false })).find(f => f.name === 'map')
    expect(preview).toMatchObject({ preview: true, role, map: file!.text })
    expect(preview.tokens).toBeGreaterThan(0)
    expect(preview.map.includes('extra.md')).toBe(role === 'main')
    expect(preview.map).toContain('3 assets')
    expect(preview.map).not.toContain('a.svg')
  }
  expect(helper('map', '--startup', 'worker')).toContain('Startup map preview')
  expect(() => helper('map', '--startup', 'main')).toThrow('--startup worker')
  expect(() => cli('map', '--startup', 'other')).toThrow('--startup main')
  expect(cli('map')).toContain('docs/a.svg')
  expect(JSON.parse(cli('map', '--json'))).toContain('docs/a.svg')
}, 30000)

test('knowledge names alone cover loose, archived and legacy records without changing records JSON', async () => {
  const { root, write } = await addressing('knowledge-list')
  await write('# Guide\n## Start\nFirst step')
  const cli = queryCli(root)
  const before = cli('records', '--json')
  expect(JSON.parse(cli('records', '--knowledge', '--json'))).toEqual([])
  expect(cli('records', '--knowledge')).toContain('No knowledge records')
  const name = 'experience:build'
  await applyText(
    root,
    name,
    '---\nkind: experience\nabout: Build checks\n---\n# Build\n## Test\n### Verify\n**Why.** Cache.\n**Do.** Retry.',
  )
  await mkdir(join(root, '.shift/knowledge'), { recursive: true })
  await applyText(root, 'experience:edits', EXPERIENCE_EDITS)
  await applyText(root, 'experience:100%25', EXPERIENCE_EDITS)
  await writeFile(join(root, '.shift/knowledge/experience-api:v2.md'), EXPERIENCE_EDITS)
  expect(cli('records', '--knowledge')).toBe([name, 'experience:edits', 'experience:100%25'].sort().join('\n'))
  expect(JSON.parse(queryCli(root, true)('records', '--knowledge', '--json'))).toEqual(
    [name, 'experience:edits', 'experience:100%25'].sort(),
  )
  native.query(root, { action: 'working-write', changes: { 'experience:api%3av2': { revision: '', text: EXPERIENCE_EDITS } } })
  expect(cli('records', '--knowledge')).toContain('experience:api%3av2')
  expect(cli('document', 'experience:api%3av2')).toContain(EXPERIENCE_EDITS.trim())
  expect(cli('records', '--json')).toBe(before)
  expect(cli('document', name)).toContain('Retry.')
  expect(() => cli('records', '--knowledge', 'board')).toThrow('--knowledge alone')
}, 30000)

test('glossary places follow the active glossary and keep term boundaries and visibility', async () => {
  const { root, path, write } = await addressing('glossary-place')
  await write('# Guide\n## Start\nUse this term.')
  const cli = queryCli(root)
  const glossary = '## Term\nMeans: First meaning.\n\n## Other\nMeans: Second meaning.\n'
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\n')
  await applyText(root, 'glossary', glossary)
  const mark = {
    annotation: 'new',
    places: [
      { name: 'glossary', section: 'Term' },
      { path, section: 'Guide → Start' },
    ],
    replacement: 'Check both definitions.',
  }
  const prepare = async (params: object) => JSON.parse(await edit(root, { action: 'prepare', ...params }))
  const save = async (params: object, revision: string) => edit(root, { action: 'annotate', ...params, revision })
  const preview = await prepare(mark)
  expect(JSON.stringify(preview)).not.toContain('.shift/glossary')
  expect(preview.places[0]).toEqual({ name: 'glossary', section: 'Term' })
  expect(preview.added[0].excerpt).toContain('First meaning')
  await save(mark, preview.revision)
  const whole = { annotation: 'new', places: [{ name: 'glossary' }], replacement: 'All terms.' }
  await save(whole, (await prepare(whole)).revision)
  const check = async () => {
    const sub = registerSub(await project(root, 'reader'))
    const read = async (args: Record<string, unknown>) => {
      const result = await sub.run(
        TOOLS.find(t => t.name === 'shift_read')!,
        args,
      )
      if ('deny' in result) throw Error(result.deny)
      return result.result
    }
    expect(await read({ name: 'glossary', section: 'Term' })).toContain('[Annotations: #1, #2]')
    expect(await read({ name: 'glossary', section: 'Other' })).toContain('[Annotations: #2]')
    expect(await read({ name: 'glossary', numbered: true })).not.toContain('[Annotations')
    expect(await read({ path, section: 'Start' })).toContain('[Annotations: #1]')
    expect(await read({ annotation: 'at', name: 'glossary' })).toContain('2 annotations')
    expect(await read({ annotation: '#1' })).toContain('glossary → Term')
    expect(await read({ annotation: 'review' })).toContain('No matching')
    expect(cli('annotations', '--glossary')).toContain('2 annotations')
    expect(cli('map')).toContain('glossary → Term')
  }
  await check()
  expect(() => cli('glossary-export')).toThrow()
  const editing = await prepare(whole)
  await applyText(root, 'glossary', glossary.replace('First', 'Different'))
  await expect(save(whole, editing.revision)).rejects.toThrow('Edit rejected')
  expect(await edit(root, { annotation: 'review' })).toContain('2 annotations')
  expect(await edit(root, { annotation: 'at', name: 'glossary' })).toContain('2 annotations')
  expect(await edit(root, { path })).toContain('#1 (review)')
  await applyText(root, 'glossary', glossary)
  await check()
  for (const name of ['board', 'decisions', 'letter', 'map'])
    await expect(prepare({ ...mark, places: [{ name }] })).rejects.toThrow('knowledge')
  await expect(prepare({ ...mark, places: [{ path: '.shift/glossary' }] })).rejects.toThrow('name')
  await expect(edit(root, { annotation: 'at', name: 'glossary', path })).rejects.toThrow('annotation')
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=[]\nexclude=["' + path + '"]\n')
  await expect(edit(root, { annotation: '#1' })).rejects.toThrow('unavailable')
  expect(await edit(root, { name: 'map', full: true })).not.toContain('Check both definitions.')
}, 30000)

test('both startup previews read the current documents without publishing a map', async () => {
  const { root, write } = await addressing('startup-managed')
  const cli = queryCli(root)
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\n')
  await write('# Guide\n## Setup\nUse the guide.')
  await sessionFiles(await project(root))
  const before = cli('map')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  git('init', '-q')
  const exclude = join(root, '.git/info/exclude')
  const original = await readFile(exclude, 'utf8')
  const second = join(root, 'docs/new.md')
  const source = '# New\n## Check\nOriginal.'
  await writeFile(second, source)
  const main = JSON.parse(cli('map', '--startup', 'main', '--json'))
  expect(main.map).toContain('new.md')
  expect(cli('map', '--startup', 'worker')).toContain('new.md')
  expect(cli('map')).not.toBe(before)
  expect(await readFile(exclude, 'utf8')).toBe(original)
  expect(await readFile(second, 'utf8')).toBe(source)
  const delivered = (await sessionFiles(await project(root))).find(row => row.name === 'map')
  expect(main.map).toBe(delivered!.text)
}, 30000)

test('startup previews keep marked files unchanged when contents checks are enabled', async () => {
  const { root, write, path } = await addressing('preview-toc')
  const cli = queryCli(root)
  const settings = (toc: boolean) =>
    writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\ntoc=' + toc + '\n')
  await settings(false)
  const text = '# Guide\n## Setup\nUse the guide.'
  await write(text)
  const fields = { annotation: 'new', places: [{ path }], replacement: 'Check setup.' }
  const { revision } = JSON.parse(await edit(root, { action: 'prepare', ...fields }))
  await edit(root, { action: 'annotate', ...fields, revision })
  await sessionFiles(await project(root))
  await settings(true)
  const preview = JSON.parse(cli('map', '--startup', 'main', '--json'))
  expect(preview.map).not.toContain('#1 · review')
  expect(cli('map', '--startup', 'worker')).not.toContain('#1 · review')
  expect(await readFile(join(root, path), 'utf8')).toBe(text)
  expect(await edit(root, { annotation: 'review' })).toContain('No matching')
  const delivered = (await sessionFiles(await project(root))).find(row => row.name === 'map')
  expect(preview.map).toBe(delivered!.text)
}, 30000)

test('keep a verified focus when another claim shares its symbol', async () => {
  const { root, path, write } = await addressing('ux-focus')
  await write('# Build\n## Alpha\nRun tool for stable.\n## Beta\nRun tool for preview.')
  await writeFile(join(root, 'tool.ts'), 'export function run(){return 1}')
  await writeFile(join(root, 'extra.ts'), 'export const v = 1')
  for (const topic of ['Alpha', 'Beta']) {
    const binding = {
      path,
      section: 'Build → ' + topic,
      reason: 'Checked the entry point.',
      sources: [{ path: 'tool.ts', symbol: 'run', focus: true }, ...(topic === 'Alpha' ? [{ path: 'extra.ts' }] : [])],
    }
    const draft = await saveSources(await project(root), binding)
    await saveSources(await project(root), binding, draft.revision)
  }
  await writeFile(join(root, 'extra.ts'), 'export const v = 2')
  for (const topics of [
    ['Beta', 'Alpha'],
    ['Alpha', 'Beta'],
  ]) {
    const result = await edit(root, { reads: topics.map(section => ({ path, section })) })
    expect(result).toContain('Recheck sources for ' + path + ' → Build → Alpha')
    expect(result).not.toContain('Alpha → tool.ts L1')
    expect(result).toContain('Beta → tool.ts L1 run')
    expect(result.match(/tool\.ts/g)).toHaveLength(1)
    expect(result).not.toContain('more. Read')
  }
}, 30000)

test('glossary bindings follow the internal term and ignore unrelated project files', async () => {
  const { root } = await addressing('internal-term')
  const text = '## Release\nMeans: The live build.\n'
  await applyText(root, 'glossary', text)
  await writeFile(join(root, 'release.ts'), 'export const channel = "live"')
  const binding = { path: '.shift/glossary', section: 'Release', reason: 'Checked release', sources: [{ path: 'release.ts' }] }
  const preview = await saveSources(await project(root), binding)
  await saveSources(await project(root), binding, preview.revision)
  await writeFile(join(root, 'GLOSSARY.md'), 'Different')
  expect((await sourceReports(await project(root)))[0]?.state).toBe('match')
  await writeFile(join(root, 'release.ts'), 'changed')
  expect((await sourceReports(await project(root)))[0]?.state).toBe('review')
})

const flowOnly = mechanism.replace('## Entry points\n- `src.ts` — deliver\n', '')
async function publishBinding(root: string, draft: Record<string, unknown>) {
  const preview = JSON.parse(await edit(root, draft))
  expect(preview.revision).toMatch(/^s-/)
  const result = JSON.parse(await edit(root, { ...draft, revision: preview.revision }))
  return { preview, result }
}

test('a mechanism without a list keeps evidence, code routes and labels independent', async () => {
  const root = await scratch('source-roles')
  await begin(root)
  await applyText(root, mechanismName, flowOnly)
  const name = mechanismName
  expect(await readMechanism(root)).toContain('Unverified')
  await expect(edit(root, { name, action: 'inspect' })).rejects.toThrow('bind')
  const code = join(root, 'src.ts')
  const route = join(root, 'test.ts')
  await writeFile(code, 'export function deliver(){return true}')
  await writeFile(route, 'export const test=1')
  const draft = {
    name,
    action: 'bind',
    reason: 'The handler accepts one delivery.',
    sources: [
      { path: 'src.ts', symbol: 'deliver', focus: true, note: 'Retry after acceptance' },
      { path: 'test.ts', routeOnly: true, note: 'Regression test' },
    ],
  }
  const { preview } = await publishBinding(root, draft)
  expect(preview.path).toBe(name)
  const read = () => readMechanism(root, { sources: 'map' }, true)
  const map = await read()
  expect(map).toContain('match')
  expect(map).toContain('Regression test')
  expect(map).toContain('[route]')
  const source = map.match(/([a-f0-9]{12}\.1) /)![1]!
  expect(await readMechanism(root, { sources: source }, true)).toContain('return true')
  const row = async () => (await sourceReports(await project(root)))[0]!
  const original = await row()
  await writeFile(route, 'export const test=2')
  expect((await row()).state).toBe('match')
  await rm(route)
  expect((await row()).state).toBe('match')
  expect(await readMechanism(root)).toContain('Code route unavailable: test.ts')
  expect(await readMechanism(root)).not.toContain('Changed:')
  await writeFile(code, 'export function deliver(){return false}')
  expect(await readMechanism(root, { sources: source })).not.toContain('return false')
  const label = { name, action: 'label', source, replacement: 'Start with the retry' }
  const old = JSON.parse(await edit(root, label))
  expect(old.sources).toHaveLength(1)
  const saved = await publishBinding(root, label)
  expect(saved.result.navigationOnly).toBe(true)
  expect((await row()).at).toBe(original.at)
  expect((await row()).state).toBe('review')
  expect(await read()).toContain('Start with the retry')
  expect(await readMechanism(root)).toContain('Changed: src.ts')
  await expect(edit(root, { ...label, revision: old.revision })).rejects.toThrow('changed')
  await expect(readMechanism(root, { sources: source })).rejects.toThrow('changed')
  await writeFile(route, 'export const test=3')
  await publishBinding(root, { ...draft, sources: [{ ...draft.sources[0], focus: false, note: 'New note' }, draft.sources[1]] })
  expect((await row()).at).toBe(original.at)
  expect((await row()).state).toBe('review')
  await publishBinding(root, { ...draft, sources: [draft.sources[1]] })
  expect((await row()).state).toBe('unverified')
  await expect(edit(root, { name, action: 'inspect' })).rejects.toThrow('evidence')
  await publishBinding(root, { name, action: 'bind', sources: [] })
  expect(await readMechanism(root)).toContain('Unverified')
  expect(await read()).toContain('No visible')
}, 20000)

test('source extraction keeps the original proof and roles even when another source changed', async () => {
  for (const explicit of [true, false]) {
    const root = await scratch('source-extract')
    execFileSync('git', ['init', '-q', '-b', 'checked'], { cwd: root })
    await begin(root)
    const name = mechanismName
    await applyText(root, name, mechanism)
    await writeFile(join(root, 'src.ts'), 'export function deliver(){return true}')
    const other = join(root, 'other.txt')
    await writeFile(other, 'first')
    const inspect = async () => (await edit(root, { name, action: 'inspect' })).split('\n')[0]
    if (explicit) {
      await publishBinding(root, {
        name,
        action: 'bind',
        reason: 'Check both.',
        sources: [{ path: 'src.ts', symbol: 'deliver', focus: true }, { path: 'other.txt' }],
      })
      await writeFile(other, 'changed')
    } else await edit(root, { name, action: 'confirm', revision: await inspect() })
    const before = (await sourceInventory(await project(root)))[0]!
    const { preview, result } = await publishBinding(root, { name, action: 'extract' })
    expect(preview.navigationOnly).toBe(true)
    expect(preview.extracted).toBe(1)
    expect(result.revision).toMatch(/^r-[1-9a-f][0-9a-f]*$/)
    expect(await edit(root, { name, action: 'list' })).toBe(name + ' ' + result.revision)
    expect(await readMechanism(root, { numbered: true })).toStartWith(result.revision + '\n')
    const after = (await sourceInventory(await project(root)))[0]!
    expect(after.state).toBe(explicit ? 'review' : 'match')
    expect(after.at).toBe(before.at)
    if (!explicit) expect((await mechanismStatus(await project(root), mechanismPath, flowOnly)).branch).toBe('checked')
    expect(after.sources).toHaveLength(explicit ? 2 : 1)
    expect(after.sources[0]!.note).toBe('deliver')
    expect(await readMechanism(root, { numbered: true })).not.toContain('Entry points')
    if (explicit) expect(await readMechanism(root)).toContain('Changed: other.txt')
    await publishBinding(root, { name, action: 'bind', sources: [] })
    expect(await readMechanism(root)).toContain('Unverified')
  }
}, 20000)

test('one source report per mechanism per read even in a mixed batch, never reused across calls', async () => {
  const root = await scratch('source-read-once')
  await begin(root)
  const name = mechanismName
  await applyText(root, name, flowOnly)
  const path = 'src.ts'
  const src = join(root, path)
  await writeFile(src, 'export function run(){return true}')
  let count = 0
  const call = main(() =>
    loadProject(
      {
        ...nodeStore,
        archive: async (dir, input) => {
          if (JSON.parse(input).action === 'source-report') count++
          return native.run(dir, input)
        },
      },
      root,
      'one',
    ),
  )
  const read = async (raw: Record<string, unknown>) => {
    count = 0
    const out = await TOOLS.find(t => t.name === 'shift_read')!.run(raw, call)
    if ('deny' in out) throw Error(out.deny)
    expect(count).toBe(1)
    return out.result
  }
  for (const focus of [false, true]) {
    await publishBinding(root, { name, action: 'bind', reason: 'Confirm handler.', sources: [{ path, symbol: 'run', focus }] })
    expect(await read({ name })).toContain('Shadow Code')
    expect(await read({ reads: [{ name }, { name, section: 'Flow' }, { name }] })).not.toContain('Changed:')
  }
  await writeFile(src, 'export function run(){return false}')
  expect(await read({ name })).toContain('Changed: src.ts')
}, 15000)

test('a sixth implementation remains checked, a registry covers additions and one hidden place hides a whole map', async () => {
  const root = await scratch('source-six')
  await begin(root)
  const name = mechanismName
  await applyText(root, name, flowOnly)
  const sources = Array.from({ length: 6 }, (_, i) => ({ path: 'host' + (i + 1) + '.ts', symbol: 'ack', note: 'Adapter ' + (i + 1) }))
  for (const s of sources) await writeFile(join(root, s.path), 'export function ack(){return true}')
  const draft = { name, action: 'bind', reason: 'Verify delivery for each registered handler.', sources }
  const initial = await publishBinding(root, { ...draft, sources: sources.slice(0, 5) })
  expect(initial.preview.advice).toBeUndefined()
  expect((await publishBinding(root, draft)).preview.advice).toContain('5 → 6')
  expect(JSON.parse(await edit(root, draft)).advice).toBeUndefined()
  const read = () => readMechanism(root, { sources: 'map' }, true)
  const out = await read()
  expect(out).toContain('host6.ts')
  expect(out).toContain('Adapter 6')
  expect(out).not.toContain('Next:')
  await writeFile(join(root, 'host6.ts'), 'export function ack(){return false}')
  expect(await read()).toContain('Adapter 6 [changed]')
  await writeFile(join(root, 'host6.ts'), 'export function ack(){return true}')
  expect(await readMechanism(root, { sources: 'map', query: 'unknown' }, true)).toContain('No matches')
  expect(await readMechanism(root, { sources: 'map', query: 'adapter 6' }, true)).toContain('1 hit')
  await writeFile(join(root, 'host7.ts'), 'export function ack(){return false}')
  expect(await read()).toContain('match ·')
  const config = join(root, 'app.json')
  await writeFile(config, '{"handlers":6,"version":1}')
  await publishBinding(root, { ...draft, sources: [...sources, { path: 'app.json', pointer: '/handlers' }] })
  await writeFile(config, '{"handlers":6,"version":2}')
  expect(await read()).toContain('match ·')
  await writeFile(config, '{"handlers":7,"version":2}')
  expect(await read()).toContain('review ·')
  await writeFile(join(root, 'host6.ts'), 'export function ack(){return false}')
  expect(await read()).toContain('Adapter 6 [changed]')
  const settings = join(root, '.shift/settings.toml')
  await writeFile(settings, 'schema_version = 4\n[files]\nalways = ["host6.ts"]\n')
  expect(await read()).not.toMatch(/Adapter|host1|7 places|handler/)
  await expect(edit(root, { ...draft, sources: sources.slice(0, 2) })).rejects.toThrow('visible')
  expect(
    await TOOLS.find(t => t.name === 'shift_record')!.run(draft, { ...main(() => project(root)), role: 'worker', editShared: true }),
  ).toHaveProperty('deny')
}, 20000)

test('mark previews suggest one visible overlap and signal growth only when adding places', async () => {
  const root = await scratch('mark-overlap')
  await begin(root)
  const places = Array.from({ length: 6 }, (_, i) => ({ path: 'sample' + (i + 1) + '.ts' }))
  for (const { path } of places) await writeFile(join(root, path), 'export const content=true')
  const prepare = async (annotation: string, change: Record<string, unknown>) =>
    JSON.parse(await edit(root, { action: 'prepare', annotation, ...change }))
  const save = async (annotation: string, change: Record<string, unknown>) => {
    const preview = await prepare(annotation, change)
    const saved = JSON.parse(await edit(root, { action: 'annotate', annotation, ...change, revision: preview.revision }))
    return { preview, saved }
  }
  const one = await save('new', { places: places.slice(0, 5), replacement: 'When to skip?' })
  expect(one.preview.advice).toBeUndefined()
  const two = await save('new', { places: [places[0]], replacement: 'Where to configure?' })
  expect(two.preview.advice).toContain('#1')
  expect(two.saved.id).toBe('#2')
  expect((await prepare('new', { replacement: ' when  to SKIP? ' })).advice).toContain('#1')
  const more = await save('#1', { places: places.slice(5) })
  expect(more.preview.advice).toContain('5 → 6')
  expect((await prepare('#1', { replacement: 'Why skip?' })).advice).toBeUndefined()
  expect((await prepare('#1', { detach: [6], revision: more.saved.revision, places: places.slice(5) })).advice).toBeUndefined()
  await rm(join(root, 'sample6.ts'))
  expect(await edit(root, { annotation: '#1' })).toContain('unavailable')
  expect(await edit(root, { annotation: '#2' })).toContain('Where to configure?')
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[files]\nalways = ["sample6.ts"]\n')
  expect((await prepare('new', { places: [places[0]] })).advice).toContain('#2')
  expect((await prepare('new', { replacement: 'When to skip?' })).advice).toBeUndefined()
}, 15000)

test('rechecking evidence leaves a missing route and its original line anchor intact', async () => {
  const root = await scratch('route-recheck')
  await begin(root)
  await applyText(root, mechanismName, flowOnly)
  const name = mechanismName
  await writeFile(join(root, 'check.ts'), 'export function run() { return true }')
  const route = join(root, 'guide.txt')
  await writeFile(route, 'Before\nLook here for the repeated request.\nAfter')
  const draft = {
    name,
    action: 'bind',
    reason: 'Check run.',
    sources: [
      { path: 'check.ts', symbol: 'run' },
      { path: 'guide.txt', lines: '2', routeOnly: true },
    ],
  }
  await publishBinding(root, draft)
  const recheck = async () => {
    const revision = (await edit(root, { name, action: 'inspect' })).split('\n')[0]
    await edit(root, { name, action: 'confirm', revision })
  }
  await recheck()
  await rm(route)
  await recheck()
  expect(await readMechanism(root)).toContain('Code route unavailable: guide.txt')
  await writeFile(route, 'New\nNot the same place\nAfter')
  expect(await readMechanism(root)).toContain('Code route unavailable: guide.txt')
  await writeFile(route, 'Before\nLook here for the repeated request.\nAfter')
  expect(await readMechanism(root)).not.toContain('Code route unavailable')
  await writeFile(join(root, 'check.ts'), 'export function run(){return false}')
  const { preview } = await publishBinding(root, { ...draft, sources: [...draft.sources].reverse() })
  expect(preview.navigationOnly).toBe(true)
  expect(await readMechanism(root)).toContain('Changed: check.ts')
}, 15000)

test('starting points and nearby marks follow current lines, including a lost former location', async () => {
  const root = await scratch('mark-current')
  await begin(root)
  const name = mechanismName
  await applyText(root, name, flowOnly)
  const path = 'sample.txt'
  const file = join(root, path)
  const lines = 'First local header\nLook for the letter in the incoming message.\nA local footer'
  await writeFile(file, lines)
  const selection = { path, lines: '2' }
  const mark = { annotation: 'new', places: [selection], replacement: 'When does delivery retry?' }
  const preview = JSON.parse(await edit(root, { action: 'prepare', ...mark }))
  await edit(root, { action: 'annotate', ...mark, revision: preview.revision })
  await publishBinding(root, { name, action: 'bind', reason: 'Look at the letter.', sources: [{ ...selection, focus: true }] })
  const moved = 'Another header\nSomething else now occupies this place.\nAnother footer\n' + lines
  await writeFile(file, moved)
  expect(await readMechanism(root)).toContain('sample.txt · L5')
  const map = await readMechanism(root, { sources: 'map' })
  expect(map).toContain('L5')
  expect(map).not.toContain('L2')
  const hint = async (lines: string) =>
    JSON.parse(await edit(root, { action: 'prepare', annotation: 'new', places: [{ path, lines }] })).advice
  expect(await hint('5')).toContain('#1')
  expect(await hint('2')).toBeUndefined()
  await writeFile(file, moved.split('\n').slice(0, 3).join('\n'))
  expect(await hint('2')).toBeUndefined()
}, 15000)

test('an existing repeated selection can be extracted, labeled and inspected without changing evidence', async () => {
  const root = await scratch('duplicate-entry')
  await begin(root)
  const name = mechanismName
  await applyText(root, name, mechanism)
  const file = join(root, 'src.ts')
  await writeFile(file, 'export function deliver(){return true}')
  const target = { path: 'src.ts', symbol: 'deliver', focus: true }
  await publishBinding(root, { name, action: 'bind', reason: 'Checked delivery.', sources: [target] })
  const { openStore } = await import(pathToFileURL(join(native.plugin, 'archive/store.mjs')).href)
  const db = openStore(join(root, '.shift/history.db'))
  try {
    db.transactionSync(() => {
      const rows = db.get('meta:sources')
      rows[0].sources.push(target)
      rows[0].proof.targets.push(rows[0].proof.targets[0])
      db.putSync('meta:sources', rows)
    })
  } finally {
    db.close()
  }
  await writeFile(file, 'export function deliver(){return false}')
  const before = (await sourceReports(await project(root)))[0]!
  await publishBinding(root, { name, action: 'extract' })
  const map = await readMechanism(root, { sources: 'map' })
  const source = map.match(/([a-f0-9]{12}\.2) /)![1]!
  await publishBinding(root, { name, action: 'label', source, replacement: 'Second caption' })
  expect(await edit(root, { name, action: 'inspect' })).toContain('Second caption')
  const after = (await sourceReports(await project(root)))[0]!
  expect(after.state).toBe('review')
  expect(after.at).toBe(before.at)
  expect(after.sources.map(s => s.state)).toEqual(['changed', 'changed'])
}, 15000)

test('source rechecks follow old repeated lines and navigation shows moved lines without a trusted excerpt', async () => {
  const root = await scratch('source-old-lines')
  await begin(root)
  const name = mechanismName
  await applyText(root, name, flowOnly)
  const text = 'First\nThis unique passage leads to the delivery check.\nLast'
  for (const file of ['a.txt', 'b.txt']) await writeFile(join(root, file), text)
  const target = { path: 'a.txt', lines: '2' }
  await publishBinding(root, {
    name,
    action: 'bind',
    reason: 'Read A.',
    sources: [target, { path: 'b.txt', lines: '2', routeOnly: true, focus: true }],
  })
  const { openStore } = await import(pathToFileURL(join(native.plugin, 'archive/store.mjs')).href)
  const db = openStore(join(root, '.shift/history.db'))
  try {
    db.transactionSync(() => {
      const rows = db.get('meta:sources')
      rows[0].sources.push(target)
      rows[0].proof.targets.push(rows[0].proof.targets[0])
      db.putSync('meta:sources', rows)
    })
  } finally {
    db.close()
  }
  for (const file of ['a.txt', 'b.txt']) await writeFile(join(root, file), 'One\nTwo\nThree\n' + text)
  const view = await readMechanism(root)
  expect(view).toContain('Route: b.txt · L5')
  const id = view.match(/sources="([^"]+)"/)![1]!
  const detail = await readMechanism(root, { sources: id })
  expect(detail).toContain('b.txt · L5 [route]')
  expect(detail).not.toContain('unique passage')
  expect(await readMechanism(root, { sources: 'map', query: 'L5' })).toContain('3 hits')
  const { codeMap } = await import('../../../core/src/records/sources')
  const [point] = await codeMap(await project(root))
  expect(point?.routeLines).toBe('5')
  expect(point?.point).toBeUndefined()
  const [revision, body] = (await edit(root, { name, action: 'inspect' })).split('\n')
  expect(JSON.parse(body!).sources.map((s: { lines: string }) => s.lines)).toEqual(['5', '2', '5'])
  await edit(root, { name, action: 'confirm', revision })
  expect(await readMechanism(root)).not.toContain('Unverified')
}, 15000)

test('recheck pairs simultaneous moves with original places when ranges cross former line numbers', async () => {
  const root = await scratch('source-crossed')
  await begin(root)
  const name = mechanismName
  await applyText(root, name, flowOnly)
  const path = 'shared.txt'
  const text = 'One\nDelivery request accepted once.\nFirst footer\nTwo\nSecond handler finishes here.\nSecond footer'
  const src = join(root, path)
  const first = { path, lines: '2' }
  const second = { path, lines: '5' }
  for (const routeOnly of [true, false]) {
    await writeFile(src, text)
    await publishBinding(root, { action: 'bind', name, reason: 'Review both parts.', sources: [first, { ...second, routeOnly }] })
    if (!routeOnly) {
      const { openStore } = await import(pathToFileURL(join(native.plugin, 'archive/store.mjs')).href)
      const db = openStore(join(root, '.shift/history.db'))
      try {
        db.transactionSync(() => {
          const rows = db.get('meta:sources')
          rows[0].sources.push(second)
          rows[0].proof.targets.push(rows[0].proof.targets[1])
          db.putSync('meta:sources', rows)
        })
      } finally {
        db.close()
      }
    }
    await writeFile(src, 'New\nNew\nNew\n' + text)
    const revision = (await edit(root, { name, action: 'inspect' })).split('\n')[0]
    await edit(root, { name, action: 'confirm', revision })
    const [row] = await sourceReports(await project(root))
    expect(row?.state).toBe('match')
    expect(row?.sources.map(target => target.currentLines)).toEqual(routeOnly ? ['5', '8'] : ['5', '8', '8'])
  }
}, 15000)

test('a whole mechanism offers the chosen selectors after the explanation and resolves the chosen body', async () => {
  const root = await scratch('choose-start')
  await begin(root)
  const name = mechanismName
  const path = 'src.ts'
  await applyText(root, name, mechanism.replace(' — deliver', ' — release, accept and retry'))
  await writeFile(
    join(root, path),
    ['release', 'accept', 'retry', 'other'].map(symbol => 'export function ' + symbol + '(){return "' + symbol + '"}').join('\n'),
  )
  const draft = { action: 'bind', name, reason: 'One receipt per request.' }
  const choices = [
    { path, symbol: 'release', focus: true, note: 'Start accepting work' },
    { path, symbol: 'accept', focus: true, note: 'Save receipt' },
    { path, symbol: 'retry', focus: true, note: 'Read a saved ID' },
  ]
  await publishBinding(root, { ...draft, sources: [{ path }, ...choices] })
  await publishBinding(root, { ...draft, section: 'Delivery → Flow', sources: [choices[1], { path, symbol: 'other', focus: true }] })
  await publishBinding(root, { action: 'extract', name })
  const result = await readMechanism(root, {}, true)
  expect(result).not.toContain('release, accept and retry')
  expect(result.indexOf('Start accepting work')).toBeGreaterThan(result.indexOf('## Verification'))
  expect(result.match(/Save receipt/g)).toHaveLength(1)
  expect(result).not.toContain('src.ts L4')
  const calls = [...result.matchAll(/shift_read\(name="mechanism:delivery", sources="([^"]+)"\)/g)]
  expect(calls).toHaveLength(3)
  for (const [i, item] of calls.entries()) {
    const body = await readMechanism(root, { sources: item[1] }, true)
    expect(body).toContain('function ' + choices[i]!.symbol + '()')
    expect(body.match(/function /g)).toHaveLength(1)
  }
  const browse = await readMechanism(root, { sources: 'map' }, true)
  expect(browse).toContain('Open: ' + calls[0]![0])
  const map = await readMechanism(root, { sources: 'map', query: 'ACCEPT' }, true)
  expect(map).toContain('3 hits')
  expect(map).toContain('src.ts · release, accept and retry')
  expect(map).toContain('Open: ' + calls[1]![0])
  const partial = await readMechanism(root, { sources: 'map', query: 'src.ts accept unknown' }, true)
  expect(partial).toContain('No phrase match')
  expect(partial).toContain('Open: ' + calls[1]![0])
  expect(await readMechanism(root, { numbered: true })).not.toContain('Shadow Code')
  await writeFile(join(root, path), 'export function retry(){return false}')
  const stale = await readMechanism(root)
  expect(stale).toContain('Recheck')
  expect(stale).toContain('Review sources')
  expect(stale).not.toContain('sources="' + calls[2]![1] + '"')
  expect(await readMechanism(root, { sources: calls[2]![1] })).not.toContain('return false')
}, 15000)

test('source searches fall back to distinct words only when a phrase misses, without upgrading the evidence', async () => {
  const root = await scratch('source-search')
  await begin(root)
  const name = mechanismName
  await applyText(root, name, flowOnly)
  const path = 'src.ts'
  const sources = [
    { path, symbol: 'publish', note: 'Private access to an unrelated document', focus: true },
    { path, symbol: 'missing', note: 'Report a missing file' },
    { path, symbol: 'checkout', note: 'Check missing documents across branches' },
    { path, symbol: 'unrelated' },
  ]
  await writeFile(join(root, path), sources.map(s => 'export function ' + s.symbol + '(){}').join('\n'))
  await publishBinding(root, { name, action: 'bind', reason: 'Track document changes.', sources })
  const search = (query: string) => readMechanism(root, { sources: 'map', query }, true)
  const phrase = await search('missing document')
  expect(phrase).toContain('1 hit')
  expect(phrase).not.toContain('No phrase match')
  await writeFile(join(root, path), 'export function checkout(){}')
  const result = await search('src.ts private private hints MISSING document deletion')
  expect(result).toContain('review ·')
  expect(result).toContain('4 hits')
  expect(result).toContain('No phrase match')
  const ids = [...result.matchAll(/^([a-f0-9]{12}\.\d+) .*src.ts · (\w+)/gm)]
  expect(ids.map(hit => hit[2])).toEqual(['checkout', 'publish', 'missing', 'unrelated'])
  const tied = await search('unrelated unknown')
  expect(tied).toContain('2 hits')
  expect(tied).toMatch(/Open: .*sources="[a-f0-9]{12}\.4"/)
  expect(await readMechanism(root, { sources: ids[0]![1] }, true)).toContain('No verified excerpt')
  expect(await search('not listed')).toContain('No matches')
  expect(await search('src.jsx')).toContain('No matches')
}, 15000)

test('explicit source pages cover short and long entries once, and reject a different search or order', async () => {
  const root = await scratch('source-pages')
  await begin(root)
  const name = mechanismName
  await applyText(root, name, flowOnly)
  const path = 'handlers.ts'
  const short = Array.from({ length: 23 }, (_, i) => ({ path, symbol: 'event' + (i + 1) }))
  await writeFile(join(root, path), short.map(s => 'export function ' + s.symbol + '(){return true}').join('\n'))
  const read = (sources = 'map', query?: string) => readMechanism(root, { sources, ...(query && { query }) }, true)
  const draft = { name, action: 'bind', reason: 'One callback per event.' }
  await publishBinding(root, { ...draft, sources: short })
  const first = await read()
  expect(first.match(/\[match\]/g)).toHaveLength(20)
  const next = first.match(/Next: .*sources="([^"]+)"/)![1]!
  const rest = await read(next)
  expect(rest.match(/\[match\]/g)).toHaveLength(3)
  expect(rest).not.toContain('Next:')
  await expect(read(next, 'event')).rejects.toThrow('changed')
  const partial = await read('map', 'event callback')
  const more = partial.match(/Next: .*sources="([^"]+)", query="event callback"/)![1]!
  const last = await read(more, 'event callback')
  expect(last).toContain('No phrase match')
  expect(last.match(/\[match\]/g)).toHaveLength(3)
  await expect(read(more, 'callback event')).rejects.toThrow('changed')
  await writeFile(join(root, path), (await readFile(join(root, path), 'utf8')).replace('event23(){return true', 'event23(){return false'))
  await expect(read(next)).rejects.toThrow('changed')
  expect((await read()).split('\n').find(l => l.includes('handlers.ts · event'))).toContain('event23 [changed]')
  await publishBinding(root, { ...draft, sources: short.map(s => ({ ...s, note: 'Example ' + 'X'.repeat(480) })) })
  let cursor = 'map'
  const seen: string[] = []
  for (let i = 0; i < short.length; i++) {
    const page = await read(cursor, 'example')
    expect(page.length).toBeLessThan(3700)
    seen.push(...[...page.matchAll(/ · (event\d+) · /g)].map(hit => hit[1]!))
    const following = page.match(/Next: .*sources="([^"]+)"/)?.[1]
    if (!following) break
    cursor = following
  }
  // Editing captions did not confirm the changed handler.
  expect(seen).toEqual(['event23', ...short.slice(0, -1).map(s => s.symbol)])
}, 15000)

test('mechanism routes leave the final slot to the verified copy of a shared child point', async () => {
  const root = await scratch('remaining-slot')
  await begin(root)
  const name = mechanismName
  await applyText(root, name, flowOnly)
  const path = 'src.ts'
  await writeFile(join(root, path), ['start', 'stop', 'retry'].map(fn => 'export function ' + fn + '(){}').join('\n'))
  await writeFile(join(root, 'extra.txt'), 'before')
  const point = (symbol: string) => ({ path, symbol, focus: true })
  const draft = { action: 'bind', name, reason: 'One receipt.' }
  await publishBinding(root, { ...draft, sources: [point('start'), point('stop')] })
  await publishBinding(root, { ...draft, section: 'Delivery → Flow', sources: [point('retry'), { path: 'extra.txt' }] })
  await publishBinding(root, { ...draft, section: 'Delivery → Verification', sources: [point('retry')] })
  await writeFile(join(root, 'extra.txt'), 'after')
  const out = await readMechanism(root)
  expect(out).toContain('Recheck sources for mechanism:delivery → Delivery → Flow')
  expect(out).toContain('Verification → src.ts L3 retry')
  expect(out).not.toContain('(recheck) retry')
  expect(out.match(/src\.ts/g)).toHaveLength(3)
}, 15000)

test('an oversized map row preserves its address and warning when a route breaks', async () => {
  const root = await scratch('long-pointer')
  await begin(root)
  const name = mechanismName
  await applyText(root, name, flowOnly)
  const path = 'keys.json'
  const key = 'abcd'.repeat(820)
  await writeFile(join(root, path), JSON.stringify({ check: true, [key]: 1 }))
  await publishBinding(root, {
    action: 'bind',
    name,
    reason: 'Check one key.',
    sources: [
      { path, pointer: '/check' },
      { path, pointer: '/' + key, routeOnly: true },
    ],
  })
  await writeFile(join(root, path), '{"check":true}')
  const first = await readMechanism(root, { sources: 'map' })
  expect(first).toContain('match · Check one key.')
  expect(first).toMatch(/[a-f0-9]{12}\.2 keys\.json · \/abcd.*… \[route unresolved\]/)
  expect(first).toContain('Next:')
  const open = first.match(/Open: .*sources="([^"]+)"/)![1]!
  expect(await readMechanism(root, { sources: open })).toContain(key + ' [route unresolved]')
}, 15000)
