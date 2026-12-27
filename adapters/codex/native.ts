import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import {
  isShiftReview,
  launchProfile,
  MAIN_SHIFT_TOOLS,
  mayUseShiftTool,
  MEMORY_ONLY,
  NOT_STARTED,
  observeUsage,
  READ_TOOL,
  SERVER_HINT,
  SHIFT_REVIEW_REQUIRED,
  type ShiftRole,
  START_TOOL,
  TASKS_DESCRIPTION,
  TOOL,
  TOOLS,
  workerEditing,
} from '../../core/src'
import { projectAt } from '../npm/store'
import { checkpointRole, requireMainBinding, sessionState } from './checkpoint'
import { status } from './gauge'
import { runHook } from './hooks/run'
import { hookStartupPort, nonInteractiveHost } from './host'
import manifest from './plugin/.codex-plugin/plugin.json'
import { stateFile } from './profile'
import { deferred, type Fields, fields, type Packet, Requests } from './protocol'
import { Session } from './session'

function daemonPath() {
  return join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'app-server-control', 'app-server-control.sock')
}

function childThread(thread: Fields): boolean {
  return !!thread.parentThreadId || !!fields(thread.source).subAgent
}

function threadAbsent(error: unknown, id: string): boolean {
  const rpc = fields(fields(error).rpcError)
  return rpc.code === -32600 && (rpc.message === `thread not loaded: ${id}` || rpc.message === `no rollout found for thread id ${id}`)
}

async function daemonSocketAvailable() {
  try {
    if (!(await stat(daemonPath())).isSocket()) throw new Error('The app server control path is not a socket.')
    return true
  } catch (error) {
    if (fields(error).code === 'ENOENT') return false
    throw error
  }
}

class Daemon {
  readonly rpc: Requests
  private readonly ready: Promise<unknown>
  private readonly socket: WebSocket
  readonly sessions = new Map<string, Session>()

  constructor() {
    const socket = new WebSocket(`ws+unix://${daemonPath()}:/rpc`)
    this.socket = socket
    this.rpc = new Requests(packet => socket.send(JSON.stringify(packet)))
    const connected = deferred<void>()
    const timer = setTimeout(() => {
      connected.reject(new Error('Timed out connecting to the local app server.'))
      socket.close()
    }, 5000)
    socket.onopen = () => connected.resolve()
    socket.onerror = () =>
      connected.reject(new Error('Start the local server with codex app-server daemon start, then open the project with codex.'))
    socket.onclose = () => {
      this.rpc.close()
      for (const session of this.sessions.values()) session.close()
      this.sessions.clear()
    }
    socket.onmessage = event => {
      const packet: Packet = JSON.parse(String(event.data))
      if (this.rpc.take(packet) || !packet.method || packet.id !== undefined) return
      const params = packet.params ?? {}
      this.sessions.get(String(params.threadId))?.event(packet.method, params)
    }
    this.ready = connected.promise
      .finally(() => clearTimeout(timer))
      .then(async () => {
        await this.rpc.call('initialize', {
          clientInfo: { name: manifest.name, version: manifest.version },
          capabilities: { experimentalApi: true },
        })
        socket.send(JSON.stringify({ method: 'initialized' }))
      })
  }

  get disconnected() {
    return this.socket.readyState === WebSocket.CLOSED
  }

  async thread(id: string) {
    await this.ready
    const thread = fields((await this.rpc.call('thread/read', { threadId: id })).thread)
    if (thread.id !== id) throw new Error('Shift could not verify the calling thread.')
    return thread
  }

  async attach(id: string, root: string, file: string) {
    await this.ready
    const existing = this.sessions.get(id)
    if (existing?.root === root) return existing
    if (existing?.shifting) throw new Error('The previous project is finishing a shift. Retry after its transition completes.')
    if (existing) {
      existing.close()
      this.sessions.delete(id)
    }
    const thread = await this.thread(id)
    if (thread.cwd !== root || childThread(thread) || fields(thread.status).type !== 'active')
      throw new Error('Only the active main thread on the local server can shift.')
    // Resuming a loaded thread subscribes this connection to its lifecycle.
    const session = new Session(
      id,
      root,
      typeof thread.path === 'string' ? thread.path : undefined,
      this.rpc.call,
      text => console.error(text),
      file,
    )
    await this.rpc.call('thread/resume', { threadId: id, excludeTurns: true })
    this.sessions.set(id, session)
    return session
  }

  close() {
    this.socket.close()
  }
}

