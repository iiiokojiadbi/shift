import type { EngineInterface, Register } from 'claude-code'
import { atom, read, update } from 'claude-code'
import {
  acknowledgeWorkerWrite,
  acknowledgeWrite,
  afterTool,
  afterWrite,
  agentAccess,
  atPrompt,
  beforeTool,
  checkpointChanged,
  CLIENT_FILE,
  clientPolicy,
  type Courier,
  documentBatch,
  fileBlock,
  FRESH_GAUGE,
  FRESH_LOOKS,
  fromRoot,
  HELD,
  HISTORY_TOOL,
  holdOwner,
  isSaved,
  isShiftReview,
  letGoGauge,
  lookupPath,
  MAIN_SHIFT_TOOLS,
  mayUseShiftTool,
  MOD_HOST,
  observeContext,
  observeStart,
  OWNER_NOT_STARTED,
  ownerStarted,
  type Project,
  RECORD_TOOL,
  registerShift,
  registerSub,
  replacedWatch,
  RESUME_COMMAND,
  RESUME_DESCRIPTION,
  resumeGo,
  resumeWithInput,
  runEnded,
  sessionDoctrine,
  sessionRoleFor,
  SHIFT_COMMAND,
  SHIFT_NOW_DESCRIPTION,
  SHIFT_REVIEW_REQUIRED,
  shiftCommandProblem,
  shiftNow,
  type ShiftRole,
  shownTools,
  SOURCES,
  startSession,
  STARTUP_LOOKUP_TIMEOUT,
  startWithCounts,
  TASKS_COMMAND,
  TASKS_DESCRIPTION,
  tasksView,
  TOOL,
  TOOLS,
  unassistedInstructions,
  type WorkerMemory,
  type WorkerWatch,
} from '../../../core/src/index'
import type { LetGoDone } from '../types/index'
import { countsNote, forgetSession, loadFiles, persistMap, preparedFiles, sessionKey } from './context'
import { projectOf } from './disk'
import { handOver, loopOf, rememberStart, resumeWith, takeStart } from './handover'
import { countGrowth, forgetLimit, keeperOf, statusText } from './hint'
import { OWNER_ORIGINS, PLUGIN } from './state'

// The engine lists a module's state from atoms declared in the same file, so each file declares the ones it touches.
const doctrineText = atom({ plugin: 'shift', key: 'doctrine' } as const, null)
const enabled = atom({ plugin: 'shift', key: 'enabled' } as const, true)
// Whether the project started Shift: false only where it has none, so a command typed there says so.
const started = atom({ plugin: 'shift', key: 'started' } as const, true)
const files = atom({ plugin: 'shift', key: 'files' } as const, null)
const filesSession = atom({ plugin: 'shift', key: 'filesSession' } as const, null)
const gauge = atom({ plugin: 'shift', key: 'gauge' } as const, FRESH_GAUGE)
const autoBoundary = atom({ plugin: 'shift', key: 'autoBoundary' } as const, null as string | null)
const resumeKick = atom({ plugin: 'shift', key: 'resumeKick' } as const, false as boolean | string)
const looks = atom({ plugin: 'shift', key: 'looks' } as const, FRESH_LOOKS)
// The message a let-go puts into the compaction's replacement history, with the instructions its /compact was asked
// with, and what that compaction gave back before the message.
const carry = atom({ plugin: 'shift', key: 'carry' } as const, null as { text: string; instructions: string } | null)
const letGoDone = atom({ plugin: 'shift', key: 'letGoDone' } as const, null as LetGoDone | null)

function childEvent(event: object): boolean {
  return 'agentId' in event && typeof event.agentId === 'string'
}

// A prompt's origin can be SDK even in an interactive terminal. Use the launch event.
const nonTerminal = atom({ plugin: 'shift', key: 'nonTerminal' } as const, false)
const restoring = atom({ plugin: 'shift', key: 'restoringChildren' } as const, [] as string[])
const editor = atom({ plugin: 'shift', key: 'workerEditing' } as const, false)
const sendingNamed = atom({ plugin: 'shift', key: 'sendingNamed' } as const, false)
const documentReads = atom({ plugin: 'shift', key: 'documentReads' } as const, [] as string[])
const launchAgent = atom({ plugin: 'shift', key: 'launchAgent' } as const, { name: null as string | null, pending: false })
const launchRole = atom({ plugin: 'shift', key: 'launchRole' } as const, null as ShiftRole | 'off' | null)

async function lookupTerminal($: EngineInterface, argv: readonly string[]) {
  const windows = (await $.env.get('OS')) === 'Windows_NT'
  const path = lookupPath((await $.env.get('PATH')) ?? '', await $.session.root(), windows ? ';' : ':')
  const home = windows ? await $.env.get('USERPROFILE') : await $.env.get('HOME')
  if (!path || !home) throw new Error('Startup lookup executable is unavailable.')
  if (argv[0] !== 'hc') throw new Error('Unknown startup lookup executable.')
  const run = await $.process.run(['hc', ...argv.slice(1)], { cwd: home, env: { PATH: path }, timeoutMs: STARTUP_LOOKUP_TIMEOUT })
  if (run.exitCode !== 0 || run.isStdoutTruncated) throw new Error('Could not read the terminal snapshot.')
  return run.stdout
}

