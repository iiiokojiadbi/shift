import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { visit } from 'unist-util-visit'
import { outline } from '../../core/src/docs'
import { headings } from '../../core/src/markdown'
import { markdownSource } from '../markdown-source'

const root = fileURLToPath(new URL('../../', import.meta.url))

test('project contents lists follow the headings without editing markers', () => {
  for (const path of ['AGENTS.md', ...new Bun.Glob('docs/**/*.md').scanSync({ cwd: root })]) {
    const text = readFileSync(join(root, path), 'utf8').replaceAll('\r\n', '\n')
    const title = headings(text).find(h => h.level === 1)
    assert.ok(title, path)
    assert.doesNotMatch(title.title, /^shift: /i, path)
    assert.doesNotMatch(text, /^<!-- \/?toc -->$/m, path)
    const entries = outline(text).map(h => (h.level === 3 ? '  - ' : '- ') + h.title + (h.note ? ' - ' + h.note : ''))
    if (entries.length) assert.deepEqual(text.split('\n').slice(title.line + 1, title.line + 2 + entries.length), [...entries, ''], path)
  }
})

test('the implementation map links to existing sources and tests in a fresh checkout', () => {
  const file = new URL('../../docs/architecture.md', import.meta.url)
  const section = readFileSync(file, 'utf8')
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
