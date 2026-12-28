// Assemble the distributable plugin outside the checkout, without touching any npm registry or host profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, posix, relative, resolve, sep } from 'node:path'
import { buildRuntime } from './build-codex'
import { packDirectory } from './pack-directory'
import { checkPackageImports } from './package-imports'
import { archiveFiles, workspaceFiles } from './workspace-files'

const ROOT = resolve(import.meta.dirname, '..')
const readJSON = async (path: string) => JSON.parse(await readFile(path, 'utf8'))
const writeJSON = (path: string, value: unknown) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`)

// Preserve the hook declarations for the host's static scan. Only the relative
// imports into the shared source tree change when entries move to the package root.
export async function stageModule(path: string, destination: string, target: string) {
  const prefix = '../'.repeat(target.split('/').length - 1) || './'
  const source = await readFile(path, 'utf8')
  const text = (path.startsWith(join(ROOT, 'core/test/')) ? source.replace(/(from\s+['"])\.\.\/src\//g, '$1../core/') : source)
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

export async function assemble(main: string, gitHead: string) {
  execFileSync(process.execPath, ['scripts/build-workspace.ts'], { cwd: ROOT, stdio: 'inherit' })
  assert.match(gitHead, /^[0-9a-f]{40}$/)
  const npm = join(ROOT, 'adapters/npm')
  const claude = join(ROOT, 'adapters/claude-code')
  const codex = join(ROOT, 'adapters/codex/plugin')
  const manifest = await readJSON(join(npm, 'package.json'))
  const claudeManifest = await readJSON(join(claude, '.claude-plugin/plugin.json'))
  const codexManifest = await readJSON(join(codex, '.codex-plugin/plugin.json'))
  assert.equal(claudeManifest.version, manifest.version, 'Claude Code version differs from npm')
  assert.equal(codexManifest.version, manifest.version, 'Codex version differs from npm')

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
          .filter(path => existsSync(path))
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
    if (name === 'core') await copy(join(ROOT, 'core/src'), name)
    else await copy(join(name === 'README.md' || name === 'LICENSE' ? ROOT : npm, name), name)
  }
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
  for (const name of archiveFiles) await copy(join(ROOT, 'storage', name), `archive/${name}`)
  for (const name of ['tokens.mjs', 'documents/anchors.mjs', 'selectors.mjs']) {
    const bundle = await Bun.build({ entrypoints: [join(ROOT, 'storage', name)], target: 'bun', minify: true })
    if (!bundle.success || bundle.outputs.length !== 1) throw Error(`Could not bundle archive/${name}`)
    await Bun.write(join(main, 'archive', name), bundle.outputs[0])
    include(`archive/${name}`)
  }
  for (const name of workspaceFiles) await copy(join(ROOT, 'workspace', name), `workspace/${name}`)
  // The migration guide must remain reachable even when the project cannot load.
  const link = 'https://github.com/iiiokojiadbi/shift/blob/main/docs/upgrade.md#upgrading-an-existing-project'
  for (const path of ['core/project/settings.ts', 'workspace/project.mjs', 'runtime.js', 'archive/store.mjs']) {
    const file = join(main, path)
    const text = await readFile(file, 'utf8')
    assert.ok(text.includes(link), 'Missing upgrade link in ' + path)
    await writeFile(file, text.replaceAll(link, link.replace('/main/', '/' + gitHead + '/')))
  }
  await writeJSON(join(main, 'package.json'), { ...manifest, files, gitHead })
  assert.ok(expected.includes('core/texts/upgrade-guide.ts'))
  assert.ok(!expected.some(path => path.startsWith('hooks/core/')))
  await checkPackageImports(main)
  return expected
}

export async function packRelease(output: string, gitHead: string) {
  assert.equal(resolve(output), output)
  await mkdir(output)
  const stage = join(output, '.stage')
  await mkdir(stage)
  try {
    const main = join(stage, 'main')
    const expected = await assemble(main, gitHead)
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
  const [output, ...extra] = process.argv.slice(2)
  if (!output || extra.length) throw new Error('Usage: bun run pack:npm <new-output-directory>')
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
  const { main } = await packRelease(resolve(output), commit)
  console.log(main.path)
}
