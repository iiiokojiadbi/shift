import { type Plugin } from '@opencode/plugin'
import {
  atPrompt,
  discarded,
  FRESH_GAUGE,
  FRESH_LOOKS,
  FRESH_LOOP,
  type Gauge,
  letGoGauge,
  type Level,
  type Looks,
  type Loop,
  type LoopState,
  mapCheckpoint,
  type MapReceipt,
  pendingNative,
  type PendingShift,
  renderSessionFiles,
  type Replacement,
  type ReportReplacement,
  restoredLoop,
  reusableSessionFiles,
  SESSION_FILES_VERSION,
  sessionFiles,
  type ShiftStart,
  startSession,
  type Suggestions,
  taskCounts,
  TOOLS,
  type WaitNote,
} from '../../../core/src/index'
import { projectAt } from '../store'

export type WaitOffer = {
  start?: ShiftStart
  admitted?: boolean
  messageID: string
  waiting: string
  prefix: string
  length: number
  digest: string
  noteDigest: string | null
}

// The waiting letter of a session, in the plugin's storage.
function waitKey(sessionID: string): string {
  return `wait:${sessionID}`
}

export function waitOfferKey(sessionID: string): string {
  return `wait-offers:${sessionID}`
}

// The shift a session accepted and has not let go yet: a reload of the plugin must not drop it.
function pendingKey(sessionID: string): string {
  return `pending:${sessionID}`
}

type PendingNotes = { id: string; text: string; confirm: () => Promise<void> }

type PendingHint = PendingNotes & { hint: NonNullable<Awaited<ReturnType<typeof atPrompt>>['hint']>; expires?: number }

// What the plugin keeps of one session; the plugin is one per project, shared by its sessions.
export type Session = {
  // The project's settings turn the mod on for it, read as the session first comes; the rows that start it, told once.
  enabled: boolean
  // false in a project that has not started Shift: the one tool that starts it is shown, nothing else.
  started: boolean
  rows: { text: string; level: Level }[]
  reportedProblem?: string
  loop: LoopState
  // The loop's last update, which the next one waits for.
  updating: Promise<void>
  // The owner's last message through the prompt hook, which the next one waits for: messages held for a shift take its
  // message once and keep their order.
  prompting: Promise<void>
  waitOffers: WaitOffer[]
  admitted: WaitOffer | null
  starting?: ShiftStart | undefined
  pendingNotes?: PendingNotes
  startupOffer?: { id: string; text: string; expires: number; enqueued?: boolean }
  queuedMaps: (MapReceipt & { id: string; expires?: number })[]
  queuedHint?: PendingHint
  nativeOffer?: Pick<WaitOffer, 'messageID' | 'prefix' | 'length' | 'digest'> & { expires?: number }
  receiving: Promise<void>
  gauge: Gauge
  looks: Looks
  carried?: Suggestions
  // The last completed step including output and reasoning.
  fill: number | undefined
  // Preserve the end reason while a prompt can race the terminal event's I/O.
  run: 'running' | 'idle' | 'interrupted'
  // The Hold of the shift being let go, and what its let-go ended in.
  hold: string | undefined
  manualInput?: string
  lastEnd?: string
  compactionSeq?: number
  letGo?: { report: ReportReplacement; before?: number; id?: string; early: Map<string, Replacement> }
  // A start may be observed after its first tool. Only an end invalidates that tool.
  endedRuns: number
  // The doctrine and the session's files as the session started or last let go: a block read anew every
  // request would show records the history has not reached yet and break the prompt's cache on every write.
  block: { doctrine: string; files: string | null } | undefined
}

