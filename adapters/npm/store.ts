import { execFile } from 'node:child_process'
import { constants, existsSync, type Stats } from 'node:fs'
import { access, chmod, link, lstat, mkdir, readdir, readFile, readlink, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, posix, resolve, win32 } from 'node:path'
import { promisify } from 'node:util'
import {
  archiveFailure,
  CLIENT_FILE,
  globalChatFolder,
  loadProject,
  lookupPath,
  type Project,
  STARTUP_LOOKUP_TIMEOUT,
  type StartupRolePort,
  type Store,
} from '../../core/src/index'

// Only the source adapter lives two directories below the workspace and storage directories.
const here = import.meta.dirname
const checkout =
  basename(here) === 'npm' && basename(dirname(here)) === 'adapters' && existsSync(resolve(here, '../../scripts/pack-npm.ts'))
const workspace = resolve(here, checkout ? '../../workspace/cli.mjs' : 'workspace/cli.mjs')
export const archive = resolve(here, checkout ? '../../storage/cli.mjs' : 'archive/cli.mjs')

export async function runArchive(executable: string, bin: string, cwd: string, root: string, request: string) {
  const child = promisify(execFile)(executable, ['--no-env-file', '--no-install', bin, resolve(root, '.shift/history.db')], {
    cwd,
    timeout: 150_000,
    maxBuffer: 64 * 1024 * 1024,
  })
  child.child.stdin?.on('error', () => undefined)
  child.child.stdin?.end(request)
  try {
    return (await child).stdout
  } catch (error) {
    const failure = error as { code?: string | number; stdout?: string; stderr?: string; syscall?: string }
    if (typeof failure.code === 'number') throw archiveFailure(failure.code, failure.stdout ?? '', failure.stderr ?? '')
    if (failure.syscall?.startsWith('spawn') && (failure.code === 'ENOENT' || failure.code === 'EACCES'))
      throw Object.assign(Error('Storage process did not start. Check the archive runtime.', { cause: error }), {
        code: 'ARCHIVE_NOT_STARTED',
      })
    throw error
  }
}

let writes = 0

export function startupPort(root: string): StartupRolePort {
  return {
    clients: async () => {
      try {
        const home = (process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME) || homedir()
        if (!isAbsolute(home)) throw Error('The client settings need an absolute home directory.')
        return await readFile(resolve(home, CLIENT_FILE), 'utf8')
      } catch (error) {
        if ((error as { code?: string }).code === 'ENOENT') return undefined
        throw error
      }
    },
    env: name => process.env[name],
    run: async ([command, ...args]) => {
      const path = lookupPath(process.env.PATH ?? '', root, delimiter)
      if (!command || !path) throw new Error('Startup lookup executable is unavailable.')
      const result = await promisify(execFile)(command, args, {
        cwd: homedir(),
        env: { ...process.env, PATH: path },
        timeout: STARTUP_LOOKUP_TIMEOUT,
        maxBuffer: 64 * 1024,
      })
      return result.stdout
    },
  }
}

