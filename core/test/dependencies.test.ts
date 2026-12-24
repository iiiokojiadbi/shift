import { expect, test } from 'bun:test'
import { dirname, resolve } from 'node:path'

// Follow the imports left after TypeScript erasure, including re-exports.
test('core, adapters and archive have no runtime import cycles', async () => {
  const root = resolve(import.meta.dir, '../..')
  const transpiler = new Bun.Transpiler({ loader: 'ts' })
  const files = new Set<string>()
  for (const pattern of [
    'core/src/**/*.ts',
    'adapters/{npm,codex}/*.ts',
    'adapters/npm/{omp,pi,opencode}/*.ts',
    'adapters/codex/{hooks,launcher}/*.ts',
    'adapters/claude-code/hooks/**/*.ts',
    'storage/*.mjs',
    'storage/{documents,backup}/*.mjs',
  ]) {
    const modules = Array.from(new Bun.Glob(pattern).scanSync({ cwd: root, absolute: true }))
    expect(modules.length).toBeGreaterThan(0)
    for (const file of modules) files.add(file)
  }
  const visited = new Set<string>()
  const path: string[] = []
  async function visit(file: string) {
    if (visited.has(file)) return
    const at = path.indexOf(file)
    if (at >= 0)
      throw Error(
        path
          .slice(at)
          .concat(file)
          .map(name => name.slice(root.length + 1))
          .join(' → '),
      )
    path.push(file)
    for (const entry of transpiler.scan(await Bun.file(file).text()).imports) {
      if (!entry.path.startsWith('.')) continue
      const name = resolve(dirname(file), entry.path)
      const dependency = [name, name + '.ts', resolve(name, 'index.ts')].find(candidate => files.has(candidate))
      if (dependency) await visit(dependency)
    }
    path.pop()
    visited.add(file)
  }
  expect(files.has(resolve(root, 'core/src/index.ts'))).toBe(true)
  for (const file of files) await visit(file)
})
