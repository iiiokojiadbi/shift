import { expect, test } from 'bun:test'
import { criteria } from '../criteria.mjs'
import { changedFields } from '../web/editor.js'
import { mapLinks } from '../web/records.js'

test('the board and case editor use the same checkbox states and preserve line positions', () => {
  expect(criteria('First\r\n\r\n- [x] Second\r\n[ ] Third')).toEqual([
    { index: 0, text: 'First', prefix: '', done: false },
    { index: 2, text: 'Second', prefix: '- ', done: true },
    { index: 3, text: 'Third', prefix: '', done: false },
  ])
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

test('a status edit omits values normalized by the browser and preserves explicit clears', () => {
  const initial = { source: 'first\nsecond', title: 'Case', status: 'To Do', summary: 'done' }
  const controls = { source: { value: initial.source }, title: { value: 'Case' }, status: { value: 'Done' }, summary: { value: '' } }
  expect(changedFields(controls, initial)).toEqual({ status: 'Done', summary: '' })
  expect(changedFields(controls, {})).toEqual({ ...initial, status: 'Done', summary: '' })
})
