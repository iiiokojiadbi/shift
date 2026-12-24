import { expect, test } from 'bun:test'
import { currentMap, initialMap } from '../src/context/map-observer'
import { sessionFiles, sessionSnapshot, workerMemory } from '../src/context/session'
import { contextSizes } from '../src/context/sizes'
import { documentPath } from '../src/documents/edits'
import { omitted } from '../src/documents/exclusions'
import { docOutline, docsMentioning, readMapped } from '../src/documents/read'
import { docStamps } from '../src/documents/scan'
import { docsReport, settleDocs } from '../src/documents/upkeep'
import { settingsDocument } from '../src/project/settings'
import { memoryProject, started } from './memory'

test('document rules are rooted, use literal punctuation and distinguish a name from a subtree', () => {
  for (const [rule, path, expected] of [
    ['docs/fr', 'docs/fr/read.md', true],
    ['docs/fr', 'docs/french/read.md', false],
    ['docs/*', 'docs/fr/read.md', false],
    ['docs/*.fr.md', 'docs/a.fr.md', true],
    ['docs/**/*.fr.md', 'docs/a.fr.md', true],
    ['docs/**/*.fr.md', 'docs/api/deep/a.fr.md', true],
    ['docs/**/*.fr.md', 'other/docs/api/a.fr.md', false],
    ['docs/**/fr/**', 'docs/api/fr/more/b.mdx', true],
    ['docs/**/fr/**', 'docs/fr/b.txt', true],
    ['docs/**/fr/**', 'docs/fr.md', false],
    ['docs/*/a[1].md', 'docs/ru/a1.md', false],
    ['docs/*/a[1].md', 'docs/ru/a[1].md', true],
    ['docs/a*a.md', 'docs/a.md', false],
    ['docs/a*a.md', 'docs/aa.md', true],
    ['docs/*.*.md', 'docs/b.md', false],
    ['**/*.md', 'readme.md', true],
  ] as const)
    expect(omitted([rule], path)).toBe(expected)
  const parsed = settingsDocument('[docs]\nexclude = ["./docs/fr/", "docs/**/*.de.md", "docs/draft.md"]', true)
  expect(parsed).toMatchObject({ settings: { docs: { exclude: ['docs/fr', 'docs/**/*.de.md', 'docs/draft.md'] } } })
})

for (const shadow of [true, false])
  test(`translation exclusions apply to every document consumer (shadow=${shadow})`, async () => {
    const visible = ['docs/main.md', 'docs/french/other.md', 'docs/api/main.en.md']
    const hidden = [
      'docs/draft.md',
      'docs/fr/intro.md',
      'docs/fr/nested/intro.md',
      'docs/main.de.md',
      'docs/api/main.de.md',
      ...(shadow ? ['docs/pt/guide.mdx', 'docs/fr/main.txt'] : []),
    ]
    const rules = ['docs/draft.md', 'docs/fr', 'docs/**/*.de.md', 'docs/pt/**']
    const p = await memoryProject(
      started({
        '/p/.shift/settings.toml': '[docs]\n' + (shadow ? 'dirs = []\nshadow = ["docs"]' : 'dirs = ["docs"]'),
        ...Object.fromEntries(visible.map(path => ['/p/' + path, '# Public\n## English\nSee public.ts'])),
        ...Object.fromEntries(hidden.map(path => ['/p/' + path, '# Other\n## Translation\nSee translated.ts'])),
      }),
    )
    const main = await initialMap(p, await sessionSnapshot(p))
    const before = (await workerMemory(p))!
    expect(before.text).toContain('docs/fr/intro.md')
    p.settings.docs.exclude = rules
    const list = p.store.list
    p.store.list = async (path, kind) => {
      expect(path).not.toMatch(/\/docs\/(fr|pt)(\/|$)/)
      return list(path, kind)
    }
    for (const role of ['main', 'worker'] as const) {
      const map = await readMapped(p, '.shift/SHIFT.md', undefined, role)
      expect(map).not.toMatch(/Translation|docs\/fr\/|docs\/pt\/|\.de\.md|draft\.md/)
      for (const path of visible) expect(map).toContain(path)
      for (const path of hidden) {
        await expect(readMapped(p, path, undefined, role)).rejects.toThrow()
        await expect(docOutline(p, path, role === 'worker')).rejects.toThrow()
        expect(() => documentPath(p, path)).toThrow()
      }
      expect(await docsMentioning(p, ['translated.ts'], role === 'worker')).toBe('No matches.')
      if (shadow) {
        const report = await contextSizes(p, { role })
        expect(report.documents!.rows.map(row => row.path).sort()).toEqual(visible.slice().sort())
        expect(await docOutline(p, './', role === 'worker')).toContain('3 results')
      }
    }
    expect(Object.keys(await docStamps(p)).sort()).toEqual(visible.slice().sort())
    expect((await docsReport(p, 'setup')) ?? '').not.toContain('Translation')
    const next = await currentMap(p, main)
    const worker = (await workerMemory(p, before.memory))!
    expect(next.note).toBe('')
    expect(worker.notice).toBe('')
    expect(worker.text).toBe(before.text)
    await p.store.write('/p/docs/fr/intro.md', '# New translation')
    expect((await currentMap(p, next.prints)).note).toBe('')
    expect((await workerMemory(p, worker.memory))!.notice).toBe('')
    p.settings.docs.toc = true
    await (await settleDocs(p, hidden)).write()
    expect(p.files.get('/p/docs/fr/intro.md')).toBe('# New translation')
    p.store.list = list
    p.settings.docs.exclude = []
    expect((await currentMap(p, next.prints)).note).toContain('docs/fr/intro.md')
  })

