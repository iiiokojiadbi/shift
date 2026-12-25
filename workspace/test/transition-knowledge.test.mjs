import { expect, onTestFinished, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { transitionKnowledge } from '../../scripts/transition-knowledge.mjs'
import { contentID } from '../../storage/records.mjs'
import { dataPath } from '../../storage/sqlite.mjs'
import { archiveStore, openStore, publishArchive } from '../../storage/store.mjs'

const old = 'knowledge/traps-test.md'
const next = 'knowledge/experience-test.md'
const previous = '.shift/' + old
const target = '.shift/' + next
const key = path => 'address:' + contentID(path)
const example = ['~~~text', '**Cause.** Example', '~~~', '<!--', '**Cause.** Comment', '-->'].join('\n')
const text = [
  '---',
  'kind: traps',
  'about: Testing',
  '---',
  '## Tests',
  '### Failure',
  '**Cause.** Cache.',
  '**Do.** Clear.',
  example,
].join('\n')

async function fixture() {
  const base = join(tmpdir(), 'shift')
  mkdirSync(base, { recursive: true })
  const scratch = mkdtempSync(join(base, 'knowledge-export-'))
  onTestFinished(() => rmSync(scratch, { recursive: true, force: true }))
  const root = join(scratch, 'project')
  const dir = join(root, '.shift')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'settings.toml'), 'schema_version=3')
  const path = join(dir, 'history.db')
  await publishArchive(path)
  function update(write) {
    const db = openStore(path)
    try {
      db.transactionSync(() => write(archiveStore(db)))
    } finally {
      db.close()
    }
  }
  update(store => {
    store.working.set(old, { text, revision: 'r-0000000000000001' })
    store.next('working')
  })
  return { root, dir, input: dataPath(path), output: join(scratch, 'export.db'), update }
}

test('a knowledge export preserves evidence, original snapshots, addresses and inactive links', async () => {
  const { root, input, output, update } = await fixture()
  const proof = { anchor: 'original', lines: '3' }
  const address = { path: previous, number: 9, epoch: 4, slots: [{ title: 'Tests', generation: 3 }] }
  const link = { id: 'k-9', file: previous, topic: 'Tests', document: 'gone.md', section: '' }
  const snapshot = { state: 'complete', files: { [old]: 'original', 'knowledge/lessons-test.md': 'different' } }
  update(store => {
    store.setProof('meta:addresses', { high: 9, revision: 12 })
    store.setProof(key(previous), address)
    store.setProof('address-file:9', previous)
    store.setLinks([link])
    store.shifts.set('s-0000000000000001', snapshot)
    store.setProof('meta:annotations', {
      rows: [{ id: '#3', revision: 'before', places: [{ target: { path: previous }, origin: 'other', proof }] }],
    })
    store.setProof('meta:sources', [{ path: previous, section: 'Tests', id: 'old', revision: 'before', tree: 'other', proof }])
  })
  const before = readFileSync(input)
  const { revision, moves } = transitionKnowledge(root)
  expect(moves).toEqual([{ file: old, target: next }])
  expect(() => transitionKnowledge(root, {}, join(root, 'copy'), revision)).toThrow('outside')
  transitionKnowledge(root, {}, output, revision)
  expect(readFileSync(input)).toEqual(before)
  expect(() => transitionKnowledge(root, {}, output, revision)).toThrow('new output')
  if (process.platform !== 'win32') expect(statSync(output).mode & 0o077).toBe(0)
  const db = openStore(output, true)
  try {
    const store = archiveStore(db)
    expect(store.working.has(old)).toBe(false)
    expect(store.working.get(next)).toEqual({
      text: text.replace('kind: traps', 'kind: experience').replace('**Cause.**', '**Why.**'),
      revision: 'r-0000000000000002',
    })
    expect(store.shifts.get('s-0000000000000001')).toEqual(snapshot)
    expect(store.links()).toEqual([{ ...link, file: target }])
    expect(store.proof(key(previous))).toBeUndefined()
    expect(store.proof(key(target))).toEqual({ ...address, path: target })
    expect(store.proof('address-file:9')).toBe(target)
    expect(store.proof('meta:addresses').revision).toBe(13)
    expect(store.proof('meta:annotations').rows[0]).toMatchObject({
      id: '#3',
      places: [{ target: { path: target }, origin: 'other', proof }],
    })
    expect(store.proof('meta:sources')[0]).toMatchObject({
      path: target,
      id: contentID(JSON.stringify([target, 'Tests'])),
      tree: 'other',
      proof,
    })
  } finally {
    db.close()
  }
})

