import type { ContextHost } from '../context/observations'
import { normalize } from '../paths'
import { type ClientPolicy, clientPolicy, type ClientProfile } from './settings'

export type ShiftRole = 'main' | 'worker' | 'unverified'

export const MAIN_SHIFT_TOOLS = 'Only the main session can use this Shift tool.'

export type StartupRolePort = {
  clients?(): Promise<string | undefined>
  env(name: string): string | undefined | Promise<string | undefined>
  run(argv: readonly string[]): Promise<string>
}

type StartupRoleSource = (port: StartupRolePort) => Promise<ShiftRole | undefined>

export function savedShiftRole(value: unknown): ShiftRole | undefined {
  return value === 'worker' || value === 'main' || value === 'unverified' ? value : undefined
}

async function launchPolicy(host: ContextHost, port?: StartupRolePort, name?: string): Promise<ClientPolicy> {
  try {
    return clientPolicy(host, await port?.clients?.(), await port?.env('SHIFT_PROFILE'), name)
  } catch {
    return { profile: 'off' }
  }
}

export async function launchProfile(host: ContextHost, port?: StartupRolePort): Promise<ClientProfile> {
  return (await launchPolicy(host, port)).profile
}

export async function ompAccess(port: StartupRolePort, name: string | undefined, child: boolean, restricted: boolean) {
  return agentAccess(port, await launchPolicy('omp', port, name), child, restricted)
}

export async function agentAccess(port: StartupRolePort, { profile, namedRole }: ClientPolicy, child: boolean, restricted: boolean) {
  const role = await startupRole(child, restricted || namedRole ? 'worker' : undefined, port, { profile })
  const editShared =
    role === 'worker' && !child && profile === 'auto' && (namedRole ? namedRole === 'worker' : await workerEditing(port, profile))
  return { role, editShared }
}

export function sessionRoleFor(launch: ShiftRole, prior: unknown, child = false): ShiftRole {
  if (child) return 'worker'
  if (launch === 'unverified') return launch
  return prior === 'worker' ? 'worker' : launch
}

export async function startupRole(
  child: boolean,
  saved: unknown,
  port?: StartupRolePort,
  { sources = startupSources, profile = 'auto' }: { sources?: readonly StartupRoleSource[]; profile?: ClientProfile } = {},
): Promise<ShiftRole> {
  if (profile === 'off') return 'unverified'
  if (child || saved === 'worker') return 'worker'
  if (!port) return profile === 'sub' ? 'worker' : 'main'
  let uncertain = false
  for (const source of sources) {
    const role = await source(port).catch(() => 'unverified' as const)
    if (role === 'worker') return role
    if (role === 'unverified') uncertain = true
  }
  return uncertain ? 'unverified' : profile === 'sub' ? 'worker' : 'main'
}

export const STARTUP_LOOKUP_TIMEOUT = 1500

async function herdrStartup(port: StartupRolePort): Promise<ShiftRole | undefined> {
  const terminal = await port.env('HC_TERMINAL_ID')
  if (!terminal) return undefined
  if (!/^[\w][\w./-]*$/.test(terminal)) return 'unverified'
  if ((await port.env('HC_PARENT'))?.trim()) return 'worker'

  const snapshot = JSON.parse(await port.run(['hc', 'get', terminal, '--json']))
  if (snapshot?.address !== terminal) return 'unverified'
  if (snapshot.parent === null) return 'main'
  return typeof snapshot.parent === 'string' && snapshot.parent.trim() ? 'worker' : 'unverified'
}

// An inherited environment can restrict a launch but cannot grant writes.
// For a launcher grant, verify the live terminal and its parent independently.
export async function workerEditing(port: StartupRolePort | undefined, profile: ClientProfile): Promise<boolean> {
  if (!port || profile !== 'auto') return false
  try {
    const terminal = await port.env('HC_TERMINAL_ID')
    if (!terminal || !/^[\w][\w./-]*$/.test(terminal)) return false
    const parent = (await port.env('HC_PARENT'))?.trim()
    const snapshot = JSON.parse(await port.run(['hc', 'get', terminal, '--json']))
    return (
      snapshot?.address === terminal &&
      snapshot.state === 'live' &&
      typeof snapshot.parent === 'string' &&
      !!snapshot.parent.trim() &&
      snapshot.parent !== terminal &&
      (!parent || parent === snapshot.parent)
    )
  } catch {
    return false
  }
}

const startupSources: readonly StartupRoleSource[] = [herdrStartup]

// A startup lookup runs outside the project with only absolute search paths outside the checkout.
export function lookupPath(path: string, root: string, delimiter: string): string {
  const windows = delimiter === ';'
  const canonical = (value: string) => normalize((windows ? value.toLowerCase() : value).replaceAll('\\', '/'))
  const project = canonical(root)
  return path
    .split(delimiter)
    .filter(entry => {
      if (!/^(\/|[A-Za-z]:[\\/])/.test(entry)) return false
      const directory = canonical(entry)
      return directory !== null && directory !== project && !directory.startsWith(`${project}/`)
    })
    .join(delimiter)
}
