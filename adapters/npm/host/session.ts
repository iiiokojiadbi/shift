import { createHash, randomUUID } from 'node:crypto'
import { lstat, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import {
  acknowledgeWait,
  acknowledgeWrite,
  activityChannel,
  changedRecords,
  clientPolicy,
  deliveryStatus,
  FRESH_GAUGE,
  FRESH_LOOKS,
  FRESH_LOOP,
  type Gauge,
  initialMap,
  isNotice,
  loadProject,
  type Looks,
  type LoopState,
  mapReader,
  type MapUpdate,
  nativeContext,
  nativeShift,
  normalizeReadInput,
  type Project,
  promptRecords,
  type Reading,
  registerShift,
  renderSessionFiles,
  renderStatus,
  sessionDoctrine,
  sessionSnapshot,
  shiftHint,
  type Store,
  taskCounts,
  type WorkerMemory,
  wrap,
} from '../../../core/src/index'
import { archiveCall } from '../../../core/src/project/archive'
import { article, formatArticle } from '../../../core/src/records/annotations'
import { agentRevision } from '../../../core/src/records/revisions'
import { archive, nodeStore, startupPort } from '../../../storage/node'
import { report } from './project'
import { finish } from './transition'

type Fields = Record<string, unknown>
export function object(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
export function token(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 && !/\p{Cc}/u.test(value)
}
function fingerprint(...values: unknown[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}

type State = {
  looks: Looks
  gauge: Gauge
  worker?: WorkerMemory
  loaded?: string
  loop: LoopState
  counts: Map<string, number>
}
const fresh = (): State => ({ looks: FRESH_LOOKS, gauge: FRESH_GAUGE, loop: FRESH_LOOP, counts: new Map() })
const sessions = new Map<string, State>()
function session(key: string) {
  const state = sessions.get(key) ?? fresh()
  sessions.delete(key)
  sessions.set(key, state)
  if (sessions.size > 32) sessions.delete(sessions.keys().next().value!)
  return state
}

// One Bun process can use the packaged archive directly. The store still opens and closes each transaction.
const runtime = join(dirname(archive), 'archive.mjs')
type Change = { kind: 'record' | 'annotation' | 'tasks'; id: string }
function storage(state: State, diagnostics: boolean, changes: Change[], chat?: string, intent?: string, historySession?: string): Store {
  return {
    ...nodeStore,
    globalChat: async () => chat,
    openWorkspace: undefined,
    archive: async (root, json) => {
      const fields = JSON.parse(json)
      if (historySession && root === chat) fields.historySession = historySession
      if (fields.action === 'begin' && intent) {
        fields.key = fingerprint('intent', fields.session, intent)
      }
      if (fields.action === 'begin' || fields.action === 'finish') fields.exclusive = true
      if (fields.action === 'usage-count') {
        const { label, items } = fields
        state.counts.set(label, (state.counts.get(label) ?? 0) + items)
        if (!diagnostics) return 'null'
      }
      const { archiveCall } = await import(runtime)
      const result = await archiveCall(join(root, '.shift/history.db'), fields)
      if (fields.action === 'tasks' && result.changed) changes.push({ kind: 'tasks', id: randomUUID() })
      if (fields.action === 'annotation-save')
        changes.push({
          kind: 'annotation',
          id: fingerprint(result.removed ? 'delete' : 'save', result.id, result.revision ?? fields.revision),
        })
      if (fields.action === 'source-save' && typeof fields.internal === 'string' && fields.internal.startsWith('#'))
        changes.push({ kind: 'annotation', id: fingerprint('sources', fields.internal, fields.revision) })
      if (fields.action === 'working-write') {
        for (const name of Object.keys(fields.changes)) {
          const revision = result[name].revision
          if (revision !== fields.changes[name].revision)
            changes.push({ kind: name.startsWith('#') ? 'annotation' : 'record', id: fingerprint(name, revision) })
        }
      }
      return JSON.stringify(result)
    },
  }
}

async function bind(scope: unknown, intent?: string, inspect = false) {
  if (
    !object(scope) ||
    !token(scope.session) ||
    !token(scope.branch) ||
    !token(scope.root) ||
    !isAbsolute(scope.root) ||
    (scope.role !== 'main' && scope.role !== 'worker') ||
    ['global', 'explicit', 'diagnostics'].some(k => scope[k] !== undefined && typeof scope[k] !== 'boolean')
  )
    throw Error('Missing or invalid host scope.')
  const configured = await nodeStore.globalChat?.()
  const chat = configured ? await realpath(configured).catch(() => undefined) : undefined
  const cwd = await realpath(scope.root)
  if (cwd !== scope.root) throw Error('Use the current canonical working directory.')
  const root = scope.global ? chat : cwd
  if (!root || (!scope.global && root === chat)) throw Error('Global memory requires an authorized global session.')
  const dir = join(root, '.shift')
  for (const path of [dir, join(dir, 'settings.toml'), join(dir, 'history.db')]) {
    const info = await lstat(path).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (info && (path === dir ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)) throw Error('Invalid Shift storage path.')
  }
  const folder = await stat(root)
  if (!folder.isDirectory()) throw Error('Invalid Shift folder.')
  const policy = clientPolicy('stdio', await startupPort(root).clients?.(), process.env.SHIFT_PROFILE)
  if (policy.profile === 'off') throw Error('Shift is disabled for external hosts.')
  const role = policy.profile === 'sub' ? 'worker' : scope.role
  const actor = 'host-' + fingerprint(root, folder.dev, folder.ino, scope.session, scope.branch, role, !!scope.global)
  const explicit = role === 'main' && scope.explicit === true
  // The private channel survives a capability change. An outstanding acceptance must settle in that same loop.
  const state = inspect ? fresh() : session(actor)
  const changes: Change[] = []
  const store = storage(state, scope.diagnostics === true, changes, chat, intent, scope.global ? actor : undefined)
  const project = await loadProject(store, root, actor, role === 'main' ? actor : '')
  if (project.problem) throw Error(project.problem)
  return { changes, role, actor, state, project, explicit, chat, global: !!scope.global } as const
}

type Caller = Awaited<ReturnType<typeof bind>>

async function reference(c: Caller, m: Fields) {
  if (!c.chat || !token(m.annotation) || !/^C#[1-9]\d{0,19}$/.test(m.annotation)) throw Error('Expected an available C# reference.')
  const path = join(c.chat, '.shift/history.db')
  const info = await lstat(path)
  if (!info.isFile() || info.nlink !== 1 || (await realpath(path)) !== path) throw Error('Global source unavailable.')
  const source = fingerprint(c.chat, info.dev, info.ino)
  const row = await article(c.project, c.global ? m.annotation.slice(1) : m.annotation)
  const revision = agentRevision(row.revision)
  const digest = fingerprint(
    source,
    m.annotation,
    revision,
    row.text,
    row.places.map(p => [p.path, p.note]),
  )
  const check = await lstat(path)
  if (check.ino !== info.ino || check.dev !== info.dev || (m.expected !== undefined && m.expected !== digest))
    throw Error('The shared annotation changed. Request a fresh reference.')
  return { annotation: m.annotation, source, revision, digest, text: formatArticle(c.project, { ...row, id: m.annotation }) }
}

function measure(value: unknown, explicit: boolean): Reading {
  const input = object(value) ? value : {}
  const count = (n: unknown) => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined)
  const window = count(input.window) ?? 0
  const threshold = count(input.threshold)
  return {
    tokens: count(input.tokens),
    window,
    level: explicit ? 2 : 1,
    threshold: input.threshold === null ? null : threshold && threshold <= window ? threshold : undefined,
    preparation: count(input.preparation),
  }
}

function ports({ state, project, role, actor, explicit }: Caller, reading: Reading) {
  const courier = {
    project: async () => project,
    looks: async () => state.looks,
    updateLooks: async (change: (looks: Looks) => Looks) => {
      state.looks = change(state.looks)
    },
  }
  const updateMap: MapUpdate =
    role === 'main'
      ? mapReader(courier)
      : async change => {
          const watch = state.worker?.watch
          if (watch) watch.cursor = change(watch.cursor)
        }
  const api = registerShift({
    knowledge: { project: courier.project, role, tools: true, notifyChanges: true, updateMap },
    memory: () => ({
      status: async () => renderStatus(state.gauge, reading),
      loaded: async () => state.loaded ?? null,
      reading: async () => reading,
      receipt: async (p, path, before, after, budget, navigation) => {
        state.looks = acknowledgeWrite(state.looks, p, path, before, after, undefined, budget, navigation)
      },
    }),
    ...(explicit
      ? {
          shift: () => ({
            sessionId: async () => actor,
            now: async () => Date.now(),
            loop: {
              read: async () => state.loop,
              update: async (change: (s: LoopState) => LoopState) => {
                state.loop = change(state.loop)
              },
              tell: () => {},
            },
          }),
        }
      : {}),
  })
  return { api, courier }
}

async function initial(project: Project, state: State, level: 1 | 2) {
  const snapshot = await sessionSnapshot(project)
  const counts = await taskCounts(project)
  const files = renderSessionFiles(snapshot.files, counts)
  state.looks = {
    ...FRESH_LOOKS,
    seen: (await changedRecords(project, null, 'other')).seen,
    map: await initialMap(project, snapshot),
  }
  state.loaded = project.settingsText ?? ''
  const instructions = sessionDoctrine(project.settings, level).doctrineBody
  const text = [instructions, files].filter(Boolean).join('\n\n')
  // Keep the separators with the following part. Consumers need not parse tags in arbitrary record text.
  return { text, parts: { instructionsEnd: instructions.length, countsStart: counts ? text.length - counts.length - 2 : undefined } }
}

export async function dispatch(m: Fields) {
  if (m.intent !== undefined && !token(m.intent)) throw Error('Expected a host intent ID.')
  const c = await bind(m.scope, m.intent)
  const { project, state, role, explicit } = c
  if (m.scopeKey !== undefined && m.scopeKey !== c.actor) throw Error('Shift scope changed.')
  if (m.op === 'project') {
    if (!c.global || role !== 'main' || !project.started || !project.settings.enabled || m.scopeKey !== c.actor)
      throw Error('An active Global main is required.')
    const target = await bind({ session: c.actor, branch: 'report', role, root: m.target }, undefined, true)
    if (target.role !== 'main' || target.chat !== c.chat) throw Error('Project reports are unavailable.')
    return report(target.project, m.case, m.offset)
  }
  if (m.op === 'usage') return Object.fromEntries(state.counts)
  const reading = measure(m.reading, explicit)
  const { api, courier } = ports(c, reading)
  const tools = await api.tools()
  const enabled = project.started && project.settings.enabled
  if (m.op === 'catalog' || m.op === 'context') {
    const available = tools.map(({ name, description, schema, writes }) => ({ name, description, schema, writes }))
    const status = { identity: c.actor, enabled, started: project.started, tools: available, role, level: api.level }
    if (!enabled || m.op === 'catalog') return status
    if (role === 'worker') {
      const block = await api.context(m.fresh === true ? undefined : state.worker)
      state.worker = block?.memory
      const parts = block && { instructionsEnd: block.memory.observation.doctrine.length }
      return { ...status, text: block?.text, parts, notice: block?.notice }
    }
    const fresh = m.fresh === true || state.loaded === undefined
    const startup = fresh ? await initial(project, state, explicit ? 2 : 1) : undefined
    const offer = await promptRecords(courier, true, true)
    const hint = shiftHint(state.gauge, reading)
    state.gauge = hint.gauge
    await offer.delivered()
    return {
      ...status,
      ...startup,
      notice: [...offer.notes.map(wrap), hint.text].filter(Boolean).join('\n\n'),
      waiting: offer.waiting,
      recovery: offer.recovery,
    }
  }
  if (m.op === 'tool') {
    const tool = tools.find(item => item.name === m.name)
    if (!tool || !object(m.args)) throw Error('Tool unavailable or invalid arguments.')
    const out = await api.run(tool, normalizeReadInput(tool.name, m.args))
    if ('deny' in out) throw Error(out.deny)
    const pending = state.loop.pending
    return {
      text: out.result,
      started: out.started,
      created: out.created,
      ...(c.changes.length ? { changes: c.changes } : {}),
      ...(pending && tool.name === 'shift' && m.args.action !== 'prepare'
        ? { pending: { id: pending.dir, after: pending.after, identity: pending.initial } }
        : {}),
    }
  }
  if (!enabled) throw Error('Shift is disabled.')
  if (m.op === 'reference') return reference(c, m)
  if (role !== 'main') throw Error('Only the main conversation can replace history.')
  if (m.op === 'pending' && token(m.intent)) {
    const pending = await archiveCall(project, { action: 'pending-host', key: fingerprint('intent', c.actor, m.intent), session: c.actor })
    return { pending }
  }
  if (m.op === 'waiting') {
    const delivery = await deliveryStatus(project)
    return { waiting: delivery.id, identity: delivery.saved?.initial, explicit }
  }
  if (m.op === 'ack' && token(m.waiting)) {
    const current = await deliveryStatus(project)
    if (current.id === m.waiting || (isNotice(m.waiting) && current.notice?.id === m.waiting.slice(7)))
      await acknowledgeWait(project, m.waiting)
    else if (current.id || current.notice) throw Error('The waiting shift changed.')
    return { received: m.waiting }
  }
  if (m.op === 'boundary' && token(m.boundary)) {
    if (m.failed !== undefined && (typeof m.failed !== 'boolean' || m.pending === undefined))
      throw Error('Expected a boolean result for an explicit shift.')
    if (m.pending !== undefined) {
      // A downgrade blocks new requests and automatic turns, but the same main still owes a terminal receipt.
      if (!token(m.pending) || !token(m.identity)) throw Error('Expected a confirmed shift identity.')
      const result = await finish(project, m.pending, m.identity, m.failed === true)
      if (state.loop.pending?.dir === m.pending) state.loop = FRESH_LOOP
      if (m.failed !== true && !result.repeated) {
        state.loaded = undefined
        state.gauge = FRESH_GAUGE
      }
      return result
    }
    const previous = await archiveCall(project, {
      action: 'native-result',
      session: c.actor,
      channel: activityChannel(project),
      boundary: m.boundary,
    })
    if (previous) return previous
    const snapshot = await nativeShift(project, m.boundary)
    state.loaded = undefined
    state.gauge = FRESH_GAUGE
    return { snapshot: snapshot && { id: snapshot.id, revision: snapshot.revision } }
  }
  if (m.op === 'native' && token(m.snapshot) && token(m.revision)) {
    return {
      recovery: await nativeContext(project, {
        root: project.root,
        session: c.actor,
        delivery: c.actor,
        id: m.snapshot,
        revision: m.revision,
      }),
    }
  }
  throw Error('Unknown Shift operation or missing fields.')
}
