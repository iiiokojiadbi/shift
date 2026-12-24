import { expect, test } from 'bun:test'
import { MOD_HOST } from '../src/context/observations'
import { lookupPath, ompAccess, startupRole, type StartupRolePort, workerEditing } from '../src/project/role'
import { clientPolicy, clientProfile } from '../src/project/settings'

function terminal(vars: Record<string, string> = {}, reply?: unknown) {
  const calls: (readonly string[])[] = []
  const port: StartupRolePort = {
    env: name => vars[name],
    async run(argv) {
      calls.push(argv)
      if (reply instanceof Error) throw reply
      return typeof reply === 'string' ? reply : JSON.stringify(reply)
    },
  }
  return { port, calls }
}

test('native and retained workers take precedence without a startup lookup', async () => {
  const { port, calls } = terminal({ HC_TERMINAL_ID: 't3' })
  expect(await startupRole(true, 'main', port)).toBe('worker')
  expect(await startupRole(false, 'worker', port)).toBe('worker')
  expect(await startupRole(false, 'main')).toBe('main')
  expect(calls).toEqual([])
})

const named = '[omp.roles]\nDoc-Writer = "worker"\nreviewer = "sub"'

test('the shared client file validates OMP roles without changing other host profiles', () => {
  expect(clientProfile('pi', named)).toBe('auto')
  expect(clientProfile('pi', named + '\n[clients]\npi = "sub"')).toBe('sub')
  for (const extra of ['doc-writer = "sub"', 'reviewer = "worker"', 'test = "main"', 'test = true', '[omp.workers]']) {
    expect(clientProfile('omp', named + '\n' + extra)).toBe('off')
  }
  expect(clientProfile('omp', '[clients]\nomp = "worker"')).toBe('off')
})

test('a named OMP role takes precedence over launcher evidence within the client ceiling', async () => {
  const { port, calls } = terminal({ HC_TERMINAL_ID: 't3', HC_PARENT: 't1' }, { address: 't3', parent: 't1', state: 'live' })
  const editor = { role: 'worker', editShared: true } as const
  const reader = { role: 'worker', editShared: false } as const
  const disabled = { role: 'unverified', editShared: false } as const
  port.clients = async () => named
  expect(await ompAccess(port, 'REVIEWER', false, false)).toEqual(reader)
  expect(await ompAccess(port, 'doc-writer', false, true)).toEqual(editor)
  expect(await ompAccess(port, 'doc-writer', true, false)).toEqual(reader)
  expect(calls).toEqual([])
  expect(await ompAccess(port, 'other', false, false)).toEqual(editor)
  expect(calls).toHaveLength(1)
  port.clients = async () => '[clients]\nomp = "sub"\n' + named
  expect(await ompAccess(port, 'doc-writer', false, false)).toEqual(reader)
  port.clients = async () => named + '\n[clients]\nomp = "off"'
  expect(await ompAccess(port, 'doc-writer', false, true)).toEqual(disabled)
  port.clients = async () => named + '\nunknown = "invalid"'
  expect(await ompAccess(port, 'doc-writer', false, false)).toEqual(disabled)
})

test('a launcher snapshot identifies its worker without a process call', async () => {
  const { port, calls } = terminal({ HC_TERMINAL_ID: 't3', HC_PARENT: 't1' })
  expect(await startupRole(false, 'main', port)).toBe('worker')
  expect(await startupRole(false, undefined, terminal({ HC_PARENT: 't1' }).port)).toBe('main')
  expect(calls).toEqual([])
})

test('a raw terminal looks up its own snapshot once; exactly null establishes a root', async () => {
  for (const [reply, expected] of [
    [{ address: 't3', parent: null }, 'main'],
    [{ address: 't3', parent: 't1' }, 'worker'],
    [{ address: 't3' }, 'unverified'],
    [{ address: 't4', parent: null }, 'unverified'],
    [{ address: 't3', parent: '' }, 'unverified'],
    ['invalid JSON', 'unverified'],
    [new Error('Timed out'), 'unverified'],
  ] as const) {
    const { port, calls } = terminal({ HC_TERMINAL_ID: 't3' }, reply)
    expect(await startupRole(false, 'main', port)).toBe(expected)
    expect(calls).toEqual([['hc', 'get', 't3', '--json']])
  }
  const { port, calls } = terminal({ HC_TERMINAL_ID: '--help' })
  expect(await startupRole(false, undefined, port)).toBe('unverified')
  expect(calls).toEqual([])
})

test('independent sources combine so an established root cannot conceal another launcher’s worker', async () => {
  const { port } = terminal()
  const main = async () => 'main' as const
  const worker = async () => 'worker' as const
  const failed = async () => {
    throw new Error('Lookup failed')
  }
  expect(await startupRole(false, undefined, port, { sources: [main, worker] })).toBe('worker')
  expect(await startupRole(false, undefined, port, { sources: [failed, worker] })).toBe('worker')
  expect(await startupRole(false, undefined, port, { sources: [main, failed] })).toBe('unverified')
})

test('the lookup searches only absolute paths outside the project', () => {
  expect(lookupPath('.:/p/bin:/p/other/../:/usr/bin:/usr/local/bin:relative:', '/p', ':')).toBe('/usr/bin:/usr/local/bin')
  expect(lookupPath('C:\\Work\\project\\bin;C:\\Users\\Worker\\bin;.;;C:\\Windows', 'c:\\WORK\\PROJECT', ';')).toBe(
    'C:\\Users\\Worker\\bin;C:\\Windows',
  )
})

test('editing requires a live worker terminal in auto and checks the supplied parent', async () => {
  const env = { HC_TERMINAL_ID: 't3', HC_PARENT: 't1' }
  const live = { address: 't3', parent: 't1', state: 'live' }
  const { port, calls } = terminal(env, live)
  expect(await workerEditing(port, 'sub')).toBe(false)
  expect(await workerEditing(port, 'off')).toBe(false)
  expect(calls).toEqual([])
  expect(await workerEditing(port, 'auto')).toBe(true)
  expect(calls).toEqual([['hc', 'get', 't3', '--json']])
  expect(await workerEditing(terminal({ HC_TERMINAL_ID: 't3' }, live).port, 'auto')).toBe(true)
  for (const reply of [
    { ...live, address: 't4' },
    { ...live, parent: 't2' },
    { ...live, parent: null },
    { ...live, state: 'exited' },
    'bad JSON',
    new Error('Lookup failed'),
  ])
    expect(await workerEditing(terminal(env, reply).port, 'auto')).toBe(false)
})

test('named roles apply only in their own terminal and distinguish an unknown name from a plain launch', () => {
  const cfg = named + `\n[${MOD_HOST}.roles]\ndoc-writer = "sub"`
  expect(clientPolicy(MOD_HOST, cfg).needsName).toBe(true)
  expect(clientPolicy(MOD_HOST, cfg, undefined, '')).toEqual({ profile: 'auto' })
  expect(clientPolicy(MOD_HOST, cfg, undefined, 'DOC-writer').namedRole).toBe('sub')
  expect(clientPolicy('omp', cfg, undefined, 'doc-writer').namedRole).toBe('worker')
  expect(clientPolicy('pi', cfg, undefined, 'doc-writer')).toEqual({ profile: 'auto' })
  expect(clientProfile('pi', cfg + '\nDOC-writer = "worker"')).toBe('off')
})
