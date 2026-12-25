import { expect, test } from 'bun:test'
import { sessionDoctrine } from '../src/context/instructions'
import { readWorkerContext, sessionFiles } from '../src/context/session'
import { docOutline, docsMentioning, readMapped } from '../src/documents/read'
import { docStamps } from '../src/documents/scan'
import { docsReport, followWrite, settleDocs } from '../src/documents/upkeep'
import { formatK } from '../src/markdown'
import { loadProject, type Project } from '../src/project/load'
import { parseSettings } from '../src/project/settings'
import type { Store } from '../src/project/store'
import { renderSessionFiles } from '../src/texts/prompts'
import { setupReport } from '../src/tools/setup'
import { R, ROOT } from './fixtures'
import { memoryStore, started } from './memory'

const at = (store: Store) => loadProject(store, ROOT)
// A written file followed, then settled as the next prompt settles it: the remarks as one text, null when there are none.
const afterWrite = async (project: Project, file: string) => {
  const path = await followWrite(project, file)
  if (path === null) return null
  const settled = await settleDocs(project, [path])

  return settled.lines.length === 0 ? null : settled.lines.join('\n')
}
const SETTINGS = `${R}/settings.toml`
const DOC = '---\ndescription: what A holds\n---\n\n# A\n\n## One\n> the first\n\n```\n## not a heading\n```\n\n### Deep\n\n## Two\n'

test('settings: toc, limits and the files every session gets', () => {
  const parsed = parseSettings(
    'schema_version = 4\n[files]\nalways = ["docs/dates.md"]\n[docs]\ntoc = true\nmax_description = 200\nmax_lines = 150',
  )
  expect(parsed).toMatchObject({
    settings: { files: { always: ['docs/dates.md'] }, docs: { toc: true, maxDescription: 200, maxLines: 150 } },
    set: new Set(['files.always', 'docs.toc', 'docs.max_description', 'docs.max_lines']),
  })
  expect(parseSettings('schema_version = 4\n[docs]\nmax_lines = -1')).toContain('above 0')
  expect(parseSettings('schema_version = 4\n[docs]\nnope = 1')).toContain('`docs.nope`')
})

test('the report at a shift, the outline and mentions tools, and [files] always', async () => {
  const store = memoryStore({
    [SETTINGS]: 'schema_version = 4\n[files]\nalways = ["docs/dates.md"]\n[docs]\ntoc = true',
    [`${ROOT}/docs/a.md`]: DOC,
    [`${ROOT}/docs/dates.md`]: '---\ndescription: dates\n---\n\n# Dates\n\n| when | what |\n\nruns `fetch.js` daily',
    [`${ROOT}/AGENTS.md`]: 'map: docs/a.md, docs/gone.md',
  })

  const files = await sessionFiles(await at(store))
  expect(files.map(file => file.path)).toContain('docs/dates.md')
  expect(await store.read(ROOT + '/docs/a.md')).toBe(DOC)
  expect(await docOutline(await at(store), 'docs/a.md')).toContain('One')
  expect(await docsMentioning(await at(store), ['src/n8n/fetch.js'])).not.toContain('docs/dates.md')
  expect(await docsReport(await at(store))).toBeNull()
})