async function roleOf($: EngineInterface, event?: object, teammate = false): Promise<ShiftRole> {
  if (await read($, nonTerminal)) return 'unverified'
  let launch = await read($, launchRole)
  if (launch === null) {
    const home = (await $.env.get('OS')) === 'Windows_NT' ? await $.env.get('USERPROFILE') : await $.env.get('HOME')
    let config: string | undefined
    if (home) {
      const path = `${home}/${CLIENT_FILE}`
      try {
        if (await $.fs.exists(path)) config = await $.fs.read(path)
      } catch {
        return 'unverified'
      }
    }
    const override = await $.env.get('SHIFT_PROFILE')
    const policy = clientPolicy(MOD_HOST, config, override, (await read($, launchAgent)).name ?? undefined)
    if (policy.needsName) return 'unverified'
    const evidence: Record<string, string | undefined> = {
      HC_TERMINAL_ID: await $.env.get('HC_TERMINAL_ID'),
      HC_PARENT: await $.env.get('HC_PARENT'),
    }
    let snapshot: Promise<string> | undefined
    const port = { env: (name: string) => evidence[name], run: (argv: readonly string[]) => (snapshot ??= lookupTerminal($, argv)) }
    const access = await agentAccess(port, policy, false, false)
    launch = policy.profile === 'off' ? 'off' : access.role
    await update($, editor, () => access.editShared)
    const verified = launch
    await update($, launchRole, () => verified)
  }
  if (launch === 'off') return 'unverified'
  const key = `role:${await $.session.id()}`
  const saved = await $.store.get(key)
  const role = sessionRoleFor(launch, saved, teammate || (event !== undefined && childEvent(event)))
  if (launch === 'worker' && saved !== 'worker') {
    await $.store.set(key, launch)
    $.ui.invalidate('tool.offer' as never)
  }
  return role
}

async function workerKey($: EngineInterface, agent?: string) {
  return `worker-block:${await sessionKey($)}:${agent ?? ''}`
}

async function storedWorker($: EngineInterface, key: string, id: string) {
  const saved = await $.store.get(key).catch(() => undefined)
  if (saved !== undefined) return (saved as WorkerMemory | null) ?? undefined
  return (await $.store.get(`worker-watch:${await $.session.id()}:${id}`).catch(() => undefined)) as WorkerWatch | undefined
}

async function resetWorker($: EngineInterface, agent?: string) {
  const key = await workerKey($, agent)
  const prior = agent ? undefined : await storedWorker($, key, await $.session.id())
  const saved = prior && replacedWatch('observation' in prior ? prior.watch : prior)
  await $.store.set(key, saved ?? null).catch(() => undefined)
  if (agent) await update($, restoring, keys => [...keys.filter(k => k !== key), key])
}

// A child may resume directly at parallel tool results without composing a prompt.
async function claimRestore($: EngineInterface, key: string) {
  let claimed = false
  await update($, restoring, keys => {
    claimed = keys.includes(key)
    return keys.filter(k => k !== key)
  })
  return claimed
}

async function workerUpdate($: EngineInterface, event: object, paths?: string[]) {
  const child = childEvent(event)
  const named = !child && !!(await read($, launchAgent)).name
  if (named) {
    // Parallel results can arrive before the first input or after replacement.
    let claimed = false
    await update($, sendingNamed, busy => {
      claimed = !busy
      return true
    })
    if (!claimed) return
  }
  let offered = false
  try {
    const agent = 'agentId' in event && typeof event.agentId === 'string' ? event.agentId : undefined
    const key = await workerKey($, agent)
    const saved = await storedWorker($, key, agent ?? (await $.session.id()))
    const restore = child && (await read($, restoring)).includes(key)
    if (!saved && !restore && !named) return
    const project = await projectOf($)
    const editable = !child && (await read($, editor))
    const reads = editable ? paths?.map(path => fromRoot(project.root, path)) : undefined
    const block = await registerSub(project, editable).context(restore ? undefined : saved, reads)
    if (!block) return
    const prior = saved && 'observation' in saved ? saved : undefined
    const full = restore || (named && (!prior || !('named' in prior)))
    const permissions = named && !!prior && !!prior.editShared !== block.memory.editShared
    const memory = named
      ? { ...block.memory, named: true }
      : restore || (prior && 'classic' in prior)
        ? { ...block.memory, classic: true }
        : block.memory
    if (!full && !block.changed) return
    const observation = full
      ? memory.observation
      : permissions
        ? { ...memory.observation, files: fileBlock(project.settings.files.owner, block.rules, 'decisions') }
        : undefined
    const text = [full ? block.text : observation?.doctrine, !full && observation?.files, block.notice].filter(Boolean).join('\n\n')
    if (!text) {
      await $.store.set(key, memory).catch(() => undefined)
      return
    }
    if (restore && !(await claimRestore($, key))) return
    offered = true
    return { key, restore, named, memory, entries: pieces(text), project, session: agent ?? project.actor, observation }
  } finally {
    if (named && !offered) await update($, sendingNamed, () => false)
  }
}

