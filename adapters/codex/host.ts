import { execFile } from 'node:child_process'
import { readFile, readlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { STARTUP_LOOKUP_TIMEOUT, type StartupRolePort } from '../../core/src'
import { startupPort } from '../../storage/node'

const valuedOptions = new Set([
  '-c',
  '--config',
  '--enable',
  '--disable',
  '-C',
  '--cd',
  '-m',
  '--model',
  '--env',
  '--local-provider',
  '-p',
  '--profile',
  '-s',
  '--sandbox',
  '-a',
  '--ask-for-approval',
  '-i',
  '--image',
  '--add-dir',
  '--remote',
  '--remote-auth-token-env',
])

// An unknown option may take the next word as a value. Never interpret that
// value or a free-form prompt as evidence of a noninteractive launch.
const switches = new Set([
  '--strict-config',
  '--cloud',
  '--oss',
  '--approve-for-me',
  '--worktree',
  '--search',
  '--no-alt-screen',
  '--no-daemon',
])

function subcommand(args: readonly string[], strict: boolean) {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? ''
    if (arg === '--') break
    if (valuedOptions.has(arg)) {
      index++
      continue
    }
    if (!arg.startsWith('-')) return arg
    if (strict && !switches.has(arg) && !valuedOptions.has(arg.split('=')[0] ?? '')) break
  }
  return undefined
}

export function embeddedCommand(args: readonly string[]): boolean {
  const command = subcommand(args, false)
  return command !== 'app-server' && command !== 'remote-control'
}

export function nonInteractiveCommand(args: readonly string[]): boolean {
  const command = subcommand(args, true)
  return command === 'exec' || command === 'e' || command === 'review'
}

// Use exact argv boundaries from the process launching this hook or MCP server.
// A shared app server, an unrelated ancestor or a saved thread's original source
// cannot tell us which client is driving the current turn.
export async function nonInteractiveHost() {
  if (process.platform !== 'linux') return false
  try {
    const host = await linuxProcess(process.ppid)
    return hostName(host.name) && nonInteractiveCommand(host.args)
  } catch {
    return false
  }
}

const hostName = (name: string) => /^codex(?:-(?:aarch64|x86_64)-[^/]+)?(?:\.exe)?$/i.test(basename(name))
type ProcessRow = { parent: number; name: string; args: string[] }

async function linuxProcess(pid: number): Promise<ProcessRow> {
  const dir = `/proc/${pid}`
  const info = await readFile(`${dir}/stat`, 'utf8')
  const parent = Number(
    info
      .slice(info.lastIndexOf(')') + 1)
      .trim()
      .split(/\s+/)[1],
  )
  const name = await readlink(`${dir}/exe`)
  const args = hostName(name) ? (await readFile(`${dir}/cmdline`, 'utf8')).split('\0').slice(1, -1) : []
  return { parent, name, args }
}

function commandWords(command: string): string[] {
  return (command.match(/(?:[^\s"]+|"[^"]*")+/g) ?? []).map(arg => arg.replaceAll('"', ''))
}

const processOptions = { cwd: homedir(), timeout: STARTUP_LOOKUP_TIMEOUT, maxBuffer: 1024 * 1024, windowsHide: true }
const inspect = promisify(execFile)

async function windowsHostCommand(): Promise<string[]> {
  // Query only ancestors, with their command line returned only for the identified host.
  const script = [
    '$id = [int][Console]::ReadLine()',
    'for ($i = 0; $id -gt 1 -and $i -lt 12; $i++) {',
    '  $p = Get-CimInstance Win32_Process -Filter ("ProcessId = " + $id)',
    '  if (!$p) { break }',
    "  if ($p.Name -match '^codex(-(aarch64|x86_64)-[^/]+)?\\.exe$') { $p.CommandLine; break }",
    '  $id = $p.ParentProcessId',
    '}',
  ].join('\n')
  const shell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const child = inspect(shell, ['-NoProfile', '-NonInteractive', '-Command', script], processOptions)
  child.child.stdin?.end(String(process.ppid))
  const { stdout } = await child
  if (!stdout.trim()) throw new Error('Could not identify the hook host.')
  return commandWords(stdout).slice(1)
}

async function darwinProcessTable(): Promise<Map<number, Omit<ProcessRow, 'args'>>> {
  const { stdout } = await inspect('/bin/ps', ['-x', '-o', 'pid=,ppid=,ucomm='], processOptions)
  const rows = new Map<number, Omit<ProcessRow, 'args'>>()
  for (const line of stdout.split('\n')) {
    const fields = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line)
    if (fields) rows.set(Number(fields[1]), { parent: Number(fields[2]), name: fields[3] ?? '' })
  }
  return rows
}

async function embeddedHost(): Promise<boolean> {
  if (process.platform === 'win32') return embeddedCommand(await windowsHostCommand())
  const processes = process.platform === 'darwin' ? await darwinProcessTable() : undefined
  let pid = process.ppid
  for (let depth = 0; pid > 1 && depth < 12; depth++) {
    const row = processes ? processes.get(pid) : await linuxProcess(pid)
    if (!row) break
    if (hostName(row.name)) {
      if ('args' in row) return embeddedCommand(row.args as string[])
      const { stdout } = await inspect('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command='], processOptions)
      const [name, ...args] = commandWords(stdout)
      if (name && hostName(name)) return embeddedCommand(args)
      break
    }
    pid = row.parent
  }
  throw new Error('Could not identify the hook host.')
}

export function hookStartupPort(root: string): StartupRolePort {
  const port = startupPort(root)
  let embedded: Promise<boolean> | undefined
  return {
    ...port,
    async env(name) {
      const value = await port.env(name)
      if (!value) return undefined
      embedded ??= embeddedHost()
      return (await embedded) ? value : undefined
    },
  }
}
