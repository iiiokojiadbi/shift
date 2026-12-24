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
const settings = '[docs]\ndirs = []\nshadow = ["documentation"]\ntoc = true\nmax_lines = 1\nexclude = ["documentation/excluded.md"]'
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
      '/p/.shift/settings.toml': '[files]\nalways = ["documentation/extra.md"]\n' + settings,
      ['/p/' + path]: auth,
      '/p/documentation/plain.md': 'Plain text',
      '/p/documentation/extra.md': '## Main only',
      '/p/documentation/excluded.md': '## Excluded auth.ts',
    }),
  )

test('Shadow Docs maps a plain worktree without imposing project markup', async () => {
  const p = await fixture()
  expect(p.problem).toBeNull()
  const map = (await sessionFiles(p)).find(f => f.path === '.shift/SHIFT.md')?.text
  expect(map).toContain(path)
  expect(map).not.toContain('shift:summary')
  expect(map).toContain('Users → Refresh')
  expect(map).toContain('Devices → Refresh')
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
  await settled.write()
  expect(p.files.get('/p/' + path)).toBe(auth)
  expect(sessionDoctrine(p.settings).doctrine).toContain('Shadow Docs')
  expect((await readWorkerContext(p))?.text).toContain('Shadow Docs')
  expect(shownTools(p.settings, true, 'worker').map(t => t.name)).toContain('doc_outline')
})
test('empty Shadow maps name only accessible configured sources for main and workers', async () => {
  const p = await memoryProject(started({ '/p/.shift/settings.toml': '[docs]\ndirs=[]\nshadow=["docs"]' }))
  const main = async () => (await sessionFiles(p)).find(f => f.name === 'map')!.text
  expect(await main()).toContain('Shadow Docs maps `docs/`. No documents yet.')
  p.settings.docs.shadow = ['manual', 'manual/', 'start.mdx', 'guide.txt', 'docs', 'hidden.md', '.shift/docs', 'extra.md', 'blocked']
  p.settings.docs.exclude = ['docs/**', 'hidden.md']
  p.settings.files.always = ['extra.md']
  p.store.exists = async path => path === '/p/blocked'
  p.store.listing = async path => (path === '/p/blocked' ? 'denied' : 'missing')
  for (const text of [await main(), (await readWorkerContext(p))!.text, await readMapped(p, '.shift/SHIFT.md')]) {
    expect(text).toContain('Shadow Docs maps `manual/`, `start.mdx`, `guide.txt`.')
    expect(text).toContain('sources are unavailable')
    expect(text).not.toMatch(/`docs\/`|hidden\.md|\.shift\/docs|extra\.md|blocked|No documents yet/)
  }
  p.settings.docs.shadow = ['.git/notes', 'extra.md']
  expect(await main()).toContain('No visible document sources.')
  p.settings.docs.shadow = Array.from({ length: 100 }, (_, i) => `long-directory-${i}`)
  p.settings.docs.startupTokens = 64
  expect(await main()).toContain('See full map for sources.')
  expect(await readMapped(p, '.shift/SHIFT.md')).toContain('`long-directory-99/`')
})

test('a Shadow selection cannot silently coexist with managed roots', () => {
  expect(parseSettings('[docs]\nshadow = ["documentation"]')).toContain('dirs = []')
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
  const map = await readMapped(p, '.shift/SHIFT.md')
  expect(map).toContain('Users → Refresh')
  expect(p.files.has('/p/.shift/SHIFT.md')).toBe(false)
})

