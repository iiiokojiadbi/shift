import { afterAll, beforeAll, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { covers, full, manifests, plan } from '../../../scripts/check-plan'
import { complete, key } from '../../../scripts/verify'
import { cleanup, isolateGit, scratch } from './scratch'

beforeAll(isolateGit)
afterAll(cleanup)

test('a literal change is local, but changing a recipient or inserting a value checks every suite', () => {
  const path = 'core/src/texts/user.ts'
  const before = "const author = 'Check the map.'\nconst main = author"
  const select = (after: string) => plan([{ path, before, after }]).jobs
  expect(select('const author = `Check the map first.`\nconst main = author')).toEqual(['check', 'typecheck', 'wording'])
  expect(select(before.replace('main', 'worker'))).toEqual(full)
  expect(select('const author = `Check ${name}.`\nconst main = author')).toEqual(full)
  expect(plan([{ path: 'adapters/codex/session.ts' }]).jobs).toEqual(['check', 'typecheck', 'suite:codex'])
  expect(plan([{ path: 'adapters/npm/omp.ts' }]).jobs).toEqual(['check', 'typecheck', 'suite:npm'])
  for (const shared of [
    'core/src/tools/registry.ts',
    'adapters/npm/store.ts',
    'adapters/npm/test/native-history.ts',
    'storage/records.mjs',
    'unknown',
  ]) {
    expect(plan([{ path: shared }]).jobs).toEqual(full)
  }
})

test('test reuse requires a complete run and the right coverage, environment and dependencies', () => {
  const state = { source: 'a', metadata: 'b', runtime: 'r', dependencies: 'd', browser: 'c' }
  for (const field of ['source', 'runtime', 'dependencies', 'browser'])
    expect(key('suite:workspace', state)).not.toBe(key('suite:workspace', { ...state, [field]: 'new' }))
  expect(key('suite:core', state)).toBe(key('suite:core', { ...state, metadata: 'new' }))
  expect(key('validate:plugin', state)).not.toBe(key('validate:plugin', { ...state, metadata: 'new' }))
  expect(covers('wording', new Set(['suite:core']))).toBe(true)
  expect(covers('suite:core', new Set(['wording']))).toBe(false)
  expect(complete('3 pass\n0 fail')).toBe(true)
  for (const output of ['', '0 pass', '2 pass\n1 fail', '1 pass\n12 skip', '(skip) absent browser\n1 pass'])
    expect(complete(output)).toBe(false)
})

test('development, staged checks and release reuse only successful results on the same inputs', async () => {
  const root = await scratch('verify')
  const run = (cmd: string, ...args: string[]) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: 'pipe' })
  const verify = (...args: string[]) => run(process.execPath, 'run', 'verify', ...args)
  function write(file: string, data: string) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), data)
  }
  run('git', 'init', '-q')
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'junction')
  write('.gitignore', 'node_modules\n')
  write('scripts/job.ts', "console.log('2 pass')")
  for (const file of ['verify.ts', 'check-plan.ts']) copyFileSync('scripts/' + file, join(root, 'scripts', file))
  const scripts = Object.fromEntries([...full, 'build'].map(name => [name, 'bun scripts/job.ts']))
  write('package.json', JSON.stringify({ scripts: { ...scripts, verify: 'bun scripts/verify.ts' } }))
  const version = (v: string) => {
    for (const file of manifests) write(file, JSON.stringify({ version: v, name: 'fixture' }, null, 2))
  }
  version('1.0.0')
  write('adapters/npm/omp.ts', '// adapter')
  write('cli.mjs', '// executable')
  if (process.platform !== 'win32') chmodSync(join(root, 'cli.mjs'), 0o755)
  run('git', 'add', '.')
  run('git', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base')
  write('adapters/npm/omp.ts', '// changed')
  expect(verify()).toContain('Run suite:npm')
  run('git', 'add', '.')
  expect(verify('--staged')).toContain('Reuse suite:npm')
  if (process.platform !== 'win32') {
    write('.git/hooks/pre-commit', '#!/bin/sh\nbun run verify --staged --plan > .git/plan\n')
    chmodSync(join(root, '.git/hooks/pre-commit'), 0o755)
    run('git', '-c', 'core.hooksPath=.git/hooks', 'hook', 'run', 'pre-commit')
    expect(readFileSync(join(root, '.git/plan'), 'utf8')).toContain('Reuse suite:npm')
  }
  write('adapters/npm/omp.ts', '// unstaged')
  expect(verify('--staged', '--plan')).toContain('Reuse suite:npm')
  expect(verify('--plan')).toContain('Run suite:npm')
  run('git', 'restore', 'adapters/npm/omp.ts')
  const release = verify('--full')
  expect(release).toContain('Reuse suite:npm')
  expect(release).toContain('Run suite:core')
  if (process.platform !== 'win32') {
    chmodSync(join(root, 'cli.mjs'), 0o700)
    expect(verify('--full', '--plan')).toContain('Reuse suite:core')
    chmodSync(join(root, 'cli.mjs'), 0o600)
    expect(verify('--full', '--plan')).toContain('Run suite:core')
    chmodSync(join(root, 'cli.mjs'), 0o755)
  }
  version('1.0.1')
  write('CHANGELOG.md', 'Notes')
  run('git', 'add', '.')
  const bump = verify('--full', '--plan')
  expect(bump).not.toContain('Run suite:')
  expect(bump).toContain('Run validate:plugin')
  const linked = join(await scratch('linked-check'), 'copy')
  run('git', 'worktree', 'add', '--detach', '--no-checkout', linked, 'HEAD')
  execFileSync('git', ['read-tree', '--reset', '-u', run('git', 'write-tree').trim()], { cwd: linked })
  symlinkSync(resolve('node_modules'), join(linked, 'node_modules'), 'junction')
  expect(execFileSync(process.execPath, ['run', 'verify', '--full', '--plan'], { cwd: linked, encoding: 'utf8' })).toContain(
    'Reuse suite:npm',
  )
  const file = manifests[0]!
  write(file, readFileSync(join(root, file), 'utf8').replace('fixture', 'other'))
  expect(verify('--full', '--plan')).toContain('Run suite:npm')
  version('1.0.1')
  write('scripts/job.ts', "console.log('2 pass'); process.exit(1)")
  expect(() => verify('--full')).toThrow()
  expect(verify('--full', '--plan')).toContain('Run check')
}, 30000)