async function finishWorkerUpdate($: EngineInterface, change: NonNullable<Awaited<ReturnType<typeof workerUpdate>>>, accepted: boolean) {
  try {
    if (accepted) {
      await $.store.set(change.key, change.memory).catch(() => undefined)
      if (change.observation) await observeContext(change.project, MOD_HOST, change.session, 'prompt', change.observation)
    } else if (change.restore) {
      await update($, restoring, keys => [...keys.filter(k => k !== change.key), change.key])
    }
  } finally {
    if (change.named) await update($, sendingNamed, () => false)
  }
}

async function startTerminal($: EngineInterface) {
  let role = await roleOf($)
  if (role === 'unverified' && (await read($, launchRole)) === null) {
    let pending = false
    await update($, launchAgent, current => {
      pending = current.name === null
      return { ...current, pending }
    })
    if (pending) return
    role = await roleOf($)
  }
  if (role === 'main') await begin($, await projectOf($, 'start'))
  else if (role === 'worker') await registerTools($, await projectOf($), role)
}

async function registerTools($: EngineInterface, project: Project, role: ShiftRole) {
  for (const tool of shownTools(project.settings, project.started, role, undefined, await read($, editor))) {
    await $.tool.register({ name: tool.name, description: tool.description, inputSchema: tool.schema, isDeferred: false })
  }
}

async function registerCommands($: EngineInterface) {
  await $.command.register({ name: RESUME_COMMAND, description: RESUME_DESCRIPTION })
  await $.command.register({ name: TASKS_COMMAND, description: TASKS_DESCRIPTION, immediate: true })
  await $.command.register({ name: SHIFT_COMMAND, description: SHIFT_NOW_DESCRIPTION, argumentHint: 'words for the agent' })
}

// What the project shows this session: the rows for the owner, the tools and commands, the doctrine and the session's
// files. Read at the session's start, when the session or the project changes, and when the agent starts Shift.
// A project that has not started it shows the one tool that does, and nothing else: no command, no doctrine, no files.
async function begin($: EngineInterface, project: Project, settle = true): Promise<void> {
  // A session that did not run Shift before reads the block anew: what it kept is of the project it left.
  const resume = await read($, enabled)
  const start = await startSession(project, settle)
  for (const row of start.rows) $.ui.log(row.text)
  await update($, enabled, () => start.enabled)
  await update($, started, () => start.started)
  await update($, doctrineText, () => start.doctrine)
  for (const tool of start.tools) {
    await $.tool.register({ name: tool.name, description: tool.description, inputSchema: tool.schema, isDeferred: false })
  }
  if (!start.enabled) {
    await loadFiles($, project)
    return
  }
  await registerCommands($)
  await loadFiles($, project, resume, settle)
}

// The project as it is now, or the answer a command typed where Shift does not run gets. The project itself says so,
// not what the session read at its start: the owner's records may be gone since, or another project started.
async function running(
  $: EngineInterface,
  event: { command: string; origin?: { kind: string } },
): Promise<{ project: Project } | { text: string }> {
  const role = await roleOf($, event)
  if (role !== 'main') return { text: MAIN_SHIFT_TOOLS }
  const project = await projectOf($)
  if (project.started && project.settings.enabled) {
    const problem = event.command !== TASKS_COMMAND && shiftCommandProblem(await loopOf($).read())
    return problem ? { text: problem } : { project }
  }

  return { text: project.started ? 'Shift is off in this project: .shift/settings.toml has enabled = false.' : OWNER_NOT_STARTED }
}