test('each ambiguous record requires its own reviewed choice and a matching preview', async () => {
  const { root, update, output } = await fixture()
  const facts = 'knowledge/facts-test.md'
  const book = 'knowledge/runbook.md'
  update(store => {
    store.working.set(old, { text: text + '\n**Cause.** Another.' })
    store.working.set(facts, { text: text.replace('kind: traps', 'kind: facts') })
    store.working.set(book, { text: '---\nkind: runbook\nabout: Build\n---\n## Tests\nBuild.' })
  })
  const pending = transitionKnowledge(root)
  expect(pending.review).toHaveLength(3)
  expect(() => transitionKnowledge(root, {}, output, pending.revision)).toThrow('Resolve')
  const replacement = text.replace('kind: traps', 'kind: experience').replace('**Cause.**', '**Why.**')
  const choices = {
    [facts]: { name: 'experience:tests', text: replacement },
    [book]: { name: 'runbook:build' },
    [old]: { text: replacement },
  }
  expect(() => transitionKnowledge(root, choices, output, pending.revision)).toThrow('Preview')
  const preview = transitionKnowledge(root, choices)
  expect(preview.review).toEqual([])
  expect(() => transitionKnowledge(root, { ...choices, [old]: { text: replacement.replace('## Tests', '## Renamed') } })).toThrow('heading')
  expect(() => transitionKnowledge(root, { unknown: {} })).toThrow('Unknown')
  expect(() => transitionKnowledge(root, [])).toThrow('JSON object')
  update(store => store.setProof('backup:queue', { rows: [], gap: 'pending' }))
  expect(() => transitionKnowledge(root, choices, output, preview.revision)).toThrow('Preview')
  expect(() => transitionKnowledge(root)).toThrow('backup queue')
  expect(Bun.file(output).size).toBe(0)
})

test('loose records, drafts, retired addresses and surviving claims cannot be overwritten', async () => {
  const { root, dir, update } = await fixture()
  for (const reserve of [
    store => store.setProof(key(target), { deleted: true }),
    store => store.setLinks([{ file: target, document: 'a.md' }]),
    store => store.setProof('meta:sources', [{ path: target }]),
    store => store.working.set(next, { text: text.replace('kind: traps', 'kind: experience').replace('**Cause.**', '**Why.**') }),
  ]) {
    update(reserve)
    expect(transitionKnowledge(root).review).toHaveLength(1)
    update(store => {
      store.setProof(key(target), null)
      store.setLinks([])
      store.setProof('meta:sources', [])
      store.working.delete(next)
    })
  }
  for (const folder of ['knowledge', 'drafts']) {
    mkdirSync(join(dir, folder))
    writeFileSync(join(dir, folder, 'traps-test.md'), text)
    expect(() => transitionKnowledge(root)).toThrow(folder === 'knowledge' ? 'loose records' : 'drafts')
    rmSync(join(dir, folder), { recursive: true })
  }
})