test('a stale Managed map cannot reintroduce an excluded tree or report its files as deleted', async () => {
  const name = 'docs/fr/guide.md'
  const p = await memoryProject(
    started({
      '/p/.shift/settings.toml': '[docs]\ndirs = ["docs", "docs/fr/guide.md"]',
      ['/p/' + name]: '## French',
      '/p/docs/guide.md': '## English',
    }),
  )
  const main = await initialMap(p, await sessionSnapshot(p))
  expect(main.map[name]).toBeDefined()
  p.settings.docs.exclude = ['docs/fr']
  p.store.git = async () => ({ code: 128, stdout: '', stderr: 'cannot update map' })
  const stamps = p.store.stamps
  p.store.stamps = async path => {
    expect(path).not.toBe('/p/docs/fr')
    return stamps(path)
  }
  const next = await currentMap(p, main)
  expect(p.files.get('/p/.shift/SHIFT.md')).toContain(name)
  expect(next.note).toBe('')
  expect(next.prints.map[name]).toBeUndefined()
  expect(next.prints.map['docs/guide.md']).toBeDefined()
  expect(await readMapped(p, '.shift/SHIFT.md')).not.toContain('docs/fr/')
  expect(await docOutline(p, '.shift/SHIFT.md')).not.toContain('docs/fr/')
  expect((await settleDocs(p, ['docs//fr/guide.md'])).lines).toEqual([])
})

for (const shadow of [true, false])
  test(`undelivered changes respect new exclusions at both delivery points (shadow=${shadow})`, async () => {
    const { beforeTool, afterToolRecords, promptRecords, FRESH_LOOKS } = await import('../src/context/delivery')
    const p = await memoryProject(
      started({
        '/p/.shift/settings.toml': '[docs]\n' + (shadow ? 'dirs = []\nshadow = ["docs"]' : 'dirs = ["docs"]'),
        '/p/docs/guide.md': '## Public\nFirst',
        '/p/docs/fr/guide.md': '## French\nFirst',
      }),
    )
    let looks: import('../src/context/delivery').Looks = {
      ...FRESH_LOOKS,
      map: await initialMap(p, await sessionSnapshot(p)),
      docs: await docStamps(p),
    }
    const courier: import('../src/context/delivery').RecordCourier = {
      project: async () => p,
      looks: async () => looks,
      updateLooks: async change => {
        looks = change(looks)
      },
    }
    await p.store.write('/p/docs/guide.md', '## Public\nSecond')
    await p.store.write('/p/docs/fr/guide.md', '## French\nSecond')
    await afterToolRecords(courier, await beforeTool(courier), null)
    const pending = looks
    expect(JSON.stringify(pending.mapNotes)).toContain('French')
    p.settings.docs.exclude = ['docs/fr']
    const records = await promptRecords(courier, true)
    await records.delivered()
    expect(looks.mapNotes).toEqual([])
    looks = pending
    const tool = await afterToolRecords(courier, [], { own: false, readOnly: true })
    for (const notes of [records.notes, tool]) {
      const text = notes.map(note => note.body).join('\n')
      expect(text).toContain('Public')
      expect(text).not.toMatch(/French|docs\/fr\//)
    }
    expect(looks.mapNotes).toEqual([])
  })

test('a file wildcard leaves the status of missing Managed directories intact', async () => {
  const p = await memoryProject(started({ '/p/docs/sub/a.md': '## Heading' }))
  p.settings.docs.dirs = ['docs', 'docs/missing']
  p.settings.docs.exclude = ['docs/*']
  const map = (await sessionFiles(p)).find(f => f.path === '.shift/SHIFT.md')?.text
  expect(map).toContain('docs/missing/` — no such folder')
})
