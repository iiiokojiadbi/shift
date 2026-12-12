// Checkout plugins are independently installable directories. Keep their local runtime identical to the npm artifact.
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { archiveFiles, workspaceFiles } from './workspace-files'

const root = resolve(import.meta.dirname, '..'),
  check = process.argv.includes('--check')
async function sync(target: string, data: Uint8Array | string) {
  const path = join(root, target),
    bytes = Buffer.from(data)
  if ((await readFile(path).catch(() => null))?.equals(bytes)) return
  if (check) throw Error(`${target} is stale. Run bun run build:workspace.`)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, bytes)
  if (target.endsWith('workspace/cli.mjs')) await chmod(path, 0o755)
}
const web = JSON.parse(
  execFileSync('node', ['scripts/build-web.mjs'], { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }),
) as Record<string, string>
for (const [name, data] of Object.entries(web)) await sync(`workspace/${name}`, data)
// Keep the Markdown parser off the startup path for commands that never edit list items.
for (const [name, target] of Object.entries({ project: 'project', 'case-list': 'cli/case-list' })) {
  const result = await Bun.build({
    entrypoints: [join(root, `workspace/${name}.ts`)],
    target: 'node',
    format: 'esm',
    minify: name === 'case-list',
  })
  if (!result.success) throw Error(result.logs.join('\n'))
  await sync(`workspace/${target}.mjs`, await result.outputs[0].text())
}
for (const target of ['adapters/npm', 'adapters/codex/plugin', 'adapters/claude-code']) {
  for (const name of archiveFiles) await sync(`${target}/archive/${name}`, await readFile(join(root, 'runtime/archive', name)))
  for (const name of workspaceFiles) await sync(`${target}/workspace/${name}`, await readFile(join(root, 'workspace', name)))
}
