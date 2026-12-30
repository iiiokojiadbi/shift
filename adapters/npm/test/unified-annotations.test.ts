import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  attachSkills,
  changedRecords,
  contextSizes,
  docOutline,
  globalChatFolder,
  loadProject,
  type Project,
  sessionFiles,
  skillDelivery,
  type SkillFile,
  TOOLS,
} from '../../../core/src'
import { workerChanges } from '../../../core/src/context/changes'
import { deliveredMap, type MapCursor, type MapUpdate } from '../../../core/src/context/map-reads'
import { sessionSnapshot } from '../../../core/src/context/session'
import { readRecords } from '../../../core/src/project/store'
import { annotationGraph } from '../../../core/src/records/graph'
import { existingBinding, saveSources } from '../../../core/src/records/sources'
import { acceptShift } from '../../../core/src/shift/flows'
import { afterTurn, FRESH_LOOP, holdShift, type Loop } from '../../../core/src/shift/loop'
import { nativeContext, nativeShift } from '../../../core/src/shift/native'
import { prepareShift } from '../../../core/src/shift/preparation'
import { readDocuments } from '../../../core/src/tools/shift-read'
import { LETTER } from '../../../core/test/data'
import { nodeStore } from '../../../storage/node'
import { cleanup, isolateWorkspace, scratch } from './scratch'

const runtime = '../../../storage/archive.mjs'
const previous = process.env.XDG_STATE_HOME
beforeAll(async () => {
  await isolateWorkspace()
  process.env.XDG_STATE_HOME = await scratch('unified-state')
})
afterAll(async () => {
  if (previous === undefined) delete process.env.XDG_STATE_HOME
  else process.env.XDG_STATE_HOME = previous
  await cleanup()
})

async function request(root: string, fields: Record<string, unknown>) {
  const { archiveCall } = await import(runtime)
  return archiveCall(join(root, '.shift/history.db'), fields)
}

async function workspace(
  start = true,
  observe?: (input: Record<string, unknown>, response: string, root: string) => unknown,
  globalChat?: () => Promise<string | undefined>,
) {
  const root = await realpath(await scratch('unified'))
  const store = {
    ...nodeStore,
    globalChat,
    archive: async (dir: string, input: string) => {
      const fields = JSON.parse(input)
      const response = JSON.stringify(await request(dir, fields))
      await observe?.(fields, response, dir)
      return response
    },
  }
  const load = async (skills: SkillFile[] = [], actor = 'reader') => {
    const p = await loadProject(store, root, actor)
    await attachSkills(p, skills)
    return p
  }
  async function run(fields: Record<string, unknown>, skills: SkillFile[] = [], role: 'worker' | 'main' = 'main') {
    const name = fields.action === 'start' ? 'shift_start' : fields.action ? 'shift_record' : 'shift_read'
    const tool = TOOLS.find(item => item.name === name)!
    const out = await tool.run(name === 'shift_start' ? {} : fields, {
      project: () => load(skills),
      role,
      level: 1,
      loaded: async () => null,
      status: async () => '',
    })
    if ('deny' in out) throw Error(out.deny)
    return out.result
  }
  const save = async (fields: Record<string, unknown>, skills: SkillFile[] = []) => {
    const { revision } = JSON.parse(await run({ ...fields, action: 'prepare' }, skills))
    return JSON.parse(await run({ ...fields, action: 'annotate', revision }, skills))
  }
  if (start) await run({ action: 'start' })
  return { root, load, run, save }
}
async function map(p: Project) {
  return (await sessionFiles(p)).find(file => file.name === 'map')?.text ?? ''
}

test('a full rewrite must start from the revision the editor read, even when clearing text', async () => {
  const { run, root, save, load } = await workspace()
  await writeFile(join(root, 'guide.md'), '# Guide')
  const route = { path: 'guide.md', routeOnly: true }
  const note = await save({ annotation: 'new', replacement: 'A' })
  const edit = { action: 'prepare', annotation: note.id, replacement: 'A + C' }
  const ready = JSON.parse(await run({ ...edit, revision: note.revision }))
  const writer = TOOLS.find(tool => tool.name === 'shift_record')!
  const changed = await writer.run(
    { action: 'replace', name: note.id, revision: note.revision, lines: 'all', replacement: 'A + B' },
    { project: () => load([], 'editor'), role: 'worker', editShared: true },
  )
  expect(changed).toHaveProperty('result')
  for (const request of [edit, { ...edit, places: [route] }, { ...edit, replacement: '', places: [route] }]) {
    await expect(run(request)).rejects.toThrow('revision')
    await expect(run({ ...request, revision: note.revision })).rejects.toThrow('revision')
  }
  await expect(run({ ...edit, action: 'annotate', revision: ready.revision })).rejects.toThrow('changed')
  const linked = await save({ annotation: note.id, places: [route] })
  expect(await run({ name: note.id })).toContain('A + B')
  const merged = await save({ annotation: note.id, revision: linked.revision, replacement: 'A + B + C' })
  expect(await run({ name: note.id })).toContain('A + B + C')
  await save({ annotation: note.id, revision: merged.revision, replacement: '' })
  expect(await run({ annotation: note.id })).not.toContain('A + B + C')
})

test('a bind protects all sources from a stale read, including removals and changes outside the selected section', async () => {
  const { run, root, save, load } = await workspace()
  const a = { path: 'a.ts', symbol: 'a' }
  const b = { path: 'b.ts', symbol: 'b' }
  for (const { path, symbol } of [a, b]) await writeFile(join(root, path), 'export const ' + symbol + ' = 2')
  const note = await save({ annotation: 'new', replacement: '## Retry\nTwice\n## Skip\nNever', places: [a] })
  const bind = { action: 'bind', name: note.id, reason: 'Checked limit.', sources: [a] }
  const original = JSON.parse(await run({ ...bind, revision: note.revision }))
  const cached = await load()
  await cached.working!.headers()
  const latest = await save({ annotation: note.id, places: [b] })
  const read = () => run({ annotation: note.id })
  const both = await read()
  expect(both).toContain('b.ts')
  for (const sources of [[a], []]) {
    await expect(run({ ...bind, sources })).rejects.toThrow('revision')
    await expect(run({ ...bind, sources, revision: note.revision })).rejects.toThrow('revision')
    await expect(saveSources(cached, { path: '.shift/annotations/1.md', reason: bind.reason, sources }, note.revision)).rejects.toThrow(
      'changed',
    )
  }
  await expect(run({ ...bind, revision: original.revision })).rejects.toThrow('changed')
  expect(await read()).toBe(both)
  const section = { ...bind, section: 'Retry', revision: latest.revision }
  const draft = JSON.parse(await run(section))
  await run({ action: 'replace', name: note.id, revision: latest.revision, lines: '4', replacement: 'Only on Sunday.' })
  await expect(run(section)).rejects.toThrow('revision')
  await expect(run({ ...section, revision: draft.revision })).rejects.toThrow('changed')
  const revision = (await run({ name: note.id, numbered: true })).split('\n')[0]!
  const preview = JSON.parse(await run({ ...section, revision }))
  expect(preview.revision).toStartWith('s-')
  await writeFile(join(root, 'a.ts'), 'export const a = 5')
  await expect(run({ ...section, revision: preview.revision })).rejects.toThrow('changed')
  expect(await read()).toContain('b.ts')
})

test.each(['detach', 'bind'])('%s warns before the last supporting source disappears from a written claim', async method => {
  const { root, run, save } = await workspace()
  const source = { path: 'code.txt' }
  const route = { path: 'guide.txt', routeOnly: true }
  await writeFile(join(root, source.path), 'two')
  await writeFile(join(root, route.path), 'Guide')
  const note = await save({ annotation: 'new', replacement: 'Retry twice.', places: [source] })
  const edit = async (places: object[], confirm?: string) => {
    const revision = confirm ?? note.revision
    const request =
      method === 'detach'
        ? { action: confirm ? 'annotate' : 'prepare', annotation: note.id, revision, detach: [1], places }
        : { action: 'bind', name: note.id, revision, sources: places, reason: 'Update the check.' }
    return JSON.parse(await run(request))
  }
  expect((await edit([{ path: route.path }])).advice).toBeUndefined()
  expect((await edit([{ ...source, routeOnly: true }])).advice).toContain('last supporting source')
  expect((await edit([route])).advice).toContain('last supporting source')
  const clear = await edit([])
  expect(clear).not.toHaveProperty('lostEvidence')
  expect(clear.advice).toContain('no longer trigger a review')
  expect(await run({ name: note.id, sources: 'map' })).toStartWith('match')
  expect(await edit([], clear.revision)).not.toHaveProperty('advice')
  await writeFile(join(root, source.path), 'five')
  const text = await run({ name: note.id })
  expect(text).toEndWith('Retry twice.')
  expect(text).not.toMatch(/Unverified claims|Recheck sources/)
  expect(await run({ name: note.id, sources: 'map' })).toContain('No visible source binding')
  expect(await run({ sources: 'review' })).toContain('No matching')
})

test('a detach preview checks the final sources of each remaining section independently', async () => {
  const { root, run, save } = await workspace()
  const retry = { path: 'retry.txt', claim: 'Retry' }
  const skip = { path: 'skip.txt', claim: 'Skip' }
  for (const entry of [retry, skip]) await writeFile(join(root, entry.path), entry.claim)
  const note = await save({ annotation: 'new', replacement: '## Retry\nTwice.\n\n## Skip\nNever.', places: [retry, skip] })
  const places = await run({ annotation: note.id })
  const index = Number(places.match(/^(\d+)\. retry\.txt/m)![1])
  const advice = async (extra: object) =>
    JSON.parse(await run({ action: 'prepare', annotation: note.id, revision: note.revision, detach: [index], ...extra })).advice
  const warning = await advice({})
  expect(warning).toContain('Retry')
  expect(warning).not.toContain('Skip')
  expect(await advice({ places: [retry] })).toBeUndefined()
  expect(await advice({ replacement: '## Skip\nNever.' })).toBeUndefined()
  const both = await advice({ detach: [1, 2] })
  expect(both).toContain('Retry')
  expect(both).toContain('Skip')
  const nested = '## Skip\nNever.\n### Retry\nAlways.'
  const bothPaths = '## Retry\nTwice.\n' + nested
  expect(await advice({ replacement: bothPaths })).toContain('Retry')
  expect(await advice({ replacement: nested })).toBeUndefined()
  const clear = async (replacement: string) => {
    const revision = async () => (await run({ name: note.id, numbered: true })).split('\n')[0]
    await run({ action: 'replace', name: note.id, revision: await revision(), lines: 'all', replacement })
    const bind = { action: 'bind', name: note.id, section: retry.claim, sources: [], revision: await revision() }
    return JSON.parse(await run(bind)).advice
  }
  expect(await clear(bothPaths)).toContain('Retry')
  expect(await clear(nested)).toBeUndefined()
})

