// Install the actual tarball away from the checkout and exercise its executable and self-contained runtime.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { outsideTerminalEnv } from '../adapters/npm/test/scratch'
import { addPluginTests } from './pack-npm'
import { checkPackageImports } from './package-imports'

const output = process.argv[2]
if (!output) throw Error('Usage: bun scripts/check-packed-npm.ts ARTIFACT_DIRECTORY')
const [tarball, ...more] = (await readdir(output)).filter(name => name.endsWith('.tgz'))
assert.ok(tarball && !more.length, 'Expected one shared npm package')
const base = join(tmpdir(), 'shift')
await mkdir(base, { recursive: true })
const dir = await mkdtemp(join(base, 'verify-workspace-'))
try {
  const json = async (path: string) => JSON.parse(await readFile(path, 'utf8'))
  const env = {
    ...outsideTerminalEnv(),
    SHIFT_WORKSPACE_HOME: join(dir, 'state'),
    SHIFT_RUNTIME_CACHE: join(dir, 'cache'),
    npm_config_cache: join(dir, 'npm-cache'),
  }
  const run = (cmd: string, args: string[], cwd = dir, input?: string) =>
    execFileSync(cmd, args, { cwd, env, input, encoding: 'utf8', timeout: 150000 })
  await writeFile(join(dir, 'package.json'), '{"private":true}')
  run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', resolve(output, tarball)])
  const root = join(dir, 'node_modules/@iiiokojiadbi/shift'),
    man = await json(join(root, 'package.json'))
  const readme = await readFile(join(root, 'README.md'), 'utf8')
  assert.ok(readme.includes(`/blob/${man.gitHead}/README.ru.md`))
  assert.ok(readme.includes(`/blob/${man.gitHead}/docs/install.md`))
  assert.ok(readme.includes(`/blob/${man.gitHead}/LICENSE)`))
  const archiveStore = await readFile(join(root, 'archive/store.mjs'), 'utf8')
  assert.ok(archiveStore.includes(`/blob/${man.gitHead}/docs/upgrade.md#upgrading-an-existing-project`))
  const license = await readFile(join(root, 'LICENSE'), 'utf8')
  assert.equal(license, await readFile(new URL('../LICENSE', import.meta.url), 'utf8'))
  const identifier = license.match(/^SPDX-License-Identifier: (.+)$/m)?.[1]
  assert.ok(identifier, 'Missing SPDX identifier in LICENSE')
  assert.equal(man.license, 'SEE LICENSE IN LICENSE')
  assert.match(man.gitHead, /^[a-f0-9]{40}$/)
  for (const file of ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json']) {
    const plugin = await json(join(root, file))
    assert.equal(plugin.version, man.version)
    assert.equal(plugin.license, identifier, `License mismatch in ${file}`)
  }
  await checkPackageImports(root)
  for (const path of [
    man.pi.extensions[0],
    man.omp.extensions[0],
    man.exports['./server'],
    man.exports['./tui'],
    'archive/documents/anchors.mjs',
    'archive/backup/publish.mjs',
    'archive/backup/restore.mjs',
    'hooks/hooks.json',
    'codex/hooks/hooks.json',
    'mcp-servers.json',
    man.bin.sft,
    man.bin['sft-host'],
  ])
    assert.ok((await stat(join(root, path))).isFile())
  for (const path of ['hooks/core', 'tests', '.claude-plugin/types']) await assert.rejects(stat(join(root, path)), { code: 'ENOENT' })
  assert.ok((await stat(join(root, 'core/index.ts'))).isFile())
  const pluginCheck = (action: string) =>
    execFileSync('claude', ['plugin', action, root], {
      cwd: dir,
      env: { ...env, HOME: dir, USERPROFILE: dir, CLAUDE_CONFIG_DIR: join(dir, 'profile') },
      timeout: 60000,
    })
  pluginCheck('validate')
  await addPluginTests(root)
  pluginCheck('test')
  const project = join(dir, 'project')
  await mkdir(join(project, '.shift'), { recursive: true })
  const archive = (req: object) =>
    JSON.parse(run('bun', [join(root, 'archive/cli.mjs'), join(project, '.shift/history.db')], project, JSON.stringify(req)))
  archive({ action: 'working-write', changes: { board: { text: 'Shared goals' }, decisions: { text: 'Verbatim rule' } } })
  assert.equal(archive({ action: 'working-list' })['decisions'].text, 'Verbatim rule')
  const hello = run(
    'bun',
    ['--no-env-file', '--no-install', join(root, man.bin['sft-host'])],
    dir,
    JSON.stringify({ version: 1, id: 'probe', op: 'hello' }) + '\n',
  )
  assert.equal(JSON.parse(hello).result.version, 1)
  const bin = join(dir, 'node_modules/.bin/sft')
  const cli = (...args: string[]) =>
    JSON.parse(
      execFileSync(
        process.platform === 'win32' ? 'bun' : bin,
        [...(process.platform === 'win32' ? [join(root, man.bin.sft)] : []), ...args, '--json'],
        {
          cwd: project,
          env: { ...env, HOME: dir, USERPROFILE: dir },
          encoding: 'utf8',
          timeout: 150000,
        },
      ),
    )
  const settings = join(project, '.shift/settings.toml')
  await writeFile(settings, 'schema_version = 3\n')
  assert.throws(
    () => cli('records', 'board'),
    (e: Error) => e.message.includes('/blob/' + man.gitHead + '/docs/upgrade.md#upgrading-an-existing-project'),
  )
  assert.equal(await readFile(settings, 'utf8'), 'schema_version = 3\n')
  await writeFile(join(project, '.shift/settings.toml'), 'schema_version = 4\n')
  await writeFile(join(project, '.shift/workspace.toml'), 'schema_version = 1\n[cases]\ndefault_status = "hold"')
  assert.equal(cli('settings').cases.default_status, 'hold')
  const card = cli('case', 'create', 'Pack smoke')
  assert.equal(card.status, 'Hold')
  assert.equal(cli('case', 'show', card.id).title, 'Pack smoke')
  assert.equal(archive({ action: 'case-read', key: card.id }).title, 'Pack smoke')
  assert.equal(cli('case', 'list', '--open', '--criteria', 'none')[0].id, card.id)
  assert.equal(cli('case', 'item', card.id, 'decision', 'new', 'Keep', '--revision', '1').decision, '- Keep')
  assert.equal(cli('case', 'item', card.id, 'decision').items[0].text, 'Keep')
  const idea = cli('idea', 'create', 'Pack check', '--point', 'Find me')
  assert.equal(cli('idea', 'list', '--search', 'find')[0].id, idea.id)
  assert.equal(cli('decisions'), 'Verbatim rule')
  assert.deepEqual(cli('history'), [])
  const fromWeb = run(
    'bun',
    [
      '--no-install',
      '-e',
      `const { webArchive } = await import(process.argv[1])
       const { projectIdentity } = await import(process.argv[2])
       const root = process.cwd()
       const archive = webArchive()
       try {
         console.log(await archive.call(projectIdentity(root, true), root, '{"action":"working-list"}'))
       } finally {
         await archive.close()
       }`,
      join(root, 'workspace/server/archive.mjs'),
      join(root, 'workspace/storage/catalog.mjs'),
    ],
    project,
  )
  assert.equal(JSON.parse(fromWeb)['board'].text, 'Shared goals')
  assert.doesNotMatch(run('bun', [join(root, man.bin.sft), '--help'], project), /\bmigrate\b/)
  if (process.platform !== 'win32') {
    await writeFile(join(project, 'bunfig.toml'), 'preload = ["./unavailable.mjs"]')
    assert.equal(cli('case', 'show', card.id).title, card.title)
    await rm(join(project, 'bunfig.toml'))
  }
  assert.equal(
    run(
      'bun',
      [
        '-e',
        `import {nodeStore} from ${JSON.stringify(join(root, 'store.ts'))};console.log(JSON.parse(await nodeStore.archive(process.cwd(),'{"action":"working-list"}'))["board"].text)`,
      ],
      project,
    ).trim(),
    'Shared goals',
  )
  await assert.rejects(stat(env.SHIFT_RUNTIME_CACHE), { code: 'ENOENT' })
  // A marketplace checkout has no node_modules. Two hosts can start together on its first run.
  const standalone = join(dir, 'marketplace', 'archive')
  await cp(join(root, 'archive'), standalone, { recursive: true })
  const probe = () =>
    promisify(execFile)(
      'bun',
      [
        '--no-install',
        '--no-env-file',
        '-e',
        'console.log(JSON.stringify(await (await import(process.argv[1])).archiveCall(process.argv[2],{action:"count-tokens",texts:["hello"]})))',
        join(standalone, 'archive.mjs'),
        join(project, '.shift/history.db'),
      ],
      { cwd: project, env, timeout: 15000 },
    )
  const cold = await Promise.all([probe(), probe()])
  assert.ok(cold.every(result => result.stdout.trim() === '[1]'))
  await assert.rejects(stat(env.SHIFT_RUNTIME_CACHE), { code: 'ENOENT' })
  console.log('Installed archive, workspace command, host manifests, Bun storage and concurrent marketplace startup passed.')
} finally {
  await rm(dir, { recursive: true, force: true })
}
