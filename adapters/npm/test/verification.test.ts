import { afterAll, beforeAll, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { buildsFor, covers, full, inputGroup, manifests, plan } from '../../../scripts/check-plan'
import { complete, key } from '../../../scripts/verify'
import { cleanup, isolateGit, scratch } from './scratch'

beforeAll(isolateGit)
afterAll(cleanup)

test('a literal change is local, but changing a recipient or inserting a value checks every suite', () => {
  const builds = (path: string) => buildsFor(new Set(plan([{ path }]).jobs))
  expect(builds('workspace/web/home.tsx')).toEqual(['build:web'])
  expect(builds('workspace/server/routes.mjs')).toEqual(['build:web'])
  expect(builds('adapters/npm/omp.ts')).toEqual(['build:runtime', 'build'])
  expect(builds('adapters/npm/host/session.ts')).toContain('build:runtime')
  expect(buildsFor(new Set(full))).toContain('build:runtime')
  expect(builds('workspace/cases/cases.mjs')).toEqual(['build:runtime', 'build:web', 'build'])
  const path = 'core/src/texts/user.ts'
  const before = "const author = 'Check the map.'\nconst main = author"
  const select = (after: string) => plan([{ path, before, after }]).jobs
  expect(select('const author = `Check the map first.`\nconst main = author')).toEqual(['check', 'typecheck', 'wording'])
  expect(select(before.replace('main', 'worker'))).toEqual(full)
  expect(select('const author = `Check ${name}.`\nconst main = author')).toEqual(full)
  expect(plan([{ path: 'adapters/codex/session.ts' }]).jobs).toEqual(['check', 'typecheck', 'suite:codex'])
  expect(plan([{ path: 'adapters/npm/omp.ts' }]).jobs).toEqual(['check', 'typecheck', 'suite:npm'])
  expect(plan([{ path: 'docs/records.md' }]).jobs).toEqual(['test:links'])
  expect(plan([{ path: 'CHANGELOG.md' }]).jobs).toEqual(['check', 'validate:plugin', 'test:links'])
  expect(plan([{ path: 'docs/map.md' }, { path: 'workspace/web/ui.js' }]).jobs).toContain('test:links')
  for (const shared of [
    'docs/upgrade.md',
    'core/src/tools/registry.ts',
    'storage/node.ts',
    'adapters/npm/test/native-history.ts',
    'storage/records.mjs',
    'unknown',
  ]) {
    expect(plan([{ path: shared }]).jobs).toEqual(full)
  }
})

test('test reuse requires a complete run and the right coverage, environment and dependencies', () => {
  const state = { source: 'a', scoped: {}, metadata: 'b', runtime: 'r', dependencies: 'd', browser: 'c' }
  for (const field of ['source', 'runtime', 'dependencies', 'browser'])
    expect(key('suite:workspace', state)).not.toBe(key('suite:workspace', { ...state, [field]: 'new' }))
  expect(key('test:links', state)).not.toBe(key('test:links', { ...state, metadata: 'new' }))
  expect(key('suite:workspace', state)).toBe(key('suite:workspace', { ...state, metadata: 'new' }))
  expect(key('suite:core', state)).toBe(key('suite:core', { ...state, metadata: 'new' }))
  expect(key('validate:plugin', state)).not.toBe(key('validate:plugin', { ...state, metadata: 'new' }))
  expect(covers('wording', new Set(['suite:core']))).toBe(true)
  expect(covers('suite:core', new Set(['wording']))).toBe(false)
  expect(complete('3 pass\n0 fail')).toBe(true)
  for (const output of ['', '0 pass', '2 pass\n1 fail', '1 pass\n12 skip', '(skip) absent browser\n1 pass'])
    expect(complete(output)).toBe(false)
})

async function fixture() {
  const root = await scratch('verify')
  // The fixture checks source reuse even when the enclosing adapter suite exercises an installed package.
  const env = { ...process.env }
  delete env.SHIFT_TEST_TARBALL
  const run = (cmd: string, ...args: string[]) => execFileSync(cmd, args, { cwd: root, env, encoding: 'utf8', stdio: 'pipe' })
  function write(file: string, data: string) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), data)
  }
  run('git', 'init', '-q')
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'junction')
  write('.gitignore', 'node_modules\n')
  write('scripts/job.ts', "console.log('2 pass')")
  for (const file of ['verify.ts', 'check-plan.ts']) copyFileSync('scripts/' + file, join(root, 'scripts', file))
  const scripts = Object.fromEntries(
    [...full, 'build', 'build:web', 'build:runtime', 'build:guide'].map(name => [name, 'bun scripts/job.ts ' + name]),
  )
  write('package.json', JSON.stringify({ scripts: { ...scripts, verify: 'bun scripts/verify.ts' } }))
  const version = (v: string) => {
    for (const file of manifests) write(file, JSON.stringify({ version: v, name: 'fixture' }, null, 2))
  }
  version('1.0.0')
  return { root, run, write, version, env }
}