test('removing a navigation link or leaving an empty bookmark needs no evidence warning', async () => {
  const { root, run, save } = await workspace()
  const source = { path: 'a.txt' }
  const route = { path: 'b.txt', routeOnly: true }
  for (const entry of [source, route]) await writeFile(join(root, entry.path), 'file')
  for (const replacement of ['', 'A claim']) {
    const note = await save({ annotation: 'new', replacement, places: [source, route] })
    const prepare = { action: 'prepare', annotation: note.id, revision: note.revision }
    expect(JSON.parse(await run({ ...prepare, detach: [2] })).advice).toBeUndefined()
    expect(JSON.parse(await run({ ...prepare, replacement: '', detach: [1] })).advice).toBeUndefined()
    const bind = { action: 'bind', name: note.id, revision: note.revision, sources: [route], reason: 'Reading list.' }
    const { advice } = JSON.parse(await run(bind))
    if (replacement) expect(advice).toContain('last supporting source')
    else expect(advice).toBeUndefined()
  }
})

test('place counts use the same unit before and after editing several symbols in a file', async () => {
  const { root, run, save } = await workspace()
  const path = 'counters.ts'
  const places = Array.from({ length: 8 }, (_, i) => ({ path, symbol: 'counter' + i }))
  await writeFile(join(root, path), places.map(s => 'export const ' + s.symbol + ' = 1').join('\n'))
  const note = await save({ annotation: 'new', replacement: 'Counters', places: places.slice(0, 7) })
  const prepare = async (fields: object) =>
    JSON.parse(await run({ action: 'prepare', annotation: note.id, revision: note.revision, ...fields }))
  const remove = await prepare({ detach: [7] })
  expect(remove.places).toHaveLength(6)
  expect(remove.advice).toBeUndefined()
  expect((await prepare({ replacement: 'Check counters.' })).advice).toBeUndefined()
  expect((await prepare({ detach: [7], places: places.slice(7) })).advice).toBeUndefined()
  const reduced = await save({ annotation: note.id, revision: note.revision, detach: [6, 7] })
  expect((await prepare({ revision: reduced.revision, places: [places[7]] })).advice).toContain('5 → 6')
})

test('an exact note and selector outrank overlap and a shared route in either order', async () => {
  const { root, run, save } = await workspace()
  await writeFile(join(root, 'guide.md'), '# Checks')
  await writeFile(join(root, 'retry.ts'), 'export const retry = 2')
  const route = { path: 'guide.md', routeOnly: true }
  const symbol = { path: 'retry.ts', symbol: 'retry' }
  const preview = async (fields: object) => JSON.parse(await run({ action: 'prepare', annotation: 'new', ...fields })).advice
  await save({ annotation: 'new', replacement: 'Check later', places: [route] })
  expect(await preview({ replacement: 'Check later' })).toBeUndefined()
  expect(await preview({ places: [route] })).toBeUndefined()
  await save({ annotation: 'new', replacement: 'When should retries stop?', places: [symbol] })
  const spec = { annotation: 'new', replacement: 'How many retries?', places: [route, symbol] }
  const exact = await save(spec)
  for (const places of [spec.places, spec.places.toReversed()]) {
    const advice = await preview({ ...spec, places })
    expect(advice).toContain('Related mark ' + exact.id + ' (same text and place)')
    expect(advice.match(/Related mark/g)).toHaveLength(1)
  }
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nexclude=["guide.md"]\n')
  expect(await preview({ replacement: spec.replacement, places: [symbol] })).toContain('Related mark #2')
})

test('a related line route follows a unique move and skips a lost selection', async () => {
  const { root, run, save } = await workspace()
  const path = 'lines.txt'
  const body = 'First\nRetry only when the result is unknown.\nLast'
  await writeFile(join(root, path), body)
  const input = (lines: string) => ({ annotation: 'new', replacement: 'Retry', places: [{ path, lines, routeOnly: true }] })
  const advice = async (lines: string) => JSON.parse(await run({ action: 'prepare', ...input(lines) })).advice
  const note = await save(input('2'))
  expect(await advice('2-2')).toContain(note.id + ' (same text and place)')
  await writeFile(join(root, path), 'Heading\n' + body)
  expect(await advice('3')).toContain(note.id + ' (same text and place)')
  expect(await advice('2')).toBeUndefined()
  await writeFile(join(root, path), 'New\nOnly a different passage remains.\nEnd')
  expect(await advice('2')).toBeUndefined()
})

test('bookmarks share the response budget and defer to selected starting points', async () => {
  const { root, run, save } = await workspace()
  const path = 'places.ts'
  const routes = Array.from({ length: 11 }, (_, i) => ({ path, symbol: 'route' + i, routeOnly: true }))
  await writeFile(join(root, path), routes.map(s => 'export const ' + s.symbol + ' = 1').join('\n'))
  const bookmark = async (first: number, count: number, focus: number) => ({
    name: (await save({ annotation: 'new', places: routes.slice(first, first + count).map((s, i) => ({ ...s, focus: i >= focus })) })).id,
  })
  const plain = await bookmark(0, 3, 3)
  const late = await bookmark(3, 4, 3)
  const a = await bookmark(0, 3, 0)
  const b = await bookmark(7, 3, 0)
  const claim = await save({
    annotation: 'new',
    replacement: '## Check\nInspect the condition.',
    places: [{ path, symbol: 'route10', focus: true, claim: 'Check' }],
  })
  const selected = { name: claim.id, section: 'Check' }
  for (const reads of [
    [plain, selected],
    [selected, plain],
  ]) {
    const result = await run({ reads })
    expect(result).toContain('route10')
    expect(result.match(/places\.ts/g)).toHaveLength(3)
  }
  expect(await run(late)).toContain('route6')
  const batch = await run({ reads: [a, b] })
  expect(batch.match(/places\.ts/g)).toHaveLength(3)
  expect(batch).toContain('shift_read(name="' + b.name + '", sources="map")')
})

test('working bookmarks stay readable without competing with changed claims or lost routes', async () => {
  const { root, save, run, load } = await workspace()
  const path = 'guide.md'
  const contents = '# Guide\n' + Array.from({ length: 25 }, (_, i) => '## Topic ' + i + '\nHow to run.').join('\n')
  await writeFile(join(root, path), contents)
  for (let i = 0; i < 25; i++)
    await save({
      annotation: 'new',
      places: [{ path, section: 'Guide → Topic ' + i, routeOnly: true, note: 'Run the browser suite ' + i }],
    })
  const selection = { name: '#1' }
  const list = () => run({ sources: 'review' })
  const summary = async () => prepareShift(await load())
  expect(await list()).toContain('No matching')
  expect(await summary()).not.toContain('Start with #')
  expect(await summary()).not.toContain('25 unverified')
  expect(await map(await load())).toContain('Run the browser suite 0')
  const before = await changedRecords(await load(), null, 'other')
  for (const role of ['main', 'worker'] as const) {
    const plain = await run(selection, [], role)
    expect(plain).toContain('Run the browser suite 0')
    expect(plain).not.toMatch(/Unverified|Review sources|\[match\]/)
    expect(await run({ reads: [selection, { name: '#2' }] }, [], role)).toContain('Run the browser suite 1')
  }
  const code = 'retries.ts'
  await writeFile(join(root, code), 'export const retry = 2')
  const changed = await save({ annotation: 'new', replacement: 'Two retries.', places: [{ path: code, symbol: 'retry' }] })
  await writeFile(join(root, code), 'export const retry = 5')
  expect(await summary()).toContain('Start with ' + changed.id)
  expect(await list()).toContain('1 pending source check\n[review] shift_read(name="' + changed.id + '"')
  expect(await run({ annotation: 'review' })).toContain('1 annotation · 1 to review')
  await rm(join(root, path))
  const missing = await changedRecords(await load(), structuredClone(before.seen), 'other')
  expect(missing.body).toContain('Code routes unavailable')
  expect(await list()).toContain('26 pending source checks')
  expect(await run(selection)).toContain('Code route unavailable')
  expect(await summary()).toContain('Unavailable code routes: 25')
  await writeFile(join(root, path), contents)
  const recovered = await changedRecords(await load(), structuredClone(missing.seen), 'other')
  expect(recovered.body).toContain('Code routes are available again for 25 claims')
  expect(recovered.body).not.toMatch(/sources match again/i)
  expect(await list()).toContain('1 pending source check')
}, 15000)

test('review prioritizes changed evidence and broken routes before paging unverified text', async () => {
  const { root, save, run, load } = await workspace()
  await writeFile(join(root, 'guide.md'), '# Guide')
  const route = { path: 'guide.md', routeOnly: true }
  for (let i = 0; i < 24; i++) await save({ annotation: 'new', replacement: 'Unverified text ' + i, places: [route] })
  await writeFile(join(root, 'source.txt'), 'original')
  const changed = await save({ annotation: 'new', replacement: 'Check contents.', places: [{ path: 'source.txt' }] })
  await writeFile(join(root, 'link.txt'), 'a link')
  const lost = await save({ annotation: 'new', places: [{ path: 'link.txt', routeOnly: true }] })
  await rm(join(root, 'link.txt'))
  await writeFile(join(root, 'source.txt'), 'new')
  const first = await run({ sources: 'review' })
  const lead = first.split('[unverified]')[0]!
  expect(lead).toContain('[review] shift_read(name="' + changed.id + '"')
  expect(lead).toContain('[code route unavailable] shift_read(name="' + lost.id + '"')
  expect(await run({ sources: 'review' }, [], 'worker')).toBe(first)
  const focus = (await prepareShift(await load())).split('Start with ').at(-1)!.split(', ').slice(0, 2)
  expect(focus.sort()).toEqual([changed.id, lost.id])
  const next = first.match(/Next: .*sources="([^"]+)"/)![1]!
  const last = await run({ sources: next })
  expect(last).not.toContain('Next:')
  expect(new Set([...(first + last).matchAll(/name="(#\d+)"/g)].map(m => m[1])).size).toBe(26)
  await writeFile(join(root, 'source.txt'), 'original')
  await expect(run({ sources: next })).rejects.toThrow('changed')
  const cleared = await run({ sources: 'review', path: 'guide.md' })
  expect(cleared).toContain('24 pending source checks')
  expect(cleared).not.toContain('link.txt')
}, 15000)

