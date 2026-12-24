import { expect, test } from 'bun:test'
import { sessionDoctrine } from '../src/context/instructions'
import { readWorkerContext, sessionFiles } from '../src/context/session'
import { outline, withToc } from '../src/documents/checks'
import { docOutline, docsMentioning, readMapped } from '../src/documents/read'
import { docStamps } from '../src/documents/scan'
import { docsReport, followWrite, settleDocs } from '../src/documents/upkeep'
import { formatK, pinned } from '../src/markdown'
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
  await settled.write()

  return settled.lines.length === 0 ? null : settled.lines.join('\n')
}
const SETTINGS = `${R}/settings.toml`
const DOC = '---\ndescription: what A holds\n---\n\n# A\n\n## One\n> the first\n\n```\n## not a heading\n```\n\n### Deep\n\n## Two\n'

test('the outline and the toc: ## and ### outside fences, a > line as the note, the block under the title', () => {
  expect(outline(DOC).map(h => [h.level, h.title, h.note, h.line])).toEqual([
    [2, 'One', 'the first', 7],
    [3, 'Deep', '', 14],
    [2, 'Two', '', 16],
  ])
  const first = withToc(DOC) ?? ''
  expect(first).toContain('# A\n\n<!-- toc -->\n- One - the first\n  - Deep\n- Two\n<!-- /toc -->\n')
  expect(withToc(first)).toBe(first)
  expect(withToc(first.replace('## Two', '## Three'))).toContain('- Three\n<!-- /toc -->')
  expect(withToc('no title\n\n## One')).toBeNull()
})

test('settings: toc, limits and the files every session gets', () => {
  const parsed = parseSettings('[files]\nalways = ["docs/dates.md"]\n[docs]\ntoc = true\nmax_description = 200\nmax_lines = 150')
  expect(parsed).toMatchObject({
    settings: { files: { always: ['docs/dates.md'] }, docs: { toc: true, maxDescription: 200, maxLines: 150 } },
    set: new Set(['files.always', 'docs.toc', 'docs.max_description', 'docs.max_lines']),
  })
  expect(parseSettings('[docs]\nmax_lines = -1')).toContain('above 0')
  expect(parseSettings('[docs]\nnope = 1')).toContain('`docs.max_lines`')
})

test('after a run: the toc and the remarks of a written document, silence when all is well', async () => {
  const store = memoryStore({
    [SETTINGS]: '[docs]\ntoc = true\nmax_description = 20\nmax_lines = 30',
    [`${ROOT}/docs/a.md`]: DOC,
    [`${ROOT}/docs/b.md`]: '---\ndescription: B\n---\n\n# B\n\n<!-- toc -->\n<!-- /toc -->\n\nSee [A](a.md) and docs/a.md.\n',
  })
  const first = await afterWrite(await at(store), `${ROOT}/docs/a.md`)
  expect(first).toContain('The mod wrote the toc of `docs/a.md`: read the file')
  expect(store.files.get(`${ROOT}/docs/a.md`)).toContain('<!-- toc -->\n- One - the first')
  expect(store.files.get(`${R}/SHIFT.md`)).toContain('`docs/a.md` — what A holds')
  expect(await afterWrite(await at(store), `${ROOT}/docs/a.md`)).toBeNull()
  expect(await afterWrite(await at(store), `${ROOT}/docs/b.md`)).toBeNull()

  store.files.set(
    `${ROOT}/docs/c.md`,
    `# C\n\n<!-- toc -->\n<!-- /toc -->\n${'x\n'.repeat(40)}[gone](../docs/gone.md), docs/old.md, docs/<name>.md`,
  )
  const remarks = (await afterWrite(await at(store), `${ROOT}/docs/c.md`)) ?? ''
  expect(remarks).toContain('no `description:`')
  expect(remarks).toContain('over `[docs] max_lines = 30`')
  expect(remarks).toContain('a link to `../docs/gone.md` that is not there')
  expect(remarks).toContain('a link to `docs/old.md`')
  expect(remarks).not.toContain('<name>')

  store.files.set(`${ROOT}/src/run.ts`, "// see docs/a.md and docs/missing.md\nconst x = '/abs/docs/elsewhere.md'")
  const code = (await afterWrite(await at(store), `${ROOT}/src/run.ts`)) ?? ''
  expect(code).toContain('`src/run.ts`: a link to `docs/missing.md` that is not there.')
  expect(code).not.toContain('elsewhere')
  expect(await afterWrite(await at(store), `${R}/BOARD.md`)).toBeNull()

  store.files.set(SETTINGS, '[docs]\ndirs = []')
  expect(await afterWrite(await at(store), `${ROOT}/docs/c.md`)).toBeNull()
})

