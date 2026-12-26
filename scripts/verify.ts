import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { command, covers, full, inputGroup, type Job, manifests, plan, suites, withoutVersion } from './check-plan'

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 << 20 })
const paths = (...args: string[]) =>
  git(...args)
    .split('\0')
    .filter(Boolean)
const dependencyDirs = ['node_modules', 'adapters/claude-code/.claude-plugin/types']
const extra = () =>
  paths('ls-files', '-zo', '--exclude-standard').filter(
    path => !dependencyDirs.includes(path) && (path.includes('/') || /\.[a-z0-9]+$/i.test(path)),
  )
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function changes(staged: boolean) {
  // With renames disabled, each status has one path and a move includes a deletion.
  const diff = paths('diff', '--no-renames', '--name-status', '-z', ...(staged ? ['--cached'] : []), 'HEAD')
  const files = new Map<string, string>()
  for (let i = 0; i < diff.length; i += 2) files.set(diff[i + 1]!, diff[i]!)
  if (!staged) for (const path of extra()) if (!files.has(path)) files.set(path, 'A')
  return Array.from(files, ([path, status]) => {
    if (!manifests.includes(path) && path !== 'core/src/texts/user.ts') return { path, removed: status === 'D' }
    const after = existsSync(path) ? readFileSync(path, 'utf8') : undefined
    const before = git('ls-tree', 'HEAD', '--', path) ? git('show', 'HEAD:' + path) : undefined
    return { path, before, after }
  })
}

// Hash the working bytes, including new inputs. A version bump can reuse tests only
// when the three manifests agree. Build and validation still see the exact files.
export function inputs(files: string[], versions: string[]) {
  const version = versions[0]!
  if (!version || !versions.every(v => v === version)) throw Error('Align all three release versions before verification.')
  const source = createHash('sha256')
  const groups = new Map<Job, ReturnType<typeof createHash>>()
  const metadata: string[] = []
  for (const path of files.sort()) {
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (!info) continue
    if (!info.isFile()) throw Error('Expected a regular input file at ' + path)
    let bytes = readFileSync(path)
    if (manifests.includes(path) || path === 'CHANGELOG.md') {
      metadata.push(bytes.toString())
      if (path === 'CHANGELOG.md') continue
      bytes = Buffer.from(withoutVersion(bytes.toString(), version))
    }
    // A new, removed or renamed file can change discovery or break a link.
    // Keep the entire inventory shared, even for a suite-local test.
    const group = inputGroup(path)
    source.update(JSON.stringify([path, info.mode & 0o100, group]))
    if (group) {
      const hash = groups.get(group) ?? createHash('sha256')
      hash.update(JSON.stringify([path, bytes.length])).update(bytes)
      groups.set(group, hash)
    } else source.update(JSON.stringify(bytes.length)).update(bytes)
  }
  const scoped = Object.fromEntries(Array.from(groups, ([name, hash]) => [name, hash.digest('hex')]))
  return { source: source.digest('hex'), metadata: digest(metadata), scoped }
}

function identity(file: string) {
  const s = statSync(file, { throwIfNoEntry: false })
  return s && [realpathSync(file), s.ino, s.size, s.ctimeMs]
}

function dependencies() {
  const hash = createHash('sha256')
  for (const base of dependencyDirs) {
    if (!existsSync(base)) continue
    for (const name of readdirSync(base, { recursive: true, encoding: 'utf8' }).sort()) {
      const path = join(base, name)
      const s = lstatSync(path)
      if (s.isDirectory()) continue
      hash.update(JSON.stringify([path, s.ino, s.size, s.ctimeMs, s.isSymbolicLink() ? readlinkSync(path) : null]))
    }
  }
  return hash.digest('hex')
}

function snapshot() {
  // The documentation audit and packer consult the index. An untracked
  // document with identical bytes has not been checked as a tracked file.
  const untracked = extra()
  const files = [...paths('ls-files', '-zc'), ...untracked]
  const tree = inputs(
    files,
    manifests.map(path => JSON.parse(readFileSync(path, 'utf8')).version),
  )
  const env = process.env
  const tools = ['node', 'npm', 'claude', 'codex', 'pi', 'omp', 'opencode'].map(name => identity(Bun.which(name) ?? name))
  const runtime = digest([
    process.platform,
    process.arch,
    Bun.version,
    Bun.revision,
    // Git prepends its own executable directory when it starts a hook.
    git('--version'),
    git('--exec-path'),
    tools,
    env.CI,
    env.NODE_ENV,
    env.NODE_OPTIONS,
    env.BUN_OPTIONS,
    env.SHIFT_TEST_TARBALL,
    env.SHIFT_PROFILE,
  ])
  return {
    ...tree,
    source: digest([tree.source, untracked]),
    runtime,
    dependencies: dependencies(),
    browser: digest(identity(env.SHIFT_TEST_BROWSER ?? '') ?? null),
  }
}

type Snapshot = ReturnType<typeof snapshot>
export function key(job: Job, state: Snapshot) {
  const group = job === 'wording' ? 'suite:core' : job === 'decisions' ? 'suite:workspace' : job
  const local =
    job === 'check' || job === 'typecheck' ? Object.entries(state.scoped).filter(([name]) => name !== 'test:links') : state.scoped[group]
  return digest([
    job,
    command(job),
    state.source,
    local,
    state.runtime,
    state.dependencies,
    job === 'suite:workspace' || job === 'decisions' ? state.browser : null,
    job === 'check' || job === 'validate:plugin' || job === 'test:links' ? state.metadata : null,
  ])
}

export function complete(output: string) {
  return /\b[1-9]\d* pass\b/.test(output) && !/\b[1-9]\d* (skip|fail|todo)\b|\((skip|fail|todo)\)/i.test(output)
}