test('a whole-note route does not question independent sections or grant evidence to plain text', async () => {
  const { root, run, save } = await workspace()
  await writeFile(join(root, 'guide.md'), '# Guide')
  await writeFile(join(root, 'check.ts'), 'export const skip = true\nexport const retry = 2')
  const places = [
    { path: 'check.ts', symbol: 'skip', claim: 'Tests → Skip' },
    { path: 'check.ts', symbol: 'retry', claim: 'Tests → Retry' },
  ]
  const { id: name } = await save({
    annotation: 'new',
    replacement: '# Tests\n## Skip\nIf unavailable.\n\n## Other\nCheck this too.\n\n## Retry\nTwice.\n\n',
    places,
  })
  const section = { name, section: 'Retry' }
  expect(await run({ name, sources: 'map' })).toContain('doc_outline(name="' + name + '")')
  expect(await run({ ...section, section: 'Tests → Retry', sources: 'map' })).toStartWith('match')
  const route = { path: 'guide.md', routeOnly: true }
  await save({ annotation: name, places: [route] })
  expect(await run({ name })).toContain('Unverified claims')
  expect(await run({ name, section: 'Other' })).toContain('Unverified claims')
  expect(await run({ name, sections: ['Skip', 'Other'] })).toContain('Unverified claims')
  expect(await run({ name, section: 'Tests' })).toContain('Unverified claims')
  expect(await run({ name, sections: ['Skip', 'Retry'] })).not.toContain('Unverified claims')
  expect(await run(section)).not.toContain('Unverified claims')
  await rm(join(root, 'guide.md'))
  expect(await run(section)).toContain('Code route unavailable')
  await writeFile(join(root, 'check.ts'), 'export const skip = true\nexport const retry = 5')
  expect(await run(section)).toContain('Recheck sources')
  expect(await run({ name, section: 'Skip' })).not.toContain('Recheck sources')
})

test('a skill place warns about narrower visibility before the first attachment', async () => {
  const { root, save, run } = await workspace()
  const file = join(root, 'skills/reader/SKILL.md')
  await mkdir(join(root, 'skills/reader'), { recursive: true })
  await writeFile(file, '# Reader\n## Check\nRead twice.')
  const skills: SkillFile[] = [{ name: 'reader', scope: 'project', file }]
  const { id: annotation } = await save({ annotation: 'new', replacement: 'A shared note' })
  const first = { annotation, places: [{ skill: 'reader', routeOnly: true }] }
  expect(JSON.parse(await run({ ...first, action: 'prepare' }, skills)).advice).toContain('entire annotation')
  await save(first, skills)
  await expect(run({ annotation })).rejects.toThrow('unavailable')
  const more = await run({ annotation, action: 'prepare', places: [{ skill: 'reader', section: 'Reader → Check' }] }, skills)
  expect(more).not.toContain('entire annotation')
})

