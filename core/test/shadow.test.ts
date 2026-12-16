import { expect, test } from 'bun:test'
import { docOutline, docsMentioning, docsReport, docStamps, followWrite, readMapped, settleDocs } from '../src/docs'
import { readWorkerContext, sessionFiles } from '../src/flows'
import { parseSettings } from '../src/settings'
import { sessionDoctrine, shownTools } from '../src/tools'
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
  expect(map).toContain('Users → Refresh')
  expect(map).toContain('Devices → Refresh')
  expect(map).not.toMatch(/Fake|no description|Not a pin|extra.md|excluded.md/)
  expect(await readMapped(p, 'documentation/plain.md')).toBe('Plain text')
  expect(await readMapped(p, path, 'Devices → Refresh')).toBe('### Refresh\nSecond\n#### Errors\nExpired')
  expect(await docOutline(p, path, true)).toContain('Users → Refresh')
  for (const name of ['Refresh', 'Duplicate']) await expect(readMapped(p, path, name)).rejects.toThrow('ambiguous')
  expect(await docsMentioning(p, ['auth.ts'])).toBe(path)
  expect(Object.keys(await docStamps(p)).sort()).toEqual([path, 'documentation/plain.md'])
  expect(await docsReport(p)).toBeNull()
  expect((await docsReport(p, 'setup')) ?? '').not.toMatch(/missing|description|summary/i)
  await followWrite(p, '/p/' + path)
  const settled = await settleDocs(p, [path])
  expect(settled.lines).toEqual([])
  await settled.write()
  expect(p.files.get('/p/' + path)).toBe(auth)
  expect(sessionDoctrine(p.settings).doctrine).toContain('Shadow Docs')
  expect((await readWorkerContext(p))?.text).toContain('Shadow Docs')
  expect(shownTools(p.settings, true, 'worker').map(t => t.name)).toContain('doc_outline')
})
test('a Shadow selection cannot silently coexist with managed roots', () => {
  expect(parseSettings('[docs]\nshadow = ["documentation"]')).toContain('dirs = []')
})

test('Shadow Docs uses the same heading boundaries for edits and reads', async () => {
  const { editBatch } = await import('../src/editing')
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

test('large Shadow Docs maps defer the outline without dropping unannotated paths or local knowledge', async () => {
  const p = await fixture()
  for (let i = 0; i < 300; i++) p.files.set('/p/documentation/service-' + i + '.md', auth)
  const startup = (await sessionFiles(p)).find(row => row.path === '.shift/SHIFT.md')?.text
  expect(startup).toContain('service-299.md')
  expect(startup).not.toMatch(/Users → Refresh|extra.md/)
  expect(await docOutline(p, 'documentation/service-299.md')).toContain('Users → Refresh')
  expect(await readMapped(p, '.shift/SHIFT.md')).toContain('Users → Refresh')
  expect((await readWorkerContext(p))?.text).not.toContain('Users → Refresh')
})

test('Shadow Docs keeps canonical links when a duplicate disappears and resolves unambiguous legacy links', async () => {
  const { linkTarget, linkProblem } = await import('../src/links')
  const link = { file: '.shift/knowledge/experience-test.md', topic: 'Topic', document: path, section: 'Auth → Users' }
  const topic = linkTarget(link.file, '## Topic')
  const target = linkTarget(path, auth, true)
  expect(linkProblem(link, [topic, linkTarget(path, auth + '\n# Other\n## Users', true)])).toBe('')
  expect(linkProblem(link, [topic, target])).toBe('')
  expect(linkProblem({ ...link, section: 'Users' }, [topic, target])).toBe('')
})

test('an unnamed boundary keeps later changes out of the previous section for both roles', async () => {
  const { currentMap, initialMap } = await import('../src/map')
  const p = await fixture()
  const source = '# Auth\n## Users\nBody\n##\nKeep'
  await p.store.write('/p/' + path, source)
  const main = await initialMap(p, await sessionFiles(p))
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
  const { currentMap, initialMap } = await import('../src/map')
  const { textFingerprint } = await import('../src/markdown')
  const p = await fixture()
  const source = '# Guide\n## Intro\nStart\n## End\nFinish'
  await p.store.write('/p/' + path, source)
  const main = await initialMap(p, await sessionFiles(p))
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
    expect(map).not.toMatch(/Metadata|Inside|Code|Not a title|excluded|private.mdx|other.rst/)
    expect(await docOutline(p, 'docs/one.mdx')).toContain('14  Real')
    expect(await readMapped(p, 'docs/one.mdx', 'Real', role)).toBe(mdx.slice(mdx.indexOf('## Real')))
    await expect(readMapped(p, 'docs/notes.txt', 'Not a title', role)).rejects.toThrow('missing')
    for (const name of ['docs/excluded.txt', 'docs/private.mdx', 'docs/other.rst', 'outside.txt']) {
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
