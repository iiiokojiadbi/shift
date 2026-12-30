import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { release } from 'node:os'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { stateDirectory } from '../storage/catalog.mjs'
import { webArchive } from './archive.mjs'
import { routes } from './routes.mjs'
export function workspaceEndpoint(directory = process.env.SHIFT_WORKSPACE_HOME, configuredPort = process.env.SHIFT_WEB_PORT) {
  const catalog = createHash('sha256')
    .update(resolve(directory || stateDirectory()))
    .digest('hex')
  // Separate catalogs can run alongside the default workspace.
  const port = Number(configuredPort || (directory ? 20000 + (Number.parseInt(catalog.slice(0, 8), 16) % 30000) : 42583))
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('SHIFT_WEB_PORT must be a TCP port')
  return { catalog, port, origin: `http://127.0.0.1:${port}` }
}

export async function openWorkspace(project, openBrowser = true) {
  const { catalog, origin } = workspaceEndpoint()
  async function ready() {
    try {
      const res = await fetch(`${origin}/api/health`, { redirect: 'error', signal: AbortSignal.timeout(400) })
      const status = res.ok && (await res.json().catch(() => null))
      if (status?.service === 'shift' && status.catalog === catalog) {
        if (status.storage !== 'sqlite-v1' || status.webApi !== 1)
          throw Error('Stop the incompatible Shift workspace server before reopening the workspace.')
        return true
      }
      throw Error('The workspace port is occupied by another service')
    } catch (error) {
      if ((error.code ?? error.cause?.code) === 'ECONNREFUSED' || error.name === 'TimeoutError') return false
      throw error
    }
  }
  let startedPid
  if (!(await ready())) {
    const child = spawn(process.execPath, ['--no-env-file', '--no-install', '--config=/dev/null', fileURLToPath(import.meta.url)], {
      cwd: import.meta.dirname,
      stdio: 'ignore',
      detached: true,
      windowsHide: true,
    })
    child.unref()
    let connected = false
    for (let i = 0; i < 80; i++) {
      await delay(75)
      if (await ready()) {
        connected = true
        break
      }
    }
    if (!connected) throw Error('Workspace server did not start')
    if (child.exitCode === null) startedPid = child.pid
  }
  const url = project ? `${origin}/?project=${project.id}` : `${origin}/`
  if (openBrowser) {
    const windows = ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
    const desktop = [process.platform === 'darwin' ? 'open' : 'xdg-open', url]
    const wsl = process.platform === 'linux' && /microsoft/i.test(release())
    const launchers = process.platform === 'win32' ? [windows] : wsl ? [windows, desktop] : [desktop]
    for (const [command, ...args] of launchers) {
      const child = spawn(command, args, { stdio: 'ignore', detached: true })
      try {
        await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject))
        child.unref()
        break
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
    }
  }
  return { origin, project: project?.name ?? null, url, startedPid }
}

export function idleServer(handle) {
  let idle,
    pending = 0
  function countdown() {
    idle = setTimeout(() => server.close(), 600000)
    idle.unref()
  }
  const server = createServer(async (req, res) => {
    clearTimeout(idle)
    pending++
    try {
      await handle(req, res)
    } finally {
      if (--pending === 0 && server.listening) countdown()
    }
  })
  server.once('listening', countdown)
  server.once('close', () => clearTimeout(idle))
  return server
}

export async function serve() {
  const { catalog, port, origin } = workspaceEndpoint()
  const archive = webArchive()
  const server = idleServer(routes({ catalog, port, origin, archive }))
  server.requestTimeout = 15000
  server.on('error', error => {
    if (error.code !== 'EADDRINUSE') {
      console.error(error.message)
      process.exitCode = 1
    }
  })
  server.listen(port, '127.0.0.1')
  server.once('close', archive.close)
}

if (import.meta.main) await serve()