test('a private sentence grows into a multi-claim article under the same ID', async () => {
  const { load, save, run, root } = await workspace()
  const note = await save({ annotation: 'new', replacement: 'TODO: check playback' })
  const body = [
    '# Playback',
    '## Decode',
    'Inspect the switch.',
    '## Cache',
    'Check the key.',
    '## Entry points',
    '- `unrelated.ts`',
    '<!-- shift:summary quoted example -->',
    '2026-12-02',
    'x'.repeat(1700),
    ...Array<string>(410).fill('paragraph'),
  ].join('\n')
  await run({ name: note.id, revision: note.revision, action: 'replace', lines: 'all', replacement: body })
  expect(await run({ name: note.id, section: 'Cache' })).toContain('Check the key.')
  expect((await annotationGraph(await load())).edges).toHaveLength(0)
  await writeFile(join(root, 'decoder.ts'), 'export function decode(){return true}')
  await writeFile(join(root, 'cache.ts'), 'export function key(){return 1}')
  await writeFile(join(root, 'guide.md'), '# Instructions\n\nFull explanation.')
  const places = [
    { path: 'guide.md', routeOnly: true, note: 'Check setup requirements' },
    { path: 'decoder.ts', symbol: 'decode', claim: 'Playback → Decode' },
    { path: 'cache.ts', symbol: 'key', claim: 'Playback → Cache' },
  ]
  const linked = await save({ annotation: note.id, places })
  const graph = await annotationGraph(await load(), { annotation: note.id })
  expect(graph.nodes).toHaveLength(4)
  expect(graph.edges).toHaveLength(3)
  expect(JSON.stringify(graph)).not.toMatch(/paragraph|unrelated|Inspect the switch/)
  expect((await map(await load())).match(/^- #1 /gm)).toHaveLength(1)
  for (const edge of graph.edges) {
    const opposite = JSON.parse(await run({ annotation: 'graph', source: edge.to }))
    expect(opposite.edges).toEqual([edge])
  }
  await writeFile(join(root, 'decoder.ts'), 'export function decode(){return false}')
  await writeFile(join(root, 'guide.md'), '# Rewritten')
  const now = await annotationGraph(await load())
  expect(now.edges.filter(edge => edge.check === 'review').map(edge => edge.claim)).toEqual(['Playback → Decode'])
  expect(now.edges.find(edge => !edge.evidence)?.state).toBe('route')
  expect(await map(await load())).toContain('#1 · review')
  await expect(run({ name: note.id, action: 'replace', revision: note.revision, lines: '2', replacement: 'Race' })).rejects.toThrow(
    'changed',
  )
  await run({ name: note.id, action: 'replace', revision: linked.revision, lines: '1', replacement: '# Renamed' })
  expect((await annotationGraph(await load())).edges.map(e => e.id)).toEqual(graph.edges.map(e => e.id))
  expect(await readFile(join(root, 'decoder.ts'), 'utf8')).toContain('false')
})

test.each(['bind', 'annotate'])('%s rejects equivalent ranges within one claim but keeps independent claims', async action => {
  const { save, run, root, load } = await workspace()
  await writeFile(join(root, 'range.txt'), 'Header\nRead once.\nTail')
  const a = { path: 'range.txt', lines: '2' }
  const b = { ...a, lines: '2-2' }
  const note = await save({ annotation: 'new', replacement: '## First\nA\n## Second\nB' })
  const prepare = (places: object[]) =>
    run(
      action === 'bind'
        ? { action: 'bind', name: note.id, revision: note.revision, section: 'First', sources: places, reason: 'Verified.' }
        : { action: 'prepare', annotation: note.id, places: places.map(t => ({ ...t, claim: 'First' })) },
    )
  await expect(prepare([a, b])).rejects.toThrow(/once|already selected/)
  await expect(prepare([b, { ...a, routeOnly: true }])).rejects.toThrow(/once|already selected/)
  expect((await annotationGraph(await load())).edges).toHaveLength(0)
  await save({
    annotation: note.id,
    places: [
      { ...a, claim: 'First' },
      { ...b, claim: 'Second' },
    ],
  })
  const graph = await annotationGraph(await load())
  expect(graph.edges).toHaveLength(2)
  expect(new Set(graph.edges.map(e => e.id)).size).toBe(2)
  expect(new Set(graph.edges.map(e => e.to)).size).toBe(1)
  if (action === 'annotate') await expect(prepare([b])).rejects.toThrow(/once|already selected/)
})

test('retaining a moved line and adding it again requires an explicit replacement', async () => {
  const { save, run, root, load } = await workspace()
  const body = 'Before\nImportant part.\nAfter'
  const path = 'moved.txt'
  await writeFile(join(root, path), body)
  const old = await save({ annotation: 'new', places: [{ path, lines: '2' }] })
  const prior = (await annotationGraph(await load())).edges[0]!
  await writeFile(join(root, path), 'New start\n' + body)
  const changes = { annotation: old.id, places: [{ path, lines: '3-3' }] }
  await expect(run({ action: 'prepare', ...changes })).rejects.toThrow(/once|already selected/)
  await save({ ...changes, detach: [1], revision: old.revision })
  expect((await annotationGraph(await load())).edges).toMatchObject([{ id: prior.id, to: prior.to }])
})

test('one source can support two notes and multiple claims independently across movement and deletion', async () => {
  const { load, save, run, root } = await workspace()
  const text = 'Before\nVerify the saved receipt here.\nAfter'
  const path = join(root, 'receipt.txt')
  await writeFile(path, text)
  const place = { path: 'receipt.txt', lines: '2' }
  const first = await save({ annotation: 'new', places: [place], replacement: 'A' })
  const other = await save({
    annotation: 'new',
    places: [
      { ...place, claim: 'Check A' },
      { ...place, claim: 'Check B' },
    ],
    replacement: '## Check A\nOne\n## Check B\nTwo',
  })
  const graph = await annotationGraph(await load())
  expect(graph.nodes).toHaveLength(3)
  expect(new Set(graph.edges.map(e => e.id)).size).toBe(3)
  const target = graph.edges[0]!.to
  expect((await annotationGraph(await load(), { place: target })).edges).toHaveLength(3)
  await writeFile(path, 'Header\n' + text)
  const binding = await existingBinding(await load(), '.shift/annotations/1.md')
  const checked = { ...binding, reason: 'Confirmed against the receipt.' }
  const { revision } = await saveSources(await load(), checked, first.revision)
  await saveSources(await load(), checked, revision)
  const moved = await annotationGraph(await load())
  expect(moved.edges.every(e => e.to === target)).toBe(true)
  expect(moved.edges.map(e => e.id)).toEqual(graph.edges.map(e => e.id))
  await rm(path)
  expect((await annotationGraph(await load())).edges.every(e => e.state === 'unavailable')).toBe(true)
  await writeFile(path, 'Header\n' + text)
  await run({ action: 'delete', annotation: other.id, revision: other.revision })
  const last = await annotationGraph(await load())
  expect(last.edges.map(e => e.from)).toEqual([first.id])
  expect(last.edges[0]?.to).toBe(target)
})

test('size reports group short annotation rows with their readable articles', async () => {
  const { save, load } = await workspace()
  await save({ annotation: 'new', replacement: 'Read the terminal markers.' })
  const sizes = await contextSizes(await load(), { details: true })
  const included = sizes.included
    .flatMap(row => row.children ?? [])
    .flatMap(row => row.children ?? [])
    .find(row => row.kind === 'map')
  const annotation = included?.children?.find(row => row.kind === 'annotations')?.children?.[0]
  expect(annotation?.path).toBe('.shift/annotations/1.md')
  expect(annotation?.characters).toBeGreaterThan(1)
  expect(JSON.stringify(sizes.outside)).toContain('.shift/annotations/1.md')
})

test('a client-confirmed skill has isolated global and local additions, even without a project', async () => {
  const skillRoot = await scratch('skill')
  const file = join(skillRoot, 'SKILL.md')
  const source = '# Tool\n## Loading\nWait twice.'
  await writeFile(file, source)
  const skill: SkillFile = { name: 'browser', scope: 'global', file }
  const a = await workspace(),
    b = await workspace(),
    none = await workspace(false)
  const fields = { action: 'global-note', file, input: { text: 'Observe the loading flag.', places: [{ section: 'Tool → Loading' }] } }
  const plan = await request(a.root, fields)
  const global = await request(a.root, { ...fields, revision: plan.revision })
  expect(global.id).toStartWith('G#')
  expect(await request(a.root, { ...fields, revision: plan.revision })).toEqual(global)
  const issue = await a.save(
    { annotation: 'new', places: [{ skill: 'browser', section: 'Tool → Loading' }], replacement: 'Local login instructions' },
    [skill],
  )
  const view = await a.load([skill])
  const baseline = await changedRecords(await a.load(), null, 'unknown')
  const during = await changedRecords(await a.load([skill]), baseline.seen, 'other')
  const next = await changedRecords(await a.load(), during.seen, 'other')
  expect(during.body).toBeNull()
  expect(next.body).toBeNull()
  const graph = await annotationGraph(view)
  expect(graph.nodes).toHaveLength(3)
  expect(graph.edges.map(e => e.scope).sort()).toEqual(['global', 'project'])
  expect(JSON.stringify(graph)).not.toContain(skillRoot)
  expect(await map(view)).toContain('browser [project]')
  expect(await map(view)).toContain('browser [global]')
  expect((await view.working!.get(issue.id))?.text).toContain('Local login')
  await attachSkills(view, [])
  expect(await map(view)).not.toContain('browser [')
  expect(await readDocuments(view, { role: 'main' }, { annotation: 'annotations' })).not.toContain('Local login')
  expect(await view.working!.get(issue.id)).toBeUndefined()
  await attachSkills(view, [skill])
  expect(await map(view)).toContain('browser [project]')
  expect(await a.run({ annotation: global.id }, [skill])).toContain('Observe the loading flag.')
  expect(await b.run({ annotation: 'annotations' }, [skill])).not.toContain('Local login')
  const cold = await none.load([skill])
  expect(cold.started).toBe(false)
  expect(await sessionFiles(cold)).toEqual([])
  const delivery = (await skillDelivery(cold, [skill]))!
  const offered = (await delivery.offer())!
  expect((await delivery.offer())!.text).toContain('Observe the loading flag.')
  expect(await delivery.offer(offered.receipt)).toBeUndefined()
  expect(offered.text).not.toContain('Local login')
  const projectDelivery = (await skillDelivery(await a.load(), [skill]))!
  const startup = (await projectDelivery.offer())!
  expect(startup.text).toContain('browser [project]')
  expect(startup.text).toContain('browser [global]')
  expect(await projectDelivery.replay(startup.updates)).toBe(startup.text)
  expect(await projectDelivery.offer(startup.receipt)).toBeUndefined()
  expect(await nodeStore.exists(join(none.root, '.shift'))).toBe(false)
  expect(await annotationGraph(await a.load())).toEqual({ nodes: [], edges: [] })
  expect(await a.run({ name: issue.id })).not.toContain('Local login')
  const duplicate = join(await scratch('copy'), 'SKILL.md')
  await writeFile(duplicate, source)
  expect(await annotationGraph(await a.load([{ ...skill, file: duplicate }]))).toEqual({ nodes: [], edges: [] })
  const alias = join(skillRoot, 'alias.md')
  await symlink(file, alias)
  expect((await annotationGraph(await a.load([{ ...skill, file: alias }]))).edges).toHaveLength(2)
  await writeFile(file, source.replace('twice', 'once'))
  const updated = await a.load([skill])
  const review = await a.run({ annotation: 'review' }, [skill])
  expect(review).toContain(global.id + ' browser [global] · review Observe the loading flag.')
  expect(review).toContain(issue.id + ' browser [project] · review Local login instructions')
  const changed = (await skillDelivery(cold, [skill]))!
  const active = (await changed.offer(offered.receipt))!
  expect(active.text).toContain('review before use')
  expect((await annotationGraph(updated)).edges.every(e => e.check === 'review')).toBe(true)
  await expect(request(a.root, { ...fields, input: { text: 'Use CASE-22' } })).rejects.toThrow('project data')
  await expect(a.save({ annotation: 'new', places: [{ skill: 'browser', path: '../other.md' }] }, [skill])).rejects.toThrow()
  await expect(a.save({ annotation: 'new', places: [{ skill: 'browser' }] }, [skill, { ...skill, file: duplicate }])).rejects.toThrow()
  expect(await readFile(file, 'utf8')).toBe(source.replace('twice', 'once'))
  const remove = { action: 'global-note', file, input: { id: global.id, previous: global.revision, remove: true } }
  const removal = await request(a.root, remove)
  await request(a.root, { ...remove, revision: removal.revision })
  const after = (await skillDelivery(cold, [skill]))!
  const deleted = (await after.offer(active.receipt))!
  expect(deleted.text).toContain('no longer available')
  expect(await after.offer(deleted.receipt)).toBeUndefined()
})

test('skill delivery pages whole global notes outside projects and keeps their bodies out of project maps', async () => {
  const file = join(await scratch('skill-budget'), 'SKILL.md')
  await writeFile(file, '# Browser')
  const skill: SkillFile = { name: 'browser', scope: 'global', file }
  const received: string[] = []
  const active = await workspace(true, (_, response) => received.push(response))
  const none = await workspace(false)
  for (let i = 0; i < 5; i++) {
    const input = { action: 'global-note', file, input: { text: 'Note ' + i + '\n' + 'x'.repeat(1000) + ' END' + i } }
    const plan = await request(active.root, input)
    await request(active.root, { ...input, revision: plan.revision })
  }
  const p = await active.load()
  const project = (await skillDelivery(p, [skill]))!
  const brief = (await project.offer())!
  expect(brief.updates).toHaveLength(5)
  expect(await project.offer(brief.receipt)).toBeUndefined()
  expect(p.skills).toBeUndefined()
  await map(await active.load([skill]))
  expect(received.join('')).not.toContain('xxxx')
  const id = brief.updates[1]!.id
  expect(await active.run({ annotation: id }, [skill])).toContain('END1')
  expect(received.join('')).not.toContain('END2')
  const cold = await none.load()
  const reader = (await skillDelivery(cold, [skill]))!
  const first = (await reader.offer())!
  expect(first.text.length).toBeLessThanOrEqual(4000)
  expect(first.text).toContain('sft skill FILE')
  const rest = (await reader.offer(first.receipt))!
  expect(rest.text).toContain('END4')
  expect(rest.text).not.toContain('END0')
  expect((first.text + rest.text).match(/END/g)).toHaveLength(5)
  expect(await reader.offer(rest.receipt)).toBeUndefined()
  expect(await nodeStore.exists(join(none.root, '.shift'))).toBe(false)
})

test('only exact adjacent edits carry authorship and a hidden place hides the whole relationship', async () => {
  const { load, root, run, save } = await workspace()
  await mkdir(join(root, 'docs'))
  await writeFile(join(root, 'docs/a.md'), 'public')
  await writeFile(join(root, 'b.txt'), 'restricted')
  const mark = await save({ annotation: 'new', replacement: 'Sensitive detail', places: [{ path: 'docs/a.md' }, { path: 'b.txt' }] })
  const before = await changedRecords(await load(), null, 'other')
  const second = await save({ annotation: mark.id, revision: mark.revision, replacement: 'First edit' })
  const next = await changedRecords(await load(), structuredClone(before.seen), 'other')
  expect(next.body).toContain('by Main')
  await run({ name: mark.id, action: 'replace', lines: 'all', revision: second.revision, replacement: 'Second edit' })
  expect((await changedRecords(await load(), structuredClone(before.seen), 'other')).body ?? '').not.toContain('by Main')
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nexclude=["b.txt"]\n')
  expect(await annotationGraph(await load(), { path: 'docs/a.md' })).toEqual({ nodes: [], edges: [] })
  for (const role of ['main', 'worker'] as const) {
    expect(await run({ annotation: 'annotations' }, [], role)).not.toContain(mark.id)
    expect(await run({ annotation: 'at', path: 'docs/a.md' }, [], role)).not.toContain(mark.id)
    await expect(run({ annotation: mark.id }, [], role)).rejects.toThrow('unavailable')
  }
})

async function documents(root: string, names: string[], limit = 12000) {
  await mkdir(join(root, 'docs'), { recursive: true })
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\nstartup_tokens=' + limit + '\n')
  for (const path of names) await writeFile(join(root, path), '# Guide\n## Selected\nRead ' + path + '\n## Other\nSkip')
}

test('archive reads scale with the batch, with no prefetch of denied files or records', async () => {
  const calls: Record<string, unknown>[] = []
  const { root, load, save } = await workspace(true, query => calls.push(query))
  const files = Array.from({ length: 6 }, (_, i) => 'docs/part' + i + '.md')
  await documents(root, files)
  for (const path of files) await save({ annotation: 'new', replacement: 'Check ' + path, places: [{ path, section: 'Guide → Selected' }] })
  const checked: string[] = []
  const denied = new Set([files[2]!, '.shift/annotations/3.md'])
  const checkRead = async (path: string) => {
    checked.push(path)
    if (denied.has(path)) throw Error('Blocked by host')
  }
  for (const role of ['main', 'worker'] as const) {
    calls.length = 0
    checked.length = 0
    const project = await load()
    const real = project.store.realPath!
    const resolved = new Set<string>()
    let lookups = 0
    project.store.realPath = async path => {
      lookups++
      resolved.add(path)
      return real(path)
    }
    const reads = files.flatMap((path, i) => [{ path, section: 'Selected' }, { path, section: 'Other' }, { name: '#' + (i + 1) }])
    const result = await readDocuments(project, { role, checkRead }, { reads, partial: true })
    expect(checked).toHaveLength(reads.length)
    // One lookup per path for the read and at most one for the independent
    // working snapshot. Role checks and section count do not multiply them.
    expect(lookups).toBeLessThanOrEqual(2 * resolved.size)
    expect(result.match(/Blocked by host/g)).toHaveLength(3)
    expect(result.match(/Annotations:/g)).toHaveLength(5)
    expect(result).toContain('Read docs/part0.md')
    expect(result).not.toContain('Check docs/part2.md')
    for (const action of ['shadow-list', 'address-view', 'source-report', 'annotation-index'])
      expect(calls.filter(row => row.action === action)).toHaveLength(1)
    const reports = calls.filter(row => row.action === 'annotation-report')
    expect(reports.map(row => row.projection)).toEqual(['records', 'summary'])
    expect(JSON.stringify(reports)).not.toContain('"#3"')
    expect(calls.find(row => row.action === 'shadow-list')?.paths).toEqual(files.filter(path => !denied.has(path)))
  }
})

test('short addresses and paths share one authorized snapshot in a mixed partial read', async () => {
  const calls: Record<string, unknown>[] = []
  const { root, load } = await workspace(true, query => calls.push(query))
  const path = 'docs/sample.md'
  await documents(root, [path])
  const outline = await docOutline(await load(), path)
  const id = outline.match(/(\d+[a-z]+)\s+2\s+Guide → Selected/)?.[1]
  if (!id) throw Error(outline)
  for (const role of ['worker', 'main'] as const) {
    calls.length = 0
    const checkRead = async (target: string) => {
      if (target === 'docs/private.md') throw Error('Unavailable')
    }
    const reads = [{ id }, { path: 'docs/private.md' }, { path, section: 'Selected' }, { name: 'decisions' }]
    const result = await readDocuments(await load(), { role, checkRead }, { reads, partial: true })
    expect(result.split('Read docs/sample.md')).toHaveLength(3)
    expect(result).toContain('Unavailable')
    expect(result).toContain('[4/4] decisions')
    const indexes = calls.filter(call => call.action === 'shadow-list')
    expect(indexes.map(call => call.paths)).toEqual([[path]])
    // Access to a path in another selector cannot authorize a denied short ID.
    let attempts = 0
    const denied = await readDocuments(
      await load(),
      {
        role,
        checkRead: async () => {
          if (++attempts === 1) throw Error('Denied ID')
        },
      },
      { reads: [{ id }, { path }], partial: true },
    )
    expect(denied).toContain('[1/2] ERROR')
    expect(denied.split('Read docs/sample.md')).toHaveLength(2)

    const checked: string[] = []
    calls.length = 0
    const block = async (target: string) => {
      checked.push(target)
      if (target === path) throw Error('Denied ID')
    }
    await expect(readDocuments(await load(), { role, checkRead: block }, { reads: [{ id }, { path: 'docs/other.md' }] })).rejects.toThrow(
      'Address unavailable',
    )
    expect(checked).toEqual([path])
    expect(calls.some(call => call.action === 'shadow-list')).toBe(false)
  }
})

test('a stale article in a preload leaves an independent member readable with partial results', async () => {
  const { load, save, run } = await workspace()
  const first = await save({ annotation: 'new', replacement: 'First' })
  await save({ annotation: 'new', replacement: 'Second' })
  const project = await load()
  await project.working!.index()
  await run({ action: 'replace', name: first.id, revision: first.revision, lines: 'all', replacement: 'Newer' })
  const result = await readDocuments(project, { role: 'main' }, { reads: [{ name: '#1' }, { name: '#2' }], partial: true })
  expect(result).toContain('ERROR')
  expect(result).toContain('Second')
  expect(result).not.toContain('Newer')
})

test('short startup maps skip tokenization while size reports and tight budgets stay exact', async () => {
  const calls: unknown[] = []
  const { root, load } = await workspace(true, query => calls.push(query.action))
  const files = Array.from({ length: 12 }, (_, i) => 'docs/long-name-' + i + '.md')
  await documents(root, files)
  const { countTokens } = await import('gpt-tokenizer/encoding/o200k_base')
  for (const role of ['main', 'worker'] as const) {
    calls.length = 0
    const start = await sessionSnapshot(await load(), { role })
    expect(calls).not.toContain('startup-map')
    const { plan, full } = start.presentation!
    expect(plan.text).toContain('long-name-11.md')
    const report = await contextSizes(await load(), { role, details: false })
    expect(report.documents?.estimated).toBe(false)
    expect(report.documents?.startup.tokens).toBe(countTokens(plan.text))
    expect(report.documents?.full.tokens).toBe(countTokens(full))
  }
  await documents(root, files, 64)
  calls.length = 0
  const tight = await sessionSnapshot(await load())
  expect(calls).toContain('startup-map')
  expect(tight.presentation!.plan.estimated).toBeFalsy()
  expect(tight.presentation!.plan.folded.length).toBeGreaterThan(0)
})

test.skipIf(process.platform === 'win32')('batch warnings recheck every place after a private alias appears', async () => {
  const { root, load, save } = await workspace()
  await mkdir(join(root, 'docs'), { recursive: true })
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\n')
  const path = 'docs/a.md'
  for (const name of [path, 'docs/c.md', 'b.txt']) await writeFile(join(root, name), 'Public')
  const note = await save({ annotation: 'new', replacement: 'Protected', places: [{ path }, { path: 'b.txt' }] })
  const project = await load()
  const read = () => readDocuments(project, { role: 'worker' }, { reads: [{ path }, { path: 'docs/c.md' }] })
  await project.working!.index()
  expect(await read()).toContain(note.id)
  await rm(join(root, 'b.txt'))
  await symlink('.shift/settings.toml', join(root, 'b.txt'))
  expect(await read()).not.toContain(note.id)
  const next = await save({ annotation: 'new', replacement: 'Visible', places: [{ path }] })
  expect(await read()).toContain(next.id)
})

test('a single document only gets source warnings, never the record navigation footer', async () => {
  const { root, load } = await workspace()
  const path = 'docs/guide.md'
  await mkdir(join(root, 'docs'), { recursive: true })
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\n')
  await writeFile(join(root, path), '# Guide')
  await writeFile(join(root, 'src.ts'), 'first')
  const binding = { path, reason: 'Check behavior.', sources: [{ path: 'src.ts' }] }
  const preview = await saveSources(await load(), binding)
  await saveSources(await load(), binding, preview.revision)
  const read = async () => readDocuments(await load(), { role: 'main' }, { path })
  expect(await read()).toBe('# Guide')
  await writeFile(join(root, 'src.ts'), 'second')
  const warning = await read()
  expect(warning).toContain('Recheck sources')
  expect(warning).not.toContain('[Shadow Code]')
})

test('a cold ID read, the startup map and change detection leave unrelated articles in the archive', async () => {
  const calls: { action: unknown; projection: unknown; response: string }[] = []
  const { load, save, run, root } = await workspace(true, ({ action, projection }, response) =>
    calls.push({ action, projection, response }),
  )
  const first = await save({ annotation: 'new', replacement: 'Selected detail' })
  const marker = 'Unrelated body stays in SQLite. '
  const body = '# Other article\n\nShort introduction.\n\n' + marker.repeat(1300)
  await writeFile(join(root, 'source.txt'), 'initial')
  await save({ annotation: 'new', replacement: body, places: [{ path: 'source.txt' }] })
  const check = () => {
    expect(calls.some(call => call.response.includes(marker))).toBe(false)
    expect(calls.reduce((total, call) => total + call.response.length, 0)).toBeLessThan(20000)
    calls.length = 0
  }
  calls.length = 0
  for (const field of ['annotation', 'name']) {
    for (const role of ['main', 'worker'] as const) {
      expect(await readDocuments(await load(), { role }, { [field]: first.id })).toContain('Selected detail')
      if (field === 'annotation') expect(calls.map(item => item.action)).toEqual(['annotation-index', 'annotation-report'])
      check()
    }
  }
  expect(await map(await load())).toContain('#2 Other article — Short introduction.')
  expect(calls.some(item => item.projection === 'summary')).toBe(true)
  check()
  expect(await run({ annotation: 'at', path: 'source.txt' })).toContain('Other article')
  check()
  const seen = (await changedRecords(await load(), null, 'other')).seen
  expect(calls.filter(item => item.projection === 'outlines')).toHaveLength(1)
  check()
  await run({ name: first.id, action: 'replace', revision: first.revision, lines: 'all', replacement: 'Updated detail' })
  expect((await changedRecords(await load(), seen, 'other')).body).toContain('#1')
  check()
  const snapshot = await readRecords(await load())
  expect(snapshot?.knowledge.some(item => item.text === body)).toBe(true)
  expect(calls.filter(item => item.projection === 'records')).toHaveLength(1)
})

test.each(['native', 'wait', 'continue'] as const)('an unrelated edit after %s cannot prevent letter recovery', async after => {
  const bodies: unknown[] = []
  const { root, load, save } = await workspace(true, query => {
    if (query.projection === 'records') bodies.push(query)
  })
  const note = await save({ annotation: 'new', replacement: 'Before the shift' })
  const write = (changes: Record<string, unknown>) => request(root, { action: 'working-write', session: 'reader', changes })
  await write({ letter: { text: LETTER, revision: '' } })
  const project = await load()
  const edit = async () => {
    expect(bodies).toHaveLength(1)
    const current = await load()
    const headers = await current.working!.headers()
    await write({ [note.id]: { text: 'Other session', revision: headers[note.id]!.revision } })
    return current
  }
  if (after === 'native') {
    const snapshot = await nativeShift(project, 'boundary')
    const current = await edit()
    expect(await nativeContext(current, snapshot)).toContain('HOLD-THIS')
    const board = await current.working!.get('board')
    await write({ board: { text: 'Changed', revision: board!.revision } })
    expect(await nativeContext(current, snapshot)).toBeUndefined()
  } else {
    const result = await acceptShift(project, { at: Date.now(), sessionId: 'reader', input: { after, review: 'no_changes_needed' } })
    if ('deny' in result) throw Error(result.deny)
    let state = FRESH_LOOP
    const loop: Loop = {
      read: async () => state,
      update: async change => {
        state = change(state)
      },
      tell: () => {},
    }
    await holdShift(loop, result.shift)
    const sent: string[] = []
    const settled = await afterTurn(
      await edit(),
      loop,
      {
        fill: async () => 100000,
        letGo: async () => ({ outcome: 'replaced', after: 20000 }),
        deliverInput: async prompt => {
          sent.push(prompt)
        },
      },
      false,
    )
    expect(settled?.after).toBe(after)
    expect(settled?.note.context).toContain('HOLD-THIS')
    expect(sent).toHaveLength(after === 'continue' ? 1 : 0)
  }
  expect(bodies).toHaveLength(1)
})

test('changed notes reach each observer in one body batch while unchanged articles stay in the archive', async () => {
  const batches: string[][] = []
  const { save, load } = await workspace(true, (query, response) => {
    if (query.projection === 'records') batches.push(Object.keys(JSON.parse(response)).sort())
  })
  const notes = []
  for (const replacement of ['One', 'Two', 'Three']) notes.push(await save({ annotation: 'new', replacement }))
  const p = await load()
  const headers = await p.working!.headers()
  expect(await p.working!.headers()).toBe(headers)
  const main = await changedRecords(p, null, 'unknown')
  const worker = await workerChanges(await load(), [])
  expect(batches).toEqual([])
  for (const note of notes.slice(0, 2)) await save({ annotation: note.id, revision: note.revision, replacement: 'Changed ' + note.id })
  const mainUpdate = await changedRecords(await load(), main.seen, 'other')
  expect(mainUpdate.body).toContain('#1')
  expect(mainUpdate.body).toContain('#2')
  expect(batches).toEqual([['#1', '#2']])
  const workerUpdate = await workerChanges(await load(), [], worker.watch)
  expect(workerUpdate.notice).toContain('#2')
  expect(batches).toEqual([
    ['#1', '#2'],
    ['#1', '#2'],
  ])
})

test('a runtime that ignores the requested annotation cannot return another ID', async () => {
  const { save, load } = await workspace()
  await save({ annotation: 'new', replacement: 'Unrelated text' })
  const p = await load()
  const original = p.store.archive!
  p.store.archive = async (dir, fields) => {
    const query = JSON.parse(fields)
    if (query.action === 'annotation-index') delete query.filter
    return original(dir, JSON.stringify(query))
  }
  await expect(readDocuments(p, { role: 'main' }, { annotation: '#999' })).rejects.toThrow('matching archive runtime')
})

test.each(['working-list', 'working-write'])('late %s cannot publish articles into a different skill catalog', async action => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let delay = false
  const { root, load, save } = await workspace(true, async query => {
    if (!delay || query.action !== action) return
    delay = false
    entered.resolve()
    await release.promise
  })
  const file = join(root, 'SKILL.md')
  await writeFile(file, '# Demo')
  const skill: SkillFile = { name: 'demo', file, scope: 'project' }
  const note = await save({ annotation: 'new', replacement: 'Earlier advice', places: [{ skill: 'demo' }] }, [skill])
  const p = await load([skill])
  const working = p.working!
  const revision = action === 'working-write' ? (await working.get(note.id))!.revision : ''
  delay = true
  const inFlight = action === 'working-write' ? working.put({ [note.id]: { revision, text: 'Updated advice' } }) : working.index()
  await entered.promise
  try {
    await attachSkills(p, [])
    expect(await working.get(note.id)).toBeUndefined()
  } finally {
    release.resolve()
  }
  if (action === 'working-write') await inFlight
  else await expect(inFlight).rejects.toThrow('Record access changed')
  expect(await working.get(note.id)).toBeUndefined()
  expect(await map(p)).not.toContain('advice')
  await attachSkills(p, [skill])
  expect((await working.get(note.id))?.text).toBe(action === 'working-write' ? 'Updated advice' : 'Earlier advice')
})

test('an index loaded without skills cannot retain access from a temporary catalog', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let delay = false
  const { root, load, save } = await workspace(true, async query => {
    if (delay && query.action === 'working-list') {
      entered.resolve()
      await release.promise
    }
  })
  const file = join(root, 'SKILL.md')
  await writeFile(file, '# Demo')
  const skill: SkillFile = { name: 'demo', file, scope: 'project' }
  const note = await save({ annotation: 'new', replacement: 'Private advice', places: [{ skill: 'demo' }] }, [skill])
  const p = await load()
  delay = true
  const first = p.working!.index()
  await entered.promise
  await attachSkills(p, [skill])
  release.resolve()
  await expect(first).rejects.toThrow('Record access changed')
  await attachSkills(p, [])
  expect(await p.working!.get(note.id)).toBeUndefined()
  expect(await map(p)).not.toContain('Private advice')
})

