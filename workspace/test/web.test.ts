import { expect, expectTypeOf, test } from 'bun:test'
import { visit } from 'unist-util-visit'
import { sessionDoctrine } from '../../core/src/context/instructions'
import { readWorkerContext } from '../../core/src/context/session'
import { contextSizes } from '../../core/src/context/sizes'
import { renderMap } from '../../core/src/documents/map-format'
import { shadowSections, shadowShape } from '../../core/src/documents/shadow'
import { fitDocuments } from '../../core/src/documents/startup-map'
import { sectionRange } from '../../core/src/markdown'
import { DEFAULT_SETTINGS } from '../../core/src/project/settings'
import { GUIDE_SECTIONS } from '../../core/src/texts/tools'
import { TOOLS } from '../../core/src/tools/registry'
import { memoryProject, started } from '../../core/test/memory'
import { caseList } from '../case-list'
import { criteria } from '../criteria.mjs'
import { addDecision, decisionPage, saveDecisionPage } from '../decisions'
import { mapLabels, marginNotes, noteOffsets, sessionTargets } from '../navigation'
import { instructionPreview } from '../project'
import { changedFields, startDraft } from '../web/draft'
import en from '../web/locales/en'
import ru from '../web/locales/ru'
import { markdown, markdownBlocks } from '../web/markdown'
import { contextFiles, mapLinks, sessionParts, unwrap } from '../web/records.js'
import type readerStyles from '../web/components/reader.module.css'

test('CSS module types expose local classes and exclude global selectors', () => {
  expectTypeOf<typeof readerStyles>().toHaveProperty('location').toBeString()
  expectTypeOf<typeof readerStyles>().not.toHaveProperty('detail-nav')
})

test('the board and case editor use the same checkbox states and preserve line positions', () => {
  expect(criteria('First\r\n\r\n- [x] Second\r\n[ ] Third')).toEqual([
    { index: 0, text: 'First', prefix: '', done: false },
    { index: 2, text: 'Second', prefix: '- ', done: true },
    { index: 3, text: 'Third', prefix: '', done: false },
  ])
})

test('instruction previews match startup and every requested guide section without reading records or logging tool use', async () => {
  const guide = TOOLS.find(tool => tool.name === 'shift_guide')!
  for (const docs of ['sources = ["docs"]', 'sources = []']) {
    const project = await memoryProject(
      started({
        '/p/.shift/settings.toml': `schema_version = 4\nknowledge = "split"\n[docs]\n${docs}`,
        '/p/.shift/decisions': 'Private decision',
      }),
    )
    expect(project.problem).toBeNull()
    const before = new Map(project.files)
    const preview = instructionPreview(project)
    expect(project.files).toEqual(before)
    expect(JSON.stringify(preview)).not.toContain('Private decision')
    expect(preview.guides.map(row => row.section)).toEqual([...GUIDE_SECTIONS])
    for (const level of [1, 2] as const) {
      expect(preview.main[level]).toEqual(sessionDoctrine(project.settings, level).doctrine)
      expect(preview.main[level]).toContain('`decisions`')
      const intro = await guide.run(
        {},
        { project: async () => project, role: 'main', level, loaded: async () => null, status: async () => '' },
      )
      expect(intro).toEqual({ result: unwrap(preview.main[level]) })
      for (const { section, text } of preview.guides) {
        const reply = await guide.run(
          { section },
          {
            project: async () => project,
            role: 'main',
            level,
            loaded: async () => null,
            status: async () => '',
          },
        )
        expect(reply).toEqual({ result: typeof text === 'string' ? text : text[level] })
      }
    }
    for (const access of ['context', 'read', 'edit'] as const) {
      const worker = await readWorkerContext(project, undefined, { tools: access !== 'context', editShared: access === 'edit' })
      if (!worker) throw Error('Missing worker context')
      expect(preview.worker[access]).toEqual(worker.observation.doctrine)
      const report = await contextSizes(project, { role: 'worker', workerProfile: access })
      const size = report.included[0]?.children?.find(row => row.kind === 'doctrine')
      expect(size?.characters).toBe(Array.from(worker.observation.doctrine).length)
      if (access === 'read') expect((await contextSizes(project, { role: 'worker' })).total).toBe(report.total)
    }
  }
})

