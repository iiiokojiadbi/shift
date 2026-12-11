// Checkout plugins are independently installable directories. Keep their local runtime identical to the npm artifact.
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
const web = await Bun.build({ entrypoints: [join(root, 'workspace/web/main.js')], target: 'browser', format: 'esm' })
if (!web.success || web.outputs.length !== 1) throw Error(web.logs.join('\n'))
await sync('workspace/app.js', await web.outputs[0].text())
const result = await Bun.build({ entrypoints: [join(root, 'workspace/project.ts')], target: 'node', format: 'esm', minify: false })
if (!result.success) throw Error(result.logs.join('\n'))
await sync('workspace/project.mjs', await result.outputs[0].text())
for (const target of ['adapters/npm', 'adapters/codex/plugin', 'adapters/claude-code']) {
  for (const name of archiveFiles) await sync(`${target}/archive/${name}`, await readFile(join(root, 'runtime/archive', name)))
  for (const name of workspaceFiles) await sync(`${target}/workspace/${name}`, await readFile(join(root, 'workspace', name)))
}