test('an article or map cannot read a later revision through an earlier visibility check', async () => {
  const { load, save, root } = await workspace()
  const note = await save({ annotation: 'new', replacement: 'First revision' })
  const p = await load()
  await p.working!.index()
  await save({ annotation: note.id, revision: note.revision, replacement: 'Second revision' })
  await expect(p.working!.get(note.id)).rejects.toThrow('Annotation or evidence changed.')
  await expect(readDocuments(p, { role: 'main' }, { annotation: 'annotations' })).rejects.toThrow('Annotation or evidence changed.')
  const ready = await load()
  await ready.working!.index()
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nexclude=["secret.txt"]\n')
  await expect(ready.working!.get(note.id)).rejects.toThrow()
  expect((await (await load()).working!.get(note.id))?.text).toBe('Second revision')
})

test('a graph read does not fetch all working articles and exact reattachment preserves edge keys', async () => {
  const { save, load, root, run } = await workspace()
  await writeFile(join(root, 'labels.txt'), 'A\nOne section with a unique sentence.\nB')
  const place = { path: 'labels.txt', lines: '2' }
  const note = await save({ annotation: 'new', places: [place] })
  const [edge] = (await annotationGraph(await load())).edges
  const copy = await save({ annotation: note.id, places: [place], detach: [1], revision: note.revision })
  expect(copy.id).toBe(note.id)
  await save({ annotation: 'new', replacement: 'Other large article '.repeat(1000) })
  const p = await load()
  const calls: string[] = []
  const original = p.store.archive!
  p.store.archive = async (dir, fields) => {
    const response = await original(dir, fields)
    calls.push(JSON.parse(fields).action)
    expect(response).not.toContain('Other large article')
    return response
  }
  expect((await annotationGraph(p, { place: edge!.to })).edges).toEqual([edge!])
  expect(calls).not.toContain('working-list')
  const binding = await existingBinding(await load(), '.shift/annotations/1.md')
  const { revision } = await saveSources(await load(), binding, copy.revision, { recheck: true })
  await saveSources(await load(), binding, revision, { recheck: true })
  const removal = { name: '#1', action: 'bind', sources: [] }
  const preview = JSON.parse(await run({ ...removal, revision: (await run({ name: '#1', numbered: true })).split('\n')[0] }))
  await expect(run({ ...removal, revision: preview.revision })).rejects.toThrow('bookmark')
  expect((await annotationGraph(await load())).edges).toHaveLength(1)
})

