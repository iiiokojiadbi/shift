import { afterAll, beforeAll, expect, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BOARD, LETTER } from '../../../core/test/data'
import { acceptShift, changedRecords, loadProject, resumeShift, settingsDocument, settleShift, TOOLS, type ToolCall } from '../core'
import { nodeStore } from '../store'
import { historyRuntime } from './native-history'
import { cleanup, scratch } from './scratch'

let native: Awaited<ReturnType<typeof historyRuntime>>
beforeAll(async () => {
  native = await historyRuntime()
}, 60000)
afterAll(cleanup)

function project(root: string, actor = 'first') {
  return loadProject({ ...nodeStore, archive: async (dir, input) => native.run(dir, input) }, root, actor)
}
async function edit(root: string, raw: Record<string, unknown>, actor = 'first') {
  const tool = TOOLS.find(t => t.name === 'shift_record')
  if (!tool) throw new Error('Missing working records tool')
  const result = await tool.run(raw, { project: () => project(root, actor) } as ToolCall)
  if ('deny' in result) throw new Error(result.deny)
  return result.result
}
// A scratch project starts Shift the way an agent does: on the owner's word.
async function begin(root: string) {
  const tool = TOOLS.find(t => t.name === 'shift_start')
  if (!tool) throw new Error('Missing start tool')
  const result = await tool.run({}, { project: () => project(root), subagent: false } as ToolCall)
  if ('deny' in result) throw new Error(result.deny)
  return result.result
}
async function applyText(root: string, name: string, body: string) {
  const draft = JSON.parse(await edit(root, { action: 'checkout', name }))
  await writeFile(draft.path, body)
  await edit(root, { action: 'apply', name, revision: draft.revision })
  return draft
}
test('fresh records survive a shift with the task workspace offline and no loose Markdown', async () => {
  const root = await scratch('working-records')
  await begin(root)
  await applyText(root, 'board.md', BOARD)
  await applyText(root, 'letter.md', LETTER)
  await applyText(root, 'OWNER.md', 'none')
  await writeFile(join(root, '.shift/beads'), 'offline')
  const p = await project(root)
  const accepted = await acceptShift(p, {
    input: { letter: '.shift/letter.md', after: 'wait', review: 'no_changes_needed' },
    sessionId: 'first',
    at: 1,
  })
  if (!('shift' in accepted)) throw new Error(accepted.deny)
  await settleShift(p, { shift: accepted.shift, messages: [], before: 100, after: 1 })
  expect((await resumeShift(await project(root))).prompt).toContain('HOLD-THIS')
  expect((await readdir(join(root, '.shift'))).filter(n => n.endsWith('.md'))).toEqual([])
  expect(await readdir(join(root, '.shift/drafts'))).toEqual([])
  expect(await edit(root, { action: 'read', name: 'letter.md' }, 'other')).toContain('Record missing')
}, 15_000)
test('line edits use the observed revision, return a receipt and validate the complete record', async () => {
  const root = await scratch('working-lines')
  await begin(root)
  const name = 'letter.md'
  const replace = { action: 'replace', name, lines: 'all', replacement: LETTER, revision: 'new' }
  const receipt = await edit(root, replace)
  expect(receipt).toMatch(/^letter\.md r-[\da-f]+$/)
  expect(await edit(root, { action: 'list' })).toContain(receipt)
  const revision = receipt.slice(name.length + 1)
  const read = { action: 'read', name }
  expect(await edit(root, { ...read, numbered: true })).toContain(`${revision}\n1 | ## Where I am\n2 | fixing tests`)
  await expect(edit(root, replace)).rejects.toThrow('changed')
  const change = { ...replace, revision, lines: '2-4', replacement: 'Testing.\n## Next\nCheck the result.' }
  await expect(edit(root, { ...change, find: 'fixing tests' })).rejects.toThrow('without find')
  await expect(edit(root, { ...change, section: 'Next' })).rejects.toThrow('without find')
  await expect(edit(root, { ...change, replacement: '' })).rejects.toThrow('Next')
  const saved = await edit(root, change)
  expect(saved).toMatch(/^letter\.md r-[\da-f]+$/)
  await expect(edit(root, change)).rejects.toThrow('changed')
  await expect(edit(root, { ...replace, revision })).rejects.toThrow('changed')
  const next = LETTER.replace(/fixing tests[\s\S]*?plugin test/, change.replacement)
  expect(await edit(root, read)).toBe(`${saved.slice(name.length + 1)}\n${next}`)
  expect(await edit(root, read, 'other')).toContain('Record missing')
}, 15000)