test('development, staged checks and release reuse only successful results on the same inputs', async () => {
  const { root, run, write, version, env } = await fixture()
  const verify = (...args: string[]) => run(process.execPath, 'run', 'verify', ...args)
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
  expect(bump).toContain('Run test:links')
  const linked = join(await scratch('linked-check'), 'copy')
  run('git', 'worktree', 'add', '--detach', '--no-checkout', linked, 'HEAD')
  execFileSync('git', ['read-tree', '--reset', '-u', run('git', 'write-tree').trim()], { cwd: linked, env })
  symlinkSync(resolve('node_modules'), join(linked, 'node_modules'), 'junction')
  expect(execFileSync(process.execPath, ['run', 'verify', '--full', '--plan'], { cwd: linked, env, encoding: 'utf8' })).toContain(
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

test('a failed run keeps only completed checks for an unchanged snapshot', async () => {
  const { root, run } = await fixture()
  const job = join(root, 'scripts/job.ts')
  const setup = (code: string) => writeFileSync(job, "const job = process.argv[2]\nconsole.log('2 pass')\n" + code)
  setup("if (job === 'suite:workspace') process.exit(1)")
  run('git', 'add', '.')
  const verify = (...args: string[]) => run(process.execPath, 'scripts/verify.ts', '--full', ...args)
  const pending = (): string[] => verify('--plan').match(/^Run [^ ]+/gm) ?? []
  expect(() => verify()).toThrow('Failed: bun run suite:workspace')
  expect(pending()).toEqual(['Run suite:workspace', 'Run validate:plugin'])

  setup("if (job === 'suite:core') console.log('1 skip')")
  expect(() => verify()).toThrow('Incomplete test coverage')
  expect(pending()).toEqual(['Run suite:core'])

  setup("if (job === 'typecheck') process.exit(1)")
  expect(() => verify()).toThrow('Failed: bun run typecheck')
  expect(pending()).toEqual(full.slice(1).map(name => 'Run ' + name))

  setup("if (job === 'test:archive') process.kill(process.pid, 'SIGTERM')")
  expect(() => verify()).toThrow('Failed: bun run test:archive')
  expect(pending()).toEqual(['Run test:archive', 'Run suite:claude-code', 'Run suite:npm', 'Run validate:plugin'])

  const changed = "if (job === 'suite:core') { require('node:fs').appendFileSync(import.meta.path, '\\n'); process.exit(1) }"
  setup(changed)
  expect(() => verify()).toThrow('Verification inputs changed')
  setup(changed)
  expect(pending()).toEqual(full.map(name => 'Run ' + name))
}, 30000)

test('a corrected npm test and manual keep independent passes after a shared change', async () => {
  const { run, write } = await fixture()
  const check = (mode: string, ...args: string[]) => run(process.execPath, 'scripts/verify.ts', mode, ...args)
  const pending = (report: string): string[] => report.match(/^Run [^ ]+/gm) ?? []
  const testFile = 'adapters/npm/test/sample.test.ts'
  const manual = 'docs/example.md'
  write(
    'scripts/job.ts',
    `console.log('2 pass')
    if (process.argv[2] === 'suite:npm' && (await Bun.file('${testFile}').text()) === 'wrong') process.exit(1)`,
  )
  write(testFile, 'wrong')
  write(manual, '# First')
  write('core/src/shared.ts', 'before')
  run('git', 'add', '.')
  run('git', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base')
  write('core/src/shared.ts', 'after')
  run('git', 'add', '.')
  expect(() => check('--full')).toThrow('Failed: bun run suite:npm')
  expect(pending(check('--full', '--plan'))).toEqual(['Run suite:npm', 'Run validate:plugin'])
  write(testFile, 'correct')
  write(manual, '# Second')
  run('git', 'add', '.')
  const expected = ['Run check', 'Run typecheck', 'Run test:links', 'Run suite:npm', 'Run validate:plugin']
  expect(pending(check('--staged', '--plan'))).toEqual(expected)
  const releasePlan = () => run(process.execPath, '-e', 'import {verify} from "./scripts/verify"; await verify("release",true)')
  expect(pending(releasePlan())).toEqual(expected)
  expect(pending(check('--full'))).toEqual(expected)
  expect(pending(releasePlan())).toEqual([])
  write(manual, '# Third')
  expect(pending(check('--full', '--plan'))).toEqual(['Run test:links'])
  write(manual, '# Second')
  write('adapters/npm/test/shared.ts', 'new fixture')
  expect(pending(releasePlan())).toEqual(full.map(job => 'Run ' + job))
  expect(pending(check('--staged', '--plan'))).toEqual([])
}, 30000)

test('renaming a test checks implementation map links in the staged plan', async () => {
  const { run, write } = await fixture()
  const original = 'workspace/test/browser/history.test.mjs'
  write(original, '// referenced by the implementation map')
  run('git', 'add', '.')
  run('git', '-c', 'user.name=Fixture', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base')
  const plan = () => run(process.execPath, 'scripts/verify.ts', '--staged', '--plan')
  write(original, '// revised expectation')
  run('git', 'add', '.')
  expect(plan()).not.toContain('Run test:links')
  run('git', 'mv', original, 'workspace/test/browser/session.test.mjs')
  const renamed = plan()
  expect(renamed).toContain('Run suite:workspace')
  expect(renamed).toContain('Run test:links')
})

test('a test body invalidates its suite, focused checks and build checks while helper files stay shared', () => {
  const state = { source: 'a', scoped: {}, metadata: 'b', runtime: 'r', dependencies: 'd', browser: 'c' }
  const jobs = [...full, 'wording', 'decisions'] as const
  for (const [path, suite, ...focused] of [
    ['adapters/npm/test/working-records.test.ts', 'suite:npm'],
    ['adapters/codex/test/native.test.ts', 'suite:codex'],
    ['core/test/tools.test.ts', 'suite:core', 'wording'],
    ['workspace/test/web.test.ts', 'suite:workspace', 'decisions'],
    ['workspace/test/browser/decisions.test.mjs', 'suite:workspace', 'decisions'],
    ['storage/test/archive.test.mjs', 'test:archive'],
  ] as const) {
    expect(inputGroup(path)).toBe(suite)
    const changed = { ...state, scoped: { [suite]: 'new' } }
    expect(jobs.filter(job => key(job, state) !== key(job, changed))).toEqual(['check', 'typecheck', suite, ...focused])
  }
  for (const path of [
    'adapters/npm/test/native-history.ts',
    'adapters/npm/test/scratch.ts',
    'core/test/data.ts',
    'workspace/test/browser/fixture.mjs',
    'docs/upgrade.md',
    'other/test/new.test.ts',
  ])
    expect(inputGroup(path)).toBeUndefined()
})