test('prepared context separates whole files and preserves examples inside them', () => {
  const sample = '<file path="example.md">\nExample\n</file>'
  const body = `# Guide\n\n${sample}`
  const files = `<file path="guide.md">\n${body}\n</file>\n\n<file path="empty.md">\n\n</file>`
  const expected = [
    { path: 'guide.md', text: body },
    { path: 'empty.md', text: '' },
  ]
  expect(contextFiles(files)).toEqual(expected)
  const named = '<shift-record name="map">\n' + body + '\n</shift-record>'
  expect(contextFiles(named + '\n\n' + files)).toEqual([{ path: 'map', text: body }, ...expected])
  expect(contextFiles(named.replace('</shift-record>', '</file>'))).toEqual([])
  const counts = 'Cases · To Do 3 · Hold 2 · In Progress 1 | Idea groups 4'
  const parts = sessionParts(`<shift note="loaded">\n\n${files}\n\n</shift>\n\n<shift note="${counts}"/>`)
  expect(contextFiles(parts.block)).toEqual(expected)
  expect(parts.counts).toBe(counts)
  expect(contextFiles(`<shift note="loaded">\n\n${files}\n\n</shift>`.replaceAll('\n', '\r\n'))).toEqual(expected)
  expect(contextFiles(`Introduction\n${files}`)).toEqual([])
  expect(contextFiles(`${files}\nAfterword`)).toEqual([])
  expect(contextFiles(files.slice(0, -1))).toEqual([])
})

test('contents lists remain editable between protected comments', () => {
  const contents = '<!-- toc -->\r\n- Overview\r\n  - Details\r\n<!-- /toc -->'
  const example = ['```md', contents, '```'].join('\r\n')
  const source = [example, contents, 'After'].join('\r\n\r\n')
  const editable = (input: string) =>
    markdownBlocks(input)
      .filter(block => !block.protectedSource)
      .map(block => input.slice(block.start, block.end))
  expect(editable(source)).toEqual([example, '- Overview\r\n  - Details', 'After'])
  expect(editable('<!-- toc -->\n- Incomplete')).toEqual(['- Incomplete'])
})

test('only the live map supplies document and section links', () => {
  const start = '<!-- shift:docs — generated -->',
    end = '<!-- /shift:docs -->'
  const lines = [
    '```',
    start,
    '- `example.md`',
    end,
    '```',
    start,
    '- `docs/main.md` — Guide',
    '',
    '  - Setup\\',
    '    How to start.',
    '  - Tests',
    end,
    '- `other.md`',
  ]
  const links = mapLinks(lines.join('\n')).filter(item => item.path)
  expect(links.map(({ path, section }) => [path, section])).toEqual([
    ['docs/main.md', undefined],
    ['docs/main.md', 'Setup'],
    ['docs/main.md', 'Tests'],
  ])
})

test('session targets follow visible file numbers without publishing hidden headings', () => {
  const text = ['<!-- shift:docs — Shadow Docs -->', '## Documents', '- 8 `run.md`', '- 9 `other.md`', '<!-- /shift:docs -->'].join('\n')
  const targets = sessionTargets(text, {
    'docs/run.md': { stamp: '1', addressVersion: [8, 1] },
    'folded.md': { stamp: '1', addressVersion: [7, 1] },
  })
  expect(Object.values(targets)).toEqual([{ path: 'docs/run.md', label: 'run.md', address: '8' }])
  expect(mapLinks(text, {}, targets).filter(row => row.path)).toHaveLength(1)
})