test('a start keeps the private records out of git even when the settings file is already there', async () => {
  const root = await scratch('start-git')
  execFileSync('git', ['init', '-q', root])
  await mkdir(join(root, '.shift'))
  // What an earlier version wrote by itself: the settings need no migration, so nothing else would check the exclusion.
  const document = settingsDocument('', true)
  if (typeof document === 'string') throw new Error(document)
  await writeFile(join(root, '.shift/settings.toml'), document.next)
  await begin(root)
  expect(execFileSync('git', ['-C', root, 'status', '--porcelain', '--untracked-files=all']).toString()).toBe('')
  expect(spawnSync('git', ['-C', root, 'check-ignore', '-q', '.shift/history.db']).status).toBe(0)
})

test('a start decides on the project as it is, not on a view a caller still holds', async () => {
  const root = await scratch('start-stale')
  await begin(root)
  const stale = await project(root)
  // The caller read the board through this project: its view is warm.
  expect(await stale.store.read(join(root, '.shift/board.md'))).toContain('none')
  await rm(join(root, '.shift'), { recursive: true, force: true })
  const tool = TOOLS.find(t => t.name === 'shift_start')
  if (!tool) throw new Error('Missing start tool')
  const result = await tool.run({}, { project: async () => stale, subagent: false } as ToolCall)
  if ('deny' in result) throw new Error(result.deny)
  expect(result.result).toContain('Shift is started')
  expect(await (await project(root)).store.read(join(root, '.shift/board.md'))).toContain('none')
})

test('a board in a folder that cannot be listed is still a board', async () => {
  const root = await scratch('start-unlistable')
  await mkdir(join(root, '.shift'))
  await writeFile(join(root, '.shift/board.md'), BOARD)
  // Searchable, not listable: the board can be opened by its name.
  await chmod(join(root, '.shift'), 0o311)
  try {
    const tool = TOOLS.find(t => t.name === 'shift_start')
    if (!tool) throw new Error('Missing start tool')
    const result = await tool.run({}, { project: () => project(root), subagent: false } as ToolCall)
    if ('deny' in result) throw new Error(result.deny)
    expect(result.result).toContain('already running')
    expect(await readFile(join(root, '.shift/board.md'), 'utf8')).toBe(BOARD)
  } finally {
    await chmod(join(root, '.shift'), 0o755)
  }
})

test('an imported file is adopted once, with conflict recovery and external sources preserved', async () => {
  const root = await scratch('import-records')
  const base = join(root, '.shift')
  await mkdir(base)
  await writeFile(join(base, 'board.md'), BOARD)
  await writeFile(join(base, 'letter.md'), LETTER)
  await writeFile(join(base, 'settings.toml'), '[files]\nowner = "policy.md"\n')
  await writeFile(join(root, 'policy.md'), 'visible policy')
  expect(await edit(root, { action: 'import' })).toContain('board.md')
  const name = 'board.md'
  const { path, revision } = JSON.parse(await edit(root, { action: 'checkout', name }))
  const changed = BOARD.replace('the mod', 'the project')
  await writeFile(path, `${changed}\n`)
  const seen = (await changedRecords(await project(root, 'other'), null, 'other')).seen
  await edit(root, { action: 'replace', name, section: 'Goal', find: 'the mod', replacement: 'the project', revision }, 'other')
  expect((await changedRecords(await project(root), seen, 'other')).body).toContain('board.md')
  await expect(edit(root, { action: 'apply', name, revision })).rejects.toThrow('changed')
  expect(await readFile(path, 'utf8')).toBe(`${changed}\n`)
  expect(await edit(root, { action: 'drafts', name })).toContain(revision)
  await edit(root, { action: 'discard', name, revision })
  await writeFile(join(base, 'board.md'), 'stale original')
  expect(await edit(root, { action: 'import' })).toContain('No new')
  expect(await edit(root, { action: 'read', name })).toContain('the project')
  await rm(join(base, 'board.md'))
  expect(await (await project(root)).store.read(join(root, 'policy.md'))).toBe('visible policy')
  expect(await edit(root, { action: 'read', name: 'letter.md' }, 'other')).toContain('HOLD-THIS')
})

test('apply reports the saved revision and preserves an edit made during cleanup', async () => {
  const root = await scratch('draft-cleanup')
  await begin(root)
  const name = 'board.md'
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
  const result = await tool.run({ action: 'apply', name, revision: draft.revision }, {
    project: () => loadProject(store, root, 'first'),
  } as ToolCall)
  if ('deny' in result) throw new Error(result.deny)
  const read = await edit(root, { action: 'read', name })
  expect(result.result).toContain(`board.md ${read.split('\n')[0]}`)
  expect(result.result).toContain('The record was saved')
  expect(await readFile(draft.path, 'utf8')).toBe(`${BOARD}\n`)
})
