import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import type { MapCheckpoint, MapPrints, WorkerWatch } from '../../../core/src'
import { withSessionDb } from '../handover'
import { checkpointHash } from '../map'
import { fields } from '../protocol'
import { contextReader } from './parts'

type Snapshot = { role: 'main'; looks: MapCheckpoint; prints: MapPrints; mapOffset?: number } | { role: 'worker'; watch?: WorkerWatch }

type Proof = { offset: number; hash: string; length: number }
type Receipt = Proof & { filesAt: number; stagedHash?: string }
type Change = Proof & { before: Snapshot }
type Saved = { root: string; path: string; receipt: Receipt; snapshot: Snapshot; change?: Change; waiting?: string }

// Store only observations and digests of the offered text. Recover the exact
// loaded files from the host's surviving copy, never from today's working tree.
export class LauncherContext {
  private receipt?: Receipt
  private snapshot?: Snapshot
  private change?: Change

  constructor(
    private readonly file: string,
    private readonly root: string,
    private readonly path: string,
    private pending: boolean,
  ) {}

  async offer(text: string, initial?: { doctrine: string; files: string | null }): Promise<Receipt | Proof | undefined> {
    if (!text) return
    const offset = await stat(this.path).then(
      info => info.size,
      () => 0,
    )
    if (!initial) return { offset, hash: checkpointHash(text), length: text.length }
    const filesAt = initial.doctrine.length + (initial.files ? 2 : 0)
    const length = filesAt + (initial.files?.length ?? 0)
    return { offset, hash: checkpointHash(text.slice(0, length)), length, filesAt }
  }

  // A disconnect can lose the injection response after the server persisted
  // the items. This candidate counts only if restore finds the whole block.
  stage(snapshot: Snapshot, offered: Receipt | Proof | undefined, text: string, waiting?: string) {
    if (!offered) return
    if ('filesAt' in offered) this.persist({ ...offered, stagedHash: checkpointHash(text) }, snapshot, undefined, waiting)
    else if (this.receipt && this.snapshot) this.persist(this.receipt, snapshot, { ...offered, before: this.snapshot }, waiting)
    this.pending = true
  }

  save(snapshot: Snapshot, offered?: Receipt | Proof) {
    this.pending = false
    if (offered && 'filesAt' in offered) {
      this.receipt = offered
      this.change = undefined
    } else if (offered && this.snapshot) {
      // RPC success is not a rollout receipt. A lost update needs the previous
      // comparison baseline, not a second copy of the original context.
      this.change = { ...offered, before: this.snapshot }
    }
    if (!this.receipt) return
    this.snapshot = snapshot
    this.persist(this.receipt, snapshot, this.change)
  }

  private persist(receipt: Receipt, snapshot: Snapshot, change?: Change, waiting?: string) {
    withSessionDb(this.file, db => {
      db.exec('CREATE TABLE IF NOT EXISTS launcher (id INTEGER PRIMARY KEY, state TEXT NOT NULL)')
      db.query(`INSERT INTO launcher VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state
        WHERE launcher.state <> excluded.state`).run(
        JSON.stringify({ root: this.root, path: this.path, receipt, snapshot, change, waiting }),
      )
    })
  }

  async restore(role: Snapshot['role']) {
    if (!this.pending) return
    const row = withSessionDb(this.file, db => {
      if (!db.query("SELECT 1 FROM sqlite_master WHERE name = 'launcher'").get()) return
      return db.query<{ state: string }, []>('SELECT state FROM launcher WHERE id = 1').get()
    })
    if (!row) return
    const { root, path, receipt, snapshot, change, waiting } = JSON.parse(row.state) as Saved
    if (root !== this.root || path !== this.path || snapshot.role !== role) return
    const stream = createReadStream(path, { start: receipt.offset, encoding: 'utf8' })
    let read = contextReader(role === 'main')
    let delivered: string | undefined
    let latest: string | undefined
    let offset = receipt.offset
    let accepted = false
    try {
      for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
        const previous = offset
        if (change && !accepted) offset += Buffer.byteLength(line) + 1
        if (
          !line.includes('<shift note=') &&
          !line.includes('<external_shift>') &&
          !line.includes('"shift_') &&
          !line.includes('"shift"') &&
          !line.includes('"compacted"') &&
          !line.includes('"thread_rolled_back"')
        )
          continue
        const row = fields(JSON.parse(line))
        const item = fields(row.payload)
        if (row.type === 'compacted' || (row.type === 'event_msg' && item.type === 'thread_rolled_back')) {
          if (delivered) return
          read = contextReader(role === 'main')
          continue
        }
        if (row.type !== 'response_item') continue
        const block = read(item, previous)
        if (!block) continue
        const { text } = block
        if (change && !accepted && block.offset >= change.offset && text.length === change.length && checkpointHash(text) === change.hash)
          accepted = true
        if (
          !delivered &&
          text.length >= receipt.length &&
          checkpointHash(text.slice(0, receipt.length)) === receipt.hash &&
          (!receipt.stagedHash || checkpointHash(text) === receipt.stagedHash)
        )
          delivered = text.slice(0, receipt.length)
        if (delivered && text.startsWith(delivered.slice(0, delivered.indexOf('\n')))) latest = text
      }
    } catch {
      // A missing or incomplete rollout cannot prove the offer reached the conversation.
      return
    } finally {
      stream.destroy()
    }
    if (!delivered) return
    this.receipt = receipt
    this.snapshot = change && !accepted ? change.before : snapshot
    return {
      snapshot: this.snapshot,
      files: delivered.slice(receipt.filesAt) || null,
      instructions: latest ?? delivered,
      waiting: !change || accepted ? waiting : undefined,
    }
  }
}