// A socket can belong to another terminal. Only a loaded root thread on this
// server can accept a shift. Keep a slow discovery out of the hook transaction.
function available(thread: Fields | undefined, root: string) {
  return thread && !childThread(thread) && thread.cwd === root && ['idle', 'active'].includes(String(fields(thread.status).type))
}

async function support(input: Fields, explicit: boolean): Promise<1 | 2 | undefined> {
  let daemon: Daemon | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    if (typeof input.session_id !== 'string' || !input.session_id || !(await daemonSocketAvailable())) return 1
    daemon = new Daemon()
    const thread = await Promise.race([
      daemon.thread(input.session_id),
      new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), explicit ? 4000 : 800)
      }),
    ])
    if (!thread) return undefined
    return available(thread, String(input.cwd)) ? 2 : 1
  } catch {
    return 1
  } finally {
    clearTimeout(timer)
    daemon?.close()
  }
}

const extras = [
  { name: 'unshift', description: 'Resume from the latest letter.' },
  { name: 'shift_tasks', description: TASKS_DESCRIPTION },
]
const tools = [
  ...TOOLS.map(tool => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.schema,
    annotations: { readOnlyHint: !tool.writes },
  })),
  ...extras.map(tool => ({ ...tool, inputSchema: { type: 'object', properties: {} } })),
]