test('session pins link to the source passage without issuing a heading address', () => {
  const text = [
    '<!-- shift:docs — Shadow Docs -->',
    '## Pinned',
    '- From `docs/rules.md` · Essential',
    '    · Quote',
    '## Documents',
    '- 2 `rules.md`',
    '<!-- /shift:docs -->',
  ].join('\n')
  const targets = sessionTargets(text, {
    'docs/rules.md': {
      stamp: '1',
      addressVersion: [2, 1],
      hints: { description: '', sections: [], pins: [{ section: 'Essential', text: 'Quote', virtual: true }] },
    },
  })
  expect(mapLinks(text, {}, targets)[2]).toMatchObject({ section: 'Essential', path: 'docs/rules.md' })
  expect(targets[2]?.address).toBeUndefined()
})

test('a public quote opens only a unique section that actually contains it', () => {
  const path = 'docs/rules.md'
  for (const [boundary, expected] of [
    ['##\tEssential ##', 'Essential'],
    ['# B', undefined],
    ['##', undefined],
    ['## Old', undefined],
  ] as const) {
    const source = '# A\n## Old\nPrevious\n' + boundary + '\n> [!IMPORTANT]\n> New'
    const shape = shadowShape(source, true)
    const item = { path, entry: '- `docs/rules.md`', pins: shape.pins, description: 'missing' as const }
    const plan = fitDocuments({ full: '', items: [item], limit: 1024 }, text => text.length)
    const text = ['<!-- shift:docs — Shadow Docs -->', plan.text, '<!-- /shift:docs -->'].join('\n')
    const targets = sessionTargets(text, { [path]: { stamp: '1', shape } })
    const quote = mapLinks(text, {}, targets).find(row => row.line.startsWith('- From '))
    expect(quote?.path).toBe(path)
    expect(quote?.section).toBe(expected)
    if (quote?.section) {
      const { first, after } = sectionRange(source, quote.section, true)
      expect(source.split('\n').slice(first, after)).toContain('> New')
    }
  }
})

test('a status edit omits values normalized by the browser and preserves explicit clears', () => {
  const draft = startDraft(
    {
      ...startDraft(null, 'To Do').values,
      id: 'CASE-1',
      revision: 1,
      comments: [],
      archived: false,
      source: 'first\r\nsecond',
      title: 'Case',
      summary: 'done',
    },
    'Hold',
  )
  expect(draft.values.source).toBe('first\nsecond')
  draft.values.status = 'Done'
  draft.values.summary = ''
  expect(changedFields(draft)).toEqual({ status: 'Done', summary: '' })
  const fresh = startDraft(null, 'Hold')
  expect(changedFields(fresh)).toEqual({ ...fresh.values, status: 'Hold' })
})

test('both interfaces have the same labels and interpolation slots', () => {
  const slots = (s: string) => s.match(/\{\{\w+\}\}/g)?.sort()
  const expected = new Set(Object.keys(en))
  for (const key of Object.keys(en) as (keyof typeof en)[]) {
    expect(slots(ru[key])).toEqual(slots(en[key]))
    if (!key.endsWith('_one')) continue
    const stem = key.slice(0, -4)
    for (const category of new Intl.PluralRules('ru').resolvedOptions().pluralCategories) {
      const form = stem + '_' + category
      expected.add(form)
      expect(slots(ru[form as keyof typeof ru])).toEqual(slots(en[key]))
    }
  }
  expect(Object.keys(ru).sort()).toEqual([...expected].sort())
})