export const register: Register = on => {
  // tool.offer is available on the mod engine even where its generated types predate the event.
  on(
    'tool.offer' as never,
    { for: 'list' } as never,
    (async (
      $: EngineInterface,
      e: { tool: string; agentId?: string },
      next: (event: typeof e) => Promise<{ isOffered: boolean; breakPromptCache?: boolean }>,
    ) => {
      const prefix = `mcp__${PLUGIN}__`
      if (!e.tool.startsWith(prefix)) return next(e)
      if (!mayUseShiftTool(e.tool.slice(prefix.length), await roleOf($, e), !childEvent(e) && (await read($, editor))))
        return { isOffered: false, breakPromptCache: true }
      const offered = await next(e)
      return { ...offered, breakPromptCache: true }
    }) as never,
  )

  // The two startup events run concurrently. A named terminal uses its own
  // system prompt, so its first accepted input carries the shared block.
  on('classic.SessionStart', async ($, e, next) => {
    if (!e.agent_id && !(e.source === 'compact' && !e.agent_type)) {
      const name = e.agent_type?.trim() ?? ''
      let pending = false
      let changed = false
      await update($, launchAgent, current => {
        pending = current.pending
        changed = current.name !== null && (current.name !== name || e.source === 'resume')
        return { name, pending: false }
      })
      if (changed) {
        await update($, editor, () => false)
        await update($, launchRole, () => null)
      }
      if (pending) await startTerminal($)
    }
    return next(e)
  }).catch((_$, e, next) => next(e))

  on('session.measure', async ($, e, next) => {
    await forgetLimit($)
    return next(e)
  })

  on('config.set', async ($, e, next) => {
    const result = await next(e)
    if (!('deny' in result)) await forgetLimit($)
    return result
  })

  on('session.start', async ($, e, next) => {
    if (!childEvent(e)) {
      const inactive = e.isInteractive === false || (e.surface != null && e.surface !== 'terminal')
      await update($, nonTerminal, () => inactive)
      if (!inactive) await startTerminal($)
    }
    return next(e)
  })

  // Some native children skip composition entirely. Keep one snapshot per child
  // whether it first arrives through composition or the classic startup hook.
  on('classic.SubagentStart', async ($, e, next) => {
    const done = await next(e)
    if (!e.agent_id || (await roleOf($, undefined, true)) !== 'worker') return done
    const key = await workerKey($, e.agent_id)
    const prior = await storedWorker($, key, e.agent_id)
    const restore = (await read($, restoring)).includes(key)
    if (!restore && prior && 'observation' in prior) return done
    const project = await projectOf($)
    const block = await registerSub(project).context(restore ? undefined : prior)
    if (!block) return done
    if (restore && !(await claimRestore($, key))) return done
    await $.store.set(key, { ...block.memory, classic: true }).catch(() => undefined)
    await observeContext(project, 'claude-code', e.agent_id, 'subagent-start', block.memory.observation)
    return { ...done, additionalContext: [...(done.additionalContext ?? []), block.text] }
  })

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const child = childEvent(e) || e.traits?.includes('teammate')
    if (child && (await read($, nonTerminal))) return composed
    const role = await roleOf($, e, !!child)
    if (role !== 'main') {
      if (role !== 'worker') return composed
      const project = await projectOf($)
      if (!child) {
        await registerTools($, project, role)
        if ((await read($, launchAgent)).name) return composed
      }
      const session = child ? ('agentId' in e && typeof e.agentId === 'string' ? e.agentId : undefined) : project.actor
      const key = await workerKey($, child ? session : undefined)
      const restore = child && session && (await read($, restoring)).includes(key)
      const last = session && !restore ? await storedWorker($, key, session) : undefined
      if (child && last && 'classic' in last) return composed
      const block = await registerSub(project, !child && (await read($, editor))).context(last)
      if (!block) return composed
      if (restore && !(await claimRestore($, key))) return composed
      if (session && block.changed && !block.notice) await $.store.set(key, block.memory).catch(() => undefined)
      await observeContext(project, 'claude-code', session, 'prompt', block.memory.observation)
      return { ...composed, sections: [...composed.sections, { id: `${PLUGIN}:map`, text: block.text, scope: 'session' }] }
    }
    // A resume, a /clear or a branch resets the state without a session start, and a new root is another project:
    // the switch, the tools, the doctrine and the files are read again for what runs now. So is a project that started
    // or lost Shift since the last prompt — the owner may have removed its records.
    const current = await projectOf($)
    const active = current.started && current.settings.enabled
    if (
      (await read($, filesSession)) !== (await sessionKey($)) ||
      (await read($, enabled)) !== active ||
      (await read($, started)) !== current.started
    )
      await begin($, await projectOf($, 'start'))
    if (!(await read($, enabled))) return composed
    const loaded = await preparedFiles($, current)
    // A state kept by an older version of the mod has no doctrine yet.
    const text: string = (await read($, doctrineText)) ?? sessionDoctrine((await projectOf($)).settings).doctrine
    const own = [{ id: `${PLUGIN}:doctrine`, text, scope: 'session' as const }]
    if (loaded !== null) own.push({ id: `${PLUGIN}:files`, text: loaded, scope: 'session' })
    await observeContext(current, 'claude-code', current.actor, 'prompt', { role: 'main', doctrine: text, files: loaded })

    const start = await takeStart($).catch(() => undefined)
    await observeStart(current, MOD_HOST, current.actor, start, { doctrine: text, files: loaded })
    return { ...composed, sections: [...composed.sections, ...own] }
  })

  // A streamed response can run its tools in several waves. Only the
  // host's batch boundary covers every successful read in that response.
  on('classic.PostToolBatch', async ($, e, next) => {
    const done = await next(e)
    if (e.agent_id) return done
    let paths: string[] = []
    if ((await read($, documentReads)).length)
      await update($, documentReads, pending => {
        paths = pending
        return []
      })
    const role = await roleOf($)
    if (role === 'main' && (await read($, enabled))) {
      const advice = await documentBatch(courierOf($), paths)
      if (advice) return { ...done, additionalContext: [...(done.additionalContext ?? []), ...pieces(advice)] }
    } else if (role === 'worker' && (await read($, editor))) {
      const change = await workerUpdate($, e, paths)
      if (change) {
        await finishWorkerUpdate($, change, true)
        return { ...done, additionalContext: [...(done.additionalContext ?? []), ...change.entries] }
      }
    }
    return done
  })

  // Registered before the table's tools, so it wraps them too: a hook registered later runs inside it, and the mod's own
  // tools answer without passing the call on.
  // Every note to the agent mid-turn goes with a tool's result: what changed in the records around a tool of the main
  // agent, a hint. Native children of a main launch can report a written file to that main session's observer.
  on('tool.call', async ($, e, next) => {
    const launch = await roleOf($)
    const role = childEvent(e) ? await roleOf($, e) : launch
    const prefix = `mcp__${PLUGIN}__`
    if (e.tool.startsWith(prefix) && !mayUseShiftTool(e.tool.slice(prefix.length), role, !childEvent(e) && (await read($, editor))))
      return { deny: MAIN_SHIFT_TOOLS }
    if (role === 'worker') {
      const editable = !childEvent(e) && (await read($, editor))
      const path = 'file_path' in e && typeof e.file_path === 'string' ? e.file_path : undefined
      const done = await next(e)
      if (editable && path && e.tool === 'Read' && done.deny === undefined && !done.isError && !heldForReview(done)) {
        await update($, documentReads, paths => [...paths, path])
        return done
      }
      if (
        launch === 'main' &&
        path &&
        (e.tool === 'Edit' || e.tool === 'Write') &&
        done.deny === undefined &&
        done.isError !== true &&
        !heldForReview(done)
      )
        await afterWrite(courierOf($), path)
      if (editable || done.deny !== undefined || heldForReview(done)) return done
      const change = await workerUpdate($, e)
      if (!change) return done
      await finishWorkerUpdate($, change, true)
      return { ...done, context: [...(done.context ?? []), ...change.entries] }
    }
    if (role !== 'main' || !(await read($, enabled))) return next(e)
    if (e.tool === `${prefix}${TOOL}` && !('action' in e && e.action === 'prepare') && !isShiftReview('review' in e ? e.review : undefined))
      return { deny: SHIFT_REVIEW_REQUIRED }
    const courier = courierOf($)
    const before = await beforeTool(courier)
    let done: Awaited<ReturnType<typeof next>>
    try {
      done = await next(e)
    } catch (error) {
      await afterTool(courier, before, null)
      throw error
    }
    const path = 'file_path' in e && typeof e.file_path === 'string' ? e.file_path : undefined
    const written =
      (e.tool === 'Edit' || e.tool === 'Write') && done.deny === undefined && done.isError !== true && !heldForReview(done)
        ? path
        : undefined
    if (path && e.tool === 'Read' && done.deny === undefined && !done.isError && !heldForReview(done))
      await update($, documentReads, paths => [...paths, path])
    const notes = await afterTool(courier, before, {
      own: e.tool.startsWith(prefix),
      deferMap: true,
      // The main call that ran a subagent can include the subagent's writes.
      readOnly: done.isReadOnly === true && !SPAWNS.has(e.tool),
      written,
      content: e.tool === 'Write' && 'content' in e && typeof e.content === 'string' ? e.content : undefined,
      shellWrite: e.tool === 'Bash' && done.deny === undefined && done.isError !== true && done.isReadOnly !== true,
    })
    if (notes.length === 0) return done
    if (done.deny !== undefined) return { ...done, deny: [done.deny, ...notes].join('\n\n') }

    return { ...done, context: [...(done.context ?? []), ...notes] }
  }).catch((_$, e, next) => (e.tool.startsWith(`mcp__${PLUGIN}__`) && !next.called ? { deny: MAIN_SHIFT_TOOLS } : next(e)))

  // Every tool of the table; a tool the project does not show is never registered, so never called.
  for (const tool of TOOLS) {
    on('tool.call', { tool: `mcp__${PLUGIN}__${tool.name}` as 'mcp__shift__shift' }, async ($, e, next) => {
      const role = await roleOf($, e)
      // Keep the host envelope for role and session checks. Only registered inputs belong to the tool.
      const fields = tool.schema.properties ?? {}
      const args = Object.fromEntries(Object.entries(e).filter(([name]) => Object.hasOwn(fields, name)))
      // Let the core reject misplaced selectors before a request can target the whole file or save just one hint.
      if (tool.name === HISTORY_TOOL && 'file' in e) args.file = e.file
      if (tool.name === RECORD_TOOL) {
        if ('reads' in e) args.reads = e.reads
        if ('ids' in e) args.ids = e.ids
        if ('hints' in e) args.hints = e.hints
      }
      // A tool that throws is refused here: the mod's catch of this event answers for every hook of it, and passes on.
      const done = await registerShift({
        knowledge: {
          host: 'claude-code',
          tools: true,
          role,
          project: () => projectOf($),
          editShared: !childEvent(e) && (await read($, editor)),
          documentRead: (_p, paths) => update($, documentReads, pending => pending.concat(paths)).then(() => ''),
          workerReceipt: async (...args) => {
            if (args[0].actor !== (await $.session.id())) return
            const key = await workerKey($)
            const saved = await storedWorker($, key, args[0].actor)
            if (saved && 'observation' in saved) await $.store.set(key, { ...saved, watch: acknowledgeWorkerWrite(saved.watch, ...args) })
          },
          subagent: e.agentId !== undefined,
          childSession: e.agentId,
        },
        memory: () => ({
          receipt: (project, path, before, after, budget, navigation) =>
            courierOf($).updateLooks(looks => acknowledgeWrite(looks, project, path, before, after, undefined, budget, navigation)),
          loaded: () => read($, files),
          reading: () => keeperOf($).reading(),
          status: () => statusText($),
        }),
        shift: () => ({ sessionId: () => $.session.id(), now: () => $.clock.now(), loop: loopOf($) }),
        continue: resumeWith($),
      })
        .run(tool, args)
        .catch((error: unknown) => ({ deny: `${PLUGIN}: ${tool.name} broke (${String(error)}); nothing was let go.` }))
      // A shift interrupted while it was accepted: its turn may have ended already, so it is not made, never one of a
      // later turn.
      if (tool.name === TOOL && args.action !== 'prepare' && next.signal.aborted && !('deny' in done)) {
        const dir = await endingShift($, true)
        if (dir) $.clock.after(300, () => void handOver($, dir))
      }
      // The project has Shift now: the other tools, the commands and the session's block are read as at a start. A
      // failure here is the next prompt's to retry — the key is dropped before the attempt — and never stands in the
      // call's result. A project that already ran is read as it is: the answer said the start wrote nothing.
      if (!('deny' in done) && done.started === true) {
        await forgetSession($)
        // Only a project this call started is settled as at a session's start — its map, its tocs, its records out
        // of Git. One that already ran is read as it is: the answer said the start wrote nothing.
        const settle = done.created === true
        await begin($, settle ? await projectOf($, 'start') : await projectOf($), settle).catch(() => {})
      }

      return 'deny' in done ? { deny: done.deny } : { result: done.result }
    }).catch((_$, e, next) =>
      next.called ? next(e) : { deny: `${PLUGIN}: ${tool.name} broke (${next.error?.kind ?? 'unknown'}); nothing was let go.` },
    )
  }

  // The letter enters the history with the command itself, so the owner's words — typed with the command or sent
  // right after it — come after the letter, never before it. A bare command starts the turn with a prompt of its own.
  on('command.run', { command: RESUME_COMMAND }, async ($, e) => {
    const run = await running($, e)
    if ('text' in run) return run
    await ownerStarted(courierOf($))
    const resumed = await resumeWithInput(loopOf($), run.project)
    if (resumed.prompt === undefined) return { text: resumed.text }
    const counts = resumed.restored ? await countsNote($, run.project) : ''
    const prompt = counts ? counts + '\n\n' + resumed.prompt : resumed.prompt
    // The newest letter goes now: one waiting for the owner's message is not told again.
    const words = e.args.trim()
    if (resumed.attachments?.length) {
      $.clock.after(
        100,
        () =>
          void submitShift($, {
            text: words ? `${prompt}\n\n${words}` : prompt,
            attachments: resumed.attachments,
            start: startWithCounts(resumed.start, counts),
            delivered: resumed.delivered,
          }),
      )
      return { text: resumed.text }
    }
    await rememberStart($, startWithCounts(resumed.start, counts)).catch(() => {})
    await resumed.delivered()
    if (words !== '') $.clock.after(100, () => void submitWords($, words))
    else {
      await update($, resumeKick, () => resumed.restored ?? true)
      $.clock.after(100, () => void kick($))
    }

    return { text: resumed.text, context: pieces(prompt) }
  })

  // The owner's word to shift, without writing it: after the turn in flight, a turn of its own.
  on('command.run', { command: SHIFT_COMMAND }, async ($, e) => {
    const run = await running($, e)
    if ('text' in run) return run
    const now = await shiftNow(loopOf($), e.args.trim(), run.project)
    if (now.dir && isSaved(now.dir)) {
      const counts = await countsNote($, run.project)
      if (counts) now.text = counts + '\n\n' + now.text
      now.start = startWithCounts(now.start, counts)
    }
    $.clock.after(100, () => void submitShift($, now))

    return {}
  })

  // For the owner: it runs at once, even mid-turn, and asks the agent nothing.
  on('command.run', { command: TASKS_COMMAND }, async ($, e) => {
    const run = await running($, e)

    return 'text' in run ? run : { text: await tasksView(run.project) }
  })

  on('turn.complete', async ($, e, next) => {
    const ended = await next(e)
    if (!childEvent(e) && (await read($, documentReads)).length) await update($, documentReads, () => [])
    if ((await roleOf($, e)) !== 'main') return ended

    const aborted = e.reason === 'aborted'
    // Nothing of the mod's in a project without it: no count to end, and no shift left pending by another project.
    if (!(await read($, enabled))) return ended
    // No tool of the turn runs any more, whatever a process that ended mid-tool left counted.
    const dir = await endingShift($, aborted)
    await runEnded(courierOf($))
    if (dir) $.clock.after(300, () => void handOver($, dir))

    return ended
  })

  // A prepared summary may be installed without a fresh session.compact. PostCompact identifies the cause,
  // and the stored boundary proves replacement. Neither the summary nor a token drop proves both.
  on('classic.PostCompact', async ($, e, next) => {
    if (e.session_id === (await $.session.id()) && (await roleOf($, undefined, !!e.agent_id)) === 'worker') await resetWorker($, e.agent_id)
    if (e.agent_id === undefined && (await roleOf($)) === 'main' && (await read($, enabled))) {
      const session = await $.session.id()
      if (e.session_id === session) await update($, autoBoundary, () => (e.trigger === 'auto' ? session : null))
    }
    return next(e)
  }).catch((_$, e, next) => next(e))

  // Every row of the main history is counted by source.
  on('session.append', async ($, e, next) => {
    if ((await roleOf($, e)) !== 'main' || !(await read($, enabled))) return next(e)
    if (e.door === 'compaction' && e.message.name === 'compact_boundary') {
      const stored = await next(e)
      if (stored.message && (await read($, autoBoundary)) === (await $.session.id())) {
        await resetHistory($, true)
      }
      return stored
    }
    const source = growthSource(e.door, e.origin)
    if (source !== null) await countGrowth($, source, e.message.content)

    return next(e)
  }).catch((_$, e, next) => next(e))

  // Between turns the notes come with the next prompt: what changed in the records meanwhile, a hint, and after a wait
  // the letter with the owner's own message — the terminal, the remote bridge or the SDK host.
  on('prompt.submit', async ($, e, next) => {
    const owner = !e.isMeta && !childEvent(e) && OWNER_ORIGINS.has(e.origin?.kind ?? '')
    const role = await roleOf($, e)
    if (role === 'worker') {
      const change = await workerUpdate($, e)
      if (!change) return next(e)
      let accepted = false
      try {
        const entered = await next({ ...e, context: [...(e.context ?? []), ...change.entries] })
        accepted = entered.drop === undefined && change.entries.every(item => entered.context?.includes(item))
        return entered
      } finally {
        await finishWorkerUpdate($, change, accepted)
      }
    }
    if (role !== 'main' || !(await read($, enabled))) return next(e)
    await forgetLimit($)
    if (owner) await update($, resumeKick, () => false)
    // While a shift waits for its turn to end or lets the history go, the owner's message is held and goes after the
    // letter: the engine would run it first, the letter only after its turn. A command runs as it is.
    if (owner && e.command === undefined) {
      const loop = loopOf($)
      const { pending, letting } = await loop.read()
      if ((pending !== null || letting != null) && (await holdOwner(loop, { text: e.text, attachments: e.attachments }))) {
        // The engine shows the drop's reason under the message: the owner reads why it waits.
        // Idle with a shift no let-go has claimed: its turn's end was missed, and the held message must not wait forever.
        // A buffer of held arguments is not evidence that a timer was scheduled.
        if (pending && e.turnId === undefined) $.clock.after(1000, () => void handOver($, pending.dir))

        return { drop: HELD }
      }
    }
    // A message queued while a tool runs does not start a run: what changed meanwhile may be that tool's.
    const told = await atPrompt(courierOf($), { runStarts: false, owner })
    if (told.waiting && isSaved(told.waiting)) {
      const counts = await countsNote($, await projectOf($))
      if (counts) told.notes.unshift(counts)
      told.start = startWithCounts(told.start, counts)
    }
    if (told.notes.length === 0) {
      const entered = await next(e)
      if (!('drop' in entered)) await told.delivered()
      return entered
    }
    // Told and cleared only once the message has entered with them, and the row stands under it: a failed hook or a
    // message dropped beneath keeps every note for the next one.
    const entries = told.notes.flatMap(pieces)
    const attachments = told.attachments as typeof e.attachments
    let accepted = false
    try {
      const entered = await next({
        ...e,
        ...(attachments?.length ? { attachments: [...attachments, ...(e.attachments ?? [])] } : {}),
        context: [...(e.context ?? []), ...entries],
      })
      // A downstream hook can strip context. An omitted field preserves it.
      const context = 'drop' in entered ? undefined : entered.context
      accepted = !('drop' in entered) && (context === undefined || entries.every(entry => context.includes(entry)))
      if (accepted) {
        await rememberStart($, told.start).catch(() => {})
        await told.delivered()
      } else if (told.hint && context && pieces(told.hint.text).every(entry => context.includes(entry))) {
        accepted = true
        await told.hint.confirm()
      }
      return entered
    } finally {
      if (!accepted) await told.hint?.cancel()
    }
  }).catch(($, e, next) => {
    // Silent before, the letter once went missing with no trace.
    $.ui.log(`the letter did not go with your message (${next.error?.kind ?? 'unknown'}: ${next.error?.message ?? 'no message'})`)

    return next(e)
  })

  // Any let-go of the main history starts a new stretch; one the agent did not ask for is told to it at its next look.
  // A shift's message rides in the replacement history here: the let-go runs /compact as a command for this hook to be
  // raised (handover.ts), so everything admitted after the compaction reads the letter first. Only the token readings
  // pass back to the shift loop.
  on('session.compact', async ($, e, next) => {
    const role = await roleOf($, e)
    if (role === 'worker') {
      const done = await next(e)
      if (done.messages !== undefined && e.trigger !== 'precompute') await resetWorker($, e.agentId)
      return done
    }
    if (role !== 'main' || !(await read($, enabled))) return next(e)
    const automatic = e.trigger === 'auto'
    const preparing = e.trigger === 'precompute'
    const instructions = automatic || preparing ? unassistedInstructions() : undefined
    const done = await next(instructions ? { ...e, instructions: [e.instructions, instructions].filter(Boolean).join('\n\n') } : e)
    if (preparing || done.messages === undefined) return done
    await resetHistory($, automatic)
    // Only the compaction this let-go asked for, of the main history: an auto, precompute or subagent one, or another
    // manual one, must neither take the message nor stand for the shift's result — the let-go falls back instead.
    const carried = await read($, carry)
    if (carried === null || e.agentId !== undefined || e.trigger !== 'manual') return done
    if ((e.instructions ?? '').trim() !== carried.instructions.trim()) return done
    await update($, letGoDone, () => ({ tokensBefore: done.tokensBefore, tokensAfter: done.tokensAfter }))

    return { ...done, messages: [...done.messages, { role: 'user' as const, text: carried.text, toolUses: [] }] }
  }).catch((_$, e, next) => next(e))
}

