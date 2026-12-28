import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  attachSkills,
  changedRecords,
  contextSizes,
  loadProject,
  type Project,
  sessionFiles,
  type SkillFile,
  skillNotices,
  TOOLS,
} from '../../../core/src'
import { annotationGraph } from '../../../core/src/records/graph'
import { existingBinding, saveSources } from '../../../core/src/records/sources'
import { nodeStore } from '../store'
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

async function workspace(start = true) {
  const root = await realpath(await scratch('unified'))
  const store = { ...nodeStore, archive: async (dir: string, input: string) => JSON.stringify(await request(dir, JSON.parse(input))) }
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
  const { revision } = await saveSources(await load(), checked)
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
  expect(await a.run({ annotation: global.id }, [skill])).toContain('Observe the loading flag.')
  expect(await b.run({ annotation: 'annotations' }, [skill])).not.toContain('Local login')
  const cold = await none.load([skill])
  expect(cold.started).toBe(false)
  expect(await sessionFiles(cold)).toEqual([])
  const offered = await skillNotices(cold.skills!)
  expect((await skillNotices(cold.skills!)).text).toContain('Observe the loading flag.')
  expect((await skillNotices(cold.skills!, offered.receipt)).text).toBe('')
  expect(offered.text).not.toContain('Local login')
  const five = {
    ...cold.skills!,
    notes: Array.from({ length: 5 }, (_, i) => ({ ...cold.skills!.notes[0]!, id: 'G#' + (i + 1), text: 'x'.repeat(1000) + ' END' + i })),
  }
  const first = await skillNotices(five)
  expect(first.text.length).toBeLessThanOrEqual(4000)
  expect(first.text).toContain('sft skill FILE')
  const rest = await skillNotices(five, first.receipt)
  expect(rest.text).toContain('END4')
  expect(rest.text).not.toContain('END0')
  expect((first.text + rest.text).match(/END/g)).toHaveLength(5)
  expect((await skillNotices(five, rest.receipt)).text).toBe('')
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
  expect(await a.run({ annotation: 'review' }, [skill])).toContain(global.id)
  const active = await skillNotices(updated.skills!, offered.receipt)
  expect(active.text).toContain('review before use')
  expect((await skillNotices({ skills: updated.skills!.skills, notes: [] }, active.receipt)).text).toContain('no longer available')
  expect((await annotationGraph(updated)).edges.every(e => e.check === 'review')).toBe(true)
  await expect(request(a.root, { ...fields, input: { text: 'Use CASE-22' } })).rejects.toThrow('project data')
  await expect(a.save({ annotation: 'new', places: [{ skill: 'browser', path: '../other.md' }] }, [skill])).rejects.toThrow()
  await expect(a.save({ annotation: 'new', places: [{ skill: 'browser' }] }, [skill, { ...skill, file: duplicate }])).rejects.toThrow()
  expect(await readFile(file, 'utf8')).toBe(source.replace('twice', 'once'))
})

test('only exact adjacent edits carry authorship and a hidden place hides the whole relationship', async () => {
  const { load, root, run, save } = await workspace()
  await mkdir(join(root, 'docs'))
  await writeFile(join(root, 'docs/a.md'), 'public')
  await writeFile(join(root, 'b.txt'), 'restricted')
  const mark = await save({ annotation: 'new', replacement: 'Sensitive detail', places: [{ path: 'docs/a.md' }, { path: 'b.txt' }] })
  const before = await changedRecords(await load(), null, 'other')
  const second = await save({ annotation: mark.id, replacement: 'First edit' })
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
  const { revision } = await saveSources(await load(), binding, undefined, { recheck: true })
  await saveSources(await load(), binding, revision, { recheck: true })
  const removal = { name: '#1', action: 'bind', sources: [] }
  const preview = JSON.parse(await run(removal))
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
  await save({ annotation: 'new', places: sources, replacement: 'Both conditions' })
  await save({ annotation: 'new', places: [sources[1]!], replacement: 'Second only' })
  const before = await annotationGraph(await load())
  const target = before.edges.find(e => e.from === '#2')!.to
  await writeFile(file, b + '\n' + a)
  const binding = { name: '#1', action: 'bind', sources, reason: 'Both branches still handle retries.' }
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
    about: 'Pending',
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

test.each([false, true])('navigation reordering cannot certify an edited line or silently move a route, routeOnly=%s', async routeOnly => {
  const { root, run, load, save } = await workspace()
  const files = ['a.txt', 'b.txt']
  for (const file of files) await writeFile(join(root, file), 'First\nHandle the repeated request once.\nLast')
  const note = await save({ annotation: 'new', replacement: 'No duplicates' })
  const bind = async (sources: object[]) => {
    const draft = { action: 'bind', name: note.id, reason: 'Checked delivery.', sources }
    const { revision } = JSON.parse(await run(draft))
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
