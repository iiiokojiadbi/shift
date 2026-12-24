import { Database } from 'bun:sqlite'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import {
  acknowledgeWorkerWrite,
  acknowledgeWrite,
  FRESH_LOOKS,
  type Looks,
  MAIN_SHIFT_TOOLS,
  type MapPrints,
  type MapUpdate,
  type NavigationReceipt,
  type OwnerTotals,
  type Project,
  savedShiftRole,
  type ShiftRole,
  type WorkerWatch,
} from '../../core/src'
import { freshSample, type Sample } from './gauge'
import { checkpointHash } from './map'
import { stateFile } from './profile'

export type ContextReceipt = { offset: number; length: number; hash: string }

export type HookState = {
  level?: 1 | 3
  root: string
  mainThread?: true
  role?: ShiftRole
  parentSession?: string
  childDelivered?: boolean
  childOffset?: number
  childPath?: string
  originChecked?: boolean
  watch?: WorkerWatch
  looks: Looks
  mapOffset?: number
  editOffset?: number
  offered?: ContextReceipt & { dir: string; marker: string; turn?: string }
  context?: ContextReceipt
  doctrineHash?: string
  shells?: string[]
  turn?: string
  map?: MapPrints
  mapOnly?: true
  docsSettings?: string
  warnings?: string[]
  reportedProblem?: string | null
  discardedId?: string
  lastRecovery?: string
  usage: Sample
}

// MCP runs in another process. Merge its write into the same per-thread
// checkpoint that the next hook will read, never into another session.
export function hookMapRead(file: string, project: Project, role: ShiftRole, change: Parameters<MapUpdate>[0]) {
  if (!existsSync(file + '.sqlite') || !currentCheckpoint(file)) return
  updateCheckpoint(file, project, state => {
    if (checkpointRole(state) !== role) return
    if (role === 'worker' && state.watch) state.watch.cursor = change(state.watch.cursor)
    if (role === 'main' && state.map) state.map.cursor = change(state.map.cursor)
  })
}
export function hookWrite(
  file: string,
  project: Project,
  path: string,
  before: string | null,
  after: string | null,
  budget?: OwnerTotals,
  navigation?: NavigationReceipt,
) {
  updateCheckpoint(file, project, state => {
    if (checkpointRole(state) === 'worker') {
      state.watch = acknowledgeWorkerWrite(state.watch, project, path, before, after, budget, navigation)
    } else if (checkpointRole(state) === 'main') {
      const { map, ...looks } = acknowledgeWrite(
        { ...state.looks, map: state.map },
        project,
        path,
        before,
        after,
        checkpointHash,
        budget,
        navigation,
      )
      state.map = map
      state.looks = looks
    }
  })
}

// A mid-turn start supplies the map baseline for subsequent tools, not
// evidence of the first session block in the hook's own delivery channel.
export function hookStarted(file: string, project: Project, prints: MapPrints) {
  updateCheckpoint(file, project, state => {
    if (checkpointRole(state) !== 'main' || state.map) return
    state.map = prints
    state.mapOnly = true
  })
}

