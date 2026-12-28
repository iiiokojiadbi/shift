import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkPackageImports } from '../../../scripts/package-imports'

test('only shipped modules can satisfy transitive imports', async () => {
  const base = join(tmpdir(), 'shift')
  await mkdir(base, { recursive: true })
  const dir = await mkdtemp(join(base, 'package-imports-'))
  try {
    const root = join(dir, 'package')
    await mkdir(join(root, 'sub'), { recursive: true })
    await writeFile(join(root, 'index.ts'), "#!/usr/bin/env bun\nimport 'host'; export * from './sub'")
    await writeFile(join(root, 'sub/index.ts'), "export const load = () => import('../inner.mjs')")
    await writeFile(join(root, 'inner.mjs'), "import './omitted'")
    await expect(checkPackageImports(root)).rejects.toThrow('Missing package import ./omitted from inner.mjs')
    await writeFile(join(root, 'omitted.ts'), 'export {}')
    await checkPackageImports(root)
    for (const extension of ['cjs', 'cts', 'mts', 'tsx', 'jsx']) {
      const module = 'dependency.' + extension
      await writeFile(join(root, module), "module.exports = require('./missing.cjs')")
      await writeFile(join(root, 'omitted.ts'), `import './${module}'`)
      await expect(checkPackageImports(root)).rejects.toThrow('Missing package import ./missing.cjs from ' + module)
      await rm(join(root, module))
    }
    await writeFile(join(dir, 'external.ts'), 'export {}')
    await writeFile(join(root, 'omitted.ts'), "import '../external'")
    await expect(checkPackageImports(root)).rejects.toThrow('Missing package import ../external from omitted.ts')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
