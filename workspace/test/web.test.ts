import { expect, expectTypeOf, test } from 'bun:test'
import { visit } from 'unist-util-visit'
import { sessionDoctrine } from '../../core/src/context/instructions'
import { readWorkerContext } from '../../core/src/context/session'
import { contextSizes } from '../../core/src/context/sizes'
import { renderMap } from '../../core/src/documents/map-format'
import { shadowSections, shadowShape } from '../../core/src/documents/shadow'
import { DEFAULT_SETTINGS } from '../../core/src/project/settings'
import { GUIDE_SECTIONS } from '../../core/src/texts/tools'
import { TOOLS } from '../../core/src/tools/registry'
import { memoryProject, started } from '../../core/test/memory'
import { caseList } from '../case-list'
import { criteria } from '../criteria.mjs'
import { addDecision, decisionPage, saveDecisionPage } from '../decisions'
import { hintTree, mapLabels, marginNotes, noteOffsets, sessionTargets } from '../navigation'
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
  for (const docs of ['dirs = ["docs"]', 'dirs = []', 'dirs = []\nshadow = ["docs"]']) {
    const project = await memoryProject(
      started({
        '/p/.shift/settings.toml': `schema_version = 3\nknowledge = "split"\n[files]\nowner = "rules.md"\n[docs]\n${docs}`,
        '/p/rules.md': 'Private decision',
      }),
    )
    expect(project.problem).toBeNull()
    const before = new Map(project.files)
    const preview = instructionPreview(project)
    expect(project.files).toEqual(before)
    expect(JSON.stringify(preview)).not.toContain('Private decision')
    expect(preview.guides.map(row => row.section)).toEqual([...GUIDE_SECTIONS])
    for (const level of [1, 2, 3] as const) {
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

test('only a complete generated table of contents is locked, outside fenced examples', () => {
  const contents = '<!-- toc -->\r\n- Overview\r\n  - Details\r\n<!-- /toc -->'
  const example = ['```md', contents, '```'].join('\r\n')
  const source = [example, contents, 'After'].join('\r\n\r\n')
  const editable = (input: string, generated: boolean) =>
    markdownBlocks(input, generated)
      .filter(block => !block.protectedSource)
      .map(block => input.slice(block.start, block.end))
  expect(editable(source, true)).toEqual([example, 'After'])
  expect(editable(source, false)).toEqual([example, '- Overview\r\n  - Details', 'After'])
  expect(editable('<!-- toc -->\n- Incomplete', true)).toEqual(['- Incomplete'])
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

test('session links distinguish a literal backslash and a nested heading from an identical hint', async () => {
  const path = 'docs/run.md'
  const text = [
    '<!-- shift:docs — Shadow Docs -->',
    '## Documents',
    '- 8 `docs/run.md`',
    '  - a C:\\',
    '    - b Child',
    '    - ab2 Other\\',
    '    - b Child',
    '    - · Duplicate',
    '- 9 `other.md`',
    '  - a Check',
    '<!-- /shift:docs -->',
  ].join('\n')
  const snapshot = {
    [path]: { stamp: '1', addressVersion: [8, 1], hints: { description: '', sections: [{ title: 'C:\\ → Other', summary: '- b Child' }] } },
    'folded.md': { stamp: '1', addressVersion: [7, 1] },
  } satisfies Parameters<typeof sessionTargets>[1]
  const targets = await sessionTargets(text, snapshot, async () => [
    { path, id: '8a', title: 'C:\\' },
    { path, id: '8b', title: 'C:\\ → Child' },
    { path, id: '8ab2', title: 'C:\\ → Other' },
  ])
  const links = mapLinks(text, {}, {}, targets).filter(row => row.path)
  expect(links.map(row => [row.path, row.label, row.address, row.section])).toEqual([
    [path, path, '8', undefined],
    [path, 'a C:\\', '8a', 'C:\\'],
    [path, 'b Child', '8b', 'C:\\ → Child'],
    [path, 'ab2 Other', '8ab2', 'C:\\ → Other'],
  ])
  expect(JSON.stringify(targets)).not.toContain('folded.md')
  const folded = (next: string, owner?: string) =>
    sessionTargets(
      ['<!-- shift:docs — Shadow Docs -->', '- 8 `run.md`', '  - a C:\\\\', '    - b Child', next, '<!-- /shift:docs -->'].join('\n'),
      { [path]: { stamp: '1', addressVersion: [8, 1], hints: { description: '', sections: [{ title: 'C:\\', summary: '- b Child' }] } } },
      async () => [
        { path, id: '8a', title: 'C:\\' },
        { path, id: '8b', title: 'C:\\ → Child' },
        { path, id: '8c', title: 'C:\\ → Child → Deep' },
        { path, id: '8d', title: 'Passage', virtual: true },
      ],
      [path],
      owner ? new Map([[4, owner]]) : undefined,
    )
  const branch = await folded('      - c Deep')
  expect(branch[2]?.label).toBe('a C:\\')
  expect(branch[3]?.address).toBe('8b')
  expect((await folded('      - d Passage'))[3]?.address).toBe('8b')
  const link = '    ↳ traps:testing → Checks'
  expect((await folded(link, 'C:\\'))[3]).toBeUndefined()
  expect((await folded(link, 'C:\\ → Child'))[3]?.address).toBe('8b')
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
  expect(Object.keys(ru).sort()).toEqual(Object.keys(en).sort())
  const slots = (s: string) => s.match(/\{\{\w+\}\}/g)?.sort()
  for (const key of Object.keys(en) as (keyof typeof en)[]) expect(slots(ru[key])).toEqual(slots(en[key]))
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
    { ...DEFAULT_SETTINGS.docs, dirs: [], shadow: ['docs'] },
    [],
  )
  expect(mapLinks(map).filter(row => row.section)).toEqual([expect.objectContaining({ path, section: 'Recovery' })])
})

test('human map labels keep targets, passage titles, summaries and links under their headings', () => {
  const path = 'docs/guide.md'
  const shape = shadowShape('# Auth\n## Users\nDetails\n### Refresh\n## Devices\n### Refresh\n# Auth → Literal')
  const hints = {
    description: '',
    sections: [
      { title: 'Auth → Users → Refresh', summary: 'Renew user credentials.' },
      { title: 'Auth → Passage', first: 2, after: 3, summary: 'Read carefully.' },
    ],
  }
  const map = renderMap(
    [{ path, description: null, sections: shadowSections(shape, hints), pins: [] }],
    { ...DEFAULT_SETTINGS.docs, dirs: [], shadow: ['docs'] },
    [],
  ).replace('Renew user credentials.', 'Renew user credentials.\n    ↳ runbook-help.md → Next')
  const rows = mapLinks(map, mapLabels(map, { [path]: { stamp: '1', shape, hints } }))
  expect(rows.filter(r => r.section).map(r => r.line)).toEqual([
    '  - Auth',
    '    - Users',
    '      - Auth → Passage\\',
    '      - Refresh\\',
    '    - Devices',
    '      - Refresh',
    '  - Auth → Literal',
  ])
  expect(rows.filter(r => r.label === 'Refresh').map(r => r.section)).toEqual(['Auth → Users → Refresh', 'Auth → Devices → Refresh'])
  expect(rows.map(r => r.line).join('\n')).toContain('      - Refresh\\\n        Renew user credentials.\n        ↳ runbook-help.md → Next')
})

test('private hints follow heading order and leave unmatched or virtual paths intact', () => {
  const current = { title: 'Auth → Users → Refresh', summary: 'Renew.' }
  const virtual = { title: 'Other → Passage', first: 3, after: 4, summary: 'Details.' }
  const review = { title: 'Auth → Devices → Refresh', reason: 'changed' }
  const missing = { title: 'Missing → Old', reason: 'missing' }
  const nodes = hintTree('# Auth\n## Users\n### Refresh\nDetails\n## Skip\n## Devices\n### Refresh', true, {
    description: '',
    sections: [virtual, current],
    reviews: [missing, review],
  })
  expect(nodes.map(row => row.label)).toEqual(['Auth', 'Other → Passage', 'Missing → Old'])
  const topics = nodes[0]!.children
  expect(topics.map(row => row.label)).toEqual(['Users', 'Devices'])
  expect(topics[0]!.children[0]!.hint).toBe(current)
  expect(topics[1]!.children[0]!.review).toBe(review)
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
  const map = renderMap(
    [{ path, description: null, sections: shadowSections(shape, hints), pins: [] }],
    { ...DEFAULT_SETTINGS.docs, dirs: [], shadow: ['docs'] },
    [],
  )
  const rows = mapLinks(map, mapLabels(map, { [path]: { stamp: '1', shape, hints } }))
  expect(rows.filter(r => r.section).map(r => [r.line, r.section])).toEqual([
    ['  - Guide', 'Guide'],
    ['    - C:\\', 'Guide → C:\\'],
    ['      - Setup\\', 'Guide → C:\\ → Setup'],
    ['  - Recovery\\', 'Recovery'],
  ])
})

test('a knowledge link after a single backslash heading keeps that target and its children', () => {
  const path = 'docs/guide.md'
  const shape = shadowShape('## \\\n### Setup')
  const map = renderMap(
    [{ path, description: null, sections: shadowSections(shape), pins: [] }],
    { ...DEFAULT_SETTINGS.docs, dirs: [], shadow: ['docs'] },
    [],
  ).replace('  - \\\n', '  - \\\n    ↳ runbook-help.md → Next\n')
  const rows = mapLinks(map, mapLabels(map, { [path]: { stamp: '1', shape } }))
  expect(rows.filter(row => row.section).map(row => [row.section, row.line])).toEqual([
    ['\\', '  - \\'],
    ['\\ → Setup', '    - Setup'],
  ])
})

test('note cards introduce their own branches and missing parents appear once per branch', () => {
  const text = '# Guide\n## Settings\n### Read\nText\n### Save\n## Other\n### Settings\n#### Read\n#### Save'
  const hints = {
    description: '',
    sections: [
      { title: 'Guide → Settings', summary: 'Start' },
      { title: 'Guide → Settings → Read', summary: 'Open' },
      { title: 'A → B', first: 3, after: 4, summary: 'Passage' },
      { title: 'Guide → Settings → Save', summary: 'Commit' },
      { title: 'Guide → Other → Settings → Read', summary: 'Other read' },
    ],
    reviews: [
      { title: 'Guide → Other → Settings → Save', reason: 'changed' },
      { title: 'Missing → Save', reason: 'missing' },
    ],
  }
  const rows = marginNotes(text, true, hints)
  expect(rows.map(r => [r.label, r.depth, r.headings])).toEqual([
    ['Settings', 0, []],
    ['Read', 1, []],
    ['A → B', 0, []],
    ['Save', 1, ['Settings']],
    ['Read', 2, ['Other', 'Settings']],
    ['Save', 2, []],
    ['Missing → Save', 0, []],
  ])
  const excerpt = marginNotes(text, true, hints, { first: 2, after: 5 })
  expect(excerpt.map(row => row.headings)).toEqual([['Settings'], [], ['Settings']])
  expect(excerpt[0]!.parents).toEqual(['Guide', 'Settings'])
})

test('a single annotated branch is not necessarily the file title', () => {
  const hints = {
    description: '',
    sections: [
      { title: 'Settings → Read', summary: 'Open' },
      { title: 'Settings → Save', summary: 'Commit' },
    ],
  }
  for (const text of ['## Settings\n### Read\n### Save\n## Other', '# Settings\n## Read\n## Save\n# Other']) {
    const rows = marginNotes(text, true, hints)
    expect(rows.map(row => [row.depth, row.headings])).toEqual([
      [1, ['Settings']],
      [1, []],
    ])
  }
})

test('margin notes use exact file lines, including excerpt offsets, repeated titles, pins and ambiguous reviews', () => {
  const source = ['# A', '## Repeat', 'Intro', '# B', '## Repeat', 'Start', 'End', '## Same', '## Same'].join('\r\n')
  const hints = {
    description: 'About',
    sections: [
      { title: 'B → Repeat', summary: 'Second' },
      { title: 'Quote', first: 5, after: 7, pin: true, summary: '' },
      { title: 'A → Repeat', summary: 'First' },
    ],
    reviews: [
      { title: 'B → Same', reason: 'ambiguous' },
      { title: 'Gone', reason: 'changed', virtual: true, candidate: { first: 2, after: 3 } },
    ],
  }
  const rows = marginNotes(source, true, hints)
  const locate = noteOffsets(source, 0)
  expect(rows.map(row => [row.label, row.first])).toEqual([
    ['Repeat', 1],
    ['Repeat', 4],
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
    '## Knowledge',
    '- 2 `runbook:example`',
    '  - a Topic',
    '## Documents with descriptions',
    '- 1 `first.md` — Guide',
    '  - b Start',
    '### Manual entries',
    '- Path `src/app.ts` — Entry point',
    '## Assets with descriptions',
    '- Folder `docs/icons/` — Icons',
    '## Documents without descriptions',
    '- 3 `last.txt`',
    '<!-- /shift:docs -->',
  ].join('\n')
  const targets = await sessionTargets(
    text,
    { 'docs/first.md': { stamp: '1', addressVersion: [1, 1] }, 'docs/last.txt': { stamp: '2', addressVersion: [3, 1] } },
    async ids => {
      expect(ids).toEqual(['1b'])
      return [{ path: 'docs/first.md', id: '1b', title: 'Start' }]
    },
  )
  const links = mapLinks(text, {}, {}, targets).filter(row => row.path)
  expect(links.map(row => [row.address, row.path])).toEqual([
    ['2', '.shift/knowledge/runbook-example.md'],
    ['2a', '.shift/knowledge/runbook-example.md'],
    ['1', 'docs/first.md'],
    ['1b', 'docs/first.md'],
    ['3', 'docs/last.txt'],
  ])
})
