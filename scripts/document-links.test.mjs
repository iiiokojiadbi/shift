import { afterAll, beforeAll, test } from 'bun:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { visit } from 'unist-util-visit'
import { cleanup, isolateGit } from '../adapters/npm/test/scratch'
import { outline } from '../core/src/documents/checks'
import { headings } from '../core/src/markdown'
import { markdownSource } from '../workspace/markdown-source'

const root = realpathSync(new URL('../', import.meta.url))

beforeAll(isolateGit)
afterAll(cleanup)

function readDocument(path) {
  const file = join(root, path)
  assert.ok(realpathSync(file) === file, `Unexpected symbolic link in ${path}`)
  return readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
}

test('local documentation links reach tracked pages and visible headings', () => {
  const tracked = execFileSync('git', ['ls-files', '-z', '--', '*.md'], { cwd: root, encoding: 'utf8' })
  const files = new Set(tracked.split('\0').filter(Boolean))
  const anchors = new Map()
  function hasHeading(path, fragment) {
    if (!anchors.has(path)) {
      const ids = headings(readDocument(path)).map(h =>
        h.title
          .toLowerCase()
          .replace(/[^\p{L}\p{N}_ -]/gu, '')
          .replaceAll(' ', '-'),
      )
      anchors.set(path, new Set(ids))
    }
    return anchors.get(path).has(fragment)
  }
  const broken = []
  for (const file of files) {
    if (!file.startsWith('docs/') && !['AGENTS.md', 'README.md', 'README.ru.md', 'CHANGELOG.md'].includes(file)) continue
    visit(markdownSource.parse(readDocument(file)), node => {
      if (node.type !== 'link' && node.type !== 'definition') return
      const target = new URL(node.url, pathToFileURL(join(root, file)))
      if (target.protocol !== 'file:' || !target.pathname.endsWith('.md')) return
      const key = relative(root, fileURLToPath(target)).replaceAll('\\', '/')
      if (!files.has(key) || (target.hash && !hasHeading(key, decodeURIComponent(target.hash.slice(1)))))
        broken.push(file + ' → ' + node.url)
    })
  }
  assert.deepEqual(broken, [])
})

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
  const path = 'docs/change-map.md'
  const file = new URL(`../${path}`, import.meta.url)
  const section = readDocument(path)
  assert.equal(headings(section)[0]?.title, 'Where a change goes')
  const paths = []
  visit(markdownSource.parse(section), 'link', ({ url }) => {
    if (!url.startsWith('../')) return
    assert.ok(existsSync(new URL(url, file)), url)
    paths.push(url)
  })
  assert.ok(paths.some(path => path.includes('/src/')))
  assert.ok(paths.some(path => path.includes('/test/')))
})
