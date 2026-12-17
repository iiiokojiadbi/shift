import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The tests' folders, all under one folder of the system's temporary ones: a test file removes its own with
// `afterAll(cleanup)`, and what a broken run leaves stays in that one folder.
const made: string[] = []
const clientEnv = ['HOME', 'USERPROFILE', 'SHIFT_PROFILE', 'SHIFT_PI_MAIN', 'HC_TERMINAL_ID', 'HC_PARENT']
let original: Map<string, string | undefined> | undefined

// Every host in the suite must start outside the developer's session and client preferences.
export async function isolateClients() {
  const home = await scratch('clients')
  await isolateWorkspace()
  for (const key of clientEnv) original!.set(key, process.env[key])
  for (const key of clientEnv) delete process.env[key]
  process.env.HOME = process.env.USERPROFILE = home
}

export async function isolateWorkspace() {
  original = new Map([['SHIFT_WORKSPACE_HOME', process.env.SHIFT_WORKSPACE_HOME]])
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
  for (const [key, value] of original ?? []) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  original = undefined
  await Promise.all(made.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
}
