import { expect, test } from 'bun:test'
import { launchProfile, startupRole } from '../src/project/role'
import { clientProfile } from '../src/project/settings'
import { FRESH_LOOP, type LoopState } from '../src/shift/loop'
import { normalizeReadInput, registerShift } from '../src/tools/adapter'
import { TOOLS } from '../src/tools/registry'
import { BOARD, LETTER, R } from './fixtures'
import { memoryProject, started } from './memory'

const tool = (name: string) => TOOLS.find(t => t.name === name)!
const fixture = async () =>
  memoryProject(
    started({
      [R + '/USER.md']: '- Hidden\n  Permanent main\n- Shared\n  Permanent worker',
      [R + '/BOARD.md']: BOARD,
      [R + '/letter.md']: LETTER,
      [R + '/GLOSSARY.md']: 'Glossary marker',
      [R + '/SHIFT.md']: '# Shared map',
    }),
  )

test('address batches preserve partial results when clients populate unused fields', () => {
  const batch = { ids: ['1a', 'bad'], partial: true }
  expect(normalizeReadInput('shift_read', { ...batch, i: 'Check', section: '', numbered: false, reads: [] })).toEqual(batch)
  const conflict = { ...batch, path: 'docs/other.md' }
  expect(normalizeReadInput('shift_read', conflict)).toEqual(conflict)
})

test('link reads ignore host defaults but retain competing selectors', () => {
  const input = { link: 'k-af' }
  expect(normalizeReadInput('shift_read', { ...input, case: '', annotation: '', path: '', reads: [], numbered: false })).toEqual(input)
  expect(normalizeReadInput('shift_read', { link: '', name: 'map' })).toEqual({ name: 'map' })
  for (const extra of [{ case: 'list' }, { ids: ['1a'] }, { reads: [{ name: 'map' }] }])
    expect(normalizeReadInput('shift_read', { ...input, ...extra })).toEqual({ ...input, ...extra })
})

test('case reads drop empty host defaults and preserve conflicting selectors for rejection', () => {
  const input = { case: 'WORK-42' }
  expect(normalizeReadInput('shift_read', { ...input, full: false, missing: '', annotation: '' })).toEqual(input)
  expect(
    normalizeReadInput('shift_read', {
      ...input,
      i: 'Read',
      name: '',
      path: '',
      ids: [],
      section: '',
      reads: [],
      sections: [],
      numbered: false,
      partial: false,
    }),
  ).toEqual(input)
  for (const conflict of [
    { full: true },
    { missing: '*' },
    { annotation: '#1' },
    { name: 'board' },
    { ids: ['1a'] },
    { reads: [{ name: 'map' }] },
  ]) {
    expect(normalizeReadInput('shift_read', { ...input, ...conflict })).toEqual({ ...input, ...conflict })
  }
})

test('knowledge alone needs only a role and project, including for a host without tools or notices', async () => {
  const project = await fixture()
  const knowledge = { project: async () => project, role: 'main' as const }
  const minimal = registerShift({ knowledge })
  expect(minimal.role).toBe('worker')
  expect(minimal.level).toBeUndefined()
  expect(await minimal.tools()).toEqual([])
  const block = await minimal.context()
  expect(block?.text).toContain('Glossary marker')
  expect(block?.text).toContain('Shared map')
  expect(block?.text).not.toContain('Hidden')
  expect(block?.text).not.toContain('shift_read')
  expect(block?.memory.watch).toBeUndefined()
  expect(await minimal.run(tool('shift_read'), { name: 'map' })).toHaveProperty('deny')
  const unknown = registerShift({ knowledge: { ...knowledge, role: 'unverified', tools: true, subagent: true } })
  expect(await unknown.context()).toBeNull()
  expect(await unknown.tools()).toEqual([])
  expect(await unknown.run(tool('shift_read'), {})).toHaveProperty('deny')
})

