import type { EngineInterface } from 'claude-code'
import { beadsExecutable, loadProject, type Project, type Store } from './core/index'

function fsErrorCode(error: unknown): string | undefined {
  const cause = error as { code?: string; message?: string } | null
  if (cause?.code !== undefined) return cause.code
  // The engine can wrap the reason with the operation and path, or report it directly.
  const message = String(cause?.message ?? error).replace(/^(?:[^:\n]+: )?\$\.fs\.(?:list|stat)(?:\([\s\S]*\) failed: |: )/, '')
  return /^([A-Z][A-Z0-9_]+)(?=[:\s]|$)/.exec(message)?.[1]
}

// The core's store over Claude Code's files and processes.
export function claudeStore($: EngineInterface): Store {
  return {
    nativeRecords: true,
    beads: async (root, args, stdin) => {
      const argv = [...(await runtimeCommand($)), root, ...args]
      if (args[0] === 'shift-history') {
        const child = $.process.spawn({ argv, ...(stdin === undefined ? {} : { input: stdin }) })
        const stdout: string[] = [],
          stderr: string[] = []
        for (;;) {
          const piece = await child.next()
          if (piece.done) {
            if (piece.value.code !== 0) throw new Error(stderr.join('').trim() || 'Storage process failed.')
            return stdout.join('')
          }
          ;(piece.value.stream === 'stdout' ? stdout : stderr).push(piece.value.text)
        }
      }
      const run = await $.process.run(argv, stdin === undefined ? {} : { stdin })
      if (run.exitCode !== 0) throw new Error(run.stderr.trim() || `Beads exited with ${run.exitCode}.`)
      if (run.isStdoutTruncated) throw new Error('Bundled runtime output exceeded the host process limit.')
      return run.stdout
    },
    read: path =>
      $.fs.read(path).then(
        text => (typeof text === 'string' ? text : null),
        () => null,
      ),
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
        if (existing !== expected) throw new Error('File changed during initialization.')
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

async function runtimeCommand($: EngineInterface): Promise<string[]> {
  // The npm plugin uses the shared lazy runtime. A checkout or Git-source plugin carries its vendor executable.
  if (await $.fs.exists(`${$.plugin.root}/native-runtime.json`)) return ['node', `${$.plugin.root}/native.cjs`]
  const windows = (await $.env.get('OS')) === 'Windows_NT'
  const [os, arch] = windows
    ? ['Windows_NT', (await $.env.get('PROCESSOR_ARCHITECTURE')) ?? '']
    : (await $.process.run(['uname', '-sm'])).stdout.trim().split(/\s+/)
  const name = beadsExecutable(os ?? '', arch ?? '')
  if (!name) throw new Error(`No embedded Beads build for ${os}/${arch}.`)
  return [`${$.plugin.root}/vendor/${name}`]
}

// The session's project, loaded once for the hook or tool call at hand.
export async function projectOf($: EngineInterface, lifecycle?: 'start'): Promise<Project> {
  return loadProject(claudeStore($), await $.session.root(), await $.session.id(), undefined, lifecycle)
}
