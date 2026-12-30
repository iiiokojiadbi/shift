import type { EngineInterface } from 'claude-code'
import { archiveFailure, globalChatFolder, loadProject, type Project, type Store } from '../../../core/src/index'

function fsErrorCode(error: unknown): string | undefined {
  const cause = error as { code?: string; message?: string } | null
  if (cause?.code !== undefined) return cause.code
  // The engine can wrap the reason with the operation and path, or report it directly.
  const message = String(cause?.message ?? error).replace(/^(?:[^:\n]+: )?\$\.fs\.(?:list|stat)(?:\([\s\S]*\) failed: |: )/, '')
  return /^([A-Z][A-Z0-9_]+)(?=[:\s]|$)/.exec(message)?.[1]
}

// The core's store over Claude Code's files and processes.
export function claudeStore($: EngineInterface): Store {
  const read = (path: string) =>
    $.fs.read(path).then(
      text => (typeof text === 'string' ? text : null),
      () => null,
    )
  return {
    nativeRecords: true,
    globalChat: async () => {
      const home = (await $.env.get('OS')) === 'Windows_NT' ? await $.env.get('USERPROFILE') : await $.env.get('HOME')
      return globalChatFolder(home, read)
    },
    openWorkspace: async root => {
      const child = $.process.spawn({
        cwd: $.plugin.root,
        argv: ['bun', '--no-env-file', '--no-install', `${$.plugin.root}/workspace/cli.mjs`, 'web', '--project', root, '--no-open'],
      })
      for (;;) {
        const part = await child.next()
        if (part.done) {
          if (part.value.code !== 0) throw new Error('Workspace startup failed.')
          return
        }
      }
    },
    archive: async (root, request) => {
      const child = $.process.spawn({
        cwd: $.plugin.root,
        argv: ['bun', '--no-env-file', '--no-install', `${$.plugin.root}/archive/cli.mjs`, `${root}/.shift/history.db`],
        input: request,
      })
      const stdout: string[] = [],
        stderr: string[] = []
      for (;;) {
        const piece = await child.next()
        if (piece.done) {
          if (piece.value.code !== 0) throw archiveFailure(piece.value.code, stdout.join(''), stderr.join(''))
          return stdout.join('')
        }
        ;(piece.value.stream === 'stdout' ? stdout : stderr).push(piece.value.text)
      }
    },
    read,
    realPath: async path => {
      const info = await $.fs.stat(path, { resolve: true }).catch(() => null)
      return info?.realPath?.replaceAll('\\', '/') ?? null
    },
    list: async (path, kind) => {
      const entries = await $.fs.list(path).catch(() => [])

      return entries
        .filter(entry => entry.kind === kind)
        .map(entry => entry.name)
        .sort()
    },
    // A folder that is there and may not be read, as opposed to one that is empty or missing.
    listing: async path => {
      try {
        await $.fs.list(path)
        return 'ok'
      } catch (error) {
        const code = fsErrorCode(error)
        return code === 'EACCES' || code === 'EPERM' ? 'denied' : code === 'ENOENT' ? 'missing' : 'ok'
      }
    },
    stamps: async path => {
      const entries = await $.fs.list(path).catch(() => [])

      return Object.fromEntries(entries.filter(entry => entry.kind === 'file').map(entry => [entry.name, `${entry.mtimeMs}:${entry.size}`]))
    },
    write: async (path, text, expected) => {
      if (expected !== undefined) {
        const existing = (await $.fs.exists(path)) ? await $.fs.read(path) : null
        if (existing !== expected) throw Object.assign(new Error('File changed during initialization.'), { code: 'EEXIST' })
      }
      await $.fs.write(path, text)
    },
    exists: async (path, mode) => {
      if (mode !== 'checked') return $.fs.exists(path)
      try {
        await $.fs.stat(path)
        return true
      } catch (error) {
        if (fsErrorCode(error) === 'ENOENT') return false
        throw error
      }
    },
    git: async (root, args) => {
      const ran = await $.process.run(['git', '-C', root, ...args], { env: { LC_ALL: 'C' } }).catch(() => null)

      return ran === null ? null : { code: ran.exitCode, stdout: ran.stdout, stderr: ran.stderr }
    },
  }
}

// The session's project, loaded once for the hook or tool call at hand.
export async function projectOf($: EngineInterface, lifecycle?: 'start'): Promise<Project> {
  return loadProject(claudeStore($), await $.session.root(), await $.session.id(), undefined, lifecycle)
}
