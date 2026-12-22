// Check the staged artifacts by default. Publishing requires an explicit flag and a pushed, clean commit.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { packRelease } from './pack-npm'
import { temporaryDisablements } from './temporary-disablements'

const root = join(import.meta.dirname, '..')
const args = process.argv.slice(2)
const publish = args.includes('--publish')
const staged = args.includes('--staged')
const otpFlag = args.indexOf('--otp')
const otp = otpFlag === -1 ? undefined : args[otpFlag + 1]
if (
  args.some((arg, index) => arg !== '--publish' && arg !== '--staged' && arg !== '--otp' && (otp === undefined || index !== otpFlag + 1)) ||
  (staged && (!publish || !process.stdin.isTTY)) ||
  (otpFlag !== -1 && (!publish || !otp || otp.startsWith('--')))
)
  throw new Error('Usage: bun run release:npm [--publish [--staged] [--otp <code>]]')

const run = (command: string, commandArgs: string[]) =>
  execFileSync(command, commandArgs, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const show = (command: string, commandArgs: string[]) => execFileSync(command, commandArgs, { cwd: root, stdio: 'inherit' })
const git = (...args: string[]) => run('git', args)

const manifest = JSON.parse(await readFile(join(root, 'adapters/npm/package.json'), 'utf8'))
const reference = `${manifest.name}@${manifest.version}`
const tag = `shift-npm--v${manifest.version}`
let commit = git('rev-parse', 'HEAD')

// Keep verification in one process. No file or command-line flag can stand in for a passed suite.
async function confirm(message: string, expected: string) {
  const input = createInterface({ input: process.stdin, output: process.stdout })
  try {
    if ((await input.question(message)).trim() !== expected) throw Error('Release cancelled.')
  } finally {
    input.close()
  }
}

function stagedTree() {
  if (git('diff', '--name-only') || git('ls-files', '--others', '--exclude-standard'))
    throw Error('Stage the complete release before verification.')
  return git('write-tree')
}

function requireCleanCommit() {
  if (git('rev-parse', 'HEAD') !== commit || git('status', '--porcelain') !== '')
    throw new Error(`Publish ${reference} from the clean commit being checked.`)
}

function checkTag(): boolean {
  const remote = git('ls-remote', '--tags', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`)
  const tagged = remote.split('\n').at(-1)?.split('\t')[0]
  if (remote && tagged !== commit) throw new Error(`${tag} already points to a different remote commit.`)
  if (git('tag', '--list', tag) && git('rev-parse', `${tag}^{commit}`) !== commit)
    throw new Error(`${tag} already points to a different local commit.`)
  return remote !== ''
}

function requirePushedCommit() {
  requireCleanCommit()
  git('fetch', '--quiet', 'origin', 'main')
  if (staged && git('rev-parse', 'FETCH_HEAD') !== commit) throw Error('The staged release must be the tip of origin/main.')
  try {
    git('merge-base', '--is-ancestor', commit, 'origin/main')
  } catch {
    throw new Error('The release commit must be on origin/main.')
  }
}

const tree = staged ? stagedTree() : undefined
if (tree && tree === git('rev-parse', 'HEAD^{tree}')) throw Error('No staged release changes.')
if (publish && !staged) requirePushedCommit()
for (const script of ['check', 'typecheck', 'test', 'validate']) show('bun', ['run', script])
if (tree && (tree !== stagedTree() || commit !== git('rev-parse', 'HEAD'))) throw Error('Release changed during verification.')
const reminder = temporaryDisablements(root, tree ?? (publish ? commit : undefined))
if (reminder) console.warn(reminder)
if (tree) {
  await confirm('Checks passed. Commit and push the staged changes, then enter "ready": ', 'ready')
  commit = git('rev-parse', 'HEAD')
  if (tree !== git('rev-parse', 'HEAD^{tree}')) throw Error('Release commit differs from the verified tree.')
  requirePushedCommit()
}

const base = join(tmpdir(), 'shift')
await mkdir(base, { recursive: true })
const dir = await mkdtemp(join(base, 'release-npm-'))
try {
  const artifacts = join(dir, 'artifacts')
  const { main } = await packRelease(artifacts, commit)
  const bytes = await readFile(main.path)
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
  if (integrity !== main.integrity) throw Error('Release tarball differs from npm pack.')
  show('bun', ['scripts/check-packed-npm.ts', artifacts])
  if (staged) {
    requireCleanCommit()
    console.log(`Verify this package on the target hosts: ${main.path}`)
    await confirm('After verification, enter the SHA-256 of the tested tarball: ', createHash('sha256').update(bytes).digest('hex'))
    requirePushedCommit()
  }
  if (!bytes.equals(await readFile(main.path))) throw Error('Release tarball changed during verification.')

  const registry = (...args: string[]) => run('npm', ['--cache', join(dir, 'npm-cache'), '--prefer-online', ...args])
  function registryIntegrity(spec: string): string | null {
    try {
      const integrity = registry('view', spec, 'dist.integrity')
      return integrity || null
    } catch (error) {
      if (/npm (?:error|ERR!) code E404/i.test(String((error as { stderr?: string }).stderr))) return null
      throw error
    }
  }

  function available(spec: string, expected: string): boolean {
    const integrity = registryIntegrity(spec)
    if (integrity === null) return false
    if (integrity !== expected) throw new Error(`Registry contents differ for ${spec}.`)
    if (registry('view', spec, 'gitHead') !== commit) throw new Error(`Registry Git provenance differs for ${spec}.`)
    return true
  }

  const latest = registry('view', manifest.name, 'dist-tags.latest')
  if (latest && Bun.semver.order(latest, manifest.version) > 0)
    throw new Error(`${manifest.name}@${latest} already supersedes ${reference}.`)
  const mainPresent = available(reference, main.integrity)
  if (!publish) {
    if (mainPresent) throw new Error(`${reference} already exists. Bump the version before the next release.`)
    console.log(`Dry run passed for ${reference}. Nothing uploaded.`)
  } else {
    const tagged = checkTag()
    if (tagged && !mainPresent) throw new Error(`${tag} is already published, but ${reference} is absent from npm.`)
    const upload = (path: string, tag: string) => {
      requireCleanCommit()
      show('npm', [
        'publish',
        path,
        '--cache',
        join(dir, 'npm-cache'),
        '--ignore-scripts',
        '--access',
        'public',
        '--tag',
        tag,
        ...(otp ? ['--otp', otp] : []),
      ])
    }
    if (!mainPresent) {
      // Upload the bytes held throughout verification, even if a probe still has the original path open.
      const path = join(dir, 'verified.tgz')
      await writeFile(path, bytes, { flag: 'wx' })
      upload(path, 'latest')
    }

    let visible = false
    for (let attempt = 0; attempt < 60 && !visible; attempt++) {
      if (attempt > 0) await Bun.sleep(10_000)
      visible = available(reference, main.integrity) && registry('view', manifest.name, 'dist-tags.latest') === manifest.version
    }
    if (!visible) throw new Error(`${reference} has not appeared under latest. Check the registry before retrying.`)
    requireCleanCommit()
    if (!checkTag()) {
      // A local tag left by an interrupted push must identify this same release commit.
      if (!git('tag', '--list', tag)) git('tag', tag, commit)
      git('push', '--quiet', 'origin', `refs/tags/${tag}`)
    }
    console.log(`Published and verified ${reference} under latest. Tagged ${tag}.`)
  }
} finally {
  await rm(dir, { recursive: true, force: true })
}