// The usual session.compact returns between PostCompact and the boundary row. Consume the fallback here too.
async function resetHistory($: EngineInterface, automatic: boolean) {
  await update($, autoBoundary, () => null)
  await forgetLimit($)
  await update($, gauge, () => letGoGauge(automatic))
  await loadFiles($, await projectOf($), false)
}

// Who a row came from, as the hint names it; rows outside the model's history are not counted.
function growthSource(door: string, origin: { kind: string; tool?: string } | undefined): string | null {
  if (door === 'tool-result') return origin?.kind === 'tool' && origin.tool !== undefined ? origin.tool : SOURCES.tools
  if (door === 'response') return SOURCES.responses
  if (door === 'prompt' || door === 'command') return SOURCES.owner
  if (door === 'compaction' || door === 'notice' || door === 'queue') return null

  return SOURCES.attachments
}

// The tools that run a subagent: what it writes comes back as this call's own.
const SPAWNS: ReadonlySet<string> = new Set(['Agent', 'Task'])

// An Edit or Write the engine held for the machine's owner to review instead of writing: the file is unchanged, so
// nothing followed it and no document mentions what it would have made.
function heldForReview(done: { result?: unknown }): boolean {
  const result = done.result as { staged?: boolean } | undefined

  return result?.staged === true
}

