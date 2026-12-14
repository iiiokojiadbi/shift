import { resolve } from 'node:path'

export async function buildRuntime(output: string) {
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dirname, '../adapters/codex/native.ts')],
    target: 'bun',
    define: { SHIFT_MARKETPLACE: 'true' },
  })
  const [entry] = build.outputs
  if (!build.success || !entry || build.outputs.length !== 1)
    throw new Error(build.logs.map(String).join('\n') || 'Expected one plugin entry.')
  await Bun.write(output, entry)
}
