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

test('a shortened empty source list stays quiet until the configured scope changes', async () => {
  const scope = 'Shadow Docs maps `docs/`. No documents yet.'
  const full = '## Annotations\n- #1 Note\n\n## Documents\n\n' + scope
  const map = (body: string) => [MAP_START, '## Always', '* `rules.md`', body, MAP_END].join('\n')
  let cursor: MapCursor | undefined = deliveredMap(map('## Documents\nSee full map for sources.'), full, '- #1 Note')
  const update: MapUpdate = async change => {
    cursor = change(cursor)
  }
  expect(await readMap(map(full), update, false)).toStartWith('Map is up to date.\n1 folded')
  expect(await readMap(map(full), update, false, '*')).toBe('- #1 Note')
  expect(await readMap(map(full.replace('docs/', 'manual/')), update, false)).toContain('manual/')
})

test('omitted standalone notes stay available on demand without mapped documents', async () => {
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

test('equal-size asset replacements report membership changes once and keep only current gaps', async () => {
  const folder = 'docs/icons/'
  const group = '- Folder `docs/icons/` — Symbols · 150 SVG files'
  const files = (prefix: string) => Array.from({ length: 150 }, (_, i) => folder + prefix + i + '.svg')
  const old = files('old-')
  const current = files('new-')
  const line = (path: string) => '- File `' + path + '`'
  const render = (rows: string[]) => [MAP_START, group, ...rows.map(line), MAP_END].join('\n')
  let cursor: MapCursor | undefined = deliveredMap(render([]), undefined, old.map(line).join('\n'))
  const update: MapUpdate = async change => {
    cursor = change(cursor)
  }
  const read = (missing?: string) =>
    readMap(render(current), update, false, missing, undefined, new Map(current.map(path => [path, folder])))
  const delta = await read()
  expect(delta).toContain('Assets `docs/icons/` +150 -150')
  expect(delta).not.toMatch(/new-|old-/)
  expect(cursor?.missing).toEqual(current)
  expect(cursor?.unseen).toEqual(current)
  expect(await read()).toStartWith('Map is up to date.')
  expect(await read(current[0])).toBe(line(current[0]!))
  expect((await read(folder)).match(/new-/g)).toHaveLength(149)
  expect(await read()).toBe('Map is up to date.')
})

test('short asset lists stay explicit and unseen folders are never named on removal', async () => {
  const folder = 'd/'
  const render = (rows: string[]) => [MAP_START, ...rows, MAP_END].join('\n')
  let cursor: MapCursor | undefined = deliveredMap(render([]), undefined, '- Folder `private/` — Assets\n- File `private/item.jpg`')
  const update: MapUpdate = async change => {
    cursor = change(cursor)
  }
  const current = render(['- Folder `d/` — Assets', '- File `d/a`', '- File `d/b`', '- #1 · review Check colors'])
  const delta = await readMap(
    current,
    update,
    false,
    undefined,
    undefined,
    new Map([
      ['d/a', folder],
      ['d/b', folder],
    ]),
  )
  expect(delta).toContain('Added\n- File `d/a`')
  expect(delta).toContain('Added\n- File `d/b`')
  expect(delta).toContain('#1 · review Check colors')
  expect(delta).not.toContain('private')
  expect(await readMap(current, update, false)).toBe('Map is up to date.')
})

test('relative asset exceptions preserve distinct full keys and folder count changes', async () => {
  const render = (rows: string[]) => [MAP_START, '## Assets with descriptions', ...rows, MAP_END].join('\n')
  const folder = '- Folder `docs/a/` — Icons'
  const counts = '  2 assets · 1 individual · 1 covered by folder'
  const other = '- Folder `docs/b/` — More'
  const shown = render([folder, counts, '  - `dark/star.svg` — First', other, counts, '  - `star.svg` — Second'])
  const all = [
    folder,
    counts,
    '- File `docs/a/dark/star.svg` — First',
    '- File `docs/a/check.svg`',
    other,
    counts,
    '- File `docs/b/star.svg` — Second',
    '- File `docs/b/check.svg`',
  ]
  let cursor: MapCursor | undefined = deliveredMap(shown, undefined, all.join('\n'))
  const update: MapUpdate = async change => {
    cursor = change(cursor)
  }
  expect(cursor.missing).toEqual(['docs/a/check.svg', 'docs/b/check.svg'])
  expect(await readMap(render(all), update, false)).toStartWith('Map is up to date.')
  const next = render(all)
    .replace('2 assets · 1 individual · 1 covered by folder', '3 assets · 1 individual · 2 covered by folder')
    .replace('First', 'Changed')
  const delta = await readMap(next, update, false)
  expect(delta).toContain('Updated\n' + folder + '\n  3 assets')
  expect(delta).toContain('Updated\n- File `docs/a/dark/star.svg` — Changed')
  expect(delta).not.toContain('docs/b/')
  expect(await readMap(next, update, false, 'docs/b/')).toBe('- File `docs/b/check.svg`')
})
