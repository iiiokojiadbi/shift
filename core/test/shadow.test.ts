import { expect, test } from 'bun:test'
import { sessionDoctrine } from '../src/context/instructions'
import { readWorkerContext, sessionFiles, sessionSnapshot } from '../src/context/session'
import { docOutline, docsMentioning, readMapped } from '../src/documents/read'
import { docStamps } from '../src/documents/scan'
import { docsReport, followWrite, settleDocs } from '../src/documents/upkeep'
import { parseSettings } from '../src/project/settings'
import { shownTools } from '../src/tools/registry'
import { memoryProject, started } from './memory'

const path = 'documentation/backend/auth.md'
const settings =
  'schema_version = 4\n[docs]\nsources = ["documentation"]\ntoc = true\nmax_lines = 1\nexclude = ["documentation/excluded.md"]'
const auth = [
  '# Auth',
  '## Users',
  '### Refresh',
  'First auth.ts',
  '~~~',
  '## Fake',
  '~~~',
  '## Devices',
  '### Refresh',
  'Second',
  '#### Errors',
  'Expired',
  '## Duplicate',
  '## Duplicate',
  '> [!IMPORTANT]',
  '> Not a pin',
].join('\n')
const fixture = () =>
  memoryProject(
    started({
      '/p/.shift/settings.toml': settings + '\n[files]\nalways = ["documentation/extra.md"]',
      ['/p/' + path]: auth,
      '/p/documentation/plain.md': 'Plain text',
      '/p/documentation/extra.md': '## Main only',
      '/p/documentation/excluded.md': '## Excluded auth.ts',
    }),
  )

test('Shadow Docs maps a plain worktree without imposing project markup', async () => {
  const p = await fixture()
  expect(p.problem).toBeNull()
  const map = (await sessionFiles(p)).find(f => f.path === '.shift/map')?.text
  expect(map).toContain(path)
  expect(map).not.toContain('shift:summary')
  expect(map).not.toMatch(/Users|Devices|Refresh|hidden|selective/)
  expect(await docOutline(p, path)).toContain('Devices → Refresh')
  expect(map).not.toMatch(/Fake|no description|Not a pin|excluded.md/)
  expect(await readMapped(p, 'documentation/plain.md')).toBe('Plain text')
  expect(await readMapped(p, path, 'Devices → Refresh')).toBe('### Refresh\nSecond\n#### Errors\nExpired')
  expect(await docOutline(p, path, true)).toContain('Users → Refresh')
  for (const name of ['Refresh', 'Duplicate']) await expect(readMapped(p, path, name)).rejects.toThrow('ambiguous')
  expect(await docsMentioning(p, ['auth.ts'])).toBe(path)
  expect(Object.keys(await docStamps(p)).sort()).toEqual([path, 'documentation/plain.md'])
  expect(map).toContain('## Always')
  expect(map).toContain('documentation/extra.md')
  expect(await docsReport(p)).toContain('max_lines = 1')
  expect((await docsReport(p, 'setup')) ?? '').toContain('Without a file description — 2')
  await followWrite(p, '/p/' + path)
  const settled = await settleDocs(p, [path])
  expect(settled.lines.join('')).toContain('max_lines = 1')
  expect(p.files.get('/p/' + path)).toBe(auth)
  expect(sessionDoctrine(p.settings).doctrine).toContain('Shadow Docs')
  expect((await readWorkerContext(p))?.text).toContain('Shadow Docs')
  expect(shownTools(p.settings, true, 'worker').map(t => t.name)).toContain('doc_outline')
})
test('empty Shadow maps name only accessible configured sources for main and workers', async () => {
  const p = await memoryProject(started({ '/p/.shift/settings.toml': 'schema_version = 4\n[docs]\nsources=["docs"]' }))
  const main = async () => (await sessionFiles(p)).find(f => f.name === 'map')!.text
  expect(await main()).toContain('Shadow Docs maps `docs/`. No documents yet.')
  p.settings.docs.sources = ['manual', 'manual/', 'start.mdx', 'guide.txt', 'docs', 'hidden.md', '.shift/docs', 'extra.md', 'blocked']
  p.settings.docs.exclude = ['docs/**', 'hidden.md']
  p.settings.files.always = ['extra.md']
  p.store.exists = async path => path === '/p/blocked'
  p.store.listing = async path => (path === '/p/blocked' ? 'denied' : 'missing')
  for (const text of [await main(), (await readWorkerContext(p))!.text, await readMapped(p, '.shift/map')]) {
    expect(text).toContain('Shadow Docs maps `manual/`, `start.mdx`, `guide.txt`.')
    expect(text).toContain('sources are unavailable')
    expect(text).not.toMatch(/`docs\/`|hidden\.md|\.shift\/docs|extra\.md|blocked|No documents yet/)
  }
  p.settings.docs.sources = ['.git/notes', 'extra.md']
  expect(await main()).toContain('No visible document sources.')
  p.settings.docs.sources = Array.from({ length: 100 }, (_, i) => `long-directory-${i}`)
  p.settings.docs.startupTokens = 64
  expect(await main()).toContain('See full map for sources.')
  expect(await readMapped(p, '.shift/map')).toContain('`long-directory-99/`')
})

