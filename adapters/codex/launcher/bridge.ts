import { launchProfile, sessionRoleFor, type ShiftRole, startupRole, workerEditing } from '../../../core/src'
import { projectAt, startupPort } from '../../npm/store'
import { bindRole, checkpointRole, currentCheckpoint, forkRole, sessionState } from '../checkpoint'
import { stateFile } from '../profile'
import { fields, type Packet, Requests } from '../protocol'
import { namespace, Session, toolSpec } from '../session'
import { LauncherContext } from './context'

const observed = new Set([
  'item/tool/call',
  'item/started',
  'item/completed',
  'turn/started',
  'turn/completed',
  'hook/completed',
  'thread/tokenUsage/updated',
])

// One connection to a stock app server. Client approvals and server requests always stay on that connection.
export class Bridge {
  private readonly rpc: Requests
  private editShared = false
  private readonly launch: Promise<ShiftRole>
  private readonly sessions = new Map<string, { session: Session; role: ShiftRole }>()

  constructor(
    private readonly toServer: (packet: Packet) => void,
    private readonly toClient: (packet: Packet) => void,
    private readonly cwd: string,
    private readonly tell: (text: string) => void,
  ) {
    this.rpc = new Requests(toServer)
    const port = startupPort(cwd)
    this.launch = launchProfile('codex', port).then(async profile => {
      const role = await startupRole(false, undefined, port, { profile })
      this.editShared = role === 'worker' && (await workerEditing(port, profile))
      return role
    })
  }

  private binding(id: string) {
    const bound = this.sessions.get(id)
    if (!bound) return bound
    // Another connection may have restricted this thread after we opened it.
    try {
      const state = currentCheckpoint(stateFile(id).file)
      if (state?.root !== bound.session.root) return { ...bound, role: 'unverified' as const }
      const saved = checkpointRole(state)
      if (saved !== 'main') bound.role = saved
    } catch {
      return { ...bound, role: 'unverified' as const }
    }
    return bound
  }

  async client(packet: Packet) {
    const { method, id } = packet
    const params = packet.params ?? {}
    try {
      if (method === 'thread/start' || method === 'thread/resume' || method === 'thread/fork') {
        const launch = await this.launch
        if (launch === 'unverified') return this.toServer(packet)
        let args = params
        let cold = false
        if (method === 'thread/start') {
          const project = await projectAt(typeof params.cwd === 'string' ? params.cwd : this.cwd)
          cold = !project.started
          const spec = toolSpec(project, launch, this.editShared)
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
          this.sessions.get(thread.id)?.session.root !== thread.cwd &&
          !fields(thread.source).subAgent &&
          !thread.parentThreadId
        ) {
          const threadId = thread.id
          const root = thread.cwd
          const { dir, file } = stateFile(threadId)
          // Resume also sees branches created while this adapter was disabled.
          const parent = thread.forkedFromId ?? (method === 'thread/fork' ? params.threadId : undefined)
          const from =
            typeof parent === 'string' && parent
              ? await roleOf(parent)
              : typeof thread.path === 'string'
                ? await forkRole(thread.path, dir)
                : undefined
          const restricted = from === 'worker' || from === 'unverified' || (method === 'thread/fork' && from !== 'main')
          const role = await bindRole(dir, file, thread.cwd, sessionRoleFor(launch, restricted ? 'worker' : undefined))
          this.sessions.get(threadId)?.session.close()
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
              () => {
                const active = this.binding(threadId)
                return active?.session.root === root ? active.role : 'unverified'
              },
              typeof thread.path === 'string' && !params.history
                ? new LauncherContext(file, root, thread.path, method === 'thread/resume')
                : undefined,
            ),
          })
        }
        this.toClient({ id, result })
        return
      }
      const binding = this.binding(String(params.threadId))
      const session = binding?.session
      if (binding?.role === 'worker' && session && method && ['turn/start', 'thread/queue/start', 'thread/queue/add'].includes(method))
        await session.workerContext(false, this.editShared)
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
    // Token deltas and unrelated notifications pass straight through.
    if (!method || !observed.has(method)) return this.toClient(packet)
    const params = packet.params ?? {}
    const binding = this.binding(String(params.threadId))
    const session = binding?.session
    if (method === 'item/tool/call' && params.namespace === namespace) {
      let text: string
      let success = true
      try {
        if (!session || !binding) throw new Error('Only a thread opened by this adapter can use its shift tools.')
        text = await session.tool(String(params.tool), fields(params.arguments), String(params.turnId), binding.role, 3, this.editShared)
      } catch (error) {
        text = error instanceof Error ? error.message : String(error)
        success = false
      }
      this.toServer({ id, result: { success, contentItems: [{ type: 'inputText', text }] } })
      return
    }
    if (method && session && binding.role === 'main') session.event(method, params)
    if (binding?.role === 'worker' && method === 'item/completed' && fields(params.item).type === 'contextCompaction')
      void session?.workerContext(true, this.editShared)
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