test('mid-run a write moves only the map; the documents of a run are settled together, links to each other kept', async () => {
  const store = memoryStore({
    [SETTINGS]: '[docs]\ntoc = true',
    [`${R}/SHIFT.md`]: '# Shift\n',
    [`${ROOT}/docs/one.md`]: '---\ndescription: one\n---\n\n# One\n\nSee [two](two.md).\n\n## Part\n',
  })
  const project = await at(store)
  expect(await followWrite(project, `${ROOT}/docs/one.md`)).toBe('docs/one.md')
  expect(store.files.get(`${ROOT}/docs/one.md`)).not.toContain('<!-- toc -->')
  expect(store.files.get(`${R}/SHIFT.md`)).toContain('`docs/one.md` — one')
  store.files.set(`${ROOT}/docs/two.md`, '---\ndescription: two\n---\n\n# Two\n\nSee [one](one.md).\n')
  expect(await followWrite(project, `${ROOT}/docs/two.md`)).toBe('docs/two.md')
  expect(await followWrite(project, `${R}/BOARD.md`)).toBeNull()

  const settled = await settleDocs(project, ['docs/one.md', 'docs/two.md'])
  expect(settled.lines).toEqual(['The mod wrote the tocs of `docs/one.md`, `docs/two.md`: read each before editing it again.'])
  // Written only once the note went.
  expect(store.files.get(`${ROOT}/docs/one.md`)).not.toContain('<!-- toc -->')
  await settled.write()
  expect(store.files.get(`${ROOT}/docs/one.md`)).toContain('<!-- toc -->\n- Part\n<!-- /toc -->')
  expect((await settleDocs(project, ['docs/one.md', 'docs/two.md'])).lines).toEqual([])
})

test('the report at a shift, the outline and mentions tools, and [files] always', async () => {
  const store = memoryStore({
    [SETTINGS]: '[files]\nalways = ["docs/dates.md"]\n[docs]\ntoc = true',
    [`${ROOT}/docs/a.md`]: DOC,
    [`${ROOT}/docs/dates.md`]: '---\ndescription: dates\n---\n\n# Dates\n\n| when | what |\n\nruns `fetch.js` daily',
    [`${ROOT}/AGENTS.md`]: 'map: docs/a.md, docs/gone.md',
  })
  expect(await docsReport(await at(store))).toBe('- `AGENTS.md`: a link to `docs/gone.md` that is not there')

  const files = await sessionFiles(await at(store))
  expect(files.map(file => file.path)).toContain('docs/dates.md')
  expect(store.files.get(`${ROOT}/docs/a.md`)).toContain('<!-- toc -->')

  const head = await docOutline(await at(store), 'docs/a.md')
  expect(head).toContain('docs/a.md — ')
  expect(head).toContain('  what A holds')
  expect(head).toMatch(/\n {3,}\d+ {2}One - the first/)
  expect(head).toMatch(/\n {5,}\d+ {2}Deep/)
  expect(await docOutline(await at(store), 'docs/none.md')).toBe('No file at docs/none.md.')

  expect(await docsMentioning(await at(store), 'src/n8n/fetch.js')).toBe('`fetch.js` is mentioned in:\n- docs/dates.md')
  expect(await docsMentioning(await at(store), 'prefetch.js')).toBe('No document in `docs/` mentions `prefetch.js`.')
})