// A context entry past 100,000 characters reaches the model as a head and a path: a long note goes as several entries,
// cut between lines, in order, so the letter at its end is read whole.
const PIECE = 90_000

function pieces(text: string): string[] {
  const out: string[] = []
  let rest = text
  while (rest.length > PIECE) {
    const cut = rest.lastIndexOf('\n', PIECE)
    const at = cut <= 0 ? PIECE : cut
    out.push(rest.slice(0, at))
    rest = rest.slice(at).replace(/^\n/, '')
  }

  return [...out, rest]
}

// Store an abort before either the delayed end or an idle recovery loads the project.
async function endingShift($: EngineInterface, aborted: boolean) {
  const loop = loopOf($)
  if (!aborted) return (await loop.read()).pending?.dir
  let dir: string | undefined
  await loop.update(current => {
    dir = current.pending?.dir
    return current.pending ? { ...current, pending: { ...current.pending, aborted: true } } : current
  })
  return dir
}

// The mod does not receive its own prompt hook. Treat /unshift arguments
// already accepted by the command as owner input if a shift has since begun.
async function submitWords($: EngineInterface, text: string) {
  if (!(await holdOwner(loopOf($), { text }))) await $.prompt.submit({ text, asUser: true })
}

// The owner's /shift, a letter still waiting with it; the letter is told once the message went.
async function submitShift($: EngineInterface, now: Awaited<ReturnType<typeof shiftNow>>): Promise<void> {
  const problem = shiftCommandProblem(await loopOf($).read())
  if (problem) {
    $.ui.log(problem)
    return
  }
  const submitted = await $.prompt.submit({
    text: now.text,
    ...(now.attachments ? { attachments: now.attachments as NonNullable<Parameters<typeof $.prompt.submit>[0]['attachments']> } : {}),
  })
  if (!('drop' in submitted)) {
    await rememberStart($, now.start).catch(() => {})
    await now.delivered()
  }
}

// The turn after a bare /unshift, unless the owner's own message already started one.
async function kick($: EngineInterface): Promise<void> {
  let pending: boolean | string | undefined
  await update($, resumeKick, current => {
    pending = current
    return false
  })
  if (!pending || shiftCommandProblem(await loopOf($).read())) return
  await $.prompt.submit({ text: resumeGo(typeof pending === 'string' ? pending : undefined) })
}

// The notes to the agent over the plugin's state: the looks at the records in their atom, the loop and the gauge.
function courierOf($: EngineInterface): Courier {
  return {
    loop: loopOf($),
    gauge: keeperOf($),
    project: () => projectOf($),
    looks: () => read($, looks),
    updateLooks: async change => {
      let dirty = false
      await update($, looks, current => {
        const next = change(current)
        dirty = !!next.map && checkpointChanged(current, next)
        return next
      })
      if (dirty) await persistMap($)
    },
  }
}
