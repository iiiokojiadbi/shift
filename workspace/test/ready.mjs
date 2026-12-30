import { afterAll, beforeAll, expect, onTestFinished } from 'bun:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { cleanup, isolateGit } from '../../adapters/npm/test/scratch.ts'
import { workspaceEndpoint } from '../server/lifecycle.mjs'

beforeAll(isolateGit)
afterAll(cleanup)

async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const port = String(probe.address().port)
  await new Promise(resolve => probe.close(resolve))
  return port
}

export async function startServer(cwd, env) {
  // Another worker can bind the port between the probe and serve. The CLI exits
  // cleanly on EADDRINUSE. Retry only that exit and never accept another catalog.
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt || env.SHIFT_WEB_PORT === undefined) env.SHIFT_WEB_PORT = await freePort()
    const { origin, catalog } = workspaceEndpoint(env.SHIFT_WORKSPACE_HOME, env.SHIFT_WEB_PORT)
    const server = spawn(process.execPath, [join(import.meta.dirname, '../server/lifecycle.mjs')], { cwd, env, stdio: 'inherit' })
    const ended = once(server, 'exit')
    onTestFinished(async () => {
      server.kill()
      await ended
    })
    const exited = () => server.exitCode !== null || server.signalCode !== null
    await expect
      .poll(
        async () => {
          if (exited()) return true
          const response = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(400) }).catch(() => null)
          return response?.ok && (await response.json()).catalog === catalog
        },
        { interval: 30, timeout: 3000, message: 'Waiting for the test workspace' },
      )
      .toBe(true)
    if (!exited()) return origin
    if (server.exitCode !== 0) throw Error('Workspace server exited during startup')
  }
  throw Error('Could not reserve a workspace port')
}