test('after two blocks trade line numbers, another note still points at the same one', async () => {
  const { save, run, load, root } = await workspace()
  const a = 'First\nThe handler chooses this branch.\nA footer'
  const b = 'Second\nThe second handler completes.\nB footer'
  const path = 'handlers.txt',
    file = join(root, path)
  await writeFile(file, a + '\n' + b)
  const sources = [
    { path, lines: '2' },
    { path, lines: '5' },
  ]
  const owner = await save({ annotation: 'new', places: sources, replacement: 'Both conditions' })
  await save({ annotation: 'new', places: [sources[1]!], replacement: 'Second only' })
  const before = await annotationGraph(await load())
  const target = before.edges.find(e => e.from === '#2')!.to
  await writeFile(file, b + '\n' + a)
  const binding = { name: '#1', action: 'bind', revision: owner.revision, sources, reason: 'Both branches still handle retries.' }
  await run({ ...binding, revision: JSON.parse(await run(binding)).revision })
  const after = await annotationGraph(await load(), { place: target })
  expect(after.edges).toHaveLength(2)
  expect(after.nodes.find(n => n.id === target)?.selector).toBe('2')
  expect(after.edges.map(e => e.id)).toEqual(before.edges.filter(e => e.to === target).map(e => e.id))
})

test('access to a saved note follows its original places, including after the note is detached', async () => {
  const { load, run, save, root } = await workspace()
  await writeFile(join(root, 'internal.txt'), 'Restrict later')
  const note = await save({ annotation: 'new', replacement: 'Private observation', places: [{ path: 'internal.txt' }] })
  const { historyAction } = await import('../../../core/src/project/archive')
  const fields = {
    action: 'begin',
    key: 'archive-test',
    about: '---\ndescription: Pending\nafter: wait\n---',
    files: { letter: 'Letter', board: 'Board', '#1': 'Private observation' },
  }
  const id = await request(root, fields)
  const invoke = async (action: string, extra = {}) => historyAction(await load(), { action, id, ...extra })
  expect(await invoke('read', { name: note.id })).toContain('Private observation')
  expect(await invoke('search', { query: 'Private observation' })).toContain('#1')
  await run({ annotation: note.id, action: 'delete', revision: note.revision })
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nexclude=["internal.txt"]')
  await expect(invoke('read', { name: note.id })).rejects.toThrow('No record')
  expect(await invoke('export')).not.toContain('Private observation')
  expect(await invoke('search', { query: 'Private observation' })).toBe('No matches.')
  const other = await request(root, { ...fields, key: 'other', files: { letter: 'Second', board: 'Board' } })
  expect(await invoke('compare', { other })).not.toContain('Private observation')
})

