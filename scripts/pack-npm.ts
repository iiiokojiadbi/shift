// Assemble the distributable plugin outside the checkout, without touching any npm registry or host profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, posix, relative, resolve, sep } from 'node:path'
import { buildRuntime } from './build-codex'
import { packDirectory } from './pack-directory'
import { checkPackageImports } from './package-imports'
import { archiveFiles, cliFiles, projectFiles, webFiles } from './workspace-files'

const ROOT = resolve(import.meta.dirname, '..')
const readJSON = async (path: string) => JSON.parse(await readFile(path, 'utf8'))
const writeJSON = (path: string, value: unknown) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`)

// Preserve the hook declarations for the host's static scan. Only the relative
// imports into the shared source tree change when entries move to the package root.
export async function stageModule(path: string, destination: string, target: string) {
  const prefix = '../'.repeat(target.split('/').length - 1) || './'
  const source = await readFile(path, 'utf8')
  const text = (path.startsWith(join(ROOT, 'core/test/')) ? source.replace(/(from\s+['"])\.\.\/src\//g, '$1../core/') : source)
    .replace(/(from\s+['"])(?:\.\.\/)+storage\/node(['"])/g, `$1${prefix}store$2`)
    .replace(/(from\s+['"])(?:\.\.\/)+core\/src\//g, `$1${prefix}core/`)
    .replace(/(from\s+['"])(?:\.\.\/)+core\/test\//g, '$1./')
  await writeFile(destination, text)
}

export async function addPluginTests(plugin: string) {
  await mkdir(join(plugin, 'tests'))
  for (const name of ['archive-fixture.ts', 'data.ts'])
    await stageModule(join(ROOT, 'core/test', name), join(plugin, 'tests', name), 'tests/' + name)
  const test = 'tests/shift.test.ts'
  await stageModule(join(ROOT, 'adapters/claude-code', test), join(plugin, test), test)
}

export type Product = 'plugin' | 'runtime' | 'web'

export async function assemble(main: string, gitHead: string, product: Product = 'plugin') {
  const web = product === 'web'
  const plugin = product === 'plugin'
  execFileSync(process.execPath, [web ? 'scripts/build-workspace.ts' : 'scripts/build-readers.ts'], { cwd: ROOT, stdio: 'inherit' })
  assert.match(gitHead, /^[0-9a-f]{40}$/)
  const npm = join(ROOT, 'adapters/npm')
  const mainPackage = await readJSON(join(npm, 'package.json'))
  const manifest = plugin
    ? mainPackage
    : web
      ? await readJSON(join(ROOT, 'workspace/server/package.json'))
      : {
          name: '@shift-internal/runtime',
          private: true,
          protocol: 1,
          version: mainPackage.version,
          license: mainPackage.license,
          engines: mainPackage.engines,
          bin: mainPackage.bin,
          files: ['core', 'store.ts', 'host.ts', 'host', 'LICENSE'],
        }

  await mkdir(main)
  const expected = ['package.json']
  const files: string[] = []
  const include = (name: string) => {
    files.push(name)
    expected.push(name)
  }
  async function copy(source: string, name: string) {
    files.push(name)
    // Directories take their inventory from Git. Ignored files in a development plugin never enter a release.
    const directory = (await lstat(source)).isDirectory()
    const paths = directory
      ? execFileSync('git', ['ls-files', '-z', '--', `${relative(ROOT, source).split(sep).join('/')}/`], { cwd: ROOT, encoding: 'utf8' })
          .split('\0')
          .filter(Boolean)
          .map(path => join(ROOT, path))
          .filter(path => existsSync(path) && path !== join(source, 'package.json'))
      : [source]
    // Include a newly added source module in an uncommitted candidate only when packaged code imports it.
    // Private untracked files alongside the plugin stay out of the archive.
    if (directory) {
      const inside = new Set(paths)
      const imports = new Bun.Transpiler({ loader: 'ts' })
      for (const entry of paths) {
        if (!entry.endsWith('.ts') || entry.endsWith('.d.ts')) continue
        for (const spec of imports.scanImports(await readFile(entry, 'utf8'))) {
          if (!spec.path.startsWith('.')) continue
          const target = resolve(dirname(entry), spec.path)
          if (!relative(source, target) || relative(source, target).startsWith('..')) continue
          for (const candidate of [`${target}.ts`, join(target, 'index.ts')]) {
            if (!inside.has(candidate) && existsSync(candidate)) {
              inside.add(candidate)
              paths.push(candidate)
              break
            }
          }
        }
      }
    }
    assert.ok(paths.length, `No declared files under ${source}`)
    for (const path of paths) {
      assert.ok((await lstat(path)).isFile(), `Expected a regular release file: ${path}`)
      const target = directory ? posix.join(name, relative(source, path).split(sep).join('/')) : name
      const destination = join(main, target)
      await mkdir(dirname(destination), { recursive: true })
      if (target.endsWith('.ts') && !target.startsWith('core/') && !target.endsWith('.d.ts')) {
        await stageModule(path, destination, target)
      } else await copyFile(path, destination)
      expected.push(target)
    }
  }

  for (const name of manifest.files) {
    if (name === 'store.ts') await copy(join(ROOT, 'storage/node.ts'), name)
    else if (name === 'core') await copy(join(ROOT, 'core/src'), name)
    else await copy(join(name === 'README.md' || name === 'LICENSE' ? ROOT : npm, name), name)
  }
  if (plugin) {
    const claude = join(ROOT, 'adapters/claude-code')
    const codex = join(ROOT, 'adapters/codex/plugin')
    const claudeManifest = await readJSON(join(claude, '.claude-plugin/plugin.json'))
    const codexManifest = await readJSON(join(codex, '.codex-plugin/plugin.json'))
    assert.equal(claudeManifest.version, manifest.version, 'Claude Code version differs from npm')
    assert.equal(codexManifest.version, manifest.version, 'Codex version differs from npm')
    // npm has no sibling documentation tree. Link to the files for this exact build.
    const readme = join(main, 'README.md')
    await writeFile(
      readme,
      (await readFile(readme, 'utf8')).replace(
        /\]\((?=[A-Za-z0-9_.-]+(?:\/|\)|#))/g,
        `](https://github.com/iiiokojiadbi/shift/blob/${gitHead}/`,
      ),
    )
    for (const name of ['hooks', 'types']) await copy(join(claude, name), name)
    for (const name of ['hooks', 'skills']) await copy(join(codex, name), `codex/${name}`)
    await copy(join(codex, 'mcp-servers.json'), 'mcp-servers.json')
    await buildRuntime(join(main, 'runtime.js'))
    include('runtime.js')
    await mkdir(join(main, '.claude-plugin'))
    await mkdir(join(main, '.codex-plugin'))
    await writeJSON(join(main, '.claude-plugin/plugin.json'), claudeManifest)
    await writeJSON(join(main, '.codex-plugin/plugin.json'), {
      ...codexManifest,
      hooks: './codex/hooks/hooks.json',
      skills: './codex/skills/',
    })
    include('.claude-plugin/plugin.json')
    include('.codex-plugin/plugin.json')
  }
  for (const name of archiveFiles) await copy(join(ROOT, 'storage', name), `archive/${name}`)
  for (const name of ['tokens.mjs', 'documents/anchors.mjs', 'selectors.mjs']) {
    const bundle = await Bun.build({ entrypoints: [join(ROOT, 'storage', name)], target: 'bun', minify: true })
    if (!bundle.success || bundle.outputs.length !== 1) throw Error(`Could not bundle archive/${name}`)
    await Bun.write(join(main, 'archive', name), bundle.outputs[0])
    include(`archive/${name}`)
  }
  for (const name of [...projectFiles, ...(web ? webFiles : cliFiles)]) await copy(join(ROOT, 'workspace', name), `workspace/${name}`)
  // The migration guide must remain reachable even when the project cannot load.
  const link = 'https://github.com/iiiokojiadbi/shift/blob/main/docs/upgrade.md#upgrading-an-existing-project'
  for (const path of [
    'workspace/project.mjs',
    'archive/store.mjs',
    ...(!web ? ['core/project/settings.ts'] : []),
    ...(plugin ? ['runtime.js'] : []),
  ]) {
    const file = join(main, path)
    const text = await readFile(file, 'utf8')
    assert.ok(text.includes(link), 'Missing upgrade link in ' + path)
    await writeFile(file, text.replaceAll(link, link.replace('/main/', '/' + gitHead + '/')))
  }
  // The Roam build copies this private set across repositories. Cover both
  // file names and content so a stale or incomplete build fails before use.
  const inventory = product === 'runtime' ? expected.slice(1).sort() : files
  if (product === 'runtime') {
    const hashes = await Promise.all(
      inventory.map(async name => [
        name,
        createHash('sha256')
          .update(await readFile(join(main, name)))
          .digest('hex'),
      ]),
    )
    manifest.integrity = createHash('sha256').update(JSON.stringify(hashes)).digest('hex')
  }
  await writeJSON(join(main, 'package.json'), { ...manifest, files: inventory, gitHead })
  if (!web) assert.ok(expected.includes('core/texts/upgrade-guide.ts'))
  assert.ok(!expected.some(path => path.startsWith('hooks/core/')))
  await checkPackageImports(main)
  return expected
}

export async function packRelease(output: string, gitHead: string, product: 'plugin' | 'web' = 'plugin') {
  assert.equal(resolve(output), output)
  await mkdir(output)
  const stage = join(output, '.stage')
  await mkdir(stage)
  try {
    const main = join(stage, 'main')
    const expected = await assemble(main, gitHead, product)
    const packed = packDirectory(main, output, expected)
    const shipped = JSON.parse(execFileSync('tar', ['-xOzf', packed.path, 'package/package.json'], { encoding: 'utf8' }))
    assert.equal(shipped.gitHead, gitHead, `Missing release commit in ${packed.path}`)
    console.log(`${shipped.name}@${shipped.version}: ${expected.length} files, ${(packed.size / 1024).toFixed(0)} KiB`)
    return { main: packed }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const web = args[0] === '--web'
  if (web) args.shift()
  const [output, ...extra] = args
  if (!output || extra.length) throw new Error('Usage: bun run pack:npm <new-output-directory>')
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
  const { main } = await packRelease(resolve(output), commit, web ? 'web' : 'plugin')
  console.log(main.path)
}