test('Shadow Docs uses the same heading boundaries for edits and reads', async () => {
  const { editBatch } = await import('../src/records/replacement')
  const { shadowHeading } = await import('../src/markdown')
  expect(editBatch(auth, [{ section: 'Users → Refresh', replacement: 'Check' }], true)).toContain('### Refresh\nCheck\n## Devices')
  expect(() => editBatch('## Topic\n~~~\n## Fake', [{ section: 'Fake', append: 'wrong' }], true)).toThrow('ambiguous')
  expect(() => shadowHeading('# A → B\n# A\n## B', 'B')).toThrow('ambiguous')
  for (const boundary of ['##\tPermissions', '##', '##   ', '## ###']) {
    const source = '## Users\nFirst\n' + boundary + '\nKeep this\n'
    expect(editBatch(source, [{ section: 'Users', replacement: 'Updated' }], true)).toBe(source.replace('First', 'Updated'))
  }
  expect(shadowHeading('##\tPermissions', 'Permissions').line).toBe(1)
  expect(() => shadowHeading('##', '')).toThrow('ambiguous')
  expect(() => editBatch('## Users\nFirst\n###\nKeep this', [{ section: 'Users', replacement: 'Updated' }], true)).toThrow('nested')
  const p = await fixture()
  const map = await readMapped(p, '.shift/map')
  expect(map).toContain('Users → Refresh')
  expect(p.files.has('/p/.shift/map')).toBe(false)
})

test('Shadow startup keeps its complete observation when folders overflow', async () => {
  const { currentMap, initialMap } = await import('../src/context/map-observer')
  const { workerMemory } = await import('../src/context/session')
  const { contextSizes } = await import('../src/context/sizes')
  const p = await fixture()
  for (let i = 0; i < 300; i++) p.files.set('/p/documentation/service-' + i + '.md', auth)
  p.settings.docs.startupTokens = 180
  const session = await sessionSnapshot(p)
  const startup = session.files.find(row => row.path === '.shift/map')!.text
  expect(startup).toContain('Outside the startup budget')
  expect(startup).toContain('documentation/ — ')
  expect(startup).not.toMatch(/service-299.md|excluded.md/)
  const main = await initialMap(p, session)
  const worker = await workerMemory(p)
  expect(Object.keys(main.documents!)).toHaveLength(302)
  const budget = (await contextSizes(p, { role: 'worker' })).documents!
  expect(budget.rows).toHaveLength(302)
  expect(budget.estimated).toBe(true)
  expect(budget.startup.tokens - budget.reserveUsed).toBeLessThanOrEqual(180)
  expect(budget.reserveUsed).toBeGreaterThan(0)
  expect(budget.reserveUsed).toBeLessThanOrEqual(1000)
  expect(await docOutline(p, 'documentation/service-299.md')).toContain('Users → Refresh')
  expect(await docOutline(p, './', true, { filter: 'service-299' })).toContain('service-299.md')
  expect(await docOutline(p, 'documentation/', false, { page: 2 })).toContain('302 results · page 2/7')
  expect(await docOutline(p, 'documentation/', true)).not.toMatch(/excluded|extra/)
  await expect(docOutline(p, '../')).rejects.toThrow('visible')
  await expect(docOutline(p, 'documentation/', false, { page: 8 })).rejects.toThrow('page')
  expect(await readMapped(p, '.shift/map')).toContain('Users → Refresh')
  p.settings.docs.startupTokens = 50000
  const next = await workerMemory(p, worker!.memory)
  expect(next!.text).toBe(worker!.text)
  expect(next!.notice).toBe('')
  expect((await currentMap(p, main)).note).toBe('')
  await p.store.write('/p/documentation/service-299.md', auth.replace('Expired', 'Updated'))
  const changed = await currentMap(p, main)
  const other = await workerMemory(p, next!.memory)
  for (const note of [changed.note, other!.notice]) {
    expect(note).toContain('service-299.md')
    expect(note).toContain('Devices → Refresh → Errors')
    expect(note).not.toContain('service-298')
  }
  expect((await currentMap(p, changed.prints)).note).toBe('')
  expect((await workerMemory(p, other!.memory))!.notice).toBe('')
})

