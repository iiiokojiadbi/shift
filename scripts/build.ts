// Local catalogs use the same staged layout as npm. Test fixtures stay out of the release.
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { addPluginTests, assemble } from './pack-npm'

const root = resolve(import.meta.dirname, '..')
const dist = join(root, 'dist')
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()

async function catalog(file: string, source: unknown) {
  const path = join(dist, file)
  const data = JSON.parse(await readFile(join(root, file), 'utf8'))
  data.plugins[0].source = source
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`)
}

await mkdir(dist, { recursive: true })
const stage = await mkdtemp(join(dist, '.build-'))
try {
  const plugin = join(stage, 'plugin')
  await assemble(plugin, commit)
  await addPluginTests(plugin)
  await rm(join(dist, 'plugin'), { recursive: true, force: true })
  await rename(plugin, join(dist, 'plugin'))
  await catalog('.agents/plugins/marketplace.json', { source: 'local', path: './plugin' })
  await catalog('.claude-plugin/marketplace.json', './plugin')
} finally {
  await rm(stage, { recursive: true, force: true })
}