test('the setup report: every key with its value here and its version, and which session files changed', async () => {
  const store = memoryStore({
    [SETTINGS]: '[docs]\ntoc = true # the toc',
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
  store.files.set(`${R}/USER.md`, '# Owner decisions\n\n## Scope\n\n- new')
  expect(await setupReport(await at(store), loaded)).toContain("Changed or removed since this session's block was read: `decisions`.")
  store.files.delete(`${R}/USER.md`)
  expect(await setupReport(await at(store), loaded)).toContain("Changed or removed since this session's block was read: `decisions`.")
  store.files.set(`${R}/USER.md`, '# Owner decisions\n\n## Scope\n\n- new')
  store.files.set(`${R}/BOARD.md`, '## Goal\n\nthe mod')
  expect(await setupReport(await at(store), null)).toContain('## Records\n\nA shift would refuse them now: The board lacks sections')
  store.files.set(`${R}/BOARD.md`, '## Goal\n\nthe mod\n\n## Decisions\n\nnone\n\n## Dead ends\n\nnone')
  expect(await setupReport(await at(store), null)).toContain(
    '## Records\n\nThey pass every check a shift makes of the records, but whether anything changed since the last shift; the letter is checked by the shift itself.',
  )
  store.files.set(SETTINGS, 'enabled = maybe')
  expect(await setupReport(await at(store), null)).toContain('got "enabled = maybe"')
})

test('setup lists every missing section summary and still checks knowledge with document mapping off', async () => {
  const seed: Record<string, string> = {
    [SETTINGS]: '[docs]\nexclude = ["docs/skip.md"]',
    [`${ROOT}/docs/skip.md`]: '# Skip\n## Excluded',
    [`${ROOT}/docs/archive.md`]: '---\narchived: true\n---\n# Past\n## Archived',
    [`${R}/knowledge/traps.md`]: '# Traps\n## Recovery\n### Details\n## Builds\n<!-- shift:summary Rebuild the native package. -->',
  }
  for (let i = 0; i < 12; i++) seed[`${ROOT}/docs/file${i}.md`] = '# Guide\n## Legacy\n## Current\n<!-- shift:summary Run the check. -->'
  const store = memoryStore(started(seed))
  const project = await at(store)
  const report = await setupReport(project, null)
  const gaps = report.split('Sections missing a map summary:')[1]?.split('## Files')[0] ?? ''
  for (let i = 0; i < 12; i++) expect(gaps).toContain(`\`docs/file${i}.md\` — Legacy`)
  expect(gaps).toContain('`traps` — Recovery')
  expect(gaps).not.toMatch(/Excluded|Archived|Current|Details|Builds/)
  expect(await docsReport(project)).not.toContain('Sections missing a map summary')
  store.files.set(SETTINGS, '[docs]\ndirs = []')
  const off = await setupReport(await at(store), null)
  expect(off).toContain('Off: `[docs] dirs = []`')
  expect(off).toContain('`traps` — Recovery')
  expect(off).not.toContain('docs/file11.md')
})

test('the report after a shift folds the undescribed documents into one line and names at most ten others', async () => {
  const seed: Record<string, string> = {}
  for (let i = 0; i < 30; i++) seed[`${ROOT}/docs/${String(i).padStart(2, '0')}.md`] = `# D\n\nsee [x](gone-${i}.md)`
  const report = (await docsReport(await at(memoryStore(started(seed))))) ?? ''
  expect(report.split('\n')[0]).toBe(
    '- 30 documents without `description:`: `docs/00.md`, `docs/01.md`, `docs/02.md` and the rest the map marks',
  )
  expect(report).toContain('- `docs/09.md`: a link to `gone-9.md` that is not there')
  expect(report).not.toContain('docs/10.md`:')
  expect(report.split('\n').at(-1)).toBe('- and 20 more documents with remarks: each comes after its next edit')
})

test('a document at the root named in [docs] dirs is kept like a folder of them', async () => {
  const store = memoryStore({
    [SETTINGS]: '[docs]\ndirs = ["docs", "AGENTS.md", "README.md"]\ntoc = true',
    [`${ROOT}/AGENTS.md`]: '---\ndescription: the map of the repo\n---\n\n# repo\n\n## Tree\n\nsee docs/gone.md',
    [`${ROOT}/docs/a.md`]: DOC,
  })
  const note = (await afterWrite(await at(store), `${ROOT}/AGENTS.md`)) ?? ''
  expect(note).toContain('wrote the toc of `AGENTS.md`')
  expect(note).toContain('a link to `docs/gone.md` that is not there')
  expect(store.files.get(`${ROOT}/AGENTS.md`)).toContain('# repo\n\n<!-- toc -->\n- Tree\n<!-- /toc -->')
  const map = store.files.get(`${R}/SHIFT.md`) ?? ''
  expect(map).toContain('### ./\n\n- `AGENTS.md` — the map of the repo\n\n  - Tree')
  expect(map).toContain('### docs/\n\n- `docs/a.md` — what A holds')
  expect(map).toContain('Nothing to list:\n- `README.md` — no such file')
  expect(await docsMentioning(await at(store), 'docs/a.md')).toBe('No document in `docs/`, `AGENTS.md`, `README.md` mentions `a.md`.')
})

test('a > [!IMPORTANT] block is pinned under its document with its section, in active and archived entries; past the limit it is told, never refused', async () => {
  const PINNED = [
    '---',
    'description: releases',
    '---',
    '',
    '# Dev',
    '',
    '> [!IMPORTANT]',
    '> Users get only tagged releases.',
    '',
    '## Release',
    '',
    '> [!IMPORTANT]',
    '> Tag first,',
    '> then the catalog.',
    '',
    '```md',
    '> [!IMPORTANT]',
    '> an example, not a pin',
    '```',
    '',
    '> [!NOTE]',
    '> not pinned either',
  ].join('\n')
  expect(pinned(PINNED)).toEqual([
    { section: null, text: 'Users get only tagged releases.' },
    { section: 'Release', text: 'Tag first,\nthen the catalog.' },
  ])

  const store = memoryStore({ [SETTINGS]: '[docs]\nmax_pinned = 30', [`${ROOT}/docs/dev.md`]: PINNED, [`${ROOT}/docs/a.md`]: DOC })
  const note = (await afterWrite(await at(store), `${ROOT}/docs/dev.md`)) ?? ''
  expect(note).toContain('Pinned: 59 characters, over `[docs] max_pinned = 30`')
  expect(await afterWrite(await at(store), `${ROOT}/docs/a.md`)).toBeNull()
  const map = store.files.get(`${R}/SHIFT.md`) ?? ''
  expect(map).toContain(
    '- `docs/dev.md` — releases\n\n  - Release\n\n  pinned:\n    · Users get only tagged releases.\n  pinned (Release):\n    · Tag first,\n    · then the catalog.',
  )
  expect(map).toContain('every block still shows')
  expect(await docsReport(await at(store))).toContain('- Pinned: 59 characters')

  store.files.set(`${ROOT}/docs/dev.md`, PINNED.replace('description: releases', 'archived: true\ndescription: releases'))
  await afterWrite(await at(store), `${ROOT}/docs/dev.md`)
  const archived = store.files.get(`${R}/SHIFT.md`) ?? ''
  expect(archived).toContain('- `docs/dev.md` — [archived] releases\n  pinned:')
  expect(archived).toContain('  pinned (Release):\n    · Tag first,')
  expect(archived).not.toContain('  - Release')
  expect(await docOutline(await at(store), 'docs/dev.md')).toContain('Release')
})

test('documentation depth applies to walks, edits and mapped reads, including explicitly listed deep files', async () => {
  const top = 'docs/top.md'
  const deep = 'docs/a/b/deep.md'
  const explicit = 'docs/a/b/listed.md'
  const store = memoryStore({
    [SETTINGS]: `[docs]\ndirs = ["docs", "${explicit}"]\nmax_depth = 0\ntoc = true`,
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
  await expect(readMapped(project, deep)).rejects.toThrow('project map')
  expect(await readMapped(project, explicit)).toContain('<!-- toc -->')
})

test('private knowledge hints are projected only after both map entries pass the worker filter', async () => {
  const file = '.shift/knowledge/traps.md'
  const document = 'docs/guide.md'
  const hint = '↳ traps → Verify'
  const store = memoryStore(
    started({
      [SETTINGS]: 'schema_version = 3\ncommit = true\n[docs]\ndirs = ["docs"]',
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
  expect(main.find(item => item.path === '.shift/SHIFT.md')?.text).toContain(`  - One\n    ${hint}`)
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
      [SETTINGS]: 'schema_version = 3\ncommit = true\n[docs]\ndirs = []',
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
  expect(await map()).toContain(`  - Testing\n    ${hint}`)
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