test('Shadow startup keeps its complete observation when folders overflow', async () => {
  const { currentMap, initialMap } = await import('../src/context/map-observer')
  const { workerMemory } = await import('../src/context/session')
  const { contextSizes } = await import('../src/context/sizes')
  const p = await fixture()
  for (let i = 0; i < 300; i++) p.files.set('/p/documentation/service-' + i + '.md', auth)
  p.settings.docs.startupTokens = 180
  const session = await sessionSnapshot(p)
  const startup = session.files.find(row => row.path === '.shift/SHIFT.md')!.text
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
  expect(await readMapped(p, '.shift/SHIFT.md')).toContain('Users → Refresh')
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

test('measure the exact joined Documents section and keep links, hints and smaller siblings', async () => {
  const { countTokens } = await import('gpt-tokenizer/encoding/o200k_base')
  const { fitDocuments, visibleMapText } = await import('../src/documents/startup-map')
  const headings = Array.from({ length: 120 }, (_, i) => '  - Chapter ' + i).join('\n')
  const book = '- `docs/book.md` — Read to install\n  - Setup\\\n    Check before deployment\n    ↳ runbook.md → Setup\n' + headings
  const small = '- `docs/small.md`\n  - Useful topic'
  const full = '## Documents\n\n' + book + '\n\n' + small
  const items = [
    { path: 'docs/book.md', entry: book, headings: 121, virtual: 0, description: 'current' as const },
    { path: 'docs/small.md', entry: small, headings: 1, virtual: 0, description: 'missing' as const },
  ]
  const plan = fitDocuments({ full, items, limit: 160 }, countTokens)
  expect(plan.text).toContain('Read to install')
  expect(plan.text).toContain('121 headings')
  expect(plan.text).toContain('Check before deployment')
  expect(plan.text).toContain('↳ runbook.md → Setup')
  expect(plan.text).toContain('Useful topic')
  expect(plan.text).not.toContain('Chapter 11')
  expect(plan.reserveUsed).toBe(0)
  expect(plan.tokens).toBe(countTokens(plan.text))
  expect(plan.tokens).toBeLessThanOrEqual(160)
  // A preview must not fold an extra heading to pay for a link's identity.
  const linkTag = '↳↳'
  const mark = (text: string) => text.replace('↳ runbook.md', `↳ ${linkTag}21:runbook.md`)
  for (const limit of [countTokens(full), plan.tokens]) {
    const expected = fitDocuments({ full, items, limit }, countTokens)
    const preview = fitDocuments(
      { full: mark(full), items: items.map(row => ({ ...row, entry: mark(row.entry) })), limit, linkTag },
      countTokens,
    )
    expect({ ...preview, text: visibleMapText(preview.text, linkTag) }).toEqual(expected)
  }
  const prefix = '## Documents\n\n- `docs/book.md`\n  - Chapter'
  const exact = prefix + ' word'.repeat(12000 - countTokens(prefix))
  for (const source of [exact, exact + ' word']) {
    const budget = fitDocuments({ full: source, items: [{ ...items[0]!, entry: source.slice(14) }], limit: 12000 }, countTokens)
    expect(budget.fullTokens).toBe(source === exact ? 12000 : 12001)
    expect(budget.tokens).toBeLessThanOrEqual(12000)
    expect(budget.text === source).toBe(source === exact)
    expect(budget.reserveUsed).toBe(0)
  }
})

test('Shadow Docs keeps canonical links when a duplicate disappears and resolves unambiguous legacy links', async () => {
  const { linkTarget, linkProblem } = await import('../src/documents/links')
  const link = { file: '.shift/knowledge/experience-test.md', topic: 'Topic', document: path, section: 'Auth → Users' }
  const topic = linkTarget(link.file, '## Topic')
  const target = linkTarget(path, auth, true)
  expect(linkProblem(link, [topic, linkTarget(path, auth + '\n# Other\n## Users', true)])).toBe('')
  expect(linkProblem(link, [topic, target])).toBe('')
  expect(linkProblem({ ...link, section: 'Users' }, [topic, target])).toBe('')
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

test('restored Shadow observations use the legacy body fingerprints for both recipients', async () => {
  const { currentMap, initialMap } = await import('../src/context/map-observer')
  const { textFingerprint } = await import('../src/markdown')
  const p = await fixture()
  const source = '# Guide\n## Intro\nStart\n## End\nFinish'
  await p.store.write('/p/' + path, source)
  const main = await initialMap(p, await sessionSnapshot(p))
  const worker = await readWorkerContext(p)
  const outline = {
    hash: textFingerprint(source),
    sections: [
      ['Guide', textFingerprint('')],
      ['Guide → Intro', textFingerprint('Start')],
      ['Guide → End', textFingerprint('Finish')],
    ] as [string, number][],
  }
  const doc = main.documents![path]!
  doc.intro = '0'.repeat(64)
  doc.outline = outline
  worker!.watch!.files[path]!.print = outline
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
        '[files]\nalways = ["docs/private.mdx"]\n[docs]\ndirs = []\nshadow = ["docs", "only.mdx", "only.txt"]\nexclude = ["docs/excluded.txt"]',
    }),
  )
  expect(Object.keys(await docStamps(p)).sort()).toEqual(['docs/notes.txt', 'docs/old.md', 'docs/one.mdx', 'only.mdx', 'only.txt'])
  expect(await docsMentioning(p, ['one.mdx'])).toBe('docs/notes.txt')
  for (const role of ['main', 'worker'] as const) {
    const map = await readMapped(p, '.shift/SHIFT.md', undefined, role)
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
  const managed = await memoryProject(started(files))
  expect(Object.keys(await docStamps(managed))).toEqual(['docs/old.md'])
  await expect(readMapped(managed, 'docs/one.mdx')).rejects.toThrow()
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

test('fold small counters before dropping the size of a large outline', async () => {
  const { countTokens } = await import('gpt-tokenizer/encoding/o200k_base')
  const { fitDocuments } = await import('../src/documents/startup-map')
  const items = Array.from({ length: 40 }, (_, i) => {
    const path = 'docs/' + i + '.md'
    const headings = i ? 4 : 120
    return {
      path,
      headings,
      entry: '- `' + path + '`' + Array.from({ length: headings }, (_, k) => '\n  - Chapter ' + k).join(''),
      description: 'missing' as const,
      virtual: 0,
      sizes: i ? undefined : { file: { characters: 60000, tokens: 15000 }, outline: { characters: 4000, tokens: 1000 } },
    }
  })
  const full = '## Documents\n\n' + items.map(row => row.entry).join('\n\n')
  const plan = fitDocuments({ full, items, limit: 410 }, countTokens)
  expect(plan.reserveUsed).toBe(0)
  expect(plan.text).toContain('120 headings · file 60000/15000 · outline 4000/1000')
  expect(plan.text.match(/^- `/gm)?.length).toBe(items.length)
  expect(plan.text.match(/\(4\)/g)?.length).toBeLessThan(items.length - 1)
})

test('a mode switch keeps equal-stamp edits and skips differences in headings, generated contents and archives', async () => {
  const { initialMap, currentMap } = await import('../src/context/map-observer')
  const { workerMemory } = await import('../src/context/session')
  const body = '# Guide\n\n<!-- toc -->\n- Users\n<!-- /toc -->\n\n## Users\nFirst\n### Nested\nLast'
  const p = await memoryProject(
    started({
      '/p/docs/book.md': body,
      '/p/docs/edited.md': body,
      '/p/docs/archive.md': '---\narchived: true\n---\n' + body,
      '/p/docs/example.md': '# Sample\n\n```\n<!-- toc -->\nexample\n<!-- /toc -->\n```',
    }),
  )
  p.settings.docs.toc = false
  let main = await initialMap(p, await sessionSnapshot(p))
  let worker = (await workerMemory(p))!
  const delivered = worker.text
  for (const mode of ['Shadow Docs', 'Managed'] as const) {
    const shadow = mode === 'Shadow Docs'
    p.settings.docs.dirs = shadow ? [] : ['docs']
    p.settings.docs.shadow = shadow ? ['docs'] : []
    // Mutate the contents without advancing any stamp, including the edited file's.
    p.files.set('/p/docs/edited.md', body.replace('Last', mode))
    p.files.set(
      '/p/docs/example.md',
      p.files.get('/p/docs/example.md')!.replace(shadow ? 'example' : 'updated', shadow ? 'updated' : 'example'),
    )
    const next = await currentMap(p, main)
    worker = (await workerMemory(p, worker.memory))!
    for (const note of [next.note, worker.notice]) {
      expect(note.match(/Documentation switched/g)).toHaveLength(1)
      expect(note).toContain(mode)
      expect(note).toContain('docs/edited.md')
      expect(note).toContain('docs/example.md')
      expect(note).not.toMatch(/archive.md|book.md|Nested|Users|navigation changed/)
    }
    expect(worker.text).toBe(delivered)
    expect(worker.persistWatch).toBe(true)
    main = next.prints
    expect((await currentMap(p, main)).note).toBe('')
    expect((await workerMemory(p, worker.memory))!.notice).toBe('')
    await p.store.write('/p/docs/edited.md', body.replace('First', 'New').replace('Last', mode))
    const changed = await currentMap(p, main)
    worker = (await workerMemory(p, worker.memory))!
    for (const note of [changed.note, worker.notice]) {
      expect(note).toContain(shadow ? 'Guide → Users' : 'Users')
      expect(note).not.toContain('switched')
    }
    main = changed.prints
  }
})

test('saved observations before the mode field compare unchanged source in both directions', async () => {
  const { initialMap, currentMap } = await import('../src/context/map-observer')
  const { workerMemory } = await import('../src/context/session')
  const p = await memoryProject(started({ '/p/docs/book.md': '# Book\n\n## Users\nBody' }))
  p.settings.docs.toc = true
  for (const shadow of [true, false]) {
    const main = structuredClone(await initialMap(p, await sessionSnapshot(p)))
    const worker = structuredClone((await workerMemory(p))!.memory)
    delete main.mode
    delete worker.watch!.mode
    for (const print of [main.documents!['docs/book.md']!.outline!, worker.watch!.files['docs/book.md']!.print]) {
      delete print.managedHash
      delete print.sourceHash
    }
    p.settings.docs.dirs = shadow ? [] : ['docs']
    p.settings.docs.shadow = shadow ? ['docs'] : []
    for (const note of [(await currentMap(p, main)).note, (await workerMemory(p, worker))!.notice]) {
      expect(note).toContain('Documentation switched')
      expect(note).not.toContain('book.md')
    }
  }
})

test('a switch reports added and removed files without naming paths leaving the visible roots', async () => {
  const { initialMap, currentMap } = await import('../src/context/map-observer')
  const { workerMemory } = await import('../src/context/session')
  const p = await fixture()
  const main = await initialMap(p, await sessionSnapshot(p))
  const worker = (await workerMemory(p))!
  p.settings.docs.shadow = []
  p.settings.docs.dirs = ['documentation']
  p.settings.docs.exclude.push('documentation/plain.md')
  p.files.delete('/p/' + path)
  p.files.set('/p/documentation/added.md', '# New')
  for (const note of [(await currentMap(p, main)).note, (await workerMemory(p, worker.memory))!.notice]) {
    expect(note).toContain('switched to Managed')
    expect(note).toContain('added.md')
    expect(note).toContain(path)
    expect(note).not.toMatch(/plain.md|excluded.md|extra.md/)
  }
})

test('a legacy worker notices the switch even if no old document remains visible', async () => {
  const p = await memoryProject(started({ '/p/docs/a.md': '# A' }))
  const watch = (await readWorkerContext(p))!.watch!
  delete watch.mode
  p.settings.docs.dirs = []
  p.settings.docs.shadow = ['docs']
  p.settings.docs.exclude = ['docs/a.md']
  const next = (await readWorkerContext(p, watch))!
  expect(next.notice).toContain('switched to Shadow Docs')
  expect(next.notice).not.toContain('a.md')
  expect((await readWorkerContext(p, next.watch))!.notice).toBe('')
})

test('receipts before a mode check cover only the author’s edit, including in legacy watches', async () => {
  const { acknowledgeWorkerWrite } = await import('../src/context/changes')
  const { acknowledgeWrite, FRESH_LOOKS } = await import('../src/context/delivery')
  const { initialMap, currentMap } = await import('../src/context/map-observer')
  const name = 'docs/guide.md'
  const before = '# Guide\n\n<!-- toc -->\n- Users\n<!-- /toc -->\n\n## Users\nFirst'
  for (const shadow of [true, false]) {
    const p = await memoryProject(started({ '/p/docs/guide.md': before }))
    const switchTo = (active: boolean) => {
      p.settings.docs.dirs = active ? [] : ['docs']
      p.settings.docs.shadow = active ? ['docs'] : []
    }
    switchTo(!shadow)
    const observed = await initialMap(p, await sessionSnapshot(p))
    const watch = (await readWorkerContext(p))!.watch!
    delete observed.mode
    delete watch.mode
    switchTo(shadow)
    const after = before + ' and second'
    const main = acknowledgeWrite({ ...FRESH_LOOKS, map: observed }, p, name, before, after).map!
    const worker = acknowledgeWorkerWrite(watch, p, name, before, after)
    for (const other of ['', ' and third']) {
      await p.store.write('/p/' + name, after + other)
      const next = await currentMap(p, main)
      for (const note of [next.note, (await readWorkerContext(p, worker))!.notice]) {
        expect(note).toContain('Documentation switched')
        expect(note.includes(name)).toBe(!!other)
        expect(note).not.toContain('Users')
      }
    }
  }
})

test('a worker observing rollback first ignores a generated map but still sees new rules', async () => {
  const { initialMap, currentMap } = await import('../src/context/map-observer')
  const p = await fixture()
  const main = await initialMap(p, await sessionSnapshot(p))
  const first = await readWorkerContext(p)
  p.settings.docs.shadow = []
  p.settings.docs.dirs = ['documentation']
  const next = (await readWorkerContext(p, first!.watch))!
  expect(next.notice).toContain('switched to Managed')
  expect(next.notice).not.toContain('- .shift/SHIFT.md')
  await currentMap(p, main)
  const after = (await readWorkerContext(p, next.watch))!
  expect(after.notice).toBe('')
  await p.store.write('/p/.shift/SHIFT.md', '# Project rules')
  expect((await readWorkerContext(p, after.watch))!.notice).toContain('map')
})
test('a separate map observer sees the published Managed map on rollback without a toc rewrite', async () => {
  const { FRESH_LOOKS, promptRecords } = await import('../src/context/delivery')
  const { initialMap, observeMap, currentMap } = await import('../src/context/map-observer')
  const p = await fixture()
  p.files.delete('/p/documentation/extra.md')
  const previous = await initialMap(p, await sessionSnapshot(p))
  const docs = await docStamps(p)
  for (const key of Object.keys(docs)) docs[key] += '#revision'
  let looks: import('../src/context/delivery').Looks = { ...FRESH_LOOKS, docs }
  p.settings.docs.shadow = []
  p.settings.docs.dirs = ['documentation']
  p.settings.docs.toc = true
  await promptRecords(
    {
      project: async () => p,
      looks: async () => looks,
      updateLooks: async change => {
        looks = change(looks)
      },
    },
    true,
  )
  const session = await sessionSnapshot(p, { refresh: false })
  const next = await observeMap(p, previous, session, looks.docs!)
  expect(next.note).toContain('switched to Managed')
  expect(next.prints.map[path]).toBeDefined()
  expect(p.files.get('/p/' + path)).toBe(auth)
  expect((await currentMap(p, next.prints)).note).toBe('')
})

test('entry-only observations report pending reviews on a switch even with a matching edit receipt', async () => {
  const { initialMap, observeMap, currentMap } = await import('../src/context/map-observer')
  const key = 'docs/book.md'
  const text = '## Users\nFirst'
  const p = await memoryProject(started({ ['/p/' + key]: text }))
  const previous = await initialMap(p, await sessionSnapshot(p))
  delete previous.documents
  const stamps = await docStamps(p)
  p.settings.docs.shadow = ['docs']
  p.settings.docs.dirs = []
  const archive = p.store.archive!
  p.store.nativeRecords = true
  p.store.archive = async (root, input) => {
    if (JSON.parse(input).action !== 'shadow-list') return archive(root, input)
    const hints = { description: '', sections: [], reviews: [{ title: 'Users', reason: 'changed' }] }
    return JSON.stringify({ entries: { [key]: { text, stamp: stamps[key] + '#a', hints } } })
  }
  for (const confirmed of [undefined, () => true]) {
    const next = await observeMap(p, previous, undefined, {}, confirmed, stamps)
    expect(next.note).toContain('switched to Shadow Docs')
    expect(next.note).toContain('Users — needs review')
    expect(next.note).not.toContain('book.md` (changed)')
    expect((await currentMap(p, next.prints)).note).toBe('')
  }
})

test('a receipt after enabling Managed tocs matches the original Shadow source', async () => {
  const { acknowledgeWrite, FRESH_LOOKS } = await import('../src/context/delivery')
  const { initialMap, currentMap } = await import('../src/context/map-observer')
  const { withToc } = await import('../src/documents/checks')
  const before = '# Example\n\n## Topic\nFirst'
  const after = withToc(before + ' updated')!
  const p = await memoryProject(started({ '/p/docs/book.md': before }))
  p.settings.docs.shadow = ['docs']
  p.settings.docs.dirs = []
  const map = await initialMap(p, await sessionSnapshot(p))
  p.settings.docs.shadow = []
  p.settings.docs.dirs = ['docs']
  p.settings.docs.toc = true
  await p.store.write('/p/docs/book.md', after)
  for (const legacy of [false, true]) {
    if (legacy) delete map.mode
    const receipt = acknowledgeWrite({ ...FRESH_LOOKS, map }, p, 'docs/book.md', before, after)
    const next = await currentMap(p, receipt.map!)
    expect(next.note).toContain('switched to Managed')
    expect(next.note).not.toContain('book.md')
  }
})

test('the startup map keeps verified pins before other hints and signals an omitted pin within the base budget', async () => {
  const { fitDocuments } = await import('../src/documents/startup-map')
  const { countTokens } = await import('gpt-tokenizer/encoding/o200k_base')
  const path = 'docs/rules.md'
  const pin = '  - Recovery\n    pinned:\n    · Restore the verified copy.'
  const entry = '- `docs/rules.md` — ' + 'Description '.repeat(120) + '\n  - Commands\\\n    ' + 'Other '.repeat(100) + '\n' + pin
  const budget = { full: '## Documents\n\n' + entry, items: [{ path, entry, headings: 1, virtual: 1, description: 'current' as const }] }
  const plan = fitDocuments({ ...budget, limit: 64 }, countTokens)
  expect(plan.text).toContain(pin)
  expect(plan.text).not.toMatch(/Other|Description|omitted/)
  expect(plan.tokens).toBeLessThanOrEqual(64)
  expect(plan.reserveUsed).toBe(0)
  for (const measure of [countTokens, (text: string) => new TextEncoder().encode(text).length]) {
    const long = entry + ' extra'.repeat(80)
    const result = fitDocuments({ full: '## Documents\n\n' + long, items: [{ ...budget.items[0]!, entry: long }], limit: 64 }, measure)
    expect(result.text).toContain('Pins omitted')
    expect(result.text).not.toContain('Restore')
    expect(result.tokens).toBe(measure(result.text))
    expect(result.tokens - result.reserveUsed).toBeLessThanOrEqual(64)
    expect(result.reserveUsed).toBeLessThanOrEqual(1000)
  }
})

test('folded maps preserve the pin length warning even with the smallest budget', async () => {
  const { fitDocuments } = await import('../src/documents/startup-map')
  const { renderMap, mapParts } = await import('../src/documents/map-format')
  const { DEFAULT_SETTINGS } = await import('../src/project/settings')
  const path = 'docs/manual.md'
  const sections = Array.from({ length: 120 }, (_, i) => ({ title: 'Rules ' + i, summary: '' }))
  const pins = [{ section: 'Recovery', text: 'Restore the copy.', virtual: true }]
  const full = renderMap(
    [{ path, description: null, sections, pins }],
    { ...DEFAULT_SETTINGS.docs, shadow: ['docs'], dirs: [], maxPinned: 5 },
    [],
  )
  const items = [{ path, entry: mapParts(full).entries.get(path)!, description: 'missing' as const, headings: 120, virtual: 1 }]
  const count = (text: string) => new TextEncoder().encode(text).length
  for (const limit of [64, 256]) {
    const child = fitDocuments({ full, items, limit, pending: true, contextOnly: true }, count)
    expect(child.text).toMatch(/Review hints:.*main|Hints to review:?.*main/)
    expect(child.text).not.toMatch(/doc_outline|shift_read/)
    expect(child.tokens - child.reserveUsed).toBeLessThanOrEqual(limit)
    const review = fitDocuments({ full, items, limit, pending: true }, count)
    expect(review.text).toContain('Over max_pinned')
    expect(review.text).toMatch(/Review hints:.*map|Hints to review:.*map/)
    if (limit === 64) expect(review.text).toContain('Pins omitted')
    expect(review.tokens - review.reserveUsed).toBeLessThanOrEqual(limit)
    const result = fitDocuments({ full, items, limit }, count)
    expect(result.text).toContain('Over max_pinned')
    expect(result.text).toContain(limit === 64 ? 'Pins omitted' : 'Restore the copy.')
    expect(result.tokens - result.reserveUsed).toBeLessThanOrEqual(limit)
    expect(result.reserveUsed).toBeLessThanOrEqual(1000)
  }
})

test('a summary reading pinned: does not turn a heading into a pin', async () => {
  const { fitDocuments } = await import('../src/documents/startup-map')
  const { renderMap, mapParts } = await import('../src/documents/map-format')
  const { DEFAULT_SETTINGS } = await import('../src/project/settings')
  const path = 'a.md'
  const sections = [{ title: 'FAQ', summary: 'pinned:' }]
  const full = renderMap([{ path, description: null, sections, pins: [] }], { ...DEFAULT_SETTINGS.docs, shadow: [path], dirs: [] }, [])
  const items = [{ path, entry: mapParts(full).entries.get(path)!, description: 'missing' as const, headings: 1, virtual: 0 }]
  const plan = fitDocuments({ full, items, limit: 64 }, text => new TextEncoder().encode(text).length)
  expect(plan.text).not.toContain('Pins omitted')
  expect(plan.text).toContain('a.md')
})

test('folded addressed headings keep the ancestors that distinguish equal local titles', async () => {
  const { fitDocuments } = await import('../src/documents/startup-map')
  const entry = [
    '- 1 `docs/a.md`',
    '  - a Users\\',
    '    Accounts',
    '    - b Refresh\\',
    '    Tokens',
    '  - c Devices',
    '    - d Refresh\\',
    '    Hardware',
    '  - e ' + 'Other'.repeat(100),
  ].join('\n')
  const items = [{ path: 'docs/a.md', id: '1', entry, headings: 5, virtual: 0, description: 'missing' as const }]
  const plan = fitDocuments({ full: '## Documents\n\n' + entry, items, limit: 400 }, text => text.length)
  expect(plan.text).not.toContain('Other')
  expect(plan.text).toContain('  - c Devices\n    - d Refresh')
  expect(plan.tokens).toBeLessThanOrEqual(400)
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
  await (await settleDocs(p, [path])).write()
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
    const plan = fitDocuments({ byDescription: true, items, full: entry, limit: both ? limit + 55 : limit }, count)
    expect(plan.overflow).toEqual([])
    const actual = orderMap([MAP_START, plan.text, MAP_END].join('\n'), extra).split(MAP_START)[1]!.split(MAP_END)[0]!.trim()
    expect(actual).toBe(plan.text)
    expect(count(actual)).toBe(plan.tokens)
  }
})