test('the startup budget is a positive project setting with a fixed path reserve', async () => {
  const { settingsDocument } = await import('../src/project/settings')
  expect(parseSettings(settings)).toMatchObject({ settings: { docs: { startupTokens: 12000 } } })
  for (const n of [0, 63, 1.5, -1]) expect(typeof parseSettings(settings + '\nstartup_tokens = ' + n)).toBe('string')
  for (const n of [64, 400, 20000]) {
    const config = settingsDocument(settings + '\nstartup_tokens = ' + n, true)
    expect(config).toMatchObject({ settings: { docs: { startupTokens: n } } })
  }
  const p = await fixture()
  const subtree = await docOutline(p, path, true, { section: 'Devices' })
  expect(subtree).toContain('Devices → Refresh → Errors')
  expect(subtree).not.toContain('Users')
  await expect(docOutline(p, path, true, { section: 'Refresh' })).rejects.toThrow('ambiguous')
  expect(await docOutline(p, path, false, { page: 1 })).toContain('page 1/1')
})

test('the document budget counts the file list and keeps the full outline separate', async () => {
  const { countTokens } = await import('gpt-tokenizer/encoding/o200k_base')
  const { fitDocuments, fittingList, utf8Bytes } = await import('../src/documents/startup-map')
  const full = '## Documents\n- `docs/a.md` — Setup\n  - Topic'.repeat(20)
  const items = [{ path: 'docs/a.md', entry: '- 7 `docs/a.md` — Setup', id: '7', description: 'current' as const }]
  const plan = fitDocuments({ full, items, limit: 2000 }, countTokens)
  expect(plan.text).toBe('## Documents with descriptions\n### docs/\n- 7 `a.md` — Setup')
  expect(plan.tokens).toBe(countTokens(plan.text))
  expect(plan.fullTokens).toBe(countTokens(full))
  const budget = { full, items, limit: utf8Bytes(plan.text) }
  expect(fittingList(budget)?.text).toBe(plan.text)
  expect(fittingList({ ...budget, limit: budget.limit - 1 })).toBeUndefined()
  const pins = [{ text: '📖 Перевірка 漢字', section: 'Read' }]
  const pinned = { ...budget, items: [{ ...items[0]!, pins, review: true }], pending: true, limit: 2000 }
  const ready = fittingList(pinned)!
  expect(ready.text).toBe(fitDocuments(pinned, countTokens).text)
  expect(ready.tokens).toBe(new TextEncoder().encode(ready.text).byteLength)
  expect(fittingList({ ...pinned, limit: ready.tokens - 1 })).toBeUndefined()
})

test('an unnamed boundary keeps later changes out of the previous section for both roles', async () => {
  const { currentMap, initialMap } = await import('../src/context/map-observer')
  const p = await fixture()
  const source = '# Auth\n## Users\nBody\n##\nKeep'
  await p.store.write('/p/' + path, source)
  const main = await initialMap(p, await sessionSnapshot(p))
  const worker = await readWorkerContext(p)
  expect(await readMapped(p, path, 'Users')).toBe('## Users\nBody')
  await p.store.write('/p/' + path, source + ' changed')
  const notes = [(await currentMap(p, main)).note, (await readWorkerContext(p, worker?.watch))?.notice]
  for (const note of notes) {
    expect(note).toContain(path)
    expect(note).not.toContain('Users')
  }
})