test('a restricted caller reads only shared material, with stable context until the host resets it', async () => {
  const project = await fixture()
  const unavailable = (): never => {
    throw Error('Main module accessed')
  }
  const sub = registerShift({
    knowledge: { project: async () => project, role: 'worker', tools: true, notifyChanges: true },
    memory: unavailable,
    shift: unavailable,
    continue: async () => {},
  })
  const names = (await sub.tools()).map(t => t.name)
  expect(names).toEqual(['shift_read', 'doc_outline', 'docs_mentioning'])
  for (const t of TOOLS) if (!names.includes(t.name)) expect(await sub.run(t, {})).toHaveProperty('deny')
  expect(await sub.run(tool('shift_read'), { name: 'board' })).toHaveProperty('deny')
  expect(await sub.run(tool('shift_read'), { name: 'map' })).toHaveProperty('result', expect.stringContaining('# Shared map'))
  const first = await sub.context()
  await project.store.write(R + '/GLOSSARY.md', 'Updated term')
  const second = await sub.context(first?.memory)
  expect(second?.text).toBe(first?.text)
  expect(second?.notice).toContain('glossary')
  expect((await sub.context(first?.memory))?.notice).toBe(second?.notice)
  expect((await sub.context(second?.memory))?.notice).toBe('')
  expect((await sub.context())?.text).toContain('Updated term')
  const noTools = await registerShift({ knowledge: { role: 'worker', project: async () => project } }).context(second?.memory)
  expect(noTools?.changed).toBe(true)
  expect(noTools?.text).not.toContain('shift_read')
  expect(noTools?.text).not.toContain('Updated term')
  expect(noTools?.text).toContain('Check the supplied project context')
  const editor = registerShift({ knowledge: { role: 'worker', project: async () => project, tools: true, editShared: true } })
  const grant = await editor.context(noTools?.memory)
  expect(grant?.text).toContain('Update only shared material')
  expect(grant?.text).not.toContain('Updated term')
  expect((await sub.context(grant?.memory))?.text).toBe(first?.text)
  expect(noTools?.memory.watch).toBeUndefined()
  const main = registerShift({ knowledge: { role: 'main', project: async () => project }, memory: unavailable, shift: unavailable })
  expect(await main.run(tool('shift_read'), { name: 'map' })).toHaveProperty('result', expect.stringContaining('# Shared map'))
  project.settings.docs.sources = []
  expect(await main.run(tool('doc_outline'), { name: 'map' })).toHaveProperty('deny')
  expect((await main.tools()).map(t => t.name)).not.toContain('doc_outline')
})

test('module prefixes gate the same tool independently of shared discovery', async () => {
  const p = await fixture()
  const knowledge = { role: 'main' as const, project: async () => p }
  const memory = () => ({ loaded: async () => null, status: async () => 'measured' })
  let state: LoopState = FRESH_LOOP
  const shift = () => ({
    now: async () => 0,
    sessionId: async () => 'one',
    loop: {
      read: async () => state,
      update: async (f: (s: LoopState) => LoopState) => {
        state = f(state)
      },
      tell: () => {},
    },
  })
  const one = registerShift({ knowledge, memory })
  const two = registerShift({ knowledge, memory, shift })
  const three = registerShift({ knowledge, memory, shift, continue: async () => {} })
  expect([one.level, two.level, three.level]).toEqual([1, 2, 3])
  expect(() => registerShift({ knowledge, shift } as never)).toThrow()
  expect(() => registerShift({ knowledge, memory, continue: async () => {} } as never)).toThrow()
  expect((await one.tools()).some(t => t.name === 'shift')).toBe(false)
  expect(await one.run(tool('shift_status'), {})).toEqual({ result: 'measured' })
  const input = { after: 'continue', letter: 'letter', review: 'no_changes_needed', about: 'a' }
  expect(await one.run(tool('shift'), input)).toHaveProperty('deny', expect.stringContaining('level 1'))
  expect(await two.run(tool('shift'), input)).toHaveProperty('deny', expect.stringContaining('level 2'))
  const extended = registerShift({ knowledge, memory, shift: () => ({ ...shift(), level: 3 as const }) })
  expect(await extended.run(tool('shift'), input)).toHaveProperty('deny', expect.stringContaining('level 2'))
  expect(state.pending).toBeNull()
  expect(await three.run(tool('shift'), input)).toHaveProperty('result')
})