test('the setup report: every key with its value here and its version, and which session files changed', async () => {
  const store = memoryStore({
    [SETTINGS]: 'schema_version = 4\n[docs]\ntoc = true # the toc',
    [`${R}/USER.md`]: '# Owner decisions\n\nnone',
  })
  const project = await at(store)
  const fresh = await setupReport(project, null)
  expect(fresh).toContain('- `[docs] toc` = true — set here, default false, since 0.5.0:')
  expect(fresh).toContain('- `[docs] max_lines` = unset — default, since 0.5.0:')
  expect(fresh).toContain('- `enabled` = true — default, since 0.2.9:')
  const user = (await sessionFiles(project, { refresh: false })).find(file => file.path === '.shift/USER.md')!
  const length = `<shift-record name="decisions">\n${user.text}\n</shift-record>`.length
  expect(fresh).toContain(`- \`decisions\` — ${formatK(length)} characters, ~${formatK(Math.round(length / 4))} tokens`)
  const chars = sessionDoctrine(project.settings).doctrine.length
  expect(fresh).toContain(
    `- the doctrine, the system prompt's "Shift" section — ${formatK(chars)} characters, ~${formatK(Math.round(chars / 4))} tokens`,
  )
  expect(fresh).toMatch(/- in all — \d+K characters/)
  expect(fresh).toContain("This session's block matches them.")
  expect(fresh).toContain('## Documents\n\nNo remarks.')
  expect(fresh).toContain('## Records\n\nNo board yet: create the board')

  const loaded = renderSessionFiles(await sessionFiles(await at(store)))
  store.files.set(`${R}/USER.md`, '# Owner decisions\n\n## Scope\n\n- new\n  Permanent')
  expect(await setupReport(await at(store), loaded)).toContain("Changed or removed since this session's block was read: `decisions`.")
  store.files.delete(`${R}/USER.md`)
  expect(await setupReport(await at(store), loaded)).toContain("Changed or removed since this session's block was read: `decisions`.")
  store.files.set(`${R}/USER.md`, '# Owner decisions\n\n## Scope\n\n- new\n  Permanent')
  store.files.set(`${R}/BOARD.md`, '## Goal\n\nthe mod')
  expect(await setupReport(await at(store), null)).toContain('## Records\n\nA shift would refuse them now: The board lacks sections')
  store.files.set(`${R}/BOARD.md`, '## Goal\n\nthe mod\n\n## Current focus\n\nnone')
  expect(await setupReport(await at(store), null)).toContain(
    '## Records\n\nThey pass every check a shift makes of the records, but whether anything changed since the last shift; the letter is checked by the shift itself.',
  )
  store.files.set(SETTINGS, 'schema_version = 4\nenabled = maybe')
  expect(await setupReport(await at(store), null)).toContain('got "enabled = maybe"')
})

test('setup lists every missing section summary and still checks knowledge with document mapping off', async () => {
  const seed: Record<string, string> = {
    [SETTINGS]: 'schema_version = 4\n[docs]\nexclude = ["docs/skip.md"]',
    [`${ROOT}/docs/skip.md`]: '# Skip\n## Excluded',
    [`${ROOT}/docs/archive.md`]: '---\narchived: true\n---\n# Past\n## Archived',
    [`${R}/knowledge/experience-edits.md`]:
      '# Traps\n## Recovery\n### Details\n## Builds\n<!-- shift:summary Rebuild the native package. -->',
  }
  for (let i = 0; i < 12; i++) seed[`${ROOT}/docs/file${i}.md`] = '# Guide\n## Legacy\n## Current\n<!-- shift:summary Run the check. -->'
  const store = memoryStore(started(seed))
  const project = await at(store)
  const report = await setupReport(project, null)
  const gaps = report.split('Sections missing a map summary:')[1]?.split('## Files')[0] ?? ''
  expect(gaps).toContain('`experience:edits` — Recovery')
  expect(gaps).not.toMatch(/Excluded|Archived|Current|Details|Builds/)
  expect(gaps).not.toContain('docs/file')
  store.files.set(SETTINGS, 'schema_version = 4\n[docs]\nsources = []')
  const off = await setupReport(await at(store), null)
  expect(off).toContain('[docs] sources = []')
  expect(off).toContain('`experience:edits` — Recovery')
  expect(off).not.toContain('docs/file11.md')
})

test('documentation depth applies to walks, edits and mapped reads, including explicitly listed deep files', async () => {
  const top = 'docs/top.md'
  const deep = 'docs/a/b/deep.md'
  const explicit = 'docs/a/b/listed.md'
  const store = memoryStore({
    [SETTINGS]: `schema_version = 4\n[docs]\nsources = ["docs", "${explicit}"]\nmax_depth = 0\ntoc = true`,
    [`${ROOT}/${top}`]: DOC,
    [`${ROOT}/${deep}`]: DOC,
    [`${ROOT}/${explicit}`]: DOC,
  })
  const project = await at(store)
  const files = await sessionFiles(project)
  expect(files[0]?.text).toContain(top)
  expect(files[0]?.text).toContain(explicit)
  expect(files[0]?.text).not.toContain(deep)
  expect(Object.keys(await docStamps(project)).sort()).toEqual([explicit, top])
  await afterWrite(project, `${ROOT}/${deep}`)
  expect(await store.read(`${ROOT}/${deep}`)).toBe(DOC)
  await expect(readMapped(project, deep)).rejects.toThrow('visible Shadow Docs path')
  expect(await readMapped(project, explicit)).toBe(DOC)
})