test('Markdown renders GFM without raw HTML, executable links or image requests', () => {
  const text = [
    '---',
    'description: hidden',
    '---',
    '## Guide',
    '<!-- shift:summary hidden -->',
    '',
    '|Header|B|',
    '|---|---|',
    '|a|b|',
    '',
    '- [x] check',
    '',
    '<script>bad()</script>',
    '',
    '![alt](https://example.org/image) [unsafe](javascript:alert) [bad](//external.example) [doc](../a.md#b) [away](https://example.com)',
    'CASE-1 `CASE-2` [CASE-3](https://example.com/x)',
    '',
    '```',
    'CASE-4',
    '```',
  ].join('\n')
  const rendered = markdown(text, true)
  const tags: string[] = [],
    hrefs: unknown[] = []
  visit(rendered, 'element', node => {
    tags.push(node.tagName)
    if (node.properties.href) hrefs.push(node.properties.href)
    if (node.tagName === 'input') expect(node.properties.disabled).toBe(true)
  })
  expect(tags).toContain('table')
  expect(tags).toContain('input')
  expect(tags).not.toContain('script')
  expect(tags).not.toContain('img')
  expect(hrefs).toEqual(['../a.md#b', 'https://example.com', '#CASE-1', '#CASE-2', 'https://example.com/x'])
  expect(JSON.stringify(rendered)).not.toContain('hidden')
  expect(JSON.stringify(markdown('CASE-1'))).not.toContain('#CASE-1')
})

test('criteria keep their own check state and untouched CLI lines when reordered or toggled', () => {
  const source = '* [X] First\n\nSecond\n- [ ] Last\n'
  const { initial, serialize } = caseList('criteria', source)
  expect(serialize(initial)).toBe(source)
  expect(serialize(initial.map(item => (item.id === 1 ? { ...item, done: true } : item)))).toBe('* [X] First\n\n[x] Second\n- [ ] Last\n')
  expect(serialize(initial.toReversed())).toBe('- [ ] Last\n\nSecond\n* [X] First\n')
  expect(serialize([])).toBe('')
})

test('decision rows keep paragraphs and nested lists together across Markdown round trips', () => {
  const legacy = 'Intro\n\n- Example\n- Another'
  const { initial, serialize } = caseList('decision', legacy)
  expect(initial.map(row => row.text)).toEqual([legacy])
  expect(serialize(initial)).toBe(legacy)
  const rows = [...initial, { id: 1, text: 'Second\n\nMore', done: false }]
  expect(caseList('decision', serialize(rows)).initial).toEqual(rows)
  const numbered = caseList('decision', '1. One\n   - Inner\n2. Two')
  expect(numbered.initial.map(row => row.text)).toEqual(['One\n- Inner', 'Two'])
  expect(numbered.serialize(numbered.initial.toReversed())).toBe('- Two\n- One\n  - Inner')
  expect(serialize([])).toBe('')
})

test('editing a neighboring decision preserves indented code, tabs and legacy prose', () => {
  for (const raw of ['-     **literal**', '- \t    literal', '1.     **literal**']) {
    const list = caseList('decision', `${raw}\n- Old`)
    const rows = list.initial.map(item => (item.id === 1 ? { ...item, text: 'New' } : item))
    expect(list.serialize(rows)).toBe(`${raw}\n- New`)
    expect(list.serialize([...rows, { id: 2, text: 'More', done: false }])).toBe(`${raw}\n- New\n- More`)
  }
  const legacy = caseList('decision', 'Notes\n\n- nested\n')
  const rows = [...legacy.initial, { id: 1, text: 'Next', done: false }]
  expect(caseList('decision', legacy.serialize(rows)).initial).toEqual(rows)
})

test('owner categories share groups, keep task references and clear the final rule', () => {
  const source = '# Owner\r\n\r\n## Policy\r\n\r\n- One\r\n  [tasks CASE-1] · Permanent\r\n- Two\r\n  Until done\r\n'
  const temporary = decisionPage(source, 'temporary')
  expect(temporary).toBe('## Policy\n\n- Two  \n  done')
  expect(saveDecisionPage(source, 'temporary', temporary ?? '')).toBe(source)
  const renamed = saveDecisionPage(source, 'permanent', '## New\n\n- [tasks CASE-1] · Changed')
  expect(decisionPage(renamed, 'temporary')).toBe(temporary)
  expect(renamed).toContain('## New\r\n\r\n- Changed\r\n  [tasks CASE-1] · Permanent')
  const rest = saveDecisionPage(renamed, 'permanent', '')
  expect(rest).not.toContain('## New')
  expect(saveDecisionPage(rest, 'temporary', '')).toBe('# Owner\r\n\r\nnone\r\n')
})