test('a different reader gets an attributed notice for a place edit without a text change', async () => {
  const { root, save, load } = await workspace()
  const note = await save({ annotation: 'new', replacement: 'An observation' })
  const before = await changedRecords(await load(), null, 'other')
  await writeFile(join(root, 'module.txt'), 'Configuration')
  await save({ annotation: note.id, places: [{ path: 'module.txt' }] })
  const next = await changedRecords(await load(), before.seen, 'other')
  expect(next.body).toContain('`#1` changed by Main')
  expect((await changedRecords(await load(), next.seen, 'other')).body).toBeNull()
})

test('a graph projection rejects a mixed read without transferring unrelated articles', async () => {
  const { root, save, run, load } = await workspace()
  await writeFile(join(root, 'x.txt'), 'Initial input')
  const input = { annotation: 'new', replacement: 'First', places: [{ path: 'x.txt' }] }
  const note = await save(input)
  const p = await load()
  const original = p.store.archive!
  p.store.archive = async (dir, fields) => {
    const response = await original(dir, fields)
    if (JSON.parse(fields).action === 'annotation-index') {
      await save({ ...input, replacement: 'Second' })
      await run({ action: 'replace', name: note.id, revision: note.revision, lines: 'all', replacement: 'Rewritten' })
    }
    return response
  }
  await expect(annotationGraph(p, { path: 'x.txt' })).rejects.toThrow('changed')
  expect((await annotationGraph(await load(), { path: 'x.txt' })).edges).toHaveLength(2)
})

test('relabeling a moved line does not certify a different source in the same claim', async () => {
  const { save, run, root, load } = await workspace()
  const text = 'One\nRead the receipt first.\nTwo'
  await writeFile(join(root, 'first.txt'), text)
  await writeFile(join(root, 'second.txt'), 'Original')
  const note = await save({ annotation: 'new', replacement: 'Wait for the receipt.' })
  const bind = async (lines: string, caption: string) => {
    const req = {
      action: 'bind',
      name: note.id,
      reason: 'Checked both.',
      sources: [{ path: 'first.txt', lines, note: caption }, { path: 'second.txt' }],
    }
    const { revision } = JSON.parse(await run({ ...req, revision: (await run({ name: note.id, numbered: true })).split('\n')[0] }))
    return JSON.parse(await run({ ...req, revision }))
  }
  await bind('2', 'Old')
  const before = await annotationGraph(await load())
  await writeFile(join(root, 'first.txt'), 'Header\n' + text)
  await writeFile(join(root, 'second.txt'), 'Changed')
  expect((await bind('3', 'New')).navigationOnly).toBe(true)
  const after = await annotationGraph(await load())
  expect(after.edges.map(e => e.id)).toEqual(before.edges.map(e => e.id))
  expect(after.edges.every(e => e.check === 'review')).toBe(true)
  expect(after.edges[0]?.note).toBe('New')
})

test.each([false, true])('navigation reordering cannot certify an edited line or silently move a route, routeOnly=%s', async routeOnly => {
  const { root, run, load, save } = await workspace()
  const files = ['a.txt', 'b.txt']
  for (const file of files) await writeFile(join(root, file), 'First\nHandle the repeated request once.\nLast')
  const note = await save({ annotation: 'new', replacement: 'No duplicates' })
  const bind = async (sources: object[]) => {
    const draft = { action: 'bind', name: note.id, reason: 'Checked delivery.', sources }
    const { revision } = JSON.parse(await run({ ...draft, revision: (await run({ name: note.id, numbered: true })).split('\n')[0] }))
    return JSON.parse(await run({ ...draft, revision }))
  }
  const input = files.map(path => ({ path, lines: '2-2', ...(path === 'a.txt' && routeOnly ? { routeOnly: true } : {}) }))
  await bind(input)
  const before = await annotationGraph(await load())
  await bind(input)
  expect(await annotationGraph(await load())).toEqual(before)
  await writeFile(join(root, 'a.txt'), 'Different\nUnrelated sentence.\nChanged')
  expect((await bind(input.toReversed())).navigationOnly).toBe(true)
  const after = await annotationGraph(await load())
  expect(after.edges.map(e => e.id)).toEqual(before.edges.map(e => e.id).reverse())
  if (routeOnly) expect(after.edges.find(edge => !edge.evidence)?.state).toBe('unresolved')
  else expect(after.edges.every(e => e.check === 'review')).toBe(true)
})

test('an excluded file within a project skill hides the note from all access paths', async () => {
  const { root, save, run, load } = await workspace()
  const dir = join(root, 'skills', 'example')
  await mkdir(join(dir, 'references'), { recursive: true })
  const file = join(dir, 'SKILL.md')
  await writeFile(file, '# Skill')
  await writeFile(join(dir, 'references/private.md'), 'Private')
  const entries: SkillFile[] = [{ file, name: 'example', scope: 'project' }]
  const { id } = await save(
    { annotation: 'new', places: [{ skill: 'example', path: 'references/private.md' }], replacement: 'Restricted note' },
    entries,
  )
  expect(await map(await load(entries))).toContain('Restricted note')
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nexclude=["skills/example/references/private.md"]')
  expect(await map(await load(entries))).not.toContain('Restricted note')
  expect((await annotationGraph(await load(entries))).nodes).toHaveLength(0)
  await expect(run({ annotation: id }, entries)).rejects.toThrow('unavailable')
})

test('the main window counts committed actions once and reports each file once', async () => {
  const { root, load, run, save } = await workspace()
  await mkdir(join(root, 'docs'))
  await writeFile(join(root, '.shift/settings.toml'), 'schema_version = 4\n[docs]\nsources=["docs"]\n')
  const path = 'docs/main.md'
  await writeFile(join(root, path), '# Main\n\nOne procedure.')
  const create = { annotation: 'new', replacement: 'Use one.' }
  const plan = JSON.parse(await run({ action: 'prepare', ...create }))
  const commit = { ...create, action: 'annotate', revision: plan.revision }
  const note = JSON.parse(await run(commit))
  expect(JSON.parse(await run(commit))).toEqual(note)
  const edit = { action: 'replace', name: note.id, lines: 'all', revision: note.revision, replacement: 'Use two.' }
  await run(edit)
  await expect(run(edit)).rejects.toThrow()
  const revision = (await (await load()).working!.get(note.id))!.revision
  const revised = await save({ annotation: note.id, revision, replacement: 'Use three.' })
  const bind = { action: 'bind', name: note.id, sources: [{ path }], reason: 'Verified the procedure.' }
  const preview = JSON.parse(await run({ ...bind, revision: revised.revision }))
  await run({ ...bind, revision: preview.revision })
  for (const replacement of ['First title', 'Second title']) {
    const { revision } = JSON.parse(await run({ action: 'prepare', path }))
    await run({ action: 'annotate', path, revision, replacement })
  }
  const outside = await TOOLS.find(tool => tool.name === 'shift_record')!.run(
    {
      action: 'replace',
      name: note.id,
      lines: 'all',
      revision: (await (await load()).working!.get(note.id))!.revision,
      replacement: 'By worker.',
    },
    { project: () => load(), role: 'worker', editShared: true },
  )
  expect(outside).toHaveProperty('result')
  await run({ action: 'replace', name: 'letter', lines: 'all', revision: 'new', replacement: LETTER })
  const saved = await nativeShift(await load(), 'first')
  expect(saved).toBeDefined()
  const read = () => request(root, { action: 'read', key: 'activity', file: 'letter', id: saved!.id })
  const counts = { touched: 1, created: 1, edited: 2, confirmed: 1, files: 1 }
  expect((await read()).activity).toEqual({
    ...counts,
    notes: [{ id: note.id, created: 1, edited: 2, confirmed: 1 }],
    paths: [{ path, updated: false }],
  })
  expect((await request(root, { action: 'list', key: 'activity' })).entries[0].stats).toEqual(counts)
  expect(await request(root, { action: 'read', id: saved!.id })).not.toHaveProperty('activity')
  expect((await request(root, { action: 'list' })).entries[0]).not.toHaveProperty('stats')
  await save({ annotation: 'new', replacement: 'Next window.' })
  expect(await nativeShift(await load(), 'first')).toBeUndefined()
  const letter = await (await load()).working!.get('letter')
  await request(root, {
    action: 'working-write',
    session: 'reader',
    changes: { letter: { text: LETTER + '\nNext', revision: letter!.revision } },
  })
  const next = await nativeShift(await load(), 'second')
  expect((await request(root, { action: 'read', id: next!.id, key: 'activity' })).activity.notes).toEqual([{ id: '#2', created: 1 }])
})

test('two installed replacements without an event ID close separate windows even without a letter', async () => {
  const { run, save, load, root } = await workspace()
  for (const replacement of ['One', 'Two']) {
    await save({ annotation: 'new', replacement })
    expect(await nativeShift(await load())).toBeUndefined()
  }
  await run({ action: 'replace', name: 'letter', lines: 'all', revision: 'new', replacement: LETTER })
  const snapshot = await nativeShift(await load())
  const entry = await request(root, { action: 'read', key: 'activity', id: snapshot!.id })
  expect(entry.activity.touched).toBe(0)
})

test('a repeated skipped boundary cannot erase later changes or claim a new letter', async () => {
  const { run, save, load, root } = await workspace()
  expect(await nativeShift(await load(), 'before')).toBeUndefined()
  const note = await save({ annotation: 'new', replacement: 'After replacement' })
  expect(await nativeShift(await load(), 'before')).toBeUndefined()
  await run({ action: 'replace', name: 'letter', lines: 'all', revision: 'new', replacement: LETTER })
  expect(await nativeShift(await load(), 'before')).toBeUndefined()
  const saved = await nativeShift(await load(), 'after')
  const entry = await request(root, { action: 'read', id: saved!.id, key: 'activity' })
  expect(entry.activity.notes).toEqual([{ id: note.id, created: 1 }])
})

