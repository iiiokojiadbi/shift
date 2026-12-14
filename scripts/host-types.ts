// Interactive setup only. The host emits declarations when it loads a local mod.
// Never import the session's connected tool definitions into the adapter.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const plugin = join(root, 'dist/plugin')
const declarations = join(root, 'adapters/claude-code/.claude-plugin/types')
const files = ['tsconfig.json', 'claude-code/index.d.ts', 'claude-code-tools/index.d.ts']
if (process.argv.includes('--check')) {
  if (files.every(file => existsSync(join(declarations, file)))) process.exit(0)
  console.error('Missing host declarations. Run bun run setup:types once, then retry the type check.')
  process.exit(1)
}
const base = join(tmpdir(), 'shift')
await mkdir(base, { recursive: true })
const cwd = await mkdtemp(join(base, 'host-types-'))
try {
  console.log('Exit the interactive session when the prompt appears. No message is needed.')
  execFileSync('claude', ['--plugin-dir', plugin, '--strict-mcp-config'], { cwd, stdio: 'inherit' })
  for (const name of files) {
    const target = join(declarations, name)
    await mkdir(dirname(target), { recursive: true })
    await copyFile(join(plugin, '.claude-plugin/types', name), target)
  }
} finally {
  await rm(cwd, { recursive: true, force: true })
}
