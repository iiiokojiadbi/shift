import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
export function packDirectory(dir: string, output: string, expected: string[]) {
  const args = [
    'pack',
    '--ignore-scripts',
    '--offline',
    '--cache',
    join(dirname(dir), '.npm-cache'),
    '--json',
    '--pack-destination',
    output,
  ]
  const [pack] = JSON.parse(execFileSync('npm', args, { cwd: dir, encoding: 'utf8' }))
  assert.deepEqual(pack.files.map((entry: { path: string }) => entry.path).sort(), [...expected].sort())
  return { path: join(output, pack.filename), integrity: pack.integrity as string, size: pack.size as number }
}
