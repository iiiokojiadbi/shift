import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { contentID } from './records.mjs'
import { openStore } from './sqlite.mjs'

// Local counters are independent of the project archive, its backups and the workspace catalog.
function usageStore(write) {
  const dir =
    process.env.SHIFT_WORKSPACE_HOME || join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'shift', 'workspace')
  if (!isAbsolute(dir)) throw Error('Expected an absolute workspace state directory')
  if (write) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, 'usage.db')
  const existing = lstatSync(path, { throwIfNoEntry: false })
  if (!existing && !write) return null
  if (existing && !existing.isFile()) throw Error('Expected a regular usage database')
  return openStore(path, !write, { busyTimeout: 150 })
}

const format = 'shift-usage-v1'
const prefix = root => 'count/' + (root ? contentID(realpathSync(root)) : 'global') + '/'

// Only dispatchers supply labels, from registered commands, tools and action enums.
export function countUsage(root, label, items = 1) {
  let db
  try {
    if (!/^[a-z_]+(?: [a-z_-]+)*$/.test(label) || !Number.isSafeInteger(items) || items < 0) return
    const key = prefix(root) + label
    db = usageStore(true)
    db.transactionSync(() => {
      if (!db.getCount()) db.putSync('format', format)
      if (db.get('format') !== format) return
      const previous = db.get(key) ?? { calls: 0, items: 0 }
      db.putSync(key, { calls: previous.calls + 1, items: previous.items + items })
    })
  } catch {
    // A failed measurement must not affect the command or its result.
  } finally {
    db?.close()
  }
}

export function usageReport(root) {
  const start = root ? prefix(root) : 'count/'
  const db = usageStore(false)
  if (!db) return []
  try {
    return db.read(() => {
      if (db.get('format') !== format) throw Error('Unrecognized usage database')
      const totals = new Map()
      for (const { key, value } of db.getRange({ start, end: start.slice(0, -1) + '0' })) {
        const name = key.slice(key.lastIndexOf('/') + 1)
        const row = totals.get(name) ?? { name, calls: 0, items: 0 }
        row.calls += value.calls
        row.items += value.items
        totals.set(name, row)
      }
      return [...totals.values()].sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name))
    })
  } finally {
    db.close()
  }
}