test('restored Shadow observations report just the edited section for both recipients', async () => {
  const { currentMap, initialMap } = await import('../src/context/map-observer')
  const p = await fixture()
  const source = '# Guide\n## Intro\nStart\n## End\nFinish'
  await p.store.write('/p/' + path, source)
  const main = structuredClone(await initialMap(p, await sessionSnapshot(p)))
  const worker = await readWorkerContext(p)
  await p.store.write('/p/' + path, source + ' changed')
  const notes = [(await currentMap(p, main)).note, (await readWorkerContext(p, worker?.watch))?.notice]
  for (const note of notes) {
    expect(note).toContain('Guide → End')
    expect(note).not.toContain('Intro')
    expect(note?.match(/Guide/g)).toHaveLength(1)
  }
})

test('only Shadow roots discover MDX and TXT and use the same syntax for reads and outlines', async () => {
  const mdx = [
    '---',
    '# Metadata',
    '---',
    "import Card from './card.jsx'",
    'export const example = `',
    '## Inside a template',
    '`',
    '<Card label={`',
    '## Inside an attribute',
    '`}>',
    '{/*',
    '## Inside a comment',
    '*/}',
    '## Real',
    'Hello',
    '~~~',
    '## Code',
    '~~~',
    '</Card>',
  ].join('\n')
  const files = {
    '/p/docs/one.mdx': mdx,
    '/p/docs/notes.txt': '# Not a title\nSee one.mdx',
    '/p/docs/old.md': '## Classic',
    '/p/docs/other.rst': 'Secret',
    '/p/docs/excluded.txt': 'Secret',
    '/p/docs/private.mdx': 'Secret',
    '/p/only.mdx': '## Individual',
    '/p/only.txt': 'Plain',
  }
  const p = await memoryProject(
    started({
      ...files,
      '/p/.shift/settings.toml':
        'schema_version = 4\n[files]\nalways = ["docs/private.mdx"]\n[docs]\nsources = ["docs", "only.mdx", "only.txt"]\nexclude = ["docs/excluded.txt"]',
    }),
  )
  expect(Object.keys(await docStamps(p)).sort()).toEqual(['docs/notes.txt', 'docs/old.md', 'docs/one.mdx', 'only.mdx', 'only.txt'])
  expect(await docsMentioning(p, ['one.mdx'])).toBe('docs/notes.txt')
  for (const role of ['main', 'worker'] as const) {
    const map = await readMapped(p, '.shift/map', undefined, role)
    expect(map).toContain('Individual')
    expect(map).toContain('File `docs/other.rst`')
    expect(map).not.toMatch(/Metadata|Inside|Code|Not a title|excluded|Secret/)
    expect(await docOutline(p, 'docs/one.mdx')).toContain('14  Real')
    expect(await readMapped(p, 'docs/one.mdx', 'Real', role)).toBe(mdx.slice(mdx.indexOf('## Real')))
    await expect(readMapped(p, 'docs/notes.txt', 'Not a title', role)).rejects.toThrow('missing')
    expect(map.includes('private.mdx')).toBe(role === 'main')
    if (role === 'main') expect(await readMapped(p, 'docs/private.mdx', undefined, role)).toBe('Secret')
    for (const name of ['docs/excluded.txt', ...(role === 'worker' ? ['docs/private.mdx'] : []), 'docs/other.rst', 'outside.txt']) {
      await expect(readMapped(p, name, undefined, role)).rejects.toThrow('Choose a visible Shadow Docs path.')
      await expect(docOutline(p, name, role === 'worker')).rejects.toThrow('Choose a visible Shadow Docs path.')
    }
  }
})

