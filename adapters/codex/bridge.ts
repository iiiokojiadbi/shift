import { type ShiftRole, startupRole } from '../../core/src'
import { projectAt, startupPort } from '../npm/store'
import { bindRole, checkpointRole, sessionState } from './hooks'
import { stateFile } from './profile'
import { fields, type Packet, Requests } from './protocol'
import { namespace, Session, toolSpec } from './session'

// One connection to a stock app server. Client approvals and server requests always stay on that connection.
export class Bridge {
  private readonly rpc: Requests
  private readonly launch: Promise<ShiftRole>
  private readonly sessions = new Map<string, { session: Session; role: ShiftRole }>()

  constructor(
    private readonly toServer: (packet: Packet) => void,
    private readonly toClient: (packet: Packet) => void,
    private readonly cwd: string,
    private readonly tell: (text: string) => void,
  ) {
    this.rpc = new Requests(toServer)
    this.launch = startupRole(false, undefined, startupPort(cwd))
  }

  async client(packet: Packet) {
    const { method, id } = packet
    const params = packet.params ?? {}
    try {
      if (method === 'thread/start' || method === 'thread/resume' || method === 'thread/fork') {
        let args = params
        let cold = false
        if (method === 'thread/start') {
          const project = await projectAt(typeof params.cwd === 'string' ? params.cwd : this.cwd)
          cold = !project.started
          const spec = toolSpec(project, await this.launch)
          if (spec.tools.length) {
            const existing = Array.isArray(params.dynamicTools) ? params.dynamicTools : []
            if (existing.some(tool => fields(tool).name === namespace)) throw new Error('The shift tool namespace is already registered.')
            args = { ...params, dynamicTools: [...existing, spec] }
          }
        }
        const result = await this.rpc.call(method, args)
        const thread = fields(result.thread)
        if (
          typeof thread.id === 'string' &&
          typeof thread.cwd === 'string' &&
          !this.sessions.has(thread.id) &&
          !fields(thread.source).subAgent &&
          !thread.parentThreadId
        ) {
          const { dir, file } = stateFile(thread.id)
          const from = method === 'thread/fork' && typeof params.threadId === 'string' ? await roleOf(params.threadId) : 'unverified'
          const role = await bindRole(dir, file, thread.cwd, from === 'worker' ? 'worker' : await this.launch)
          this.sessions.set(thread.id, {
            role,
            session: new Session(
              thread.id,
              thread.cwd,
              typeof thread.path === 'string' ? thread.path : undefined,
              this.rpc.call,
              this.tell,
              undefined,
              cold,
            ),
          })
        }
        this.toClient({ id, result })
        return
      }
      const binding = this.sessions.get(String(params.threadId))
      const session = binding?.session
      if (binding?.role === 'worker' && session && method && ['turn/start', 'thread/queue/start', 'thread/queue/add'].includes(method))
        await session.workerContext()
      if (binding?.role === 'main' && session && (method === 'turn/start' || method === 'turn/steer')) {
        this.toClient({ id, result: await session.ownerRequest(method, params) })
        return
      }
      if (
        binding?.role === 'main' &&
        session &&
        method &&
        ['thread/compact/start', 'thread/queue/start', 'thread/queue/add'].includes(method)
      ) {
        this.toClient({ id, result: await session.afterShift(method, params) })
        return
      }
      this.toServer(packet)
    } catch (error) {
      this.toClient({ id, error: (fields(error).rpcError as Packet['error']) ?? { code: -32603, message: String(error) } })
    }
  }

  async server(packet: Packet) {
    if (this.rpc.take(packet)) return
    const { id, method } = packet
    const params = packet.params ?? {}
    const binding = this.sessions.get(String(params.threadId))
    const session = binding?.session
    if (method === 'item/tool/call' && params.namespace === namespace) {
      let text: string
      let success = true
      try {
        if (!session || !binding) throw new Error('Only a thread opened by this adapter can use its shift tools.')
        text = await session.tool(String(params.tool), fields(params.arguments), String(params.turnId), binding.role)
      } catch (error) {
        text = error instanceof Error ? error.message : String(error)
        success = false
      }
      this.toServer({ id, result: { success, contentItems: [{ type: 'inputText', text }] } })
      return
    }
    if (method && session && binding.role === 'main') session.event(method, params)
    if (binding?.role === 'worker' && method === 'item/completed' && fields(params.item).type === 'contextCompaction')
      void session?.workerContext(true)
    this.toClient(packet)
  }

  close() {
    this.rpc.close()
    for (const { session } of this.sessions.values()) session.close()
  }
}

async function roleOf(id: string) {
  return checkpointRole(await sessionState(stateFile(id).file))
}