test('owner edits preserve the order of groups, skip legacy records and require an end condition', () => {
  const first = addDecision('none', 'permanent', 'A', 'Keep')
  const second = addDecision(first, 'temporary', 'A', 'Temporary', 'done')
  const third = addDecision(second, 'permanent', 'B', 'Other')
  const next = '## B\n\n- Other\n\n## A\n\n- Updated'
  const result = saveDecisionPage(third, 'permanent', next)
  expect(decisionPage(result, 'permanent')).toBe(next)
  expect(decisionPage(result, 'temporary')).toBe('## A\n\n- Temporary  \n  done')
  expect(decisionPage('Free text', 'permanent')).toBeNull()
  expect(() => saveDecisionPage('Free text', 'temporary', '')).toThrow('Convert')
  expect(() => addDecision('none', 'temporary', 'A', 'Missing')).toThrow('end condition')
  expect(() => addDecision('none', 'permanent', 'A', 'Keep', 'extra')).toThrow('Only temporary')
  expect(() => addDecision('none', 'permanent', 'A\n- Another', 'Keep')).toThrow('single-line')
})

test('mixed permanent recipients need explicit reassignment and temporary changes leave them intact', () => {
  const s = '## Legacy\n\n- First\n  Permanent main\n- Second\n  Permanent worker'
  expect(saveDecisionPage(s, 'permanent', decisionPage(s, 'permanent') ?? '')).toBe(s)
  expect(() => addDecision(s, 'permanent', 'Legacy', 'New')).toThrow('Mixed recipients')
  expect(addDecision(s, 'temporary', 'Legacy', 'Short', 'done')).toStartWith(s)
  expect(addDecision(s, 'permanent', 'Legacy', undefined, undefined, 'worker')).toBe(s.replace('main', 'worker'))
})

test('a private pin stays a section target while imported quote labels remain plain text', () => {
  const path = 'docs/manual.txt'
  const map = renderMap(
    [
      {
        path,
        description: null,
        sections: [],
        pins: [
          { section: 'Legacy', text: 'Old block' },
          { section: 'Recovery', text: 'Restore once.', virtual: true },
        ],
      },
    ],
    { ...DEFAULT_SETTINGS.docs, sources: ['docs'] },
  )
  expect(mapLinks(map).filter(row => row.section)).toEqual([expect.objectContaining({ path, section: 'Recovery' })])
})

test('human map labels keep targets and passage titles without reviving ordinary summaries', () => {
  const path = 'docs/guide.md'
  const shape = shadowShape('# Auth\n## Users\nDetails\n### Refresh\n## Devices\n### Refresh\n# Auth → Literal')
  const hints = {
    description: '',
    sections: [
      { title: 'Auth → Users → Refresh', summary: 'Renew user credentials.' },
      { title: 'Auth → Passage', first: 2, after: 3, summary: 'Read carefully.' },
    ],
  }
  const map = renderMap([{ path, description: null, sections: shadowSections(shape, hints), pins: [] }], {
    ...DEFAULT_SETTINGS.docs,
    sources: ['docs'],
  }).replace('Renew user credentials.', 'Renew user credentials.\n    ↳ runbook-help.md → Next')
  const rows = mapLinks(map, mapLabels(map, { [path]: { stamp: '1', shape, hints } }))
  expect(rows.filter(r => r.section).map(r => r.line)).toEqual([
    '  - Auth',
    '    - Users',
    '      - Auth → Passage\\',
    '      - Refresh',
    '    - Devices',
    '      - Refresh',
    '  - Auth → Literal',
  ])
  expect(rows.filter(r => r.label === 'Refresh').map(r => r.section)).toEqual(['Auth → Users → Refresh', 'Auth → Devices → Refresh'])
  expect(map).not.toContain('Renew user credentials.')
  expect(map).toContain('Read carefully.')
})

