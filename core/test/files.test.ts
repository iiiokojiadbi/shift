import { expect, test } from 'bun:test'
import { sessionFiles } from '../src/context/session'
import { readSaved } from '../src/project/archive'
import { loadProject } from '../src/project/load'
import { parseSettings } from '../src/project/settings'
import type { Store } from '../src/project/store'
import { checkGlossary } from '../src/records/glossary'
import { acceptShift } from '../src/shift/flows'
import { renderSessionFiles } from '../src/texts/prompts'
import { BOARD, LETTER, R, ROOT } from './fixtures'
import { memoryStore } from './memory'

const at = (store: Store) => loadProject(store, ROOT)
test('an older working-list reply supplies records without links or source metadata', async () => {
  const store = memoryStore({ [`${R}/settings.toml`]: 'schema_version = 4', [`${R}/history.db`]: 'existing' })
  store.nativeRecords = true
  const record = { text: BOARD, revision: 'r-0000000000000001' }
  store.archive = async (_root, input) => {
    expect(JSON.parse(input)).toMatchObject({ action: 'working-list', key: 'with-links' })
    return JSON.stringify({ 'board.md': record })
  }
  const project = await loadProject(store, ROOT, 'reader')
  expect((await project.working?.all())?.['BOARD.md']).toEqual(record)
  expect(project.working?.links).toEqual([])
  expect(project.working?.sources).toEqual([])
})

test('the glossary: one article a word, Means present, an avoided word used nowhere', () => {
  const where = 'GLOSSARY.md'
  const good =
    '# Glossary\n\n## Shift\nVariants: shifts\nMeans: the boundary between stretches.\nAvoid: compaction\n\n## ОПЕРУ\nMeans: old name of УРПЗ.\nUnconfirmed: is it renamed already?'
  expect(checkGlossary(good, where)).toBeNull()
  expect(checkGlossary('## Shift\nVariants: x', where)).toContain('no "Means:"')
  expect(checkGlossary('## Shift\nMeans: a\nSee: b', where)).toContain('not a signed line')
  expect(checkGlossary(`${good}\n\n## Shifts\nMeans: dup`, where)).toContain('"Shifts" is in both "Shift" and "Shifts"')
  expect(checkGlossary(`${good}\n\n## Compaction\nMeans: the harness's own let-go.`, where)).toContain('says to avoid "compaction"')
})

test('every session gets SHIFT.md, USER.md, GLOSSARY.md and configured files, at the places the settings give', async () => {
  const store = memoryStore({
    [`${R}/settings.toml`]:
      'schema_version = 4\n[files]\nowner = "USER.md"\nalways = ["USER.md", "always.md"]\n[docs]\nsources = ["notes"]',
    [`${ROOT}/USER.md`]: '# Owner decisions\n\nnone',
    [`${ROOT}/always.md`]: 'none',
    [`${ROOT}/notes/n.md`]: '---\ndescription: N\n---',
  })
  const block = renderSessionFiles(await sessionFiles(await at(store))) ?? ''
  expect(block.split('<shift-record name="decisions">')).toHaveLength(2)
  expect(block).toContain('<file path="always.md">')
  expect(block).toContain('`notes/n.md`')
  expect(
    await sessionFiles(
      await at(memoryStore({ [`${R}/settings.toml`]: 'schema_version = 4\nenabled = false', [`${ROOT}/always.md`]: 'none' })),
    ),
  ).toEqual([])
  expect(parseSettings('schema_version = 4\n[docs]\nsources = ["../out"]')).toContain('folders or documents inside the project')
})

test('older boards still shift and knowledge refusals stay actionable', async () => {
  const call = {
    input: { letter: '.shift/letter.md', after: 'wait' as const, review: 'no_changes_needed' as const, about: 'a' },
    at: 0,
    sessionId: 's',
  }
  const base = {
    [`${R}/settings.toml`]: 'schema_version = 4',
    [`${R}/letter.md`]: LETTER,
    [`${R}/BOARD.md`]: BOARD,
    [`${R}/USER.md`]: '# Owner decisions\n\nnone',
  }
  const deny = async (extra: Record<string, string>) => {
    const result = await acceptShift(await at(memoryStore({ ...base, ...extra })), call)
    return 'deny' in result ? result.deny : null
  }
  expect(await deny({})).toBeNull()
  expect(await deny({ [`${R}/BOARD.md`]: '## Goal\nold goal\n## Decisions\nold choice\n## Dead ends\nnone' })).toBeNull()
  expect(await deny({ [`${R}/knowledge/glossary.md`]: '---\nkind: glossary\nabout: a\n---' })).toContain('glossary now')
})
test('saving a native shift uses only its own board and the configured owner file', async () => {
  const current = '# Owner decisions\n\n- Ship when tested.'
  const project = await at(
    memoryStore({
      [`${R}/settings.toml`]: 'schema_version = 4',
      [`${R}/letter.md`]: LETTER,
      [`${R}/BOARD.md`]: BOARD,
      [`${R}/USER.md`]: current,
      [`${R}/owner.md`]: 'unrelated lowercase file',
      [`${ROOT}/.infinity-shift/board.md`]: 'unrelated folder',
    }),
  )
  const result = await acceptShift(project, {
    input: { letter: '.shift/letter.md', after: 'continue', review: 'no_changes_needed' },
    sessionId: 's',
    at: 0,
  })
  if ('deny' in result) throw new Error(result.deny)
  const saved = await readSaved(project, result.shift.dir)
  expect(saved.files['USER.md']).toBe(current)
  expect(saved.files['BOARD.md']).toBe(BOARD)
  expect(Object.values(saved.files)).not.toContain('unrelated lowercase file')
  expect(await project.store.read(`${R}/owner.md`)).toBe('unrelated lowercase file')
  expect(await project.store.read(`${ROOT}/.infinity-shift/board.md`)).toBe('unrelated folder')
})

test('a conflicting workspace is refused before writing its records or documentation', async () => {
  const call = {
    input: { letter: '.shift/letter.md', after: 'wait' as const, review: 'no_changes_needed' as const },
    at: 0,
    sessionId: 's',
  }
  const skill = memoryStore({ [`${R}/sessions/example/unfinished.md`]: 'x', [`${R}/SHIFT.md`]: 'keep', [`${ROOT}/docs/a.md`]: '# A' })
  const project = await at(skill)
  expect(await acceptShift(project, call)).toMatchObject({ deny: expect.stringContaining("shift skill's") })
  expect(await sessionFiles(project)).toEqual([])
  expect(skill.files.get(`${R}/SHIFT.md`)).toBe('keep')
})
