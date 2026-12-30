// Local catalogs use the same staged layout as npm. Test fixtures stay out of the release.
import { execFileSync } from 'node:child_process'
import { existsSync, renameSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

const product = process.argv[2] ?? 'plugin'
if (product !== 'plugin' && product !== 'runtime' && product !== 'web') throw Error('Choose plugin, runtime or web.')
await mkdir(dist, { recursive: true })
const stage = await mkdtemp(join(dist, '.build-'))
try {
  const target = join(dist, product)
  const previous = join(dist, '.previous-' + product)
  // Always retire into the disposable stage. A partial cleanup cannot
  // block the next build or overwrite a previous, known-good tree.
  if (existsSync(previous)) renameSync(previous, existsSync(target) ? join(stage, 'retired') : target)
  const next = join(stage, product)
  await assemble(next, commit, product)
  if (product === 'plugin') await addPluginTests(next)
  const replacing = existsSync(target)
  if (replacing) renameSync(target, previous)
  try {
    renameSync(next, target)
  } catch (error) {
    if (replacing) renameSync(previous, target)
    throw error
  }
  if (replacing) renameSync(previous, join(stage, 'old'))
  if (product === 'plugin') {
    await catalog('.agents/plugins/marketplace.json', { source: 'local', path: './plugin' })
    await catalog('.claude-plugin/marketplace.json', './plugin')
  }
} finally {
  await rm(stage, { recursive: true, force: true })
}