test('old labels on ordinary headings cannot reappear as notes or reviews', () => {
  const hints = { description: '', sections: [{ title: 'Start', summary: 'Old advice' }], reviews: [{ title: 'Gone', reason: 'missing' }] }
  expect(marginNotes('## Start', true, hints)).toEqual([])
})

test('an unnamed boundary ends passage nesting and a trailing backslash stays in the heading path', () => {
  const path = 'docs/manual.md'
  const shape = shadowShape('# Guide\n## C:\\\n### Setup\n#\nNotes')
  const hints = {
    description: '',
    sections: [
      { title: 'Guide → C:\\ → Setup', summary: 'pinned:' },
      { title: 'Recovery', summary: 'Check this.', first: 4, after: 5 },
    ],
  }
  const map = renderMap([{ path, description: null, sections: shadowSections(shape, hints), pins: [] }], {
    ...DEFAULT_SETTINGS.docs,
    sources: ['docs'],
  })
  const rows = mapLinks(map, mapLabels(map, { [path]: { stamp: '1', shape, hints } }))
  expect(rows.filter(r => r.section).map(r => [r.line, r.section])).toEqual([
    ['  - Guide', 'Guide'],
    ['    - C:\\', 'Guide → C:\\'],
    ['      - Setup', 'Guide → C:\\ → Setup'],
    ['  - Recovery\\', 'Recovery'],
  ])
})

test('a knowledge link after a single backslash heading keeps that target and its children', () => {
  const path = 'docs/guide.md'
  const shape = shadowShape('## \\\n### Setup')
  const map = renderMap([{ path, description: null, sections: shadowSections(shape), pins: [] }], {
    ...DEFAULT_SETTINGS.docs,
    sources: ['docs'],
  }).replace('  - \\\n', '  - \\\n    ↳ runbook-help.md → Next\n')
  const rows = mapLinks(map, mapLabels(map, { [path]: { stamp: '1', shape } }))
  expect(rows.filter(row => row.section).map(row => [row.section, row.line])).toEqual([
    ['\\', '  - \\'],
    ['\\ → Setup', '    - Setup'],
  ])
})

test('named passages follow source order under repeated parents and keep literal arrows', () => {
  const text = '# Guide\n## Settings\n### Read\nText\nMore\n## Other\n### Settings\n#### Read\nOther'
  const hints = {
    description: '',
    sections: [
      { title: 'Last', first: 8, after: 9, summary: 'Other' },
      { title: 'A → B', first: 3, after: 4, summary: 'One' },
      { title: 'Next', first: 4, after: 5, summary: 'Two' },
    ],
  }
  const rows = marginNotes(text, true, hints)
  expect(rows.map(r => [r.label, r.depth, r.headings])).toEqual([
    ['A → B', 2, ['Settings', 'Read']],
    ['Next', 2, []],
    ['Last', 3, ['Other', 'Settings', 'Read']],
  ])
  const part = marginNotes(text, true, hints, { first: 4, after: 9 })
  expect(part[0]!.parents).toEqual(['Guide', 'Settings', 'Read'])
  expect(part[0]!.headings).toEqual(['Settings', 'Read'])
})

test('a single annotated branch is not necessarily the file title', () => {
  const hints = {
    description: '',
    sections: [
      { title: 'Intro', first: 1, after: 2, summary: 'Open' },
      { title: 'Final', first: 2, after: 3, summary: 'Commit' },
    ],
  }
  for (const text of ['## Settings\nRead\nSave\n## Other', '# Settings\nRead\nSave\n# Other'])
    expect(marginNotes(text, true, hints).map(row => [row.depth, row.headings])).toEqual([
      [1, ['Settings']],
      [1, []],
    ])
})