type Client = Parameters<Plugin.Plugin['setup']>[0]
export function sessionStore(
  ctx: Pick<Client, 'session' | 'storage' | 'location'>,
  syncCatalog: (tools: (typeof TOOLS)[number][], enabled: boolean) => Promise<void>,
) {
  const root = ctx.location.directory
  const sessions = new Map<string, Promise<Session>>()
  // A session's state, its waiting letter read back from the plugin's storage the first time: it outlives a restart.
  function state(sessionID: string): Promise<Session> {
    const known = sessions.get(sessionID)
    if (known) return known
    const started = openSession(sessionID).catch(error => {
      sessions.delete(sessionID)
      throw error
    })
    sessions.set(sessionID, started)
    return started
  }

  async function openSession(sessionID: string): Promise<Session> {
    // Keep an outstanding archive receipt and the note it replaced in one storage update.
    const wait = (await ctx.storage.get(waitKey(sessionID))) as WaitNote | { received: string; note: WaitNote | null } | undefined
    const { note, received } = wait && 'received' in wait ? wait : { note: wait ?? null, received: undefined }
    const waitOffers = ((await ctx.storage.get(waitOfferKey(sessionID))) ?? []) as WaitOffer[]
    // A shift accepted before the plugin reloaded lets go at the next run's end.
    const pending = ((await ctx.storage.get(pendingKey(sessionID))) ?? null) as PendingShift | null
    const saved = (await ctx.storage.get(`context:${sessionID}`)) as
      | {
          version?: number
          native?: Gauge['native']
          nativeOffer?: Session['nativeOffer']
          startupOffer?: Session['startupOffer']
          lastEnd?: string
          block: Session['block']
          checkpoint: ReturnType<typeof mapCheckpoint>
          carried?: Suggestions
          queuedMaps?: Session['queuedMaps']
        }
      | undefined
    const current = await projectAt(root, sessionID, undefined, 'start')
    const begun = await startSession(current)
    await syncCatalog(begun.tools, begun.enabled)
    const old = !!saved?.block && saved.version !== SESSION_FILES_VERSION
    const block = old
      ? {
          doctrine: begun.doctrine,
          files: reusableSessionFiles(saved.version)
            ? saved.block!.files
            : renderSessionFiles(await sessionFiles(current, { refresh: false }), await taskCounts(current)),
        }
      : saved?.block
    const removed = pending && begun.enabled && (await discarded(current, pending))
    const restored = removed
      ? { ...FRESH_LOOP, received, note: note ?? { dir: pending.dir, files: [], context: '' } }
      : restoredLoop({ ...FRESH_LOOP, received, note, pending })
    if (removed) {
      if (!note) await saveWait(sessionID, restored)
      await keep(pendingKey(sessionID), null)
    }
    const fresh: Session = {
      enabled: begun.enabled,
      started: begun.started,
      rows: begun.rows,
      loop: restored,
      updating: Promise.resolve(),
      prompting: Promise.resolve(),
      waitOffers: waitOffers.filter(offer => !offer.admitted),
      admitted: waitOffers.find(offer => offer.admitted) ?? null,
      receiving: Promise.resolve(),
      // A live queue can outlast the admission deadline. After reload the
      // host may have cancelled that input while the plugin was offline.
      ...(saved?.startupOffer && { startupOffer: { ...saved.startupOffer, enqueued: false } }),
      ...(saved?.native && saved.nativeOffer && { nativeOffer: saved.nativeOffer }),
      gauge: saved?.native ? letGoGauge(true, saved.native) : FRESH_GAUGE,
      ...(saved?.lastEnd && { lastEnd: saved.lastEnd }),
      looks: { ...FRESH_LOOKS, ...saved?.checkpoint },
      ...(saved?.carried ? { carried: saved.carried } : {}),
      queuedMaps: saved?.queuedMaps ?? [],
      fill: undefined,
      run: 'idle',
      hold: undefined,
      letGo: undefined,
      endedRuns: 0,
      block,
    }
    if (old) await saveContext(sessionID, fresh)
    return fresh
  }

  // A row for the owner: a synthetic message the owner sees by its description; the agent reads it with the next one.
  async function tell(sessionID: string, row: string, _level: Level, delivery: 'steer' | 'queue' = 'queue'): Promise<void> {
    await ctx.session.synthetic({ sessionID, text: row, description: row, resume: false, delivery }).catch(() => {})
  }

  function loopOf(sessionID: string): Loop {
    return {
      read: async () => (await state(sessionID)).loop,
      // One update after another: a change made while the storage still writes the one before would build on a state
      // that may yet be taken back.
      update: async change => {
        const session = await state(sessionID)
        const turn = session.updating.then(async () => {
          const before = session.loop
          const after = change(before)
          session.loop = after
          try {
            if (after.pending !== before.pending) await keep(pendingKey(sessionID), after.pending)
            if (after.note !== before.note || after.received !== before.received) await saveWait(sessionID, after)
          } catch (error) {
            // Not kept, not changed: a shift the storage did not take is not let go either.
            session.loop = before
            throw error
          }
        })
        session.updating = turn.catch(() => {})
        await turn
      },
      // A queued status or retry warning can open another turn even with resume disabled.
      tell: (row, level) => void tell(sessionID, row, level, 'steer'),
    }
  }

  async function saveWait(sessionID: string, { received, note }: LoopState) {
    await keep(waitKey(sessionID), received ? { received, note } : note)
  }

  async function keep(key: string, value: unknown): Promise<void> {
    if (value === null) await ctx.storage.remove(key)
    else await ctx.storage.set(key, value as never)
  }

  async function saveContext(sessionID: string, session: Session) {
    // A mid-turn start can deliver a reminder before the first system block.
    const carried = session.looks.map?.suggested ?? session.carried
    const value = session.block
      ? {
          version: SESSION_FILES_VERSION,
          block: session.block,
          checkpoint: mapCheckpoint(session.looks),
          ...(session.queuedMaps.length ? { queuedMaps: session.queuedMaps } : {}),
        }
      : session.looks.ownerStarted || carried || session.queuedMaps.length || session.looks.mapNotes?.length
        ? {
            checkpoint: { ownerStarted: session.looks.ownerStarted, mapNotes: session.looks.mapNotes },
            ...(carried ? { carried } : {}),
            ...(session.queuedMaps.length ? { queuedMaps: session.queuedMaps } : {}),
          }
        : null
    const native = pendingNative(session.gauge)
    const data =
      session.lastEnd || native || session.startupOffer
        ? {
            ...value,
            ...(session.startupOffer && { startupOffer: session.startupOffer }),
            ...(native && { native, nativeOffer: session.nativeOffer }),
            ...(session.lastEnd && { lastEnd: session.lastEnd }),
          }
        : value
    const saving = session.updating.then(() => keep(`context:${sessionID}`, data))
    session.updating = saving.catch(() => undefined)
    await saving
  }

  function stop(streamClosed: Replacement) {
    for (const open of sessions.values()) {
      void open.then(
        session => session.letGo?.report(streamClosed),
        () => {},
      )
    }
  }
  return { state, keep, loopOf, saveContext, tell, stop }
}
