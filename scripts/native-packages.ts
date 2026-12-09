// Release variants are staged from the same launchers as the checkout plugins.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { sha256 } from './stage-beads'

export const embeddedTargets = ['linux_amd64', 'linux_arm64', 'darwin_amd64', 'darwin_arm64', 'windows_amd64']

export function platformBuild(target: string, main: { name: string; version: string }) {
  const [goos, goarch] = target.split('_')
  const os = goos === 'windows' ? 'win32' : goos
  const cpu = goarch === 'amd64' ? 'x64' : goarch
  const tag = `${os}-${cpu}`
  const version = `${main.version}-${tag}`
  return {
    os,
    cpu,
    tag,
    version,
    alias: `${main.name}-runtime-${tag}`,
    reference: `${main.name}@${version}`,
    executable: `shift-bd-${target}${goos === 'windows' ? '.exe' : ''}`,
  }
}

export type NpmManifest = {
  name: string
  version: string
  files: string[]
  repository: { url: string; directory?: string }
  optionalDependencies: Record<string, string>
}

export function platformManifest(variant: ReturnType<typeof platformBuild>, main: NpmManifest) {
  return {
    name: main.name,
    version: variant.version,
    license: 'MIT',
    os: [variant.os],
    cpu: [variant.cpu],
    files: ['LICENSE', variant.executable],
    description: `Native runtime for Shift on ${variant.tag}.`,
    repository: main.repository,
  }
}

export function packDirectory(dir: string, output: string, expected: string[]) {
  const args = [
    'pack',
    '--ignore-scripts',
    '--offline',
    '--cache',
    join(dirname(dir), '.npm-cache'),
    '--json',
    '--pack-destination',
    output,
  ]
  const [pack] = JSON.parse(execFileSync('npm', args, { cwd: dir, encoding: 'utf8' }))
  assert.deepEqual(pack.files.map((entry: { path: string }) => entry.path).sort(), [...expected].sort())
  return { path: join(output, pack.filename), integrity: pack.integrity as string, size: pack.size as number }
}

export async function nativePackages(root: string, main: NpmManifest, stage: string, output: string, gitHead: string) {
  const packages = []
  const expected = Object.fromEntries(
    embeddedTargets.map(target => {
      const variant = platformBuild(target, main)
      return [variant.alias, `npm:${variant.reference}`]
    }),
  )
  assert.deepEqual(main.optionalDependencies, expected)
  for (const target of embeddedTargets) {
    const variant = platformBuild(target, main)
    const dir = join(stage, target)
    const codex = join(root, 'adapters/codex/plugin/vendor', variant.executable)
    const claude = join(root, 'adapters/claude-code/vendor', variant.executable)
    const hash = await sha256(codex)
    assert.equal(await sha256(claude), hash, `Different checkout binaries for ${target}`)
    await mkdir(dir)
    await copyFile(codex, join(dir, variant.executable))
    await copyFile(join(root, 'runtime/beads/LICENSE'), join(dir, 'LICENSE'))
    await writeFile(join(dir, 'package.json'), `${JSON.stringify({ ...platformManifest(variant, main), gitHead }, null, 2)}\n`)
    const pack = packDirectory(dir, output, ['LICENSE', 'package.json', variant.executable])
    console.log(`${variant.reference}: ${(pack.size / 1_000_000).toFixed(1)} MB`)
    packages.push({ ...variant, ...pack, sha256: hash })
  }
  return packages
}
