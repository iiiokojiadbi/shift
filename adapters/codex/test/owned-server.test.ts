import { afterAll, expect, onTestFinished, test } from 'bun:test'
import { once } from 'node:events'
import { createServer, type Socket } from 'node:net'
import { cleanup, scratch } from '../../npm/test/scratch'
import { ownedServer } from './owned-server'

afterAll(cleanup)

// Observe the connection, since a finished process can retain a PID until reaped.
test('an interrupted runner releases only its own socket server', async () => {
  const root = await scratch('server-owner')
  const listener = createServer()
  listener.listen(0, '127.0.0.1')
  onTestFinished(() => {
    listener.close()
  })
  await once(listener, 'listening')
  const address = listener.address()
  if (!address || typeof address === 'string') throw Error('Missing fixture port')
  const connected = async () => {
    const [socket] = (await once(listener, 'connection')) as [Socket]
    return { socket, closed: once(socket, 'close') }
  }
  // Bound the stand-in's lifetime even when testing a broken owner.
  const binary = [
    process.execPath,
    '-e',
    `
    import { connect } from 'node:net'
    process.on('SIGTERM', () => {})
    setTimeout(() => process.exit(1), 15000)
    connect(${address.port}, '127.0.0.1')
  `,
  ]
  // A launcher can wait for a busy descendant that ignores SIGTERM.
  const command =
    process.platform === 'win32'
      ? binary
      : [
          process.execPath,
          '-e',
          `
    const child = Bun.spawn(${JSON.stringify(binary)})
    process.on('SIGTERM', () => child.kill())
    await child.exited
  `,
        ]
  const runner = `
    import { ownedServer } from ${JSON.stringify(import.meta.resolve('./owned-server.ts'))}
    ownedServer(${JSON.stringify(command)}, process.cwd(), process.env)
    setTimeout(() => process.exit(1), 15000)
  `
  const first = connected()
  const stop = ownedServer(command, root, process.env)
  onTestFinished(stop)
  const other = await first
  const second = connected()
  const child = Bun.spawn([process.execPath, '-e', runner], { cwd: root, stderr: 'inherit' })
  onTestFinished(() => {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
  })
  const owned = await second
  expect(owned.socket.destroyed).toBe(false)
  child.kill('SIGKILL')
  await child.exited
  await owned.closed
  expect(other.socket.destroyed).toBe(false)
  await stop()
  await other.closed
}, 10000)