async function run(args: string[], tests = false) {
  const proc = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  for (const stream of [proc.stdout, proc.stderr])
    stream.on('data', bytes => {
      process.stderr.write(bytes)
      if (tests) output += bytes.toString()
    })
  await new Promise<void>((done, reject) => {
    proc.on('error', reject)
    proc.on('close', code => (code === 0 ? done() : reject(Error('Failed: bun ' + args.join(' ')))))
  })
  return !tests || complete(Bun.stripANSI(output))
}

export async function verify(mode: 'changes' | 'staged' | 'full' | 'tests' | 'release', preview = false) {
  const selection =
    mode === 'changes' || mode === 'staged' ? plan(changes(mode === 'staged')) : { jobs: mode === 'tests' ? suites : full, reason: mode }
  console.log('Verification plan — ' + selection.reason)
  if (!selection.jobs.length) return
  const dir = join(git('rev-parse', '--path-format=absolute', '--git-common-dir').trim(), 'shift-checks')
  const file = (job: Job) => join(dir, job.replace(':', '-') + '.json')
  const before = snapshot()
  const passed = new Set<Job>()
  const reusable = !process.env.SHIFT_TEST_TARBALL
  const jobs = new Set<Job>([...full, ...selection.jobs])
  if (reusable && mode !== 'tests')
    for (const job of jobs) {
      try {
        const record = JSON.parse(readFileSync(file(job), 'utf8'))
        if (record.passed === true && record.key === key(job, before)) passed.add(job)
      } catch {
        /* Missing or interrupted local evidence is a cache miss. */
      }
    }
  const pending = new Set<Job>()
  for (const job of selection.jobs) {
    if (covers(job, passed)) console.log('Reuse ' + job + ' — matching inputs and environment')
    else {
      pending.add(job)
      const reason =
        mode === 'tests'
          ? 'explicit test run'
          : !reusable
            ? 'external package'
            : existsSync(file(job))
              ? 'inputs or environment changed'
              : 'no previous pass'
      console.log('Run ' + job + ' — ' + reason)
    }
  }
  if (preview || !pending.size) return
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const finished: Job[] = []
  const skipped: Job[] = []
  async function execute(job: Job) {
    if (!pending.has(job)) return
    rmSync(file(job), { force: true })
    const ok = await run(command(job), !['check', 'typecheck', 'validate:plugin'].includes(job))
    if (ok) finished.push(job)
    else skipped.push(job)
  }
  function savePasses() {
    if (digest(before) !== digest(snapshot())) throw Error('Verification inputs changed during the run. Check the new changes.')
    if (!reusable) return
    for (const job of finished) {
      const tmp = file(job) + '.' + randomUUID()
      writeFileSync(tmp, JSON.stringify({ passed: true, key: key(job, before) }), { mode: 0o600, flag: 'wx' })
      renameSync(tmp, file(job))
    }
  }
  async function serialChecks() {
    for (const job of ['test:links', 'suite:core', 'test:archive', 'suite:claude-code', 'suite:npm', 'wording', 'decisions'] as const)
      await execute(job)
  }
  try {
    await execute('check')
    await execute('typecheck')
    if (!pending.has('check') && [...pending].some(j => j !== 'typecheck')) {
      const guideOnly = [...pending].every(j => j === 'test:links' || j === 'wording')
      await run(['run', guideOnly ? 'build:guide' : 'build'])
    }
    const runs = await Promise.allSettled([execute('suite:codex'), execute('suite:workspace'), serialChecks()])
    for (const result of runs) if (result.status === 'rejected') throw result.reason
    await execute('validate:plugin')
  } finally {
    // All started commands have settled. A failure in one suite does not invalidate its siblings.
    savePasses()
  }
  if (skipped.length) {
    const message =
      'Incomplete test coverage in ' + skipped.join(', ') + '. Check the test report, SHIFT_TEST_BROWSER and installed clients.'
    if (mode === 'release' || mode === 'full') throw Error(message)
    console.warn(message)
  }
}

// Test the actual index on partial commits without stashing or exposing unrelated edits.
function isolatedStage(preview: boolean) {
  const tree = git('write-tree').trim()
  const base = join(tmpdir(), 'shift')
  mkdirSync(base, { recursive: true })
  const path = mkdtempSync(join(base, 'index-'))
  const env = { ...process.env }
  for (const name of git('rev-parse', '--local-env-vars').trim().split('\n')) delete env[name]
  const worktree = (...args: string[]) => execFileSync('git', ['worktree', ...args], { env })
  worktree('add', '--detach', '--no-checkout', path, 'HEAD')
  try {
    execFileSync('git', ['read-tree', '--reset', '-u', tree], { cwd: path, env })
    for (const dependency of dependencyDirs)
      if (existsSync(dependency)) symlinkSync(realpathSync(dependency), join(path, dependency), 'junction')
    execFileSync(process.execPath, ['scripts/verify.ts', ...(preview ? ['--plan'] : [])], { cwd: path, env, stdio: 'inherit' })
    if (tree !== git('write-tree').trim()) throw Error('Staged files changed during verification.')
  } finally {
    worktree('remove', '--force', path)
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const flags = ['--full', '--staged', '--tests'].filter(f => args.includes(f))
  if (flags.length > 1 || args.some(x => x !== '--plan' && !flags.includes(x)))
    throw Error('Choose --full or --staged, optionally with --plan.')
  const preview = args.includes('--plan')
  if (args.includes('--staged') && (git('diff', '--name-only') || extra().length)) isolatedStage(preview)
  else
    await verify(
      args.includes('--full') ? 'full' : args.includes('--tests') ? 'tests' : args.includes('--staged') ? 'staged' : 'changes',
      preview,
    )
}
