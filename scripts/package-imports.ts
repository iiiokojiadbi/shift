// Check the assembled tree before adding development tests. Resolution through
// the checkout or a hoisted dependency could hide an omitted package file.
import { readdir, readFile } from 'node:fs/promises'
import { join, posix } from 'node:path'

const ts = new Bun.Transpiler({ loader: 'ts' })
const js = new Bun.Transpiler({ loader: 'js' })
const parsers = new Map([
  ['.ts', ts],
  ['.cts', ts],
  ['.mts', ts],
  ['.tsx', new Bun.Transpiler({ loader: 'tsx' })],
  ['.js', js],
  ['.cjs', js],
  ['.mjs', js],
  ['.jsx', new Bun.Transpiler({ loader: 'jsx' })],
])
const extensions = [...parsers.keys(), '.json']

export async function checkPackageImports(root: string) {
  const files = new Set<string>()
  async function inventory(dir: string) {
    for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
      const path = posix.join(dir, entry.name)
      if (entry.isFile()) files.add(path)
      else if (entry.isDirectory() && entry.name !== 'node_modules') await inventory(path)
    }
  }
  await inventory('')
  for (const file of files) {
    const parser = parsers.get(posix.extname(file))
    if (!parser || file.endsWith('.d.ts')) continue
    for (const spec of parser.scanImports((await readFile(join(root, file), 'utf8')).replace(/^#!.*/, ''))) {
      if (!spec.path.startsWith('.')) continue
      const target = posix.join(posix.dirname(file), spec.path)
      if (files.has(target)) continue
      if (extensions.some(ext => files.has(target + ext) || files.has(posix.join(target, 'index' + ext)))) continue
      throw new Error(`Missing package import ${spec.path} from ${file}`)
    }
  }
}