test('the personal chat config takes one explicit folder from the owner', async () => {
  const read = (text: string) =>
    globalChatFolder('/home/owner', async path => {
      expect(path).toBe('/home/owner/.shift/global.toml')
      return text
    })
  expect(await read('folder = "~/general/chat space/" # owner')).toBe('/home/owner/general/chat space')
  expect(await read('folder = "/shared/chat"')).toBe('/shared/chat')
  expect(await read('folder = "C:/chat"')).toBeUndefined()
  expect(await read("folder = '/local/back\\slash'")).toBeUndefined()
  expect(await globalChatFolder('C:\\Users\\owner', async () => "folder = 'C:\\general\\chat'")).toBe('C:/general/chat')
  for (const value of [
    '',
    'folder = false',
    'folder = "chat"',
    'folder = "~/../other"',
    'folder = ""',
    'folder = "/"',
    'folder = "/a"\nfolder = "/b"',
    'folder="/a"\nextra=1',
    '[project]\nfolder = "/a"',
  ])
    expect(await read(value)).toBeUndefined()
})

test('a project sees just the global chat annotations, with independent addresses and links', async () => {
  let folder: string | undefined
  const configured = async () => folder
  const chat = await workspace(true, undefined, configured)
  folder = chat.root
  const path = 'plan.md'
  await writeFile(join(chat.root, path), 'Proposal')
  const note = await chat.save({
    annotation: 'new',
    replacement: '# Flight plan\n\n## Choice\nUse offline maps.',
    places: [{ path, lines: '1', note: 'Agreed route' }],
  })
  await chat.save({ annotation: 'new', replacement: 'A note before a project exists.' })
  await chat.run({ action: 'replace', name: 'letter', lines: 'all', revision: 'new', replacement: LETTER })
  const source = await chat.load()
  expect(await nativeShift(source, 'chat-window')).toBeDefined()
  const own = await map(source)
  expect(own).toContain('Global chat. Other enabled projects')
  expect(own).toContain('#1 Flight plan')
  expect(own).not.toContain('C#')
  const calls = new Set<string>()
  const project = await workspace(
    true,
    (input, body, dir) => {
      if (dir === chat.root) calls.add(String(input.action))
    },
    configured,
  )
  await writeFile(join(project.root, path), 'Other')
  await project.save({ annotation: 'new', replacement: 'The local plan', places: [{ path, lines: '1' }] })
  const p = await project.load()
  for (const list of [await map(p), await project.run({ name: 'map', full: true }), await project.run({ annotation: 'annotations' })]) {
    expect(list).toContain('#1 The local plan')
    expect(list).toContain('C#1 [global chat, read only] Flight plan')
    expect(list).toContain('C#2 [global chat, read only] A note before a project exists.')
  }
  expect(await project.run({ name: '#1' })).toContain('The local plan')
  expect(await project.run({ name: 'C#1', section: 'Choice' })).toContain('Use offline maps.')
  expect(await project.run({ reads: [{ name: 'C#1' }, { name: '#1' }] })).toContain('Flight plan')
  const text = await project.run({ annotation: 'C#1' }, [], 'worker')
  expect(text).toContain('Agreed route')
  expect(text).toContain('plan.md')
  expect(text).not.toContain(chat.root)
  expect(await project.run({ annotation: 'at', path })).not.toContain('C#')
  const graph = await annotationGraph(p)
  const connection = graph.edges.find(edge => edge.from === 'C#1')!
  expect(connection.scope).toBe('global')
  expect(graph.nodes.filter(row => row.path === path)).toHaveLength(2)
  expect((await annotationGraph(p, { path })).edges.map(row => row.from)).toEqual(['#1'])
  expect((await annotationGraph(p, { place: connection.to })).edges).toEqual([connection])
  expect((await annotationGraph(p, { annotation: 'C#1' })).edges).toEqual([connection])
  expect((await readRecords(p))?.knowledge.map(row => row.text)).toEqual(['The local plan'])
  await expect(project.run({ action: 'delete', annotation: 'C#1', revision: note.revision })).rejects.toThrow()
  await expect(
    project.run({ action: 'replace', name: 'C#1', lines: 'all', replacement: 'Other', revision: note.revision }),
  ).rejects.toThrow()
  expect(await chat.run({ name: '#1' })).toContain('Flight plan')
  expect([...calls].sort()).toEqual(['annotation-index', 'annotation-report'])
  const changed = await chat.save({ annotation: note.id, revision: note.revision, replacement: 'Revised offline plan' })
  expect(await project.run({ name: 'C#1' })).toContain('Revised offline plan')
  await chat.run({ action: 'delete', annotation: note.id, revision: changed.revision })
  await expect(project.run({ name: 'C#1' })).rejects.toThrow('unavailable')
  expect(await map(p)).toContain('C#2')
  folder = undefined
  expect(await map(p)).not.toContain('C#')
  await expect(project.run({ name: 'C#1' })).rejects.toThrow('unavailable')
})

test('a restricted place hides the whole global chat note and a missing chat leaves the project usable', async () => {
  const source = await workspace()
  const target = await workspace(true, undefined, async () => source.root)
  const file = join(source.root, '.shift/settings.toml')
  for (const path of ['plan.md', 'hidden.md']) await writeFile(join(source.root, path), 'Original')
  await source.save({
    annotation: 'new',
    replacement: 'Restricted proposal',
    places: [
      { path: 'plan.md', routeOnly: true },
      { path: 'hidden.md', routeOnly: true },
    ],
  })
  await source.save({ annotation: 'new', replacement: 'Public proposal' })
  await target.save({ annotation: 'new', replacement: 'Local only' })
  const p = await target.load()
  expect(await map(p)).toContain('Restricted proposal')
  await writeFile(file, 'schema_version = 4\n[docs]\nexclude = ["hidden.md"]')
  expect(await map(p)).not.toContain('Restricted proposal')
  expect(await map(p)).toContain('Public proposal')
  expect((await annotationGraph(p)).edges).toHaveLength(0)
  await expect(target.run({ annotation: 'C#1' })).rejects.toThrow('unavailable')
  for (const settings of ['schema_version = 4\nenabled = false', 'invalid']) {
    await writeFile(file, settings)
    expect(await map(p)).not.toContain('C#')
    expect(await map(p)).toContain('Local only')
  }
  await rm(source.root, { recursive: true, force: true })
  expect(await target.run({ annotation: 'annotations' })).toContain('Local only')
})

test('chat notes and global skill additions check the current catalog independently', async () => {
  const file = join(await scratch('chat-skill'), 'SKILL.md')
  await writeFile(file, '# Index\nRead the table.')
  const skill: SkillFile = { name: 'table', file, scope: 'global' }
  const chat = await workspace()
  const project = await workspace(true, undefined, async () => chat.root)
  const fields = { action: 'global-note', file, input: { text: 'Skill addition' } }
  const preview = await request(chat.root, fields)
  const addition = await request(chat.root, { ...fields, revision: preview.revision })
  await chat.save({ annotation: 'new', places: [{ skill: 'table' }], replacement: 'From a chat' }, [skill])
  const p = await project.load([skill])
  const listing = await map(p)
  expect(listing).toContain('C#1 [global chat, read only]')
  expect(listing).toContain(addition.id + ' table [global]')
  expect(await project.run({ annotation: 'C#1' }, [skill])).toContain('From a chat')
  expect(await project.run({ annotation: addition.id }, [skill])).toContain('Skill addition')
  await attachSkills(p, [])
  expect(await map(p)).not.toContain('From a chat')
  await expect(project.run({ annotation: 'C#1' })).rejects.toThrow('unavailable')
  expect((await annotationGraph(p)).nodes).toHaveLength(0)
})

test('global chat reads stay off in a cold project and reject an alias to a different archive', async () => {
  const chat = await workspace()
  await chat.save({ annotation: 'new', replacement: 'Shared memory' })
  const cold = await workspace(false, undefined, async () => chat.root)
  expect((await annotationGraph(await cold.load())).nodes).toHaveLength(0)
  expect(await nodeStore.exists(join(cold.root, '.shift'))).toBe(false)
  const source = await workspace()
  const project = await workspace(true, undefined, async () => source.root)
  await rm(join(source.root, '.shift'), { recursive: true })
  await symlink(join(chat.root, '.shift'), join(source.root, '.shift'), 'dir')
  expect(await map(await project.load())).not.toContain('Shared memory')
})

test('a sharing change reaches the map cursor and chat bookmarks work by name', async () => {
  let root: string | undefined
  const source = await workspace(true, undefined, async () => root)
  await writeFile(join(source.root, 'guide.md'), '# Getting started')
  await source.save({ annotation: 'new', places: [{ path: 'guide.md', routeOnly: true, note: 'Run here' }] })
  let cursor: MapCursor | undefined
  const updateMap: MapUpdate = async change => {
    cursor = change(cursor)
  }
  const refresh = async () => readDocuments(await source.load(), { role: 'main', updateMap }, { name: 'map' })
  await refresh()
  expect(await refresh()).toBe('Map is up to date.')
  root = source.root
  expect(await refresh()).toContain('Other enabled projects')
  expect(await refresh()).toBe('Map is up to date.')
  const block = await map(await source.load())
  const notice = block.split('\n').find(row => row.startsWith('Global chat.'))!
  cursor = deliveredMap(block.replace(notice, ''), undefined, notice)
  expect(await readDocuments(await source.load(), { role: 'main', updateMap }, { name: 'map', missing: '*' })).toContain(notice)
  const consumer = await workspace(true, undefined, async () => root)
  expect(await consumer.run({ name: 'C#1' })).toContain('guide.md')
  expect(await consumer.run({ reads: [{ name: 'C#1' }] }, [], 'worker')).toContain('Run here')
  root = undefined
  expect(await refresh()).toContain('Removed from map: global chat sharing')
})