test('MDX ignores code after a BOM and handles multiline exports and regexp literals', async () => {
  const { headings } = await import('../src/markdown')
  const source = [
    '\uFEFF```js',
    '# Fenced',
    '```',
    'export const label =',
    '`',
    '## In a template',
    '`',
    'export const matcher = /[{]/',
    'export const test = s => /[{]/.test(s)',
    'export function check(s) { return /[{]/.test(s) }',
    '{/*',
    '```js',
    '*/}',
    'export const example = `',
    '~~~',
    '`',
    '```mdx',
    '{/*',
    '```',
    '## Visible',
  ].join('\r\n')
  expect(headings(source, 'mdx').map(h => h.title)).toEqual(['Visible'])
  expect(headings(source, true).map(h => h.title)).not.toContain('Fenced')
})

test('a folder filter ignores counters and an outline subtree excludes unrelated reviews', async () => {
  const { outlineText, shadowShape } = await import('../src/documents/shadow')
  const p = await fixture()
  expect(await docOutline(p, './', true, { filter: 'headings' })).toContain('0 results')
  const text = '# Overview\n## Sub\n# Other'
  const reviews = Array.from({ length: 50 }, (_, i) => ({ title: 'Other ' + i, reason: 'changed', candidate: { first: 2, after: 3 } }))
  const outline = outlineText(
    path,
    shadowShape(text),
    { description: '', sections: [], reviews: [...reviews, { title: 'Overview → Sub', reason: 'changed' }] },
    { first: 0, after: 2 },
  )
  expect(outline).not.toContain('Other')
  expect(outline).toContain('Overview → Sub — needs review')
})