test('a bare mechanism carries only its original confirmation and keeps stale evidence stale', async () => {
  const file = 'knowledge/mechanism.md'
  const name = 'mechanism:queue'
  const body =
    '---\nkind: mechanism\nabout: Queue\n---\n# Queue\n## Entry points\n- `src.ts` — Queue\n## Flow\nRead.\n## Verification\nCheck.'
  const mark = key => 'meta:mechanism:' + contentID(key)
  for (const stale of [true, false]) {
    const { root, update, output } = await fixture()
    const evidence = { record: contentID(body), revision: stale ? 'stale' : 'current', files: [['src.ts', 'previous']], at: 'original' }
    update(store => {
      store.working.set(file, { text: body, revision: 'current' })
      store.setProof(mark(file), evidence)
    })
    const choices = { [file]: { name } }
    transitionKnowledge(root, choices, output, transitionKnowledge(root, choices).revision)
    const db = openStore(output, true)
    try {
      const store = archiveStore(db)
      const moved = 'knowledge/mechanism-queue.md'
      expect(store.proof(mark(file))).toBeUndefined()
      expect(store.proof(mark(moved))).toEqual({ ...evidence, revision: stale ? 'stale' : store.working.get(moved).revision })
    } finally {
      db.close()
    }
  }
})

test('private paths, orphaned references and altered Shadow heading chains block export', async () => {
  const { root, dir, update, output } = await fixture()
  const { revision } = transitionKnowledge(root)
  const settings = join(dir, 'settings.toml')
  for (const path of [previous, target, previous.replace('/traps', '/./traps'), target.replace('/experience', '//experience')]) {
    writeFileSync(settings, 'schema_version=3\n[files]\nalways=["' + path + '"]')
    expect(transitionKnowledge(root).review).toHaveLength(1)
    expect(() => transitionKnowledge(root, {}, output, revision)).toThrow('Preview')
  }
  writeFileSync(settings, 'schema_version=3')
  expect(transitionKnowledge(root, { [old]: { name: 'experience:a%3ab' } }).review).toHaveLength(1)
  const edited = text
    .replace('kind: traps', 'kind: experience')
    .replace('**Cause.**', '**Why.**')
    .replace('## Tests', '#\tChanged\n## Tests')
  expect(() => transitionKnowledge(root, { [old]: { text: edited } })).toThrow('heading')
  update(store => {
    store.working.delete(old)
    store.setProof('meta:sources', [{ path: previous }])
    store.setProof('meta:annotations', { rows: [{ places: [{ target: { path: previous } }, { target: { path: 'docs/a.md' } }] }] })
  })
  const pending = transitionKnowledge(root)
  expect(pending.review).toEqual([{ file: old, reason: expect.stringContaining('missing') }])
  expect(() => transitionKnowledge(root, {}, output, pending.revision)).toThrow('Resolve')
  const choices = { [old]: { name: 'experience:test' } }
  const approved = transitionKnowledge(root, choices)
  expect(approved.moves).toEqual([{ file: old, target: next, missing: true }])
  transitionKnowledge(root, choices, output, approved.revision)
  const db = openStore(output, true)
  try {
    const store = archiveStore(db)
    expect(store.working.has(next)).toBe(false)
    expect(store.proof('meta:annotations').rows[0].places[0].target.path).toBe(target)
    expect(store.proof('meta:sources')[0].path).toBe(target)
  } finally {
    db.close()
  }
})

test('a visible escaped name may be replaced explicitly while private names stay private', async () => {
  const { root, update, output } = await fixture()
  const tab = 'knowledge/traps-a\tb.md'
  const hidden = 'knowledge/traps-api:v2.md'
  update(store => store.setLinks([{ id: 'k-1', file: '.shift/' + tab, document: 'docs/guide.md' }]))
  const choices = { [tab]: { name: 'experience:ab' } }
  const { revision, review } = transitionKnowledge(root, choices)
  expect(review).toEqual([])
  transitionKnowledge(root, choices, output, revision)
  const db = openStore(output, true)
  try {
    expect(archiveStore(db).links()[0].file).toBe('.shift/knowledge/experience-ab.md')
  } finally {
    db.close()
  }
  update(store => store.working.set(hidden, { text }))
  expect(transitionKnowledge(root, { ...choices, [hidden]: { name: 'experience:api' } }).review).toHaveLength(1)
})
