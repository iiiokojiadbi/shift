import { expect, onTestFinished, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { transitionKnowledge } from '../../scripts/transition-knowledge.mjs'
import { mechanismOperation } from '../../storage/mechanisms.mjs'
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
      db.transactionSync(() => {
        db.putSync('meta:format', 'shift-sqlite-v2')
        const store = archiveStore(db)
        const path = file => 'working:' + contentID(file)
        store.working = {
          set: (file, value) => db.putSync(path(file), [file, value]),
          delete: file => db.removeSync(path(file)),
        }
        write(store)
        db.putSync('meta:format', 'shift-sqlite-v1')
      })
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
    expect(store.working.get('experience:test')).toEqual({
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
    writeFileSync(join(dir, folder, 'traps-test.md'), text + 'different')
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
      store.working.set('knowledge/mechanism-other.md', { text: body, revision: 'current' })
      store.setProof(mark('knowledge/mechanism-other.md'), evidence)
      store.working.set(file, { text: body, revision: 'current' })
      store.setProof(mark(file), evidence)
    })
    const choices = { [file]: { name } }
    transitionKnowledge(root, choices, output, transitionKnowledge(root, choices).revision)
    const db = openStore(output, true)
    try {
      const store = archiveStore(db)
      expect(store.proof(mark(file))).toBeUndefined()
      expect(store.proof(mark('knowledge/mechanism-queue.md'))).toBeUndefined()
      expect(store.proof(mark('knowledge/mechanism-other.md'))).toBeUndefined()
      for (const key of [name, 'mechanism:other']) {
        const saved = mechanismOperation(store, { action: 'mechanism-status', file: key, compareProof: proof => proof })
        expect(saved).toEqual({ ...evidence, revision: stale ? 'stale' : store.working.get(key).revision })
      }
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
    expect(store.working.has('experience:test')).toBe(false)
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

test('archive export carries revisions, each letter channel and the exact snapshot text digests', async () => {
  const { root, output, update, input } = await fixture()
  const channel = contentID('chat')
  const file = 'session/' + channel + '/letter.md'
  const proof = { revision: 'r-0000000000000003', digest: contentID('personal') }
  update(store => {
    store.working.set('board.md', { text: 'goals', revision: 'r-0000000000000002' })
    store.working.set(file, { text: 'personal', revision: proof.revision })
    store.working.set('letter.md', { text: 'shared', revision: 'r-0000000000000004' })
    store.working.set('OWNER.md', { text: 'decision', revision: 'r-0000000000000005' })
    for (let i = 0; i < 4; i++) store.next('working')
    store.setProof('meta:letter:' + contentID(file), proof)
    store.shifts.set('s-0000000000000001', {
      state: 'complete',
      files: { 'board.md': 'b', 'letter.md': 'l', 'OWNER.md': 'u' },
      letterSource: { channel: contentID(file) },
    })
  })
  const raw = readFileSync(input)
  const pending = transitionKnowledge(root)
  expect(pending.sharedLetter).toBe(true)
  expect(pending.review[0].file).toBe('letter.md')
  expect(() => transitionKnowledge(root, {}, output, pending.revision)).toThrow('review')
  const choices = { 'letter.md': { keep: 'backup' } }
  const preview = transitionKnowledge(root, choices)
  transitionKnowledge(root, choices, output, preview.revision)
  expect(readFileSync(input)).toEqual(raw)
  const db = openStore(output, true)
  try {
    const store = archiveStore(db)
    expect(db.get('record:letter:' + channel)).toEqual({ text: 'personal', revision: proof.revision })
    expect(db.get('record:letter')).toBeUndefined()
    expect(db.get('record:board').revision).toBe('r-0000000000000002')
    expect(db.get('record:decisions').text).toBe('decision')
    expect([...db.getRange({ start: 'working:', end: 'working;' })]).toHaveLength(0)
    const snapshot = store.shifts.get('s-0000000000000001')
    expect(snapshot.files).toEqual({ board: 'b', letter: 'l', decisions: 'u' })
    expect(store.proof('meta:letter:' + snapshot.letterSource.channel)).toEqual(proof)
  } finally {
    db.close()
  }
})

test('an unreadable registration cannot be treated as an unregistered copy', async () => {
  const { root, dir } = await fixture()
  symlinkSync('absent', join(dir, 'backup-id'))
  expect(() => transitionKnowledge(root)).toThrow('registration')
})

test('a private file cannot become shared through an external record setting', async () => {
  const { root, dir } = await fixture()
  writeFileSync(join(dir, 'letter.md'), 'Private')
  for (const field of ['glossary', 'owner']) {
    writeFileSync(join(dir, 'settings.toml'), 'schema_version=3\n[files]\n' + field + '=".shift/./letter.md"')
    expect(() => transitionKnowledge(root)).toThrow('private record source')
  }
})

test('applying settings needs the export of this project and the archive seen in preview', async () => {
  const { transition } = await import('../../scripts/transition-settings.ts')
  const a = await fixture()
  const b = await fixture()
  const settings = 'schema_version=3\n[docs]\ndirs=[]\nshadow=[]'
  for (const project of [a, b]) writeFileSync(join(project.dir, 'settings.toml'), settings)
  const path = dataPath(join(a.dir, 'history.db'))
  const backup = a.output + '.settings'
  const exportOf = project => transitionKnowledge(project.root, {}, project.output, transitionKnowledge(project.root).revision)
  const planA = exportOf(a)
  const planB = exportOf(b)
  await expect(transition(['preview', a.root, b.output, planB.revision, planB.digest])).rejects.toThrow('verified')
  const { revision } = await transition(['preview', a.root, a.output, planA.revision, planA.digest])
  a.update(store => store.working.set('board.md', { text: 'Later', revision: 'later' }))
  await expect(transition(['preview', a.root, a.output, planA.revision, planA.digest])).rejects.toThrow('verified')
  writeFileSync(path, readFileSync(b.output))
  await expect(transition(['apply', a.root, revision, backup])).rejects.toThrow('verified')
  expect(existsSync(backup)).toBe(false)
  expect(readFileSync(join(a.dir, 'settings.toml'), 'utf8')).toBe(settings)
})

test('a private alias keeps its glossary out of the export even after preview', async () => {
  const { root, dir, output } = await fixture()
  writeFileSync(join(dir, 'settings.toml'), 'schema_version=3\n[files]\nalways=["private.md"]\nglossary="terms.md"')
  writeFileSync(join(root, 'terms.md'), 'Private')
  const { revision } = transitionKnowledge(root)
  symlinkSync('terms.md', join(root, 'private.md'))
  expect(() => transitionKnowledge(root, {}, output, revision)).toThrow('private record source')
})

test('an empty default glossary stays absent without activating an older copy', async () => {
  const { root, dir, update } = await fixture()
  writeFileSync(join(dir, 'settings.toml'), 'schema_version=3\n[files]\nglossary="GLOSSARY.md"')
  expect(transitionKnowledge(root).absent).toEqual(['GLOSSARY.md'])
  update(store => store.working.set('GLOSSARY.md', { text: 'Inactive', revision: 'hidden' }))
  expect(() => transitionKnowledge(root)).toThrow('conflicting')
})

test('file-backed projects cannot silently reactivate deleted records or private letters', async () => {
  const { root, dir, update } = await fixture()
  writeFileSync(join(dir, 'settings.toml'), 'schema_version=3\ncommit=true')
  writeFileSync(join(dir, 'BOARD.md'), 'Current board')
  writeFileSync(join(dir, 'letter.md'), 'Current letter')
  expect(() => transitionKnowledge(root)).toThrow('inactive')
  update(store => {
    store.working.delete(old)
    store.working.set('session/' + contentID('private') + '/letter.md', { text: 'Old', revision: 'prior' })
  })
  expect(() => transitionKnowledge(root)).toThrow('inactive')
})

for (const duplicate of [false, true])
  test(`an unchanged file mechanism carries its confirmation (stored copy: ${duplicate})`, async () => {
    const { root, dir, update, output } = await fixture()
    const body =
      '---\nkind: mechanism\nabout: Queue\n---\n# Queue\n## Entry points\n- `src.ts` — Queue\n## Flow\nRead.\n## Verification\nCheck.'
    mkdirSync(join(dir, 'knowledge'))
    const file = 'knowledge/mechanism-queue.md'
    writeFileSync(join(dir, file), body)
    writeFileSync(join(dir, 'settings.toml'), 'schema_version=3\ncommit=true')
    writeFileSync(join(dir, 'BOARD.md'), 'Current board')
    update(store => {
      store.working.delete(old)
      if (duplicate) store.working.set(file, { text: body, revision: 'r-0000000000000001' })
      store.setProof('meta:mechanism:' + contentID(file), { revision: '', record: contentID(body) })
    })
    transitionKnowledge(root, {}, output, transitionKnowledge(root).revision)
    const db = openStore(output, true)
    try {
      const name = 'mechanism:queue'
      const saved = db.get('meta:mechanism:' + contentID(name))
      expect(saved.revision).toMatch(/^r-/)
      expect(saved.revision).toBe(db.get('record:' + name).revision)
    } finally {
      db.close()
    }
  })

for (const sqlite of [true, false])
  test(`the approved plan and exact export must agree across processes (SQLite source: ${sqlite})`, async () => {
    const { execFileSync } = await import('node:child_process')
    const { root, dir, input, output } = await fixture()
    const settings = join(dir, 'settings.toml')
    const original = 'schema_version=3\n[docs]\ndirs=[]\nshadow=[]'
    writeFileSync(settings, original)
    if (!sqlite) {
      rmSync(input)
      mkdirSync(join(dir, 'knowledge'))
      writeFileSync(join(dir, old), text)
    }
    const settingsCommand = (...args) =>
      JSON.parse(
        execFileSync(process.execPath, ['scripts/transition-settings.ts', args[0], root, ...args.slice(1)], {
          stdio: 'pipe',
          encoding: 'utf8',
        }),
      )
    const exportOne = label => {
      const file = output + label
      const choices = {
        [old]: {
          name: 'experience:release',
          text: text.replace('kind: traps', 'kind: experience').replace('**Cause.**', '**Why.**').replace('Clear.', label),
        },
      }
      const { revision } = transitionKnowledge(root, choices)
      const { digest } = transitionKnowledge(root, choices, file, revision)
      return { file, revision, digest, selected: settingsCommand('preview', file, revision, digest).revision }
    }
    const changed = exportOne('edited')
    const stale = openStore(changed.file)
    try {
      stale.transactionSync(() => stale.putSync('record:experience:release', { text: 'Changed before preview' }))
    } finally {
      stale.close()
    }
    expect(() => settingsCommand('preview', changed.file, changed.revision, changed.digest)).toThrow('digest')
    const a = exportOne('staging')
    const b = exportOne('live')
    const backup = output + '.settings'
    for (const [approved, other] of [
      [a, b],
      [b, a],
    ]) {
      expect(() => settingsCommand('preview', other.file, approved.revision, other.digest)).toThrow('verified')
    }
    for (const [approved, other] of [
      [a, b],
      [b, a],
    ]) {
      writeFileSync(input, readFileSync(other.file))
      expect(() => settingsCommand('apply', approved.selected, backup)).toThrow('exact verified')
      expect(readFileSync(settings, 'utf8')).toBe(original)
      expect(existsSync(backup)).toBe(false)
    }
    writeFileSync(input, readFileSync(b.file))
    const db = openStore(input)
    try {
      db.transactionSync(() => db.putSync('record:board', { text: 'edit' }))
    } finally {
      db.close()
    }
    expect(() => settingsCommand('apply', b.selected, backup)).toThrow('exact verified')
    expect(existsSync(backup)).toBe(false)
    writeFileSync(input, readFileSync(b.file))
    settingsCommand('apply', b.selected, backup)
    expect(readFileSync(settings, 'utf8')).toContain('schema_version=4')
    const active = openStore(input)
    try {
      expect(active.get('record:experience:release').text).toContain('**Do.** live')
      active.transactionSync(() => active.putSync('record:board', { text: 'Later' }))
    } finally {
      active.close()
    }
    const after = readFileSync(input)
    expect(settingsCommand('rollback', b.selected, backup)).toMatchObject({ settingsRestored: true, archiveRestored: false })
    expect(readFileSync(input)).toEqual(after)
    expect(readFileSync(settings, 'utf8')).toBe(original)
  })