function updateCheckpoint(file: string, project: Project, change: (state: HookState) => void) {
  const db = new Database(`${file}.sqlite`, { readwrite: true })
  try {
    db.exec('PRAGMA busy_timeout = 10000')
    db.exec('BEGIN IMMEDIATE')
    const state = checkpoint(db)
    if (state?.root === project.root) {
      change(state)
      saveCheckpoint(db, state)
    }
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}

const slot = { header: 1, map: 2, watch: 3, seen: 4, docs: 5, settings: 6 } as const

// Keep the fields that change during a tool call in a small row. Each writer already
// holds BEGIN IMMEDIATE, including when replacing a thread's root or recording an edit.
export function saveCheckpoint(db: Database, state: HookState) {
  const { map, watch, looks, docsSettings, warnings, ...header } = state
  const { seen, docs, ...progress } = looks
  const put = db.query(`INSERT INTO checkpoint(id, state) VALUES (?, ?)
    ON CONFLICT(id) DO UPDATE SET state = excluded.state WHERE checkpoint.state <> excluded.state`)
  function part(id: number, value: unknown) {
    if (value === undefined) db.query('DELETE FROM checkpoint WHERE id = ?').run(id)
    else put.run(id, JSON.stringify(value))
  }
  part(slot.header, { ...header, split: true, looks: { ...progress, seen: null } })
  part(slot.map, map)
  part(slot.watch, watch)
  part(slot.seen, seen ?? undefined)
  part(slot.docs, docs)
  part(slot.settings, docsSettings === undefined && warnings === undefined ? undefined : { docsSettings, warnings })
}

export function checkpoint(db: Database): HookState | undefined {
  // One statement gives readers a consistent snapshot without taking a writer lock.
  const rows = db.query<{ id: number; state: string }, []>('SELECT id, state FROM checkpoint ORDER BY id').all()
  if (rows[0]?.id !== slot.header) return
  const { split, ...state } = JSON.parse(rows[0].state) as HookState & { split?: boolean }
  if (!split) return state
  for (const row of rows) {
    if (row.id === slot.map) state.map = JSON.parse(row.state)
    if (row.id === slot.watch) state.watch = JSON.parse(row.state)
    if (row.id === slot.seen) state.looks.seen = JSON.parse(row.state)
    if (row.id === slot.docs) state.looks.docs = JSON.parse(row.state)
    if (row.id === slot.settings) {
      const { docsSettings, warnings } = JSON.parse(row.state)
      state.docsSettings = docsSettings
      state.warnings = warnings
    }
  }
  return state
}

// Read the former profile layout until this thread's first hook migrates its gauge.
export async function legacyState(file: string): Promise<HookState | undefined> {
  const binding = await readFile(file, 'utf8').catch(() => '')
  if (!binding) return undefined
  const usage = await readFile(`${file}.usage`, 'utf8').catch(() => '')
  return { root: JSON.parse(binding).root, usage: usage ? JSON.parse(usage) : freshSample(), looks: { ...FRESH_LOOKS } }
}

export async function sessionState(file: string) {
  if (!(await Bun.file(`${file}.sqlite`).exists())) return legacyState(file)
  return currentCheckpoint(file) ?? legacyState(file)
}

// Bound launcher threads already have a checkpoint. Read synchronously to preserve event order.
export function currentCheckpoint(file: string) {
  const db = new Database(`${file}.sqlite`, { readonly: true })
  try {
    db.exec('PRAGMA busy_timeout = 10000')
    const ready = db.query("SELECT 1 FROM sqlite_master WHERE name = 'checkpoint'").get()
    return ready ? checkpoint(db) : undefined
  } finally {
    db.close()
  }
}

export function checkpointRole(state: HookState | undefined): ShiftRole {
  return savedShiftRole(state?.role) ?? (state?.mainThread || state?.turn ? 'main' : 'unverified')
}

export function requireMainBinding(file: string, root: string) {
  const state = currentCheckpoint(file)
  if (state?.root !== root || checkpointRole(state) !== 'main') throw Error(MAIN_SHIFT_TOOLS)
}

// The hook and stdio MCP share the thread's root and role. A worker receipt survives later launches.
export async function bindRole(dir: string, file: string, root: string, proposal: ShiftRole, parentSession?: string): Promise<ShiftRole> {
  const known = await sessionState(file)
  const previous = checkpointRole(known)
  if (
    known?.root === root &&
    (previous === 'worker' || known.role === proposal) &&
    (parentSession === undefined || known.parentSession === parentSession)
  )
    return previous

  await mkdir(dir, { recursive: true, mode: 0o700 })
  const db = new Database(`${file}.sqlite`)
  try {
    db.exec('PRAGMA busy_timeout = 10000')
    db.exec('BEGIN IMMEDIATE')
    db.exec('CREATE TABLE IF NOT EXISTS checkpoint (id INTEGER PRIMARY KEY, state TEXT NOT NULL)')
    const state = checkpoint(db) ?? known
    const saved = checkpointRole(state)
    const role = saved === 'worker' ? saved : proposal
    const binding =
      state?.root === root && (role !== 'worker' || saved === 'worker') ? state : { root, looks: { ...FRESH_LOOKS }, usage: freshSample() }
    binding.role = role
    if (parentSession !== undefined) binding.parentSession = parentSession
    saveCheckpoint(db, binding)
    db.exec('COMMIT')
    return role
  } finally {
    db.close()
  }
}

// The host writes the source thread into the first rollout record on a fork.
export async function forkRole(transcript: string, dir: string) {
  const stream = createReadStream(transcript, { encoding: 'utf8' })
  try {
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
      if (!line) continue
      const record = JSON.parse(line)
      if (record.type !== 'session_meta') break
      const parent = record.payload?.forked_from_id
      if (typeof parent !== 'string' || !parent) return 'original' as const
      return checkpointRole(await sessionState(stateFile(parent, dir).file).catch(() => undefined))
    }
  } catch {
    // A new thread may not have written its rollout yet.
  } finally {
    stream.destroy()
  }
}