test('private knowledge hints are projected only after both map entries pass the worker filter', async () => {
  const file = '.shift/knowledge/experience-edits.md'
  const document = 'docs/guide.md'
  const hint = '↳ experience:edits → Verify'
  const store = memoryStore(
    started({
      [SETTINGS]: 'schema_version = 4\ncommit = true\n[docs]\nsources = ["docs"]',
      [`${ROOT}/${document}`]: DOC,
      [`${ROOT}/${file}`]: '# Traps\n## Verify\n\nRead locally.',
      [`${R}/history.db`]: '{}',
    }),
  )
  const archive = store.archive
  store.archive = async (root, stdin) =>
    JSON.parse(stdin).action === 'links-list'
      ? JSON.stringify([{ id: 'k-1', file, topic: 'Verify', document, section: 'One' }])
      : (archive?.(root, stdin) ?? '')
  const p = await at(store)
  const main = await sessionFiles(p)
  expect(main.find(item => item.path === '.shift/SHIFT.md')?.text).toContain(`One\n    ${hint}`)
  const raw = store.files.get(`${R}/SHIFT.md`) ?? ''
  expect(raw).not.toContain(hint)
  expect(await readMapped(p, document)).toBe(DOC)
  store.files.set(`${R}/SHIFT.md`, raw.replaceAll('\n', '\r\n'))
  expect((await readWorkerContext(p))?.text).toContain(hint)
  for (const hidden of [file, document]) {
    p.settings.files.always = [hidden]
    expect((await readWorkerContext(p))?.text).not.toContain(hint)
    expect(await readMapped(p, '.shift/SHIFT.md', undefined, 'worker')).not.toContain(hint)
    const mainMap = await readMapped(p, '.shift/SHIFT.md')
    if (hidden === file) expect(mainMap).toContain(hint)
    else {
      expect(mainMap).toContain('## Always')
      expect(mainMap).not.toContain(hint)
    }
  }
  p.settings.files.always = []
  store.files.set(`${ROOT}/${file}`, '# Traps\n## Verify\n### Verify')
  expect((await readWorkerContext(p))?.text).not.toContain(hint)
  store.files.set(`${ROOT}/${file}`, '# Traps\n## Verify')
  store.files.set(`${ROOT}/${document}`, `${DOC}\n### One`)
  expect((await readWorkerContext(p))?.text).not.toContain(hint)
  store.files.set(`${ROOT}/${document}`, DOC.replace('## One', '## Renamed'))
  expect(await setupReport(p, null)).toContain('k-1: Missing or ambiguous document section')
  expect(JSON.stringify(await sessionFiles(p))).not.toContain(hint)
})

test('experience can guide a runbook without mapped docs and both endpoints respect visibility', async () => {
  const file = '.shift/knowledge/experience-build.md'
  const document = '.shift/knowledge/runbook-build.md'
  const store = memoryStore(
    started({
      [SETTINGS]: 'schema_version = 4\ncommit = true\n[docs]\nsources = []',
      [`${ROOT}/${document}`]: '# Build\n## Testing\nRun tests.',
      [`${ROOT}/${file}`]: '# Experience\n## Verify\nCheck the cache.',
      [`${R}/history.db`]: '{}',
    }),
  )
  const archive = store.archive
  store.archive = async (root, stdin) =>
    JSON.parse(stdin).action === 'links-list'
      ? JSON.stringify([{ id: 'k-1', file, topic: 'Verify', document, section: 'Testing' }])
      : (archive?.(root, stdin) ?? '')
  const project = await at(store)
  await sessionFiles(project)
  const map = () => readMapped(project, '.shift/SHIFT.md', undefined, 'worker')
  const hint = '↳ experience:build → Verify'
  expect(await map()).toContain(`Testing\n    ${hint}`)
  expect(await readMapped(project, document)).not.toContain(hint)
  for (const hidden of [file, document]) {
    project.settings.files.always = [hidden]
    const visible = await map()
    expect(visible).not.toContain(hint)
    expect(visible).not.toContain(hidden === file ? '### Experience' : '### Runbooks')
    expect(visible).toContain(hidden === file ? '### Runbooks' : '### Experience')
  }
  project.settings.files.always = [file, document]
  expect(await map()).not.toContain('## Knowledge')
  project.settings.files.always = []
  store.files.set(`${ROOT}/${document}`, '# Build\n## Testing\n### Testing')
  expect(await map()).not.toContain(hint)
  expect(await setupReport(project, null)).toContain('k-1: Missing or ambiguous document section')
})
