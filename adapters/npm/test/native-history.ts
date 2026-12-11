// Install the checkout or a candidate tarball in a disposable marketplace.
import { execFileSync } from 'node:child_process'
import { cp, mkdir, symlink } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { scratch } from './scratch'

type Entry = { id: string; about: string; state: string; files: Record<string, string> }

export async function historyRuntime() {
  const repo = resolve(import.meta.dirname, '../../..')
  const dir = await scratch('history-runtime')
  const marketplace = join(dir, 'marketplace')
  const plugin = join(marketplace, 'adapters/codex/plugin')
  await cp(join(repo, '.agents/plugins'), join(marketplace, '.agents/plugins'), { recursive: true })
  const tarball = process.env.SHIFT_TEST_TARBALL
  if (tarball) {
    await mkdir(plugin, { recursive: true })
    execFileSync('tar', ['-xzf', resolve(tarball), '--strip-components=1', '-C', plugin])
  } else await cp(join(repo, 'adapters/codex/plugin'), plugin, { recursive: true })
  await symlink(join(repo, 'node_modules'), join(plugin, 'node_modules'), 'dir')
  function run(root: string, input: string) {
    return execFileSync('node', [join(plugin, 'archive/cli.mjs'), join(root, '.shift/history.db')], { input, encoding: 'utf8' })
  }
  function query<T>(root: string, request: object): T {
    return JSON.parse(run(root, JSON.stringify(request))) as T
  }
  function seed(root: string, letter: string, board: string) {
    const about = '---\ndescription: Saved fixture\nresult: shifted\nafter: wait\n---'
    const id = query<string>(root, { action: 'begin', key: 'fixture', about, files: { 'letter.md': letter, 'board.md': board } })
    query(root, { action: 'finish', id, state: 'complete', about, limit: 30 })
    return id
  }
  function latest(root: string) {
    const rows = query<Entry[]>(root, { action: 'list' })
    const id = rows.at(-1)?.id
    return id ? query<Entry>(root, { action: 'read', id }) : undefined
  }
  async function sourceLauncher() {
    const adapters = join(dir, 'source/adapters')
    const npm = join(adapters, 'npm')
    await cp(join(repo, 'adapters/codex'), join(adapters, 'codex'), {
      recursive: true,
      filter: path => !['plugin', 'test', 'node_modules'].includes(basename(path)),
    })
    await mkdir(npm, { recursive: true })
    await cp(join(repo, 'adapters/npm/store.ts'), join(npm, 'store.ts'))
    await symlink(join(repo, 'runtime/archive'), join(npm, 'archive'), 'dir')
    await cp(join(repo, 'adapters/npm/package.json'), join(npm, 'package.json'))
    await symlink(join(repo, 'adapters/npm/core'), join(npm, 'core'), 'dir')
    await symlink(join(repo, 'core'), join(dir, 'source/core'), 'dir')
    await symlink(join(repo, 'node_modules'), join(dir, 'source/node_modules'), 'dir')
    return join(adapters, 'codex/index.ts')
  }
  return { marketplace, plugin, run, seed, latest, query, sourceLauncher }
}
