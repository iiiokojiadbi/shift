import { afterAll, beforeAll, test } from 'bun:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { visit } from 'unist-util-visit'
import { cleanup, isolateGit } from '../../adapters/npm/test/scratch'
import { outline } from '../../core/src/documents/checks'
import { headings } from '../../core/src/markdown'
import { markdownSource } from '../markdown-source'

const root = realpathSync(new URL('../../', import.meta.url))

beforeAll(isolateGit)
afterAll(cleanup)

function readDocument(path) {
  const file = join(root, path)
  assert.ok(realpathSync(file) === file, `Unexpected symbolic link in ${path}`)
  return readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
}

test('project contents lists follow the headings without editing markers', () => {
  // Only tracked documents belong in this audit. A failed assertion can print their text.
  const tracked = execFileSync('git', ['ls-files', '-z', '--error-unmatch', '--', ':(glob)docs/**/*.md'], { cwd: root, encoding: 'utf8' })
  for (const path of ['AGENTS.md', ...tracked.split('\0').filter(Boolean)]) {
    const text = readDocument(path)
    const title = headings(text).find(h => h.level === 1)
    assert.ok(title, path)
    assert.doesNotMatch(title.title, /^shift: /i, path)
    assert.doesNotMatch(text, /^<!-- \/?toc -->$/m, path)
    const entries = outline(text).map(h => (h.level === 3 ? '  - ' : '- ') + h.title + (h.note ? ' - ' + h.note : ''))
    if (entries.length) assert.deepEqual(text.split('\n').slice(title.line + 1, title.line + 2 + entries.length), [...entries, ''], path)
  }
})

test('the implementation map links to existing sources and tests in a fresh checkout', () => {
  const path = 'docs/architecture.md'
  const file = new URL(`../../${path}`, import.meta.url)
  const section = readDocument(path)
    .split(/^## Where a change goes\s*$/m)[1]
    ?.split(/^## /m)[0]
  assert.ok(section)
  const paths = []
  visit(markdownSource.parse(section), 'link', ({ url }) => {
    if (!url.startsWith('../')) return
    assert.ok(existsSync(new URL(url, file)), url)
    paths.push(url)
  })
  assert.ok(paths.some(path => path.includes('/src/')))
  assert.ok(paths.some(path => path.includes('/test/')))
})
