// A stock client can submit directly to the app server as soon as replacement
// history is installed. Its prompt hook and the MCP process share this receipt.
import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { type DeliveryPhase, expectedLetter, isSaved, savedShiftId, shiftLabel } from '../../core/src'
import { contextBody, shiftContext } from './protocol'

export type Handover = { root: string; dir: string; offset: number | null; phase: DeliveryPhase }

export function withSessionDb<T>(file: string, run: (db: Database) => T): T {
  const db = new Database(`${file}.sqlite`)
  try {
    db.exec('PRAGMA busy_timeout = 10000')
    return run(db)
  } finally {
    db.close()
  }
}

export function readHandover(db: Database, root: string): Handover | null {
  if (!db.query("SELECT 1 FROM sqlite_master WHERE name = 'handover'").get()) return null
  const row = db.query<Handover, [string]>('SELECT * FROM handover WHERE root = ?').get(root)
  return row && isSaved(row.dir) ? row : null
}

export function prepareHandover(file: string, root: string, dir: string, offset?: number) {
  withSessionDb(file, db => {
    db.exec('CREATE TABLE IF NOT EXISTS handover (root TEXT PRIMARY KEY, dir TEXT NOT NULL, offset INTEGER, phase TEXT NOT NULL)')
    db.query("INSERT OR REPLACE INTO handover VALUES (?, ?, ?, 'prepared')").run(root, dir, offset ?? null)
  })
}

export function readyHandover(db: Database, row: Pick<Handover, 'root' | 'dir'>) {
  db.query("UPDATE handover SET phase = 'ready' WHERE root = ? AND dir = ? AND phase = 'prepared'").run(row.root, row.dir)
}

const wake = expectedLetter('the shift ID below')
export function wakeInput(dir: string, root: string) {
  return shiftContext(`${wake}\n${shiftLabel(dir)}\n${createHash('sha256').update(root).digest('hex')}`)
}

export function queuedShift(prompt: string) {
  const body = contextBody(prompt)
  if (body === prompt) return null
  const [instruction, label] = body.split('\n')
  const dir = savedShiftId(label)
  // Reject a malformed wake instead of treating it as an ordinary user turn.
  if (!dir && instruction !== wake) return null
  return { dir, matches: (root: string) => !!dir && prompt === wakeInput(dir, root) }
}

// A client may restart after replacing history but before the MCP process
// records success. A resume alone does not prove that replacement happened.
export async function replacedSince(path: string, offset: number, includeRollback = false) {
  const stream = createReadStream(path, { start: offset, encoding: 'utf8' })
  try {
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
      if (!line.includes('"compacted"') && !(includeRollback && line.includes('"thread_rolled_back"'))) continue
      try {
        const row = JSON.parse(line)
        if (row.type === 'compacted' || (includeRollback && row.type === 'event_msg' && row.payload?.type === 'thread_rolled_back'))
          return true
      } catch {
        // The checkpoint can fall between writes to the rollout.
      }
    }
    return false
  } catch {
    return false
  } finally {
    stream.destroy()
  }
}