test('margin notes use exact file lines, including excerpt offsets, repeated titles, pins and ambiguous reviews', () => {
  const source = ['# A', '## Repeat', 'Intro', '# B', '## Repeat', 'Start', 'End', '## Same', '## Same'].join('\r\n')
  const hints = {
    description: 'About',
    sections: [
      { title: 'Second part', first: 4, after: 5, summary: 'Second' },
      { title: 'Quote', first: 5, after: 7, pin: true, summary: '' },
      { title: 'First part', first: 1, after: 2, summary: 'First' },
    ],
    reviews: [
      { title: 'B → Same', virtual: true, reason: 'ambiguous' },
      { title: 'Gone', reason: 'changed', virtual: true, candidate: { first: 2, after: 3 } },
    ],
  }
  const rows = marginNotes(source, true, hints)
  const locate = noteOffsets(source, 0)
  expect(rows.map(row => [row.label, row.first])).toEqual([
    ['First part', 1],
    ['Second part', 4],
    ['Quote', 5],
    ['B → Same', undefined],
    ['Gone', undefined],
  ])
  expect(locate(rows[4]!)).toBeUndefined()
  const preview = locate(rows[4]!, 'preview')!
  expect(source.slice(preview.start, preview.end)).toBe('Intro')
  expect(locate(rows[3]!)).toBeUndefined()
  expect(locate(rows[3]!, 'preview')).toBeUndefined()
  const part = marginNotes(source, true, hints, { first: 4, after: 7 })
  expect(part.map(row => row.hint?.summary)).toEqual(['Second', ''])
  const fragment = '## Repeat\r\nStart\r\nEnd'
  const offsets = noteOffsets(fragment, 4)
  expect(offsets(part[0]!)).toEqual({ start: 0, end: 9 })
  expect(fragment.slice(offsets(part[1]!)!.start, offsets(part[1]!)!.end)).toBe('Start\r\nEnd')
  expect(marginNotes(source, true, hints, { first: 4, after: 6 })).toHaveLength(1)
})

test('verified ranges keep a visible target when the last line is trimmed from an excerpt', () => {
  const source = '# H\nText\n\n# K'
  const hints = { description: '', sections: [{ title: 'Fragment', first: 1, after: 3, summary: 'Read here' }] }
  const row = marginNotes(source, true, hints)[0]!
  expect(noteOffsets(source, 0)(row)).toEqual({ start: 4, end: 9 })
  expect(noteOffsets('# H\nText', 0, 3)(row)).toEqual({ start: 4, end: 8 })
  expect(noteOffsets('Text', 1, 3)(row)).toEqual({ start: 0, end: 4 })
  expect(noteOffsets('Text', 1, 2)(row)).toBeUndefined()
})

test('knowledge first leaves later document addresses clickable and manual paths as plain labels', async () => {
  const text = [
    '<!-- shift:docs — Shadow Docs -->',
    '## Annotations',
    '- #2 Example',
    '## Documents with descriptions',
    '- 1 `first.md` — Guide',
    '### Manual entries',
    '- Path `src/app.ts` — Entry point',
    '## Assets with descriptions',
    '- Folder `docs/icons/` — Icons',
    '## Documents without descriptions',
    '- 3 `last.txt`',
    '<!-- /shift:docs -->',
  ].join('\n')
  const targets = sessionTargets(text, {
    'docs/first.md': { stamp: '1', addressVersion: [1, 1] },
    'docs/last.txt': { stamp: '2', addressVersion: [3, 1] },
  })
  const links = mapLinks(text, {}, targets).filter(row => row.path)
  expect(links.map(row => [row.address, row.path])).toEqual([
    [undefined, '.shift/annotations/2.md'],
    ['1', 'docs/first.md'],
    ['3', 'docs/last.txt'],
  ])
})
