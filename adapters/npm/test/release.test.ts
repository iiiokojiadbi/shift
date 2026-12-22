import { afterAll, beforeAll, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { temporaryDisablements } from '../../../scripts/temporary-disablements'
import { cleanup, isolateGit, scratch } from './scratch'

beforeAll(isolateGit)
afterAll(cleanup)

test('release reminders follow the checked tree, not later edits or documentation examples', async () => {
  const root = await scratch('release')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-q')
  const file = join(root, 'route.ts')
  await writeFile(join(root, '.gitignore'), 'private.js\n')
  await writeFile(join(root, 'guide.md'), '// TEMP-DISABLED(example): not code\n')
  await writeFile(join(root, 'private.js'), '// TEMP-DISABLED(private): ignored\n')
  await writeFile(file, 'const example = `\n// TEMP-DISABLED(string): not a marker\n`\n')
  await writeFile(join(root, 'example.css'), '/* An example:\n/* TEMP-DISABLED(example): not a switch */\n')
  git('add', '.')
  expect(temporaryDisablements(root)).toBeUndefined()
  expect(temporaryDisablements(root, git('write-tree'))).toBeUndefined()

  await writeFile(file, '\n  // TEMP-DISABLED(route): double delivery\n')
  git('add', 'route.ts')
  const tree = git('write-tree')
  await writeFile(file, 'export {}\n')
  await writeFile(join(root, 'panel.css'), '/* TEMP-DISABLED(panel): clips text */\n')
  const candidate = temporaryDisablements(root, tree)
  expect(candidate).toContain('route.ts:2:  // TEMP-DISABLED(route): double delivery')
  expect(candidate).not.toContain('panel.css')
  const preview = temporaryDisablements(root)
  expect(preview).toContain('panel.css:1:/* TEMP-DISABLED(panel): clips text */')
  expect(preview).not.toContain('route.ts')
  await writeFile(file, '// TEMP-DISABLED(broken): incomplete\nconst value =')
  const incomplete = temporaryDisablements(root)
  expect(incomplete).toContain('route.ts: could not read or parse')
  expect(incomplete).toContain('panel.css:1:')
  expect(temporaryDisablements(root, 'missing-revision')).toContain('Review them manually')
})