async function serve() {
  const profile = await launchProfile('codex', hookStartupPort(process.cwd()))
  const inactive = profile === 'off' || (await nonInteractiveHost())
  let daemon: Daemon | undefined
  const sessions = new Map<string, Session>()
  const reply = (id: Packet['id'], result: unknown) => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
  async function handle(packet: Packet) {
    if (packet.id === undefined) return
    const params = packet.params ?? {}
    switch (packet.method) {
      case 'initialize':
        return reply(packet.id, {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: manifest.name, version: manifest.version },
        })
      case 'ping':
        return reply(packet.id, {})
      case 'tools/list': {
        if (inactive) return reply(packet.id, { tools: [] })
        // Discovery is shared across threads. Check the calling thread again on use.
        const shared = await daemonSocketAvailable().catch(() => false)
        return reply(packet.id, {
          tools:
            profile === 'sub'
              ? tools.filter(tool => mayUseShiftTool(tool.name, 'worker'))
              : shared
                ? tools
                : tools.filter(tool => tool.name !== TOOL),
        })
      }
      case 'tools/call': {
        try {
          if (inactive) throw new Error('Shift requires an interactive Codex terminal.')
          const meta = fields(params._meta)
          const id = typeof meta.threadId === 'string' ? meta.threadId : ''
          if (!id) throw new Error('Missing calling thread from the host.')
          const name = String(params.name)
          const args = fields(params.arguments)
          const shifting = name === TOOL && args.action !== 'prepare'
          if (shifting && !isShiftReview(args.review)) throw new Error(SHIFT_REVIEW_REQUIRED)
          let thread: Fields | undefined
          if (await daemonSocketAvailable()) {
            if (!daemon || daemon.disconnected) daemon = new Daemon()
            try {
              thread = await daemon.thread(id)
            } catch (error) {
              // An embedded client can own the thread while a separate daemon is running.
              // Only the host's specific absence response allows a standalone receipt check.
              if (!threadAbsent(error, id)) throw error
            }
          }
          const child = thread !== undefined && childThread(thread)
          const standalone = !thread || (!child && fields(thread.status).type === 'notLoaded')
          const { file } = stateFile(id)
          const state = child ? undefined : await sessionState(file)
          // An embedded child can use its startup receipt for map and card reads only.
          const mapRead =
            name === READ_TOOL && args.name === 'map' && args.path === undefined && args.reads === undefined && args.ids === undefined
          const cardRead = name === READ_TOOL && typeof args.case === 'string' && Object.keys(args).length === 1
          const childReceipt = standalone && state?.parentSession !== undefined
          if (
            childReceipt &&
            ((!mapRead && !cardRead) ||
              (typeof meta.sessionId === 'string' && meta.sessionId !== state?.parentSession && meta.sessionId !== id))
          )
            throw new Error('This child session can only read the map, cases and epics outside the shared server.')
          if (!childReceipt && standalone && typeof meta.sessionId === 'string' && meta.sessionId !== id)
            throw new Error('Shift cannot verify a call whose thread and session identities differ.')
          const saved = child ? 'worker' : checkpointRole(state)
          const role: ShiftRole = profile === 'sub' && saved === 'main' ? 'worker' : saved
          const editShared =
            role === 'worker' &&
            !child &&
            !childReceipt &&
            !state?.parentSession &&
            !!state?.root &&
            (name === 'shift_record' || name === READ_TOOL) &&
            (await workerEditing(hookStartupPort(state.root), profile))
          if (!mayUseShiftTool(name, role, editShared)) throw new Error(MAIN_SHIFT_TOOLS)
          const root = child ? thread?.cwd : state?.root
          if (typeof root !== 'string') throw new Error('Enable the shift session hooks in /hooks, then start a new session.')
          if (thread && thread.cwd !== root) throw new Error('The calling thread no longer matches the project from the session hook.')
          // The catalog is the same in every project, so each call is checked against the project it comes from: in one
          // that has not started Shift only the tool that starts it answers.
          const level = available(thread, root) ? 2 : 1
          if (name === TOOL && level === 1) throw new Error(MEMORY_ONLY + ' ' + SERVER_HINT)
          const project = await projectAt(root)
          if (!project.started && name !== START_TOOL) throw new Error(NOT_STARTED)
          if (name === 'shift_status' && state) {
            requireMainBinding(file, root)
            if (!project.settings.enabled) throw new Error('Shift is disabled in this project.')
            await observeUsage(project, name)
            requireMainBinding(file, root)
            return reply(packet.id, {
              content: [
                {
                  type: 'text',
                  text: [
                    level === 1 ? 'Shift Full.' : 'Shift Full + Exp.',
                    status(state.usage, project.settings.hints.soft, level),
                    level === 1 ? SERVER_HINT : '',
                  ]
                    .filter(Boolean)
                    .join('\n'),
                },
              ],
            })
          }
          if (name === 'shift' && !project.settings.enabled) throw new Error('Shift is disabled in this project.')
          const attached = daemon?.sessions.get(id)
          if (attached && attached.root !== root && !attached.shifting) {
            attached.close()
            daemon?.sessions.delete(id)
          }
          let session = attached?.root === root ? attached : sessions.get(id)
          if (session?.root !== root) session = undefined
          let turn = ''
          if (shifting) {
            if (!daemon || daemon.disconnected) daemon = new Daemon()
            try {
              session = await daemon.attach(id, root, file)
              const turns = await daemon.rpc.call('thread/turns/list', { threadId: id, limit: 1 })
              const active = Array.isArray(turns.data) ? fields(turns.data[0]) : {}
              if (active.status !== 'inProgress' || typeof active.id !== 'string')
                throw new Error('The accepting turn is no longer active.')
              turn = active.id
              session.event('turn/started', { turn: active })
            } catch (error) {
              if (!daemon.sessions.size) {
                daemon.close()
                daemon = undefined
              }
              throw error
            }
          }
          if (!session) {
            session = new Session(
              id,
              root,
              undefined,
              async () => {
                throw new Error('No app server attached.')
              },
              text => console.error(text),
              file,
            )
            sessions.set(id, session)
          }
          const text = await session.tool(name, args, turn, role, level, editShared)
          return reply(packet.id, { content: [{ type: 'text', text }] })
        } catch (error) {
          return reply(packet.id, { isError: true, content: [{ type: 'text', text: String(error) }] })
        }
      }
      default:
        console.log(JSON.stringify({ jsonrpc: '2.0', id: packet.id, error: { code: -32601, message: 'Unknown method' } }))
    }
  }
  try {
    for await (const line of createInterface({ input: process.stdin })) {
      try {
        await handle(JSON.parse(line))
      } catch (error) {
        console.error(String(error))
      }
    }
  } finally {
    daemon?.close()
  }
}

if (process.argv[2] === 'hook') {
  const input = await Bun.stdin.json()
  if (await nonInteractiveHost()) {
    console.log('{}')
    process.exit(0)
  }
  try {
    const { file, dir } = stateFile(String(input.session_id ?? ''))
    console.log(JSON.stringify(await runHook(input, dir, file, hookStartupPort(String(input.cwd)), explicit => support(input, explicit))))
  } catch (error) {
    const tool = String(input.tool_name ?? '')
    const observing = input.hook_event_name === 'PreToolUse' || input.hook_event_name === 'PostToolUse'
    if (!observing || !tool.startsWith('mcp__') || tool.startsWith('mcp__shift__')) throw error
    // Another plugin owns this call. Report an observation failure without setting a tool decision.
    console.log(JSON.stringify({ systemMessage: `Shift could not check its records: ${String(error)}` }))
  }
} else if (process.argv[2] === 'mcp') await serve()
