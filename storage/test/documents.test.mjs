import { afterAll, beforeAll, onTestFinished, test } from 'bun:test'
import assert from 'node:assert/strict'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanup, isolateGit } from '../../adapters/npm/test/scratch.ts'
import { archiveCall } from '../archive.mjs'
import { contentID } from '../records.mjs'
import { openStore } from '../sqlite.mjs'

beforeAll(isolateGit)
afterAll(cleanup)

function fixture() {
  const base = join(tmpdir(), 'shift')
  mkdirSync(base, { recursive: true })
  const root = mkdtempSync(join(base, 'documents-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, '.shift')
  mkdirSync(dir)
  const file = 'guide.md'
  const path = join(root, file)
  const cache = join(dir, 'documents.db')
  const call = request => archiveCall(join(dir, 'history.db'), { file, ...request })
  function inspect(fn, write = false) {
    const db = openStore(cache, !write)
    try {
      return write ? db.transactionSync(() => fn(db)) : db.read(() => fn(db))
    } finally {
      db.close()
    }
  }
  return { root, path, cache, call, inspect }
}

async function prepare(call, file = 'guide.md') {
  return (await call({ action: 'shadow-inspect', file, prepare: true })).prepared
}

test('a displaced unanchored quote stays out of the map until its lines are checked again', async () => {
  const { path, call } = fixture()
  const quote = 'Keep the recovery copy until the import is verified.'
  writeFileSync(path, quote)
  await call({
    action: 'shadow-write',
    revision: (await prepare(call)).revision,
    section: 'Recovery',
    lines: '1',
    text: 'Check the import',
  })
  const map = async () =>
    (await call({ action: 'shadow-list', paths: ['guide.md'], cache: true, metadata: true })).entries['guide.md'].hints
  assert.equal((await map()).sections.length, 1)
  writeFileSync(path, 'Delete the recovery copy immediately.\n\n' + quote)
  const read = await call({ action: 'shadow-inspect' })
  const position = read.positions.find(row => row.title === 'Recovery')
  assert.equal(position.location, 'moved')
  assert.equal(position.state, 'review')
  assert.equal(position.checks.text, 'match')
  assert.equal(position.unverified, 'Check the import')
  for (let i = 0; i < 2; i++) {
    const current = await map()
    assert.equal(current.sections.length, 0)
    assert.deepEqual(current.reviews[0].candidate, { first: 2, after: 3 })
  }
  await call({
    action: 'shadow-write',
    revision: (await prepare(call)).revision,
    section: 'Recovery',
    lines: '1',
    text: 'Check current policy',
  })
  assert.equal((await map()).sections[0].first, 0)
})

test('an absence proposal cannot retire a restored file, newer annotation or changed selection', async () => {
  const { path, root, call } = fixture()
  const file = 'guide.md'
  const body = '# Guide\nUse the latest text.'
  const save = async text => call({ action: 'shadow-write', revision: (await prepare(call)).revision, text })
  const scan = () => call({ action: 'shadow-list', paths: [], metadata: true, scan: true })
  const retire = missing => call({ action: 'shadow-retire', missing })
  writeFileSync(path, body)
  await save('First')
  rmSync(path)
  const { missing } = await scan()
  assert.equal(missing[0][0], file)
  // A later transport batch contains only the remaining explicit paths.
  const later = await call({ action: 'shadow-list', paths: [file], metadata: true, observe: true })
  assert.deepEqual(later.missing, missing)
  writeFileSync(path, body)
  assert.equal(await retire(missing), 0)
  assert.equal((await call({ action: 'shadow-inspect' })).hints.description, 'First')
  await save('Second')
  rmSync(path)
  assert.equal(await retire(missing), 0)
  const fresh = (await scan()).missing
  const settings = join(root, '.shift/settings.toml')
  writeFileSync(settings, '[docs]\ndirs=[]\nshadow=[]')
  await assert.rejects(retire(fresh), /changed|conflict/i)
  rmSync(settings)
  assert.equal(await retire(fresh), 1)
  assert.equal(await retire(fresh), 0)
  writeFileSync(path, body)
  assert.equal((await call({ action: 'shadow-inspect' })).hints.description, '')
})
test('An old client cannot publish advice, a pin or a named range with an inspection or save receipt', async () => {
  const { path, call } = fixture()
  writeFileSync(path, '# Tests\nRequires ENV.')
  const inspect = () => call({ action: 'shadow-inspect' })
  const first = await inspect()
  writeFileSync(path, '# Tests\nRuns without ENV.')
  const { revision } = await inspect()
  const hint = { section: 'Tests', text: 'Requires ENV.' }
  await assert.rejects(call({ action: 'shadow-write', revision: first.revision, ...hint }), /Revision conflict/)
  for (const change of [
    { action: 'shadow-write', ...hint },
    { action: 'shadow-write', text: 'Old file advice' },
    { action: 'shadow-annotate', hints: [hint] },
    { action: 'shadow-write', section: 'Command', lines: '2', text: '' },
    { action: 'shadow-pin', section: 'Rule', lines: '2' },
  ])
    await assert.rejects(call({ ...change, revision }), /prepare/)
  assert.equal((await inspect()).revision, revision)
  const saved = await call({
    action: 'shadow-write',
    revision: (await prepare(call)).revision,
    section: 'Tests',
    text: 'When to run tests',
  })
  const denied = await call({
    action: 'shadow-annotate',
    targets: [
      {
        file: 'guide.md',
        revision: saved.revision,
        hints: [
          { section: 'Tests', text: '' },
          { section: '', text: 'Wrong advice' },
        ],
      },
    ],
  })
  assert.match(denied[0].error, /prepare/)
  assert.equal((await inspect()).hints.sections[0].summary, 'When to run tests')
  const selected = await call({ action: 'shadow-select', revision: saved.revision, selection: ['Tests'] })
  await call({ action: 'shadow-write', revision: selected.revision, section: 'Tests', text: '' })
  assert.deepEqual((await inspect()).hints.sections, [])
})

test('Oversized preparations return neither a document nor a revision over the archive transport', async () => {
  const { path, call } = fixture()
  writeFileSync(path, '# Big\n' + 'x'.repeat(262144))
  const request = { action: 'shadow-inspect', sections: ['Big'], prepare: true }
  const refused = await call(request)
  assert.equal(refused.text, undefined)
  assert.equal(refused.revision, undefined)
  assert.equal(refused.prepared, undefined)
  assert.match(refused.error, /262150 UTF-16 units/)
  assert.equal((await call({ ...request, allowLarge: true })).text.length, 262150)
})

test('Inspection separates section changes, reference changes, lost addresses and uncertain passage identity', async () => {
  const { path, call } = fixture()
  const before = '# Guide\nSee [target].\n\nFirst\nSecond\n# Else\n[target]: live.md\nCheck this:\nYes'
  writeFileSync(path, before)
  const inspect = () => call({ action: 'shadow-inspect' })
  await call({
    action: 'shadow-annotate',
    revision: (await prepare(call)).revision,
    hints: [
      { section: 'Guide', text: 'Read the deployment guide.' },
      { section: 'Approval', lines: '9', text: 'Review the answer.' },
    ],
  })
  const current = async text => {
    writeFileSync(path, text)
    return (await inspect()).positions
  }
  const [link, answer] = await current(before.replace('live.md', 'test.md').replace('Check this:', 'Deprecated:'))
  assert.deepEqual(link.checks, { text: 'match', dependencies: 'changed' })
  assert.deepEqual(answer.checks, { text: 'match', dependencies: 'match', neighbors: 'changed' })
  const [renamed, duplicate] = await current(before.replace('# Guide', '# Moved') + '\nYes')
  assert.equal(renamed.location, 'missing')
  assert.equal(duplicate.location, 'ambiguous')
  for (const item of [renamed, duplicate]) assert.deepEqual(item.checks, { text: 'unknown', dependencies: 'unknown' })
  const [added] = await current(before.replace('First', 'New requirement\nFirst'))
  assert.deepEqual(added.checks, { text: 'changed', dependencies: 'match', extraLines: { count: 1, within: '4-4' } })
  const [copies] = await current(before.replace('First', 'First\nFirst\nFirst'))
  assert.deepEqual(copies.checks.extraLines, { count: 2, within: '4-6' })
  const [end] = await current(before.replace('Second', 'Second\nNot for new releases.'))
  assert.deepEqual(end.checks.extraLines, { count: 1, within: '6-6' })
  const [combined] = await current(before.replace('First', 'Red\nGreen').replace('live.md', 'test.md'))
  assert.deepEqual(combined.checks, { text: 'changed', dependencies: 'changed' })
  const [wide] = await current(before.replace('Second', 'Second\n' + 'X'.repeat(262145)))
  assert.equal(wide.checks.extraLines, undefined)
})

test('Nested insertion clues reuse only candidates that reproduce each parent, independent of hint order', async () => {
  const keys = ['A', 'B', 'C']
  const page = changed =>
    keys
      .map(
        key =>
          `# ${key}\n${'old line '.repeat(8).concat('\n').repeat(280)}${changed && key === 'C' ? 'new' : 'old'}\n## Detail\nrepeat\n${changed ? 'repeat\n' : ''}end`,
      )
      .join('\n')
  const titles = keys.flatMap(key => [key, key + ' → Detail'])
  async function check(order) {
    const { path, call } = fixture()
    writeFileSync(path, page(false))
    const { revision } = await prepare(call)
    await call({ action: 'shadow-annotate', revision, hints: order.map(section => ({ section, text: 'See ' + section })) })
    writeFileSync(path, page(true))
    const { positions } = await call({ action: 'shadow-inspect' })
    const checks = Object.fromEntries(positions.map(row => [row.title, row.checks]))
    for (const key of keys) {
      const detail = checks[key + ' → Detail'].extraLines
      assert.equal(detail.count, 1)
      const [start, end] = detail.within.split('-').map(Number)
      assert.equal(end, start + 1)
      if (key !== 'C') assert.deepEqual(checks[key].extraLines, detail)
    }
    assert.equal(checks.C.extraLines, undefined)
    assert.equal(checks.C.insertion, 'limit')
    const alone = await call({ action: 'shadow-inspect', sections: ['A'] })
    assert.equal(alone.positions.find(row => row.title === 'A').checks.insertion, 'limit')
    assert.equal(alone.positions.find(row => row.title === 'A → Detail').checks, undefined)
    const { documents } = await call({ action: 'shadow-review', paths: ['guide.md'], query: 'see b →' })
    assert.deepEqual(
      documents[0].pending.map(row => row.title),
      ['B → Detail'],
    )
    return checks
  }
  assert.deepEqual(await check(titles), await check(titles.toReversed()))
})

test('Equal-cost checks share the limit in source order and focused review can check the skipped one', async () => {
  const page = extra => ['A', 'B'].map(key => `# ${key}\n${('x'.repeat(64) + '\n').repeat(199)}end${extra}`).join('\n')
  for (const order of [
    ['B', 'A'],
    ['A', 'B'],
  ]) {
    const { path, call } = fixture()
    writeFileSync(path, page(''))
    const { revision } = await prepare(call)
    await call({ action: 'shadow-annotate', revision, hints: order.map(section => ({ section, text: 'Read ' + section })) })
    writeFileSync(path, page('\nExtra'))
    const { positions } = await call({ action: 'shadow-inspect' })
    assert.deepEqual(positions.find(row => row.title === 'A').checks.extraLines, { count: 1, within: '202-202' })
    assert.equal(positions.find(row => row.title === 'B').checks.insertion, 'limit')
    const { documents } = await call({ action: 'shadow-review', paths: ['guide.md'], query: 'read b' })
    assert.deepEqual(documents[0].pending[0].checks.extraLines, { count: 1, within: '404-404' })
  }
})

test('A short answer without saved neighbors needs review but cannot prove displacement', async () => {
  const { path, call } = fixture()
  const before = '# A\n\nYes\n\n# B\nold'
  writeFileSync(path, before)
  const { revision } = await prepare(call)
  await call({ action: 'shadow-write', revision, section: 'Answer', lines: '3', text: 'Check approval.' })
  writeFileSync(path, before.replace('old', 'new'))
  const [answer] = (await call({ action: 'shadow-inspect' })).positions
  assert.equal(answer.state, 'review')
  assert.deepEqual(answer.checks, { text: 'match', dependencies: 'match', neighbors: 'unknown' })
  const review = await call({ action: 'shadow-review', paths: ['guide.md'] })
  assert.deepEqual(review.documents[0].pending[0].checks, answer.checks)
})

test('Extra lines can start at the heading when a fence hides its other occurrence', async () => {
  const { path, call } = fixture()
  const before = '# Guide\n~~~\ntext\n~~~'
  writeFileSync(path, before)
  const { revision } = await prepare(call)
  await call({ action: 'shadow-write', revision, section: 'Guide', text: 'Check the example.' })
  writeFileSync(path, '# Guide\n~~~\n' + before)
  const [guide] = (await call({ action: 'shadow-inspect' })).positions
  assert.equal(guide.state, 'review')
  assert.deepEqual(guide.checks.extraLines, { count: 2, within: '1-4' })
  const review = await call({ action: 'shadow-review', paths: ['guide.md'] })
  assert.deepEqual(review.documents[0].pending[0].checks, guide.checks)
})

test('Soft wrapping is evidence for review, independent of intermediate reads, the outline cache and sibling writes', async () => {
  const before = '# Guide\n\nCheck each step first.\n\n- Keep the order.\n\nWait 15 minutes.\n# Other\nContinue.'
  const wrapped = before.replace('each step', 'each\nstep').replace('15 minutes', '15\nminutes')
  const neighbor = wrapped.replace('Continue.', 'Resume.')
  const final = 'Intro\n\n' + neighbor
  for (const sequential of [true, false]) {
    const { path, call, cache } = fixture()
    const inspect = () => call({ action: 'shadow-inspect' })
    const save = async section =>
      call({ action: 'shadow-write', section, revision: (await prepare(call)).revision, text: 'Read the steps.' })
    const paths = ['guide.md']
    const map = () => call({ action: 'shadow-list', metadata: true, cache: true, paths })
    const review = async text => {
      writeFileSync(path, text)
      const { positions, hints, revision } = await inspect()
      assert.equal(positions[0].state, 'review')
      assert.equal(positions[0].checks.wrapping, 'equivalent')
      assert.equal(
        hints.sections.some(row => row.title === 'Guide'),
        false,
      )
      const doc = (await call({ action: 'shadow-review', paths })).documents[0]
      assert.equal(doc.revision, revision)
      assert.deepEqual(doc.pending[0].checks, positions[0].checks)
      assert.doesNotMatch(JSON.stringify(doc), /Wait 15|Check each/)
      return revision
    }
    writeFileSync(path, before)
    await save('Guide')
    if (sequential) {
      await review(wrapped)
      await review(neighbor)
      await save('Other')
      const outline = await map()
      assert.doesNotMatch(JSON.stringify(outline), /wrapping|proseV1/)
      rmSync(cache)
    }
    const revision = await review(final)
    await map()
    assert.equal(await review(final), revision)
    for (const change of [
      final.replace('15', '51'),
      final.replace('Wait', 'Do not wait'),
      final.replace('Keep', 'Change'),
      final.replace('each\nstep', 'each  \nstep'),
      final.replace('each\nstep', 'each  step'),
      final.replace('Wait', '> Wait'),
      final.replace('# Guide', '## Guide'),
      final + '\n# Guide\nAnother.',
    ]) {
      writeFileSync(path, change)
      const item = (await inspect()).positions[0]
      assert.equal(item.state, 'review')
      assert.equal(item.checks.wrapping, undefined, change)
    }
    writeFileSync(path, before)
    assert.equal((await inspect()).positions[0].state, 'verified')
  }
})

test('Old hints cannot learn a prose fingerprint from an unreviewed edit', async () => {
  const { path, root, call } = fixture()
  const file = 'guide.md'
  const before = '# Guide\nRead the steps.\n# Other\nNotes.'
  writeFileSync(path, before)
  const inspect = () => call({ action: 'shadow-inspect' })
  const save = async section => call({ action: 'shadow-write', section, text: 'Check.', revision: (await prepare(call)).revision })
  await save('Guide')
  const db = openStore(join(root, '.shift/history.db'))
  try {
    db.transactionSync(() => {
      const key = 'shadow:' + contentID(file)
      const record = db.get(key)
      const row = record.versions[0].hints.sections[0]
      assert.doesNotMatch(JSON.stringify(row), /Read the steps/)
      delete row.anchor.proseV1
      db.putSync(key, record)
    })
  } finally {
    db.close()
  }
  writeFileSync(path, before.replace('the steps', 'the\nsteps'))
  await save('Other')
  assert.deepEqual((await inspect()).positions[0].checks, { text: 'changed', dependencies: 'match' })
  const selection = [{ path: file, revision: (await inspect()).revision, sections: [{ title: 'Guide', summary: 'Check.' }] }]
  assert.equal((await call({ action: 'shadow-confirm', paths: [file], selection })).confirmed[0].remaining, 0)
  writeFileSync(path, before.replace('Read the', 'Read\nthe'))
  assert.equal((await inspect()).positions[0].checks.wrapping, 'equivalent')
})

test('Comparison measures the reviewed range, not the entire file or a sparse set of locator samples', async () => {
  const { path, call } = fixture()
  const file = 'guide.md'
  const compare = async (before, after, section = 'Guide', lines) => {
    writeFileSync(path, before)
    const { revision } = await prepare(call)
    await call({ action: 'shadow-write', revision, section, lines, text: 'Check the condition.' })
    writeFileSync(path, after)
    const report = await call({ action: 'shadow-review', paths: [file], files: { [file]: before } })
    return report.documents[0].pending.find(item => item.title === section).change
  }
  const old = '# Guide\nOne two three four five six seven eight nine ten.\n# Other\nUnrelated.'
  const number = await compare(old, old.replace('ten', '11'))
  assert.equal(number.beforeTokens, 13)
  assert.equal(number.tokenEdits, 1)
  assert.equal(number.tokenChangePercent, 100 / 13)
  assert.deepEqual(number.shingles, { width: 9, common: 3, union: 7, jaccard: 3 / 7 })
  const add = await compare(old, old.replace('One', 'Not one'))
  assert.equal(add.tokenEdits, 2)
  const spacing = await compare(old, old.replace('One two', 'One   two'))
  assert.equal(spacing.textChanged, true)
  assert.equal(spacing.tokenChangePercent, 0)
  assert.equal(spacing.reflow, undefined)
  const limit = await compare(old, '# Guide\n' + 'a'.repeat(256 * 1024))
  assert.deepEqual(limit, { unavailable: 'comparison limit' })
  const short = await compare('# Guide\nYes', '# Guide\nNo')
  assert.equal(short.tokenEdits, 1)
  assert.equal(short.shingles, undefined)
  const line = 'Send each completed entry for review before the deployment starts.\n'
  const repeated = await compare('# Guide\n' + line.repeat(4), '# Guide\n' + line.repeat(2))
  assert.equal(repeated.shingles.jaccard, 1)
  assert.equal(repeated.tokenEdits, repeated.beforeTokens - repeated.afterTokens)
  assert.ok(repeated.tokenChangePercent > 40)
  assert.equal(repeated.reflow, undefined)
  const swapped = await compare('# Guide\nOne two three', '# Guide\nthree two One')
  assert.equal(swapped.tokenEdits, 2)
  const ref = '# Guide\nSee [link].\n# Other\n[link]: prod.md'
  const link = await compare(ref, ref.replace('prod', 'test'))
  assert.equal(link.dependenciesChanged, true)
  assert.equal(link.textChanged, false)
  assert.equal(link.tokenEdits, 0)
  assert.equal(link.reflow, undefined)
  const long = await compare('# Guide\n' + 'old '.repeat(1100), '# Guide\n' + 'new '.repeat(1100))
  assert.equal(long.tokenEdits, null)
  assert.equal(long.tokenChangePercent, null)
  assert.equal(long.shingles.jaccard, 0)
  const quote = line.trim() + ' Keep every original record for later inspection by the other team.'
  const candidate = await compare(quote, quote.replace('Keep', 'Never keep'), 'Passage', '1')
  assert.equal(candidate.candidateOnly, true)
  assert.equal(candidate.tokenEdits, 2)
  assert.equal(candidate.reflow, undefined)
  const duplicate = await compare(quote, quote + '\n' + quote, 'Passage', '1')
  assert.equal(duplicate.unavailable, 'no single range')
  const other = await compare(quote, '# Other\n' + quote, 'Passage', '1')
  assert.equal(other.dependenciesChanged, true)
  assert.equal(other.candidateOnly, true)
  assert.equal(other.tokenChangePercent, 0)
  assert.equal(other.reflow, undefined)
})

test('Plain reflow excludes markup, hidden premises, changed spacing, and uncertain targets', async () => {
  const { path, call } = fixture()
  const file = 'guide.md'
  for (const [a, b, wrapping] of [
    ['Only after review.', 'Never after review.'],
    ['Wait 15 minutes.', 'Wait 50 minutes.'],
    ['Check the state.', 'Check  the state.'],
    ['Check the state.', 'Check\tthe state.'],
    ['\n\rAlpha beta\n- Limit 10', '\n\rAlpha beta\n- Limit 99'],
    ['Check the\u00a0state.', 'Check\nthe\u00a0state.'],
    ['Check the state.', 'Check\n the state.'],
    ['Check the state.', 'Check\nthe state.\n\nAnother paragraph.'],
    ['Check the state.\n\nOther.', 'Check\nthe state.\n\nOther.', 'equivalent'],
    ['<em>Check the state.</em>', '<em>Check\nthe state.</em>'],
    ['Check a | b\n--- | ---\n1 | 2', 'Check\na | b\n--- | ---\n1 | 2'],
    ['Check *the state.*', 'Check *the\nstate.*'],
    ['Check the state.', 'Check  \nthe state.'],
    ['Check the state.', 'Check\n\nthe state.'],
    ['Read `the value`.', 'Read `the\nvalue`.'],
    ['Read [this rule](a.md).', 'Read [this\nrule](a.md).'],
    ['- Check the state.', '- Check\nthe state.'],
    ['> Check the state.', '> Check\nthe state.'],
    ['```\nRun the command\n```', '```\nRun\nthe command\n```'],
    ['    Run the command', '    Run\nthe command'],
    ['Check the state.\n# Next\nA', 'Check\nthe state.\n# Next\nB', 'equivalent'],
    ['Check the state.', 'Check\nthe state.\n# Guide\nOther'],
  ]) {
    const before = '# Guide\n' + a
    writeFileSync(path, before)
    const { revision } = await prepare(call)
    await call({ action: 'shadow-write', revision, section: 'Guide', text: 'Read first.' })
    writeFileSync(path, '# Guide\n' + b)
    const report = await call({ action: 'shadow-review', paths: [file], files: { [file]: before } })
    assert.equal(report.documents[0].pending[0].change.reflow, undefined, b)
    assert.equal(report.documents[0].pending[0].checks.wrapping, wrapping, b)
  }
})

test('A skipped file comparison does not spend a short section’s budget; file endings still belong to the baseline', async () => {
  const { path, call } = fixture()
  const file = 'guide.md'
  const before = '# Guide\nCheck status.\n# Other\nKeep.\n'
  const wrap = before.replace('Check status', 'Check\nstatus')
  const review = async (base, current) => {
    writeFileSync(path, base)
    const { revision } = await prepare(call)
    await call({
      action: 'shadow-annotate',
      revision,
      hints: [
        { section: '', text: 'Overview.' },
        { section: 'Guide', text: 'Check status.' },
      ],
    })
    writeFileSync(path, current)
    const report = await call({ action: 'shadow-review', paths: [file], files: { [file]: base } })
    return report.documents[0].pending.map(item => item.change)
  }
  const [ending] = await review(before, before.trimEnd())
  assert.equal(ending.textChanged, true)
  assert.equal(ending.tokenChangePercent, 0)
  const [, changed] = await review(before, wrap.trimEnd())
  assert.equal(changed.reflow, undefined)
  const [, differentEol] = await review(before, wrap.replace('Keep.\n', 'Keep.\r\n'))
  assert.equal(differentEol.reflow, undefined)
  const extra = 'x'.repeat(600000)
  const [large, guide] = await review(before + extra, wrap + extra)
  assert.deepEqual(large, { unavailable: 'comparison limit' })
  assert.equal(guide.reflow, true)
})

test('A new sibling hint cannot vouch for another section’s baseline or authorize MDX reflow', async () => {
  const { root, call } = fixture()
  for (const file of ['guide.md', 'guide.mdx']) {
    const path = join(root, file)
    const original = '# Task\nRead this first.\n# Other\nA'
    const second = original.replace('first.', 'last.')
    const annotate = async section => {
      const { revision } = await prepare(call, file)
      await call({ action: 'shadow-write', file, revision, section, text: 'Read the procedure.' })
    }
    writeFileSync(path, original)
    await annotate('Task')
    writeFileSync(path, second)
    await annotate('Other')
    writeFileSync(path, second.replace('this last', 'this\nlast'))
    const review = async before => {
      const report = await call({ action: 'shadow-review', paths: [file], files: { [file]: before } })
      return report.documents[0].pending[0].change
    }
    assert.deepEqual(await review(second), { unavailable: 'baseline mismatch' })
    const result = await review(original)
    assert.equal(result.tokenEdits, 1)
    assert.equal(result.reflow, undefined)
    writeFileSync(path, original.replace('this first', 'this\nfirst'))
    assert.equal((await review(original)).reflow, file === 'guide.md' ? true : undefined)
    const row = (await call({ file, action: 'shadow-inspect' })).positions[0]
    assert.equal(row.checks.wrapping, file === 'guide.md' ? 'equivalent' : undefined)
  }
})

test('Document revisions survive replacing legacy text with a digest and still detect observed reversions', async () => {
  const { path, call, inspect } = fixture()
  const key = 'doc/' + contentID('guide.md')
  const text = '# Header\nBody '.repeat(8192)
  writeFileSync(path, text)
  const legacy = { path: 'guide.md', revision: 'd-first', text }
  inspect(db => {
    db.putSync('format', 'shift-documents-v1')
    db.putSync(key, legacy)
  }, true)
  const read = () => call({ action: 'document-read' })
  assert.deepEqual(await read(), legacy)
  const version = inspect(db => {
    assert.equal(db.get(key).text, undefined)
    assert.equal(db.get(key).digest, contentID(text))
    return db.revision()
  })
  assert.deepEqual(await read(), legacy)
  assert.equal(
    inspect(db => db.revision()),
    version,
  )
  writeFileSync(path, 'other')
  const replace = () => call({ action: 'document-write', revision: legacy.revision, text: 'obsolete' })
  assert.equal(await replace(), null)
  writeFileSync(path, text)
  assert.equal(await replace(), null)
  assert.notEqual((await read()).revision, legacy.revision)
})

test('Shadow metadata is shared across processes, with no body or heartbeat writes on a stable scan', async () => {
  const { root, path, cache, call, inspect } = fixture()
  const other = join(root, 'other.md')
  const text = '# Guide\n## Topic\n' + 'Unlisted source body\n'.repeat(4096)
  writeFileSync(path, text)
  writeFileSync(other, '# Other\n' + Array.from({ length: 200 }, (_, i) => '## Topic ' + i + '\nDetail').join('\n'))
  const paths = ['guide.md', 'other.md']
  const query = { action: 'shadow-list', paths, metadata: true }
  const live = await call(query)
  assert.equal(existsSync(cache), false)
  assert.equal(JSON.stringify(live).includes('Unlisted source body'), false)
  assert.equal(live.entries['guide.md'].text, undefined)
  const outline = 'guide.md — ' + live.entries['guide.md'].shape.lines + ' lines\nNo file description.\n1  Guide\n2  Guide → Topic'
  const [fileTokens, outlineTokens] = await call({ action: 'count-tokens', texts: [text, outline] })
  assert.deepEqual(live.entries['guide.md'].sizes, {
    file: { characters: text.length, tokens: fileTokens },
    outline: { characters: outline.length, tokens: outlineTokens },
  })
  const run = () => call({ ...query, cache: true })
  const generation = () => inspect(db => db.revision())
  const shape = name => inspect(db => db.get('shadow-shape/' + contentID(name)))
  const stat = name => inspect(db => db.get('shadow-stat/' + contentID(name)))
  assert.deepEqual(await run(), live)
  const initial = generation()
  assert.equal(stat(paths[0]).trusted, false)
  assert.equal(JSON.stringify(shape(paths[0])).includes('Unlisted source body'), false)
  assert.equal(typeof shape(paths[1]), 'string')
  assert.deepEqual(await run(), live)
  assert.equal(generation(), initial)
  const time = statSync(path).mtime
  writeFileSync(path, text.replace('Topic', 'Other'))
  utimesSync(path, time, time)
  const changed = await run()
  assert.equal(changed.entries['guide.md'].shape.boundaries[1][0], 'Guide → Other')
  assert.equal(generation(), initial + 1)
  const original = Date.now
  try {
    Date.now = () => original() + 3000
    assert.deepEqual(await run(), changed)
    assert.equal(stat(paths[0]).trusted, true)
    const settled = generation()
    const one = stat(paths[0])
    const two = stat(paths[1])
    assert.deepEqual(await run(), changed)
    assert.equal(generation(), settled)
    const oldShape = shape(paths[0])
    utimesSync(path, 1, 1)
    assert.deepEqual((await run()).entries['guide.md'].shape, changed.entries['guide.md'].shape)
    assert.deepEqual(shape(paths[0]), oldShape)
    assert.notEqual(stat(paths[0]).signature, one.signature)
    assert.deepEqual(stat(paths[1]), two)
    assert.equal(generation(), settled + 1)
    assert.deepEqual(Object.keys((await call({ ...query, cache: true, paths: [paths[1]] })).entries), [paths[1]])
    rmSync(other)
    assert.deepEqual(Object.keys((await run()).entries), [paths[0]])
    linkSync(path, other)
    assert.deepEqual((await run()).entries, {})
  } finally {
    Date.now = original
  }
})

test('Shadow metadata falls back to disk when the cache is foreign, locked or missing', async () => {
  const { path, cache, call, inspect } = fixture()
  const query = { action: 'shadow-list', metadata: true, cache: true, paths: ['guide.md'] }
  const title = async () => (await call(query)).entries['guide.md'].shape.boundaries[0][0]
  writeFileSync(path, '# First')
  inspect(db => db.putSync('format', 'foreign'), true)
  assert.equal(await title(), 'First')
  assert.equal(
    inspect(db => db.getCount()),
    1,
  )
  rmSync(cache)
  assert.equal(await title(), 'First')
  const before = inspect(db => db.revision())
  writeFileSync(path, '# Changed')
  const db = openStore(cache)
  try {
    db.transactionSync(() => {
      const run = Bun.spawnSync([process.execPath, join(import.meta.dirname, '../cli.mjs'), join(cache, '../history.db')], {
        stdin: Buffer.from(JSON.stringify(query)),
        timeout: 3000,
      })
      assert.equal(run.exitCode, 0)
      assert.equal(JSON.parse(run.stdout.toString()).entries['guide.md'].shape.boundaries[0][0], 'Changed')
    })
  } finally {
    db.close()
  }
  assert.equal(
    inspect(db => db.revision()),
    before,
  )
  assert.equal(await title(), 'Changed')
  writeFileSync(path, '\0')
  assert.deepEqual((await call(query)).entries['guide.md'], { stamp: 'unavailable' })
  writeFileSync(path, '# Restored')
  assert.equal(await title(), 'Restored')
  rmSync(cache)
  writeFileSync(cache, 'Not a database')
  assert.equal(await title(), 'Restored')
})

test('An annotation snapshot cannot cross a replacement of the private directory', async () => {
  const { root, path, call, cache } = fixture()
  const dir = join(root, '.shift')
  writeFileSync(path, '# Guide')
  const { revision } = await prepare(call)
  await call({ action: 'shadow-write', revision, text: 'Private annotation' })
  const query = { action: 'shadow-list', paths: ['guide.md'], metadata: true, cache: true }
  for (const linked of [false, true]) {
    const pending = call(query)
    renameSync(dir, join(root, 'original'))
    if (linked) {
      mkdirSync(join(root, 'other'))
      symlinkSync(join(root, 'other'), dir, 'junction')
    } else mkdirSync(dir)
    await assert.rejects(pending, /Private directory changed/)
    assert.equal(existsSync(cache), false)
    rmSync(dir, { recursive: true })
    renameSync(join(root, 'original'), dir)
  }
  assert.equal((await call(query)).entries['guide.md'].hints.description, 'Private annotation')
})

test('Recreating the private directory invalidates both outline and numbered reads', async () => {
  const { root, path, call, cache } = fixture()
  const dir = join(root, '.shift')
  writeFileSync(path, '# Guide\nBody')
  const { revision } = await prepare(call)
  await call({ action: 'shadow-write', revision, section: 'Old virtual', lines: '2', text: 'Private annotation' })
  const map = call({ action: 'shadow-list', paths: ['guide.md'], metadata: true, cache: true })
  const numbered = call({ action: 'document-read', navigation: true })
  rmSync(dir, { recursive: true })
  mkdirSync(dir)
  await Promise.all([map, numbered].map(result => assert.rejects(result, /Private directory changed/)))
  assert.equal(existsSync(cache), false)
})

test('UTF-8 keeps a literal replacement character and BOM, rejects malformed bytes and isolates the failure', async () => {
  const { call, path, root } = fixture()
  const text = '\uFEFF# Guide\r\nLiteral \uFFFD\r\n'
  writeFileSync(path, Buffer.from(text))
  writeFileSync(join(root, 'bad.txt'), Buffer.from([0xc3, 0x28]))
  writeFileSync(join(root, 'nul.mdx'), 'a\0b')
  const query = { action: 'shadow-list', paths: ['guide.md', 'bad.txt', 'nul.mdx'], metadata: true, cache: true }
  for (let i = 0; i < 2; i++) {
    const { entries } = await call(query)
    assert.equal(entries['guide.md'].shape.boundaries[0][0], 'Guide')
    for (const file of ['bad.txt', 'nul.mdx']) {
      assert.equal(entries[file].stamp, 'unavailable')
      await assert.rejects(call({ action: 'document-read', file }), /UTF-8/)
    }
  }
  const row = await call({ action: 'document-read' })
  assert.equal(row.text, text)
  for (const bad of ['a\0b', 'bad\ud800'])
    await assert.rejects(call({ action: 'document-write', revision: row.revision, text: bad }), /UTF-8/)
  await call({ action: 'document-write', revision: row.revision, text: text.replace('Literal', 'Saved') })
  assert.deepEqual(readFileSync(path), Buffer.from(text.replace('Literal', 'Saved')))
})

test('Shadow reads invalidate an editor revision after observing a removed file', async () => {
  const { path, call } = fixture()
  const read = () => call({ action: 'document-read', shadow: true })
  writeFileSync(path, 'A')
  const { revision } = await read()
  rmSync(path)
  assert.equal((await read()).text, null)
  writeFileSync(path, 'A')
  assert.equal(await call({ action: 'document-write', revision, text: 'Old draft' }), null)
  assert.equal(readFileSync(path, 'utf8'), 'A')
})

test('A warm private pin reuses the outline without persisting the quoted passage or touching either store', async () => {
  const { path, call, inspect, root } = fixture()
  const text = 'Keep this uniquely identified passage in front of the reader.'
  writeFileSync(path, '# Heading\n' + text + '\n')
  const { revision } = await prepare(call)
  await call({ action: 'shadow-pin', revision, section: 'Rule', lines: '2' })
  const query = { action: 'shadow-list', metadata: true, cache: true, paths: ['guide.md'] }
  const original = Date.now
  try {
    Date.now = () => original() + 3000
    const warm = await call(query)
    assert.equal(warm.entries['guide.md'].hints.pins[0].text, text)
    const key = contentID('guide.md')
    const shape = inspect(db => db.get('shadow-shape/' + key))
    assert.equal(shape.hints.sections[0].pin, true)
    assert.equal(JSON.stringify(shape).includes(text), false)
    assert.equal(inspect(db => db.get('shadow-stat/' + key)).trusted, true)
    const generation = inspect(db => db.revision())
    const history = openStore(join(root, '.shift/history.db'), true)
    try {
      const prior = history.revision()
      assert.deepEqual(await call(query), warm)
      assert.equal(history.revision(), prior)
      assert.equal(JSON.stringify(history.get('shadow:' + key)).includes(text), false)
    } finally {
      history.close()
    }
    assert.equal(
      inspect(db => db.revision()),
      generation,
    )
    writeFileSync(path, '# Heading\nChanged\n')
    assert.equal((await call(query)).entries['guide.md'].hints.pins, undefined)
  } finally {
    Date.now = original
  }
})

test('Shadow cleanup of 622 Managed hints keeps an unrelated edit in review and never confirms a manual strip', async () => {
  const { root, path, call } = fixture()
  const settings = '[docs]\ndirs = []\nshadow = ["guide.md"]\n'
  writeFileSync(join(root, '.shift/settings.toml'), settings)
  const text = Array.from({ length: 622 }, (_, i) => `## Step ${i}\n<!-- shift:summary Read ${i} -->\nText ${i}.\n`).join('')
  writeFileSync(path, text)
  const paths = ['guide.md']
  const { revision } = await call({ action: 'shadow-preview', paths })
  await call({ action: 'shadow-import', paths, revision })
  const options = { paths, state: 'imported', expected: { settings } }
  const preview = () => call({ ...options, action: 'shadow-clean-preview' })
  const apply = revision => call({ ...options, action: 'shadow-clean', revision })
  const strip = text => text.replaceAll(/<!-- shift:summary .* -->\n/g, '')
  const all = await preview()
  assert.equal(all.documents[0].rebased, 622)
  writeFileSync(path, strip(text))
  const manual = await preview()
  assert.equal(manual.comments, 0)
  assert.equal(manual.review, 622)
  await apply(manual.revision)
  assert.equal((await call({ action: 'shadow-inspect' })).hints.sections.length, 0)
  const edited = text.replace('Text 333.', 'Other content.')
  writeFileSync(path, edited)
  await assert.rejects(apply(all.revision), /Revision conflict/)
  const plan = await preview()
  assert.equal(plan.documents[0].rebased, 621)
  assert.deepEqual(plan.documents[0].review, ['Step 333'])
  const done = await apply(plan.revision)
  assert.equal(done.comments, 622)
  const current = await call({ action: 'shadow-inspect' })
  assert.equal(current.text, strip(edited))
  assert.equal(current.hints.sections.length, 621)
  assert.deepEqual(
    current.hints.reviews.map(row => row.title),
    ['Step 333'],
  )
  assert.equal(current.positions[333].unverified, 'Read 333')
  await assert.rejects(apply(plan.revision), /Revision conflict/)
})

test('Retrying cleanup reuses a destination prepared before prose fingerprints existed', async () => {
  const { root, path, call } = fixture()
  const file = 'guide.md'
  const marked = '## Begin\n<!-- shift:summary Try this -->\nRead this.\n'
  const clean = '## Begin\nRead this.\n'
  const settings = 'schema_version = 3\n'
  const config = join(root, '.shift/settings.toml')
  writeFileSync(config, settings)
  writeFileSync(path, marked)
  const options = { paths: [file], state: 'switch', expected: { settings } }
  const first = await call({ ...options, action: 'shadow-clean-preview' })
  await call({ ...options, action: 'shadow-clean', revision: first.revision })
  const db = openStore(join(root, '.shift/history.db'))
  try {
    db.transactionSync(() => {
      const key = 'shadow:' + contentID(file)
      const record = db.get(key)
      for (const version of record.versions) delete version.hints.sections[0].anchor.proseV1
      db.putSync(key, record)
    })
  } finally {
    db.close()
  }
  writeFileSync(path, marked)
  const retry = { ...options, state: 'imported', expected: { settings: readFileSync(config, 'utf8') } }
  const preview = await call({ ...retry, action: 'shadow-clean-preview' })
  await call({ ...retry, action: 'shadow-clean', revision: preview.revision })
  assert.equal(readFileSync(path, 'utf8'), clean)
  assert.equal((await call({ action: 'shadow-inspect' })).hints.sections[0].summary, 'Try this')
})

test('Shadow cleanup rejects collisions, linked settings and competing annotations for the destination', async () => {
  const { root, path, call } = fixture()
  const settings = 'schema_version = 3\n'
  const config = join(root, '.shift/settings.toml')
  writeFileSync(config, settings)
  const options = { paths: ['guide.md'], state: 'switch', expected: { settings } }
  const preview = () => call({ ...options, action: 'shadow-clean-preview' })
  const apply = revision => call({ ...options, action: 'shadow-clean', revision })
  const marked = '## Begin\n<!-- shift:summary Try this -->\nBody\n'
  writeFileSync(path, marked + marked)
  const conflict = await preview()
  assert.ok(conflict.documents[0].conflicts.length)
  await assert.rejects(apply(conflict.revision), /Resolve conflicts/)
  assert.equal(readFileSync(config, 'utf8'), settings)
  assert.equal(readFileSync(path, 'utf8'), marked + marked)
  writeFileSync(path, marked)
  const plan = await preview()
  const link = join(root, 'other')
  linkSync(config, link)
  await assert.rejects(apply(plan.revision), /Linked/)
  rmSync(link)
  linkSync(path, link)
  await assert.rejects(apply(plan.revision), /Revision conflict/)
  rmSync(link)
  await apply(plan.revision)
  const next = readFileSync(config, 'utf8')
  assert.match(next, /dirs = \[\]\nshadow = \["docs"\]/)
  const { revision } = await prepare(call)
  await call({ action: 'shadow-write', revision, section: 'Begin', text: 'Updated privately' })
  writeFileSync(path, marked)
  const retry = { ...options, state: 'imported', expected: { settings: next } }
  const plan2 = await call({ ...retry, action: 'shadow-clean-preview' })
  assert.match(plan2.documents[0].conflicts[0], /Different private hints/)
  await assert.rejects(call({ ...retry, action: 'shadow-clean', revision: plan2.revision }), /Resolve conflicts/)
  assert.equal(readFileSync(path, 'utf8'), marked)
})

test('Shadow cleanup requires evidence of transfer even for a legacy receipt on the exact file', async () => {
  const { root, path, call } = fixture()
  const paths = ['guide.md']
  const settings = '[docs]\ndirs=[]\nshadow=["guide.md"]\n'
  writeFileSync(join(root, '.shift/settings.toml'), settings)
  const text = '\uFEFF## Hidden\n<!-- shift:summary Only -->\n## Saved\n<!-- shift:summary Advice -->\n'
  const annotate = async text => call({ action: 'shadow-write', revision: (await prepare(call)).revision, section: 'Saved', text })
  writeFileSync(path, '## Saved\nBefore import\n')
  await annotate('Old')
  writeFileSync(path, text)
  await annotate('Advice')
  const { revision } = await call({ action: 'shadow-preview', paths })
  await call({ action: 'shadow-import', paths, revision })
  const db = openStore(join(root, '.shift/history.db'))
  try {
    db.transactionSync(() => {
      const key = 'shadow:' + contentID('guide.md')
      const record = db.get(key)
      delete record.markers
      db.putSync(key, record)
    })
  } finally {
    db.close()
  }
  const options = { paths, state: 'imported', expected: { settings } }
  const preview = () => call({ ...options, action: 'shadow-clean-preview' })
  const plan = await preview()
  assert.deepEqual(plan.documents[0].lines, [4])
  assert.deepEqual(plan.documents[0].retained, [2])
  writeFileSync(path, text.replace('Advice', 'Old'))
  assert.equal((await preview()).comments, 0)
  writeFileSync(path, text + '## Saved\nSecond copy\n')
  const ambiguous = await preview()
  assert.equal(ambiguous.comments, 0)
  assert.deepEqual(ambiguous.documents[0].review, ['Saved'])
  writeFileSync(path, text)
  await call({ ...options, action: 'shadow-clean', revision: plan.revision })
  assert.equal(readFileSync(path, 'utf8'), text.replace('<!-- shift:summary Advice -->\n', ''))
})

test('Shadow clean import needs a settings file and preserves a private description awaiting review', async () => {
  const { root, path, call } = fixture()
  const paths = ['guide.md']
  const start = '---\ndescription: Public description\n---\n## A\n<!-- shift:summary Open A -->\n## B\n'
  writeFileSync(path, start)
  const read = () => call({ action: 'shadow-inspect' })
  await call({ action: 'shadow-write', revision: (await prepare(call)).revision, text: 'Private description' })
  writeFileSync(path, start + 'More\n')
  await call({ action: 'shadow-write', revision: (await prepare(call)).revision, section: 'B', text: 'Open B' })
  const settings = '[docs]\ndirs=["guide.md"]\n'
  const options = { paths, state: 'switch', expected: { settings } }
  await assert.rejects(call({ action: 'shadow-clean-preview', paths, state: 'switch' }), /Create .shift\/settings/)
  assert.equal((await read()).hints.managed, undefined)
  writeFileSync(join(root, '.shift/settings.toml'), settings)
  const plan = await call({ ...options, action: 'shadow-clean-preview' })
  assert.deepEqual(plan.documents[0].review, ['File description'])
  await call({ ...options, action: 'shadow-clean', revision: plan.revision })
  const current = await read()
  assert.equal(current.hints.description, '')
  assert.deepEqual(current.hints.reviews, [{ title: '', reason: 'file changed' }])
  assert.equal(current.hints.sections.length, 2)
})

test('Confirming a description cannot verify an unselected legacy hint without an anchor', async () => {
  const { root, path, call } = fixture()
  const file = 'guide.md'
  const settings = '[docs]\ndirs=[]\nshadow=["guide.md"]'
  const expected = { settings }
  writeFileSync(join(root, '.shift/settings.toml'), settings)
  const prefix = '# Guide\n<!-- toc -->\n- Topic\n<!-- /toc -->\n## Topic\n'
  writeFileSync(path, prefix + 'Old')
  const inspect = () => call({ action: 'shadow-inspect' })
  await call({ action: 'shadow-write', revision: (await prepare(call)).revision, text: 'Guide' })
  const db = openStore(join(root, '.shift/history.db'))
  try {
    db.transactionSync(() => {
      const key = 'shadow:' + contentID(file)
      const record = db.get(key)
      record.managed = [contentID(root)]
      record.versions[0].hints.sections.push({ title: 'Topic', summary: 'Legacy' })
      db.putSync(key, record)
    })
  } finally {
    db.close()
  }
  assert.equal((await inspect()).hints.sections[0].summary, 'Legacy')
  writeFileSync(path, prefix + 'Changed')
  const options = { paths: [file], state: 'remove', expected }
  const preview = await call({ ...options, action: 'shadow-clean-preview' })
  assert.equal(preview.blocks, 1)
  await call({ ...options, action: 'shadow-clean', revision: preview.revision })
  assert.equal((await inspect()).hints.reviews.length, 2)
  writeFileSync(path, prefix + 'Changed')
  assert.equal((await inspect()).hints.reviews.length, 2)
  writeFileSync(path, prefix + 'Further edits')
  const { revision, pending } = (await call({ action: 'shadow-review', paths: [file] })).documents[0]
  assert.deepEqual(pending.find(row => row.title === 'Topic').checks, { baseline: 'unknown' })
  const mismatch = await call({
    action: 'shadow-confirm',
    expected,
    paths: [file],
    selection: [{ path: file, revision, description: 'Checked', sections: [{ title: 'Topic', summary: 'Wrong path' }] }],
  })
  assert.match(mismatch.conflicts[0].reason, /full heading path/)
  assert.equal((await inspect()).revision, revision)
  assert.equal((await inspect()).hints.reviews.length, 2)
  const result = await call({
    action: 'shadow-confirm',
    expected,
    paths: [file],
    selection: [{ path: file, revision, description: 'Checked' }],
  })
  assert.equal(result.confirmed[0].remaining, 1)
  const { hints } = await inspect()
  assert.deepEqual(hints.sections, [])
  assert.equal(hints.reviews[0].title, 'Topic')
})