test('only use the reserve after trying a bare path index', async () => {
  const { countTokens } = await import('gpt-tokenizer/encoding/o200k_base')
  const { fitDocuments } = await import('../src/documents/startup-map')
  for (const n of [12, 1500, 2000]) {
    const limit = n === 12 ? 150 : 12000
    const items = Array.from({ length: n }, (_, i) => {
      const path = 'docs/doc' + i + (n === 12 ? '.txt' : '.md')
      return {
        path,
        entry: '- `' + path + '`' + (n === 12 ? ' — Start here' : Array.from({ length: 10 }, (_, k) => '\n  - Chapter ' + k).join('')),
        headings: n === 12 ? 0 : 10,
        virtual: 0,
        description: n === 12 ? ('current' as const) : ('missing' as const),
      }
    })
    const full =
      '## Documents\n\nOpen a document for numbers, commands and names: the map only points.\n\n### docs/\n\n' +
      items.map(row => row.entry).join('\n\n')
    const plan = fitDocuments({ full, items, limit }, countTokens)
    expect(plan.fullTokens).toBeGreaterThan(limit)
    expect(plan.tokens).toBe(countTokens(plan.text))
    expect(plan.tokens - plan.reserveUsed).toBeLessThanOrEqual(limit)
    if (n === 2000) {
      expect(plan.text).toContain('Outside the startup budget')
      expect(plan.text).toContain('docs/ — ' + plan.overflow.length + ' documents')
      expect(plan.reserveUsed).toBeLessThanOrEqual(1000)
    } else {
      expect(plan.reserveUsed).toBe(0)
      expect(plan.text.match(/^- `/gm)?.length).toBe(n)
      if (n === 12) expect(plan.text).not.toContain('0 headings')
    }
  }
}, 15000)

test('the startup limit counts annotations, labels and asset rows with the document list', async () => {
  const { countTokens } = await import('gpt-tokenizer/encoding/o200k_base')
  const { fitDocuments, fittingList, utf8Bytes } = await import('../src/documents/startup-map')
  const extra = {
    annotations: Array.from({ length: 100 }, (_, i) => '- #' + (i + 1) + ' Check the next setting ' + 'слово '.repeat(20)),
    paths: ['- Path `src/` — Commands'],
    described: ['- Folder `docs/img/` — Pictures\n  1 asset · 1 individual · 0 covered by folder', '  - `a.png` — Logo'],
    missing: ['- File `docs/unlabeled.svg`'],
  }
  const items = [{ path: 'docs/a.md', entry: '- `docs/a.md` — Setup', description: 'current' as const }]
  const input = { full: '## Documents', items, extra, limit: 12000 }
  const all = fitDocuments(input, countTokens)
  expect(all.text.length).toBeGreaterThan(12000)
  expect(all.tokens).toBe(countTokens(all.text))
  expect(all.text).toContain('#100 Check')
  expect(all.text).toContain('Setup')
  expect(all.text).toContain('Commands')
  expect(all.text).toContain('Logo')
  expect(all.text).toContain('unlabeled.svg')
  expect(all.omittedRows).toBe(0)
  expect(fittingList(input)).toBeUndefined()
  expect(fitDocuments({ ...input, limit: all.tokens }, countTokens).text).toBe(all.text)
  for (const limit of [all.tokens - 1, 160, 64]) {
    for (const contextOnly of [false, true]) {
      const plan = fitDocuments({ ...input, limit, contextOnly }, countTokens)
      expect(plan.tokens).toBe(countTokens(plan.text))
      expect(plan.tokens).toBeLessThanOrEqual(limit)
      expect(plan.reserveUsed).toBe(0)
      expect(plan.omittedRows).toBeGreaterThan(0)
      expect(plan.text).toContain(contextOnly ? 'Ask the main agent' : 'missing="*"')
      expect(plan.text).not.toContain('unlabeled.svg')
      if (plan.text.includes('Logo')) expect(plan.text).toContain('Pictures')
    }
  }
  for (const measure of [countTokens, utf8Bytes]) {
    const plan = fitDocuments({ ...input, items: [], empty: '', limit: 64 }, measure)
    expect(plan.tokens).toBeLessThanOrEqual(64)
    expect(plan.text).not.toContain('## Documents')
    expect(plan.text).toContain('missing="*"')
  }
  const warning = fitDocuments(
    {
      ...input,
      items: [{ ...items[0]!, entry: 'x'.repeat(300), path: 'x'.repeat(300), pins: [{ section: 'Read', text: 'x'.repeat(300) }] }],
      pending: true,
      limit: 64,
    },
    utf8Bytes,
  )
  expect(warning.text).toContain('Pins omitted')
  expect(warning.text).toContain('Review hints')
  expect(warning.text).toContain('missing="*"')
  expect(warning.tokens - warning.reserveUsed).toBeLessThanOrEqual(64)
  const refilled = fitDocuments(
    {
      ...input,
      items: [{ ...items[0]!, entry: items[0]!.entry + ' long'.repeat(500) }],
      limit: 128,
    },
    countTokens,
  )
  expect(refilled.text).toContain('#1 Check')
  expect(refilled.text).not.toContain('long')
  expect(refilled.tokens).toBeLessThanOrEqual(128)
})

test('a short review entry fits beside a compact hint or paths in the reserve', async () => {
  const { fitDocuments, utf8Bytes } = await import('../src/documents/startup-map')
  const first = '- #1 · review Fix'
  const extra = { annotations: [first], paths: [], described: [], missing: [] }
  const path = 'docs/' + 'a'.repeat(90) + '.md'
  const item = { entry: '- `' + path + '`', path, description: 'missing' as const }
  const input = { full: '', limit: 64, extra }
  const plan = fitDocuments({ ...input, items: [item] }, utf8Bytes)
  expect(plan.text).toContain(first)
  expect(plan.overflow).toEqual([path])
  expect(plan.tokens - plan.reserveUsed).toBeLessThanOrEqual(64)
  extra.annotations.push('- #2 ' + 'large'.repeat(60))
  const only = fitDocuments({ ...input, items: [] }, utf8Bytes)
  expect(only.text).toContain(first)
  expect(only.text).toContain('missing="*"')
  expect(only.tokens).toBeLessThanOrEqual(64)
  expect(only.omittedRows).toBe(1)
})

test('compact review warnings protect file numbers before omitting annotations', async () => {
  const { fitDocuments, utf8Bytes } = await import('../src/documents/startup-map')
  const entry = '- 1 `docs/a.md`'
  const items = [{ path: 'docs/a.md', id: '1', entry, review: true, description: 'review' as const }]
  const extra = { annotations: ['- #1 · review Fix'], paths: [], described: [], missing: [] }
  for (const limit of [81, 99]) {
    const plan = fitDocuments({ items, full: entry, pending: true, limit, extra }, utf8Bytes)
    expect(plan.text).toContain('Review hints')
    expect(plan.text).toContain(entry)
    expect(plan.reserveUsed).toBe(0)
    expect(plan.tokens).toBeLessThanOrEqual(limit)
    expect(plan.omittedRows).toBe(limit === 81 ? 1 : 0)
    expect(plan.text).toContain(limit === 81 ? 'missing="*"' : '#1 · review Fix')
  }
})

test('a flat path list can retain every file number without using the reserve', async () => {
  const { fitDocuments } = await import('../src/documents/startup-map')
  const items = Array.from('abcdefghijk', (c, i) => ({
    id: String(i + 1),
    path: c + '/x.md',
    entry: '- ' + (i + 1) + ' `' + c + '/x.md`',
    description: 'missing' as const,
  }))
  const plan = fitDocuments({ full: items.map(row => row.entry).join('\n'), items, limit: 225 }, s => new TextEncoder().encode(s).length)
  expect(plan.overflow).toEqual([])
  expect(plan.reserveUsed).toBe(0)
  for (const row of items) expect(plan.text).toContain(row.entry)
})

test('shorten a review warning before dropping the only file number', async () => {
  const { fitDocuments } = await import('../src/documents/startup-map')
  const entry = '- 1 `docs/a.md`'
  const items = [{ entry, path: 'docs/a.md', id: '1', review: true, description: 'review' as const }]
  const plan = fitDocuments({ full: entry, items, limit: 80, pending: true }, s => new TextEncoder().encode(s).length)
  expect(plan.overflow).toEqual([])
  expect(plan.reserveUsed).toBe(0)
  expect(plan.text).toContain('Review hints')
  expect(plan.text).toContain(entry)
  expect(plan.tokens).toBeLessThanOrEqual(80)
})

test('pins are independent of file descriptions and stay inside the document budget', async () => {
  const { fitDocuments } = await import('../src/documents/startup-map')
  const { countTokens } = await import('gpt-tokenizer/encoding/o200k_base')
  const row = {
    path: 'docs/a.md',
    id: '1',
    entry: '- 1 `docs/a.md` — ' + 'Search terms '.repeat(100),
    description: 'current' as const,
    pins: [{ section: 'Rule', text: 'Never skip the receipt check.' }],
  }
  const full = '## Documents\nPinned: too much\n' + row.entry
  const plan = fitDocuments({ full, items: [row], limit: 80 }, countTokens)
  expect(plan.text).toContain('## Pinned')
  expect(plan.text).toContain('Never skip the receipt check.')
  expect(plan.text).toContain('Over max_pinned')
  expect(plan.text).toContain('- 1 `docs/a.md`')
  expect(plan.text).not.toContain('Search terms')
  expect(plan.tokens).toBe(countTokens(plan.text))
  for (const contextOnly of [true, false]) {
    for (const measure of [countTokens, (s: string) => new TextEncoder().encode(s).length]) {
      const result = fitDocuments(
        { full, items: [{ ...row, pins: [{ section: 'Rule', text: 'Large '.repeat(200) }] }], limit: 64, pending: true, contextOnly },
        measure,
      )
      expect(result.text).toContain('Pins omitted')
      expect(result.text).toContain('Review hints')
      expect(result.text).not.toContain('Large')
      expect(result.tokens - result.reserveUsed).toBeLessThanOrEqual(64)
      if (contextOnly) expect(result.text).not.toContain('doc_outline')
      expect(result.tokens).toBe(measure(result.text))
    }
  }
})

test('Shadow warnings use strict limits and never write or require a contents list', async () => {
  const { shadowChecks } = await import('../src/documents/checks')
  const { shadowShape } = await import('../src/documents/shadow')
  const p = await fixture()
  const docs = p.settings.docs
  docs.maxLines = 200
  docs.maxDescription = 2
  const entry = { stamp: 'test', shape: shadowShape('line\n'.repeat(200)), hints: { description: '文🧭', sections: [] } }
  expect(shadowChecks(entry, docs)).toMatchObject({ longFile: false, longDescription: false, missingDescription: false })
  entry.hints.description += '!'
  expect(shadowChecks(entry, docs).longDescription).toBe(true)
  p.files.set('/p/' + path, 'line\n'.repeat(201))
  expect((await settleDocs(p, [path])).lines[0]).toContain('201 lines')
  const stale = '# Title\n<!-- toc -->\n- Old\n<!-- /toc -->\n## New'
  p.files.set('/p/' + path, stale)
  expect(await docsReport(p)).toContain('stale toc')
  await settleDocs(p, [path])
  expect(p.files.get('/p/' + path)).toBe(stale)
  docs.toc = false
  expect(await docsReport(p)).toBeNull()
})

test('compact document groups reach the session with exactly their measured bytes', async () => {
  const { fitDocuments, unsignedHeading } = await import('../src/documents/startup-map')
  const { MAP_START, MAP_END } = await import('../src/documents/map-format')
  const { orderMap, mapSupplement } = await import('../src/documents/map-layout')
  const extra = await mapSupplement(await fixture(), [], true)
  const count = (text: string) => new TextEncoder().encode(text).length
  const entry = '- 1 `docs/a.md`\n  - a Topic' + ' detail'.repeat(60)
  const limit = count([unsignedHeading, 'Use doc_outline(path) for files and folders.', '- 1 `docs/a.md`'].join('\n'))
  for (const both of [false, true]) {
    const items = [
      { path: 'docs/a.md', id: '1', entry, headings: 1, virtual: 0, description: 'missing' as const },
      ...(both
        ? [
            {
              path: 'docs/b.md',
              id: '2',
              entry: entry.replace('1 `docs/a', '2 `docs/b'),
              headings: 1,
              virtual: 0,
              description: 'current' as const,
            },
          ]
        : []),
    ]
    const plan = fitDocuments({ items, full: entry, limit: both ? limit + 55 : limit }, count)
    expect(plan.overflow).toEqual([])
    const actual = orderMap([MAP_START, plan.text, MAP_END].join('\n'), extra).split(MAP_START)[1]!.split(MAP_END)[0]!.trim()
    expect(actual).toBe(plan.text)
    expect(count(actual)).toBe(plan.tokens)
  }
})

test('both document checkpoints identify the same edit, review and heading movement', async () => {
  const { documentChanges } = await import('../src/context/document-changes')
  const { shadowShape } = await import('../src/documents/shadow')
  const old = {
    hash: 1,
    sections: [
      ['Same', 1],
      ['Same', 2],
      ['Other', 3],
      ['Tail', 4],
    ] as [string, number][],
  }
  const next = {
    hash: 2,
    sections: [
      ['Same', 2],
      ['Tail', 4],
      ['Other', 3],
      ['New', 5],
    ] as [string, number][],
  }
  const source = {
    stamp: 'next',
    shape: shadowShape('updated'),
    hints: { description: '', sections: [], reviews: [{ title: 'New', reason: 'changed' }] },
  }
  const before = { stamp: 'old', navigation: 1 }
  const after = { stamp: 'next', navigation: 2, pending: ['New'] }
  const main = documentChanges({ ...before, outline: old }, { ...after, outline: next }, source)
  const worker = documentChanges({ ...before, print: old }, { ...after, print: next }, source)
  for (const result of [main, worker]) {
    expect(result.sections).toEqual([
      { name: 'Other', status: 'changed', moved: true },
      { name: 'New', status: 'new' },
      { name: 'Same', status: 'deleted' },
    ])
    expect(result.detail()).toBe('New · Same')
    expect(result.navigation).toBe(true)
    expect(result.event).toBe('review')
    expect(result.reviews).toHaveLength(1)
    expect(result.titles).toHaveLength(1)
  }
  const mark = { ...after, print: next }
  expect(documentChanges(mark, mark, source).event).toBeUndefined()
  expect(documentChanges({ ...mark, retryReview: true }, mark, source).event).toBe('review')
  expect(documentChanges({ ...mark, edited: true }, mark, source).event).toBe('edited')
  expect(documentChanges(undefined, mark, source).event).toBe('added')
})
