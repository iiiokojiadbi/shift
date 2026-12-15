import { expect, test } from 'bun:test'
import { lookupPath, startupRole, type StartupRolePort, workerEditing } from '../src/role'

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
