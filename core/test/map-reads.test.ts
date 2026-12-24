import { expect, test } from 'bun:test'
import { addressRows, deliveredMap, type MapCursor, type MapUpdate, readMap } from '../src/context/map-reads'
import { MAP_END, MAP_START } from '../src/documents/map-format'

test('unpublished file numbers can change without exposing a folded entry', async () => {
  const map = (body: string) => [MAP_START, '## Documents', body, MAP_END].join('\n')
  const doc = (n: number) => '- ' + n + ' `docs/a.md`\n  - a Topic'
  const b = '- 2 `docs/b.md`'
  for (const shown of [b, b + '\n### Outside the startup budget\n- `docs/a.md`']) {
    let cursor: MapCursor | undefined = deliveredMap(map(shown), '## Documents\n' + doc(1) + '\n' + b)
    const update: MapUpdate = async change => {
      cursor = change(cursor)
    }
    const current = map(doc(3) + '\n' + b)
    expect(await addressRows(update)(current)).toBe('')
    expect(await readMap(current, update, false)).toContain('Map is up to date.')
    const before = cursor
    const removed = await readMap(map(b), update, false)
    expect(removed.includes('docs/a.md')).toBe(shown !== b)
    cursor = before
    expect(await addressRows(update, 'docs/a.md')(current)).toBe(doc(3))
    expect(await readMap(current, update, false, 'docs/a.md')).toBe(doc(3))
    expect(await readMap(current, update, false)).toBe('Map is up to date.')
  }
})

test('omitted standalone notes stay available on demand without a document budget', async () => {
  const marks = '- #1 One\n- #2 Two'
  const render = (text: string) => [MAP_START, '## Annotations', text, MAP_END].join('\n')
  let cursor: MapCursor | undefined = deliveredMap(render('- #1 One'), undefined, marks)
  const update: MapUpdate = async change => {
    cursor = change(cursor)
  }
  expect(await readMap(render(marks), update, false)).toContain('1 folded')
  expect(await readMap(render(marks), update, false, '*')).toBe('- #2 Two')
  expect(await readMap(render(marks), update, false)).toBe('Map is up to date.')
})

test('manual filenames do not consume a mark or the rules checkpoint', async () => {
  const map = (label: string) =>
    [
      MAP_START,
      '## Annotations',
      '- #1 Important',
      '## Documents with descriptions',
      '- Path `#1` — ' + label,
      '- Path `@rules` — Setting',
      MAP_END,
    ].join('\n')
  let cursor: MapCursor | undefined = deliveredMap(map('Path'))
  const update: MapUpdate = async change => {
    cursor = change(cursor)
  }
  expect(await readMap(map('Path'), update, false)).toBe('Map is up to date.')
  expect(await readMap(map('Changed'), update, false)).toBe('Updated\n- Path `#1` — Changed')
  expect(await readMap(map('Changed').replace('Important', 'Updated mark'), update, false)).toBe('Updated\n- #1 Updated mark')
})

test('a missing path does not acknowledge unrelated marks or the map rules', async () => {
  const map = [
    MAP_START,
    '## Annotations',
    '- #1 Unrelated',
    '- #2 Attached',
    '## Documents with descriptions',
    '- Path `#1` — File',
    '- Path `@rules` — File',
    MAP_END,
  ].join('\n')
  let cursor: MapCursor | undefined = deliveredMap('')
  const update: MapUpdate = async change => {
    cursor = change(cursor)
  }
  const places = new Map([['#2', ['#1']]])
  expect(await readMap(map, update, false, '#1', places)).toBe('- #2 Attached\n\n- Path `#1` — File')
  expect(await readMap(map, update, false, '@rules')).toBe('- Path `@rules` — File')
  const rest = await readMap(map, update, false)
  expect(rest).toContain('#1 Unrelated')
  expect(rest).toContain(MAP_START)
  expect(rest).not.toContain('Attached')
})
