import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The tests' folders, all under one folder of the system's temporary ones: a test file removes its own with
// `afterAll(cleanup)`, and what a broken run leaves stays in that one folder.
const made: string[] = []
const clientEnv = ['XDG_STATE_HOME', 'HOME', 'USERPROFILE', 'SHIFT_PROFILE', 'SHIFT_PI_MAIN', 'HC_TERMINAL_ID', 'HC_PARENT']
const original = new Map<string, string | undefined>()

function clearEnv(keys: string[]) {
  for (const key of keys) {
    if (!original.has(key)) original.set(key, process.env[key])
    delete process.env[key]
  }
}

// A commit hook can redirect even `git -C <fixture> init` to the caller's repository.
// Isolate the whole test worker so the store and installed hooks use the same repository as the fixture.
export function isolateGit() {
  if (!Object.keys(process.env).some(key => key.startsWith('GIT_'))) return
  clearEnv(execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' }).trim().split(/\s+/))
}

// Every host in the suite must start outside the developer's session and client preferences.
export async function isolateClients() {
  const home = await scratch('clients')
  await isolateWorkspace()
  clearEnv(clientEnv)
  process.env.HOME = process.env.USERPROFILE = home
  process.env.XDG_STATE_HOME = join(home, 'state')
}

export async function isolateWorkspace() {
  isolateGit()
  clearEnv(['SHIFT_WORKSPACE_HOME'])
  process.env.SHIFT_WORKSPACE_HOME = await scratch('workspace')
}

export function outsideTerminalEnv() {
  const env = { ...process.env }
  delete env.HC_TERMINAL_ID
  delete env.HC_PARENT
  delete env.SHIFT_PROFILE
  delete env.SHIFT_PI_MAIN
  return env
}

export async function scratch(prefix: string): Promise<string> {
  const base = join(tmpdir(), 'shift', 'tests')
  await mkdir(base, { recursive: true })
  const dir = await mkdtemp(join(base, `${prefix}-`))
  made.push(dir)

  return dir
}

export async function cleanup(): Promise<void> {
  for (const [key, value] of original) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  original.clear()
  await Promise.all(made.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
}
