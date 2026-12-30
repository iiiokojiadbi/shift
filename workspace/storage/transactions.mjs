import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { backup, runtime } from './backup.mjs'

const { openStore } = await import(new URL('sqlite.mjs', runtime))
export const { taskSnapshot } = await import(new URL('tasks.mjs', runtime))
const queues = new Map()
export async function transact(directory, operation) {
  const physical = join(realpathSync(dirname(directory)), basename(directory))
  if (lstatSync(physical, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('Unexpected linked database')
  for (const file of ['data.mdb', 'lock.mdb']) {
    const info = lstatSync(join(physical, file), { throwIfNoEntry: false })
    if (info && !info.isFile()) throw Error('Unexpected linked database file')
  }
  const preceding = queues.get(physical) ?? Promise.resolve()
  const pending = preceding
    .catch(() => {})
    .then(async () => {
      mkdirSync(physical, { recursive: true, mode: 0o700 })
      const db = openStore(physical)
      try {
        const name = basename(directory)
        if ((name === 'cases' || name === 'ideas') && basename(dirname(directory)) === '.shift')
          return backup.commitWrite(db, dirname(directory), name, `Update ${name}`, operation)
        return db.transactionSync(() => operation(db))
      } finally {
        await db.close()
      }
    })
  queues.set(physical, pending)
  try {
    return await pending
  } finally {
    if (queues.get(physical) === pending) queues.delete(physical)
  }
}

export function privateDirectory(root) {
  const dir = join(root, '.shift')
  if (!lstatSync(dir).isDirectory()) throw Error('Expected a project-local .shift directory')
  return dir
}
