// The catalog points at one immutable snapshot. Only an explicit selection can move it.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { packRelease } from './pack-npm'

const checkout = resolve(import.meta.dirname, '..')
const state = process.env.XDG_STATE_HOME
const root = join(state && isAbsolute(state) ? state : join(homedir(), '.local', 'state'), 'shift', 'previews')
const builds = join(root, 'builds')
const manifest = '.codex-plugin/plugin.json'
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex').slice(0, 20)

function previewManifest(text: string, id: string) {
  const plugin = JSON.parse(text)
  return { ...plugin, version: `${plugin.version}-preview.h${id}` }
}

// Reject an edited snapshot before pointing the marketplace at it, even on rollback.
async function verify(id: string) {
  const dir = join(builds, id)
  const bytes = await readFile(join(dir, 'candidate.tgz'))
  assert.equal(digest(bytes), id, 'Preview archive has changed')
  const expected = await new Bun.Archive(bytes).files()
  const original = expected.get(`package/${manifest}`)
  assert.ok(original, 'Missing plugin manifest')
  const plugin = previewManifest(await original.text(), id)
  const tree = join(dir, 'plugin')
  for (const entry of await readdir(tree, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue
    const path = join(entry.parentPath, entry.name)
    const name = relative(tree, path).split(sep).join('/')
    const file = expected.get(`package/${name}`)
    assert.ok(entry.isFile() && file, `Unexpected preview entry ${name}`)
    const contents = name === manifest ? Buffer.from(json(plugin)) : await file.bytes()
    assert.ok((await readFile(path)).equals(contents), `Edited preview file ${name}`)
    expected.delete(`package/${name}`)
  }
  assert.equal(expected.size, 0, 'Incomplete preview')
  return plugin
}

async function build() {
  for (const script of ['sync-core', 'build:workspace', 'build:codex']) {
    execFileSync(process.execPath, ['run', script], { cwd: checkout, stdio: 'inherit' })
  }
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).trim()
  await mkdir(builds, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(join(root, '.prepare-'))
  try {
    const { main } = await packRelease(join(stage, 'pack'), commit)
    const id = digest(await readFile(main.path))
    const candidate = join(builds, id)
    await rename(main.path, join(stage, 'candidate.tgz'))
    await rm(join(stage, 'pack'), { recursive: true })
    execFileSync('tar', ['-xzf', 'candidate.tgz'], { cwd: stage })
    await rename(join(stage, 'package'), join(stage, 'plugin'))
    const path = join(stage, 'plugin', manifest)
    await writeFile(path, json(previewManifest(await readFile(path, 'utf8'), id)))
    try {
      await rename(stage, candidate)
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    }
    await verify(id)
    console.log(`Preview ${id}\n${join(candidate, 'candidate.tgz')}\nbun run preview:select ${id}`)
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

async function select(id: string) {
  const plugin = await verify(id)
  const catalog = join(root, '.agents/plugins')
  await mkdir(catalog, { recursive: true, mode: 0o700 })
  const pending = join(catalog, `.${randomUUID()}`)
  try {
    const source = { source: 'local', path: `./builds/${id}/plugin` }
    await writeFile(pending, json({ name: 'shift-preview', plugins: [{ name: plugin.name, source }] }), { flag: 'wx' })
    await rename(pending, join(catalog, 'marketplace.json'))
  } finally {
    await rm(pending, { force: true })
  }
  console.log(`Selected ${plugin.version} in ${root}. No plugin installed.`)
}

const [action, id, ...extra] = process.argv.slice(2)
if (action === 'build' && id === undefined) await build()
else if (action === 'select' && /^[0-9a-f]{20}$/.test(id ?? '') && !extra.length) await select(id)
else throw Error('Usage: bun run preview | bun run preview:select <id>')