test('client ceilings default to auto and never promote a worker or hide a lookup failure', async () => {
  const settings = '[clients]\npi = "off"\nomp = "sub" # separate terminal'
  expect(clientProfile('pi', settings, 'sub')).toBe('off')
  expect(clientProfile('omp', settings, 'auto')).toBe('sub')
  expect(clientProfile('opencode', settings)).toBe('auto')
  expect(clientProfile('pi', undefined, 'sub')).toBe('sub')
  expect(clientProfile('pi', undefined, 'main')).toBe('off')
  expect(clientProfile('pi', settings + '\npi = "auto"')).toBe('off')
  expect(clientProfile('pi', '[clients]\npi="oops"')).toBe('off')
  const port = {
    env: () => undefined,
    clients: async () => {
      throw Error('denied')
    },
    run: async () => '',
  }
  expect(await launchProfile('pi', port)).toBe('off')
  expect(await startupRole(true, 'worker', port, { profile: 'off' })).toBe('unverified')
})

test('a manual map description drops the host intent and preserves an explicit empty replacement', () => {
  const input = { action: 'annotate', entry: 'src/', revision: 'e-1', replacement: '' }
  expect(normalizeReadInput('shift_record', { ...input, i: 'Remove' })).toEqual(input)
  expect(normalizeReadInput('shift_record', { action: 'prepare', entry: '', path: 'docs/read.md' })).toEqual({
    action: 'prepare',
    path: 'docs/read.md',
  })
})

test('only empty defaults disappear beside an annotation, continuation or address', async () => {
  const project = await fixture()
  const read = tool('shift_read')
  const role = registerShift({ knowledge: { project: async () => project, role: 'worker', tools: true } })
  const normal = (input: object) => normalizeReadInput('shift_read', { i: 'Check', ...input })
  for (const extra of [
    { annotation: '#1' },
    { full: true },
    { missing: 'docs/' },
    { case: 'WORK-1' },
    { section: 'Intro' },
    { name: 'board' },
    { after: '#19' },
    { reads: [{ name: 'map' }] },
  ]) {
    const input = { ids: ['1'], ...extra }
    expect(normal(input)).toEqual(input)
    expect(await role.run(read, normal(input))).toHaveProperty('deny')
  }
  const at = { annotation: 'at', path: 'src/gate.ts', after: '#19' }
  expect(
    normal({ ...at, case: '', name: '', full: false, missing: '', reads: [], ids: [], partial: false, section: '', numbered: false }),
  ).toEqual(at)
  for (const path of ['', '   ', undefined]) expect(await role.run(read, normal({ ...at, path }))).toHaveProperty('deny')
  for (const input of [
    { ...at, annotation: '#1' },
    { ...at, annotation: 'review' },
    { ...at, reads: [{ path: at.path }] },
    { annotation: 'review', after: '19' },
    { name: 'map', after: '#1' },
  ])
    expect(await role.run(read, normal(input))).toHaveProperty('deny')
})

test('a helper with no document sources or rules sees no phantom map on reuse', async () => {
  const project = await memoryProject(started({ [R + '/settings.toml']: 'schema_version = 4\n[docs]\nsources=[]' }))
  const sub = registerShift({ knowledge: { project: async () => project, role: 'worker', tools: true, notifyChanges: true } })
  const first = await sub.context()
  expect(first?.memory.watch).toBeDefined()
  expect((await sub.context(first?.memory))?.notice).toBe('')
})
