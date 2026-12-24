import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { anchorIndex } from '../documents/anchors.mjs'

const title = 'Rotation'
const note =
  'When you rotate the signing key, check every active session and invalidate credentials before publishing the fresh public certificate.'
const section = (text, lines = '1') => ({ title, virtual: true, anchor: anchorIndex(text).capture(title, lines) })

test('a surviving copy is a location, not evidence of a virtual move', () => {
  const item = section(note)
  const changed = note.replace('every', 'no')
  const relocated = { location: 'moved', first: 2, after: 3, verified: false }
  // A replacement followed by the old wording and a move after a new
  // introduction can produce identical files. Neither has a saved neighbor.
  assert.deepEqual(anchorIndex(changed + '\n\n' + note).locate(item), relocated)
  assert.deepEqual(anchorIndex('New introduction\n\n' + note).locate(item), relocated)
  const isolated = section('Intro\n\n' + note + '\n\nEnd', '3')
  assert.equal(anchorIndex('Intro\n\n' + changed + '\n\n' + note + '\n\nEnd').locate(isolated).verified, false)
  assert.equal(anchorIndex('New intro\n\n' + note + '\n\nEnd').locate(isolated).verified, true)
  assert.equal(anchorIndex(note + '\n' + note).locate(item).location, 'ambiguous')
  assert.equal(anchorIndex('Removed').locate(item).location, 'missing')
  for (const passage of ['Yes', note]) {
    const source = '## Policy\nApproval required\n' + passage
    const selection = section(source, '3')
    assert.equal(anchorIndex('Intro\n' + source).locate(selection).verified, true)
    assert.equal(anchorIndex('Intro\n' + source.replace('required', 'forbidden')).locate(selection).verified, false)
    assert.equal(anchorIndex('Intro\n' + source.replace('Policy', 'History')).locate(selection).verified, false)
  }
})

test('Virtual sections separate identity, heading context, dependencies and exact duplicates', () => {
  const body = '# Live\nRead [guide].\n\n# Other\n[guide]: prod.md\n[unused]: v1'
  const item = section(body, '2')
  const locate = text => anchorIndex(text).locate(item)
  assert.equal(locate(body.replace('v1', 'v2')).verified, true)
  assert.deepEqual(locate(('Extra\n' + body).replaceAll('\n', '\r\n')), { location: 'moved', first: 2, after: 3, verified: true })
  assert.equal(locate(body.replace('prod.md', 'sandbox.md')).verified, false)
  assert.equal(locate(body.replace('# Live', '# Sandbox')).verified, false)
  assert.equal(locate(body + '\nRead [guide].').location, 'ambiguous')
  assert.equal(locate(body.replace('Read [guide].', '')).location, 'missing')
  assert.throws(() => section('### Rotation\nText', '2'), /unique/)
  assert.throws(() => section('Only\nOnly'), /Ambiguous/)
  assert.throws(() => section('Title\n   ', '2'), /nonempty/)
})

test('A real heading survives changes elsewhere but loses trust on a changed reference or insertion', () => {
  const source = '# Rotation\nRead [guide].\n# Other\n[guide]: prod.md'
  const item = { title, anchor: anchorIndex(source).capture(title) }
  const match = text => anchorIndex(text).locate(item)
  assert.equal(match('Intro\n' + source + '\n[other]: demo.md').verified, true)
  assert.equal(match(source.replace('prod', 'stage')).verified, false)
  assert.equal(match(source.replace('Read', 'Do not read')).location, 'changed')
  assert.equal(match(source + '\n# Rotation').location, 'ambiguous')
})

test('Rare token chains find only review candidates and cannot replace a missing numbered passage', () => {
  const list = Array.from(
    { length: 100 },
    (_, i) =>
      `Client ${i} sends a request to endpoint /auth/v${i}/verify for the renewal of session ID ${i} after ${i * 3} minutes have elapsed.`,
  )
  const source = list.join('\n')
  const row = section(source, '54')
  const match = text => anchorIndex(text).locate(row)
  assert.equal(match(list.filter((_, i) => i !== 53).join('\n')).location, 'missing')
  assert.equal(match(source + '\n' + list[53]).location, 'ambiguous')
  assert.equal(match(source.replace(list[53], list[53].replace('159', '259'))).verified, undefined)
  const next = 'New content\n' + note.replace('invalidate', 'do not invalidate')
  assert.deepEqual(anchorIndex(next).locate(section(note)), { location: 'changed', candidate: { first: 1, after: 2 } })
  assert.equal(anchorIndex(next + '\n' + next).locate(section(note)).candidate, undefined)
  assert.equal(anchorIndex(next + '\n' + 'x'.repeat(1024 * 1024)).locate(section(note)).location, 'missing')
})

test('Exact bytes and the actual Markdown reference target govern verification', () => {
  for (const [ref, definition] of [
    ['guide', '> [guide]'],
    ['guide', '- [guide]'],
    ['some guide', '[some\nguide]'],
    ['a\\]b', '[a\\]b]'],
  ]) {
    const text = `## Users\nSee [${ref}].\n## Other\n\n${definition}: prod.md`
    const real = { title: 'Users', anchor: anchorIndex(text).capture('Users') }
    for (const item of [real, section(text, '2')]) {
      assert.equal(anchorIndex(text.replace('prod', 'sandbox')).locate(item).verified, false)
      assert.equal(anchorIndex(text + '\n\nunrelated').locate(item).verified, true)
    }
  }
  const link = 'See [guide](café.md)'
  assert.notEqual(anchorIndex(link.normalize('NFD')).locate(section(link)).verified, true)
  const old = 'Approval required:\nYes'
  assert.equal(anchorIndex('Approval required:\nNo\nArchive:\nYes').locate(section(old, '2')).verified, false)
})

test('Short answers require meaningful neighbors and footnotes cannot hide a reference change', () => {
  const text = 'Approval required:\nYes\n\nOther'
  const other = 'Approval required:\nNo\n\nArchive:\nYes\n\nEnd'
  for (const item of [section(text, '2'), section('Yes')]) assert.equal(anchorIndex(other).locate(item).verified, false)
  const body = '# First\nSteps[^1].\n# Next\n[^1]: Use [guide].\n\n[guide]: prod.md'
  assert.equal(anchorIndex(body.replace('prod', 'test')).locate(section(body, '2')).verified, false)
})

test('MDX virtual anchors distinguish prose, fenced examples and component code', () => {
  const source = (before = '', after = '') => ['## Title', before, note, after].join('\n')
  for (const text of [source(), source('~~~', '~~~')]) {
    const row = { title, virtual: true, anchor: anchorIndex(text, 'mdx').capture(title, '3') }
    for (const changed of [source('{/*', '*/}'), source('<Card title="', '" />')])
      assert.equal(anchorIndex(changed, 'mdx').locate(row).verified, false)
  }
})
