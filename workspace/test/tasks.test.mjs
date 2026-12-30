import { Database } from 'bun:sqlite'
import { afterAll, beforeAll, test } from 'bun:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { cleanup, isolateGit, scratch } from '../../adapters/npm/test/scratch.ts'
import { cases } from '../cases/cases.mjs'
import { hostTasks } from '../cases/commands.mjs'

beforeAll(isolateGit)
afterAll(cleanup)

async function fixture() {
  const root = await scratch('tasks')
  await mkdir(join(root, '.shift'))
  return { root, run: async (...args) => (await hostTasks(root, args)).value }
}

test('the task interface accepts inline arguments only and cannot select another project', async () => {
  const { root, run } = await fixture()
  assert.match(await run('case', 'edit', '--help'), /--revision/)
  assert.doesNotMatch(await run('case', 'edit', '--help'), /--project|--from|--summary-from/)
  for (const args of [
    ['web'],
    ['serve'],
    ['idea', 'save'],
    ['backup', 'sync'],
    ['case', 'list', '--project=..'],
    ['case', 'create', 'Card', '--from', '-'],
    ['case', 'edit', 'C-1', '--summary-from=plan.md'],
    ['case', 'list', '--title', 'invalid'],
    ['case', {}],
  ])
    await assert.rejects(run(...args))
  assert.deepEqual(await run('case', 'list'), [])
  assert.equal(existsSync(join(root, '.shift/cases')), false)
})

test('host and workspace share task revisions, links, items, comments and archive state', async () => {
  const { root, run } = await fixture()
  const card = await run('case', 'create', 'Plan', '--criteria', '- [ ] Check')
  const epic = await run('case', 'create', 'Release', '--kind', 'epic', '--link', card.id + ':1')
  assert.deepEqual((await run('case', 'show', epic.id)).children, [card.id])
  await assert.rejects(run('case', 'edit', card.id, '--revision', '1', '--title', 'stale'), /conflict/)
  const done = await run('case', 'item', card.id, 'criteria', '1', '--check', '--revision', '2')
  assert.equal(done.criteria, '- [x] Check')
  const comment = await run('case', 'comment', card.id, 'Checked')
  const ui = await cases(root, 'show', { id: card.id })
  assert.equal(ui.revision, comment.revision)
  assert.equal(ui.comments[0].text, 'Checked')
  const changed = await cases(root, 'update', { id: card.id, revision: ui.revision, status: 'Done' })
  await assert.rejects(run('case', 'archive', card.id, '--revision', String(ui.revision)), /conflict/)
  const hidden = await run('case', 'archive', card.id, '--revision', String(changed.revision))
  assert.equal((await run('case', 'list', '--archive'))[0].id, card.id)
  assert.equal((await run('case', 'restore', card.id, '--revision', String(hidden.revision))).archived, false)
})

test('ideas use their own revisions in the same command interface', async () => {
  const { run } = await fixture()
  const idea = await run('idea', 'create', 'Sketch', '--point', 'Before')
  const changed = await run('idea', 'item', String(idea.id), '1', 'After', '--revision', '1')
  assert.deepEqual((await run('idea', 'show', String(idea.id))).points, ['After'])
  await assert.rejects(run('idea', 'delete', String(idea.id), '--revision', '1'), /conflict/)
  await run('idea', 'delete', String(idea.id), '--revision', String(changed.revision))
  assert.deepEqual(await run('idea', 'list'), [])
})

test('case and idea readers keep working during another connection’s reserved write transaction', async () => {
  const { root, run } = await fixture()
  const card = await run('case', 'create', 'Committed')
  await run('idea', 'create', 'First')
  for (const name of ['cases', 'ideas']) {
    const writer = new Database(join(root, '.shift', name, 'data.mdb'), { readwrite: true })
    try {
      writer.exec('BEGIN IMMEDIATE')
      writer.exec('DELETE FROM entries')
      if (name === 'cases') {
        assert.equal((await cases(root, 'board')).rows[0].id, card.id)
        assert.equal((await run('case', 'show', card.id)).title, 'Committed')
      } else assert.equal((await run('idea', 'list'))[0].text, 'First')
    } finally {
      writer.exec('ROLLBACK')
      writer.close()
    }
  }
})

test('a host outside npm finds the global package from its parent directory and skips project-local candidates', async () => {
  const { root } = await fixture()
  const home = await scratch('web-prefix')
  const script = join(home, 'runtime', 'workspace', 'cli', 'web.mjs')
  const { copyFile, writeFile } = await import('node:fs/promises')
  const { dirname, delimiter } = await import('node:path')
  const { execFileSync } = await import('node:child_process')
  await mkdir(dirname(script), { recursive: true })
  await copyFile(join(import.meta.dirname, '../cli/web.mjs'), script)
  const bin = async (prefix, marker) => {
    const windows = process.platform === 'win32'
    const dir = join(prefix, windows ? '' : 'lib', 'node_modules', '@iiiokojiadbi', 'shift-web')
    await mkdir(join(dir, 'workspace/server'), { recursive: true })
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: '@iiiokojiadbi/shift-web', shiftWebApi: 1 }))
    await writeFile(join(dir, 'workspace/server/lifecycle.mjs'), `export const label="${marker}"`)
    return windows ? prefix : join(prefix, 'bin')
  }
  const paths = [await bin(root, 'local'), await bin(join(home, '.local'), 'installed')]
  const cli = `const {findWeb} = await import(process.argv[1]); console.log((await findWeb(process.argv[2])).label)`
  assert.equal(
    execFileSync(process.execPath, ['--no-install', '--no-env-file', '-e', cli, script, root], {
      cwd: home,
      env: { ...process.env, PATH: paths.join(delimiter), SHIFT_WEB_ROOT: undefined },
      encoding: 'utf8',
    }).trim(),
    'installed',
  )
})
