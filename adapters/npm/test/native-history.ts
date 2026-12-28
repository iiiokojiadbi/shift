// Install the checkout or a candidate tarball in a disposable marketplace.
import { execFileSync } from 'node:child_process'
import { cp, mkdir, symlink, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { scratch } from './scratch'

type Entry = { id: string; about: string; state: string; files: Record<string, string> }

export async function historyRuntime() {
  const repo = resolve(import.meta.dirname, '../../..')
  const dir = await scratch('history-runtime')
  const marketplace = join(dir, 'marketplace')
  const plugin = join(marketplace, 'plugin')
  const tarball = process.env.SHIFT_TEST_TARBALL
  if (tarball) {
    const catalog = join(marketplace, '.agents/plugins')
    await mkdir(catalog, { recursive: true })
    await writeFile(
      join(catalog, 'marketplace.json'),
      JSON.stringify({ name: 'shift', plugins: [{ name: 'shift', source: { source: 'local', path: './plugin' } }] }),
    )
    await mkdir(plugin, { recursive: true })
    execFileSync('tar', ['-xzf', resolve(tarball), '--strip-components=1', '-C', plugin])
  } else {
    await cp(join(repo, 'dist/.agents/plugins'), join(marketplace, '.agents/plugins'), { recursive: true })
    await cp(join(repo, 'dist/plugin'), plugin, { recursive: true })
  }
  await symlink(join(repo, 'node_modules'), join(plugin, 'node_modules'), 'dir')
  // Keep the CLI as an independent reader and exercise it for every tarball request.
  function cli(root: string, input: string) {
    return execFileSync('bun', [join(plugin, 'archive/cli.mjs'), join(root, '.shift/history.db')], { input, encoding: 'utf8' })
  }
  const moduleURL = pathToFileURL(join(plugin, 'archive/archive.mjs')).href
  async function run(root: string, input: string): Promise<string> {
    if (tarball) {
      const { runArchive }: typeof import('../store') = await import(pathToFileURL(join(plugin, 'store.ts')).href)
      return runArchive('bun', join(plugin, 'archive/cli.mjs'), plugin, root, input)
    }
    // Load the staged module on first use. Each call still crosses the JSON port and opens the project's SQLite store.
    const { archiveCall } = await import(moduleURL)
    const result = await archiveCall(join(root, '.shift/history.db'), JSON.parse(input))
    return `${JSON.stringify(result)}\n`
  }
  function query<T>(root: string, request: object): T {
    return JSON.parse(cli(root, JSON.stringify(request))) as T
  }
  function seed(root: string, letter: string, board: string) {
    const about = '---\ndescription: Saved fixture\nresult: shifted\nafter: wait\n---'
    const id = query<string>(root, { action: 'begin', key: 'fixture', about, files: { letter: letter, board: board } })
    query(root, { action: 'finish', id, state: 'complete', about, limit: 30 })
    return id
  }
  function latest(root: string) {
    const { entries: rows } = query<{ entries: Entry[] }>(root, { action: 'list' })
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
    await symlink(join(repo, 'storage'), join(dir, 'source/storage'), 'dir')
    await symlink(join(repo, 'scripts'), join(dir, 'source/scripts'), 'dir')
    await cp(join(repo, 'adapters/npm/package.json'), join(npm, 'package.json'))
    await symlink(join(repo, 'core'), join(dir, 'source/core'), 'dir')
    await symlink(join(repo, 'node_modules'), join(dir, 'source/node_modules'), 'dir')
    return join(adapters, 'codex/index.ts')
  }
  return { marketplace, plugin, run, seed, latest, query, sourceLauncher }
}
