import './build-guide'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
export async function sync(target: string, data: Uint8Array | string) {
  const path = join(root, target),
    bytes = Buffer.from(data)
  if ((await readFile(path).catch(() => null))?.equals(bytes)) return
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, bytes)
}
// Keep the Markdown parser off the startup path for commands that never edit list items.
for (const [name, target] of Object.entries({ project: 'project', 'case-list': 'cases/case-list' })) {
  const result = await Bun.build({
    entrypoints: [join(root, `workspace/${name}.ts`)],
    target: 'bun',
    format: 'esm',
    minify: name === 'case-list',
  })
  if (!result.success) throw new AggregateError(result.logs, 'Workspace build failed')
  await sync(`workspace/${target}.mjs`, await result.outputs[0].text())
}