// The core's store over node's files and processes: pi runs an extension in its own node process, opencode a plugin
// in its server under Bun.
export const nodeStore: Store = {
  nativeRecords: true,
  globalChat: () => globalChatFolder(homedir(), nodeStore.read),
  openWorkspace: async root => {
    await promisify(execFile)('bun', ['--no-env-file', '--no-install', workspace, 'web', '--project', root, '--no-open'], {
      cwd: here,
      timeout: 150000,
    })
  },
  archive: (root, request) => runArchive('bun', archive, here, root, request),
  read: path => readFile(path, 'utf8').catch(() => null),
  realPath: path =>
    realpath(path).then(
      value => value.replaceAll('\\', '/'),
      () => null,
    ),
  directoryIdentity: path => realpath(path).catch(() => null),
  list: async (path, kind) => {
    const entries = await kinds(path)

    return entries
      .filter(entry => entry.kind === kind)
      .map(entry => entry.name)
      .sort()
  },
  // A folder that is there and may not be read, as opposed to one that is empty or missing.
  listing: async path => {
    try {
      await readdir(path)
      // Reading directory entries is not permission to stat them.
      if (process.platform !== 'win32') await access(path, constants.X_OK)
      return 'ok'
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      return code === 'EACCES' || code === 'EPERM' ? 'denied' : code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'ok'
    }
  },
  stamps: async path => {
    const files = (await kinds(path)).filter(entry => entry.kind === 'file')

    return Object.fromEntries(files.map(entry => [entry.name, `${entry.stats.mtimeMs}:${entry.stats.size}`]))
  },
  // Written whole or not at all: a write that fails half way leaves the record as it was. A link is written through,
  // as an editor would, and the file keeps its mode.
  write: async (path, text, expected) => {
    await mkdir(dirname(path), { recursive: true })
    const target = await through(path)
    const mode = await stat(target).then(
      found => found.mode,
      () => null,
    )
    // Its own temporary file for each write: two writes of one file at once never mix.
    const temporary = `${dirname(target)}/.${basename(target)}.${process.pid}.${++writes}.tmp`
    try {
      await writeFile(temporary, text)
      if (mode !== null) await chmod(temporary, mode)
      if (expected === null) {
        // Publish the complete file only if no editor created it meanwhile.
        await link(temporary, target)
        await unlink(temporary)
      } else {
        if (expected !== undefined && (await readFile(target, 'utf8')) !== expected)
          throw Object.assign(new Error('Settings changed during initialization.'), { code: 'EEXIST' })
        await rename(temporary, target)
      }
    } catch (error) {
      await unlink(temporary).catch(() => undefined)
      throw error
    }
  },
  exists: async (path, mode) => {
    try {
      // A dangling link still occupies its directory entry.
      if (mode === 'checked') await lstat(path)
      else await access(path)
      return true
    } catch (error) {
      if (mode === 'checked' && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return false
    }
  },
  git: (root, args) =>
    new Promise(done => {
      execFile('git', ['-C', root, ...args], { env: { ...process.env, LC_ALL: 'C' } }, (error, stdout, stderr) => {
        // A number is git's exit code; a string (ENOENT) means there is no git to run.
        const code = error === null ? 0 : error.code
        done(typeof code === 'number' ? { code, stdout, stderr } : null)
      })
    }),
}

// Keep the project's root identity, but pass slash-separated document
// keys to the shared observer, including for native drive and UNC paths.
export function toolPath(root: string, file: string) {
  const paths = /^(?:[a-z]:[\\/]|\\\\)/i.test(root) ? win32 : posix
  const local = paths.relative(root, paths.resolve(root, file))
  if (!local || local === '..' || local.startsWith('..' + paths.sep) || paths.isAbsolute(local)) return
  return `${root}/${paths === win32 ? local.replaceAll('\\', '/') : local}`
}

// The project at `root`, loaded once for the event or tool call at hand.
export function projectAt(root: string, actor?: string, letterSession?: string, lifecycle?: 'start'): Promise<Project> {
  return loadProject(nodeStore, root, actor, letterSession, lifecycle)
}

// The file a write goes to: a link's target, through a chain of links, even one not there yet; a cycle of links is
// refused, never written over. As many links as the system follows: 40, and the file they end at.
const MAX_LINKS = 40

async function through(path: string): Promise<string> {
  const real = await realpath(path).catch(() => null)
  if (real !== null) return real
  let at = path
  for (let hop = 0; hop <= MAX_LINKS; hop++) {
    const link = await readlink(at).catch(() => null)
    if (link === null) return at
    at = resolve(dirname(at), link)
  }

  throw new Error(`${path}: too many links, or a cycle of them`)
}

// A folder's files and folders, a link counted as what it points to; an entry that cannot be read is left out.
async function kinds(path: string): Promise<{ name: string; kind: 'file' | 'dir'; stats: Stats }[]> {
  const entries = await readdir(path).catch(() => [] as string[])
  const found = await Promise.all(
    entries.map(async entry => {
      const stats = await stat(`${path}/${entry}`).catch(() => null)
      if (stats === null) return []
      const kind = stats.isDirectory() ? ('dir' as const) : stats.isFile() ? ('file' as const) : null

      return kind === null ? [] : [{ name: entry, kind, stats }]
    }),
  )

  return found.flat()
}
