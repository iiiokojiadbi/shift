// A backup contains logical records only. Never copy a database, a session cursor or the working directory.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { archiveStore } from '../store.mjs'

export const stores = ['history.db', 'cases', 'ideas']
export const json = value => `${JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2)}\n`
export const digest = text => createHash('sha256').update(text).digest('hex')
export const baseFor = dir =>
  join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'shift', 'backups', digest(realpathSync(dir)))
export function regular(path) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) return null
  if (!info.isFile() || info.nlink !== 1) throw Error('Expected an unlinked regular backup source')
  return new TextDecoder('utf8', { fatal: true }).decode(readFileSync(path))
}
export function configuration(dir) {
  if (!existsSync(join(dir, 'backup-id'))) return null
  if (!lstatSync(dir).isDirectory()) throw Error('Invalid Shift directory')
  const base = baseFor(dir)
  const config = JSON.parse(regular(join(base, 'config.json')))
  if (!config || regular(join(dir, 'backup-id')) !== config.id) throw Error('Backup registration does not match this project')
  if (config.disabled) return null
  return { ...config, dir, base }
}
export function status(dir) {
  try {
    const cfg = configuration(dir)
    if (!cfg) return { state: 'off' }
    return JSON.parse(regular(join(cfg.base, 'status.json'))) ?? { state: 'pending' }
  } catch {
    return { state: 'configuration' }
  }
}

export function recordPath(name) {
  if (['board', 'decisions', 'glossary', 'map'].includes(name)) return `records/${name}.md`
  if (!/^(?:experience|runbook|mechanism):[^/\\:`\p{Cc}]+$/u.test(name)) throw Error('Invalid record name')
  return 'records/knowledge/' + name.replace(':', '-') + '.md'
}
export function recordFiles(name, value, config) {
  if (/^letter(?::[0-9a-f]{64})?$/.test(name)) {
    if (!config.letters) return {}
    return { [`letters/${digest(name)}.json`]: json({ name, ...value }) }
  }
  return { [recordPath(name)]: value.text, [`revisions/${digest(name)}.json`]: json({ name, revision: value.revision }) }
}
function taskFile(name, key, value) {
  const prefix = name === 'cases' ? 'case/' : 'idea/'
  if (key.startsWith(prefix)) return [`${name}/${key.slice(prefix.length)}.json`, json(value)]
  if (key === 'sequence' || key === 'prefix') return [`${name}/_${key}.json`, json(value)]
  throw Error('Unexpected task key')
}
export function view(db, name, config, transaction) {
  const files = {}
  const get = key => db.get(key, { transaction })
  if (name !== 'history.db') {
    const prefix = name === 'cases' ? 'case/' : 'idea/'
    for (const { key, value } of db.getRange({ start: prefix, end: `${prefix.slice(0, -1)}0`, transaction })) {
      const [path, text] = taskFile(name, key, value)
      files[path] = text
    }
    for (const key of ['sequence', 'prefix']) if (get(key) !== undefined) files[taskFile(name, key, get(key))[0]] = json(get(key))
    return files
  }
  const store = archiveStore(db, transaction)
  for (const [key, item] of store.working.entries()) Object.assign(files, recordFiles(key, item, config))
  files['working-sequence.json'] = json(get('sequence:working') ?? 0n)
  if (get('meta:map-entries')?.length) files['map-entries.json'] = json(get('meta:map-entries'))
  if (get('meta:annotations')) files['annotations.json'] = json(get('meta:annotations'))
  if (get('meta:annotation-creations')) files['annotation-creations.json'] = json(get('meta:annotation-creations'))
  files['links.json'] = json(store.links())
  if (get('meta:sources')?.length) files['sources.json'] = json(get('meta:sources'))
  for (const { key, value } of db.getRange({ start: 'shadow:', end: 'shadow;', transaction }))
    files[`shadow/${key.slice(7)}.json`] = json(value)
  if (get('meta:addresses')) {
    files['addresses/index.json'] = json(get('meta:addresses'))
    for (const { key, value } of db.getRange({ start: 'address:', end: 'address;', transaction }))
      files[`addresses/${key.slice(8)}.json`] = json(value)
  }
  files['links-sequence.json'] = json(get('sequence:knowledge-links') ?? 0n)
  if (config.history) files['shifts/sequence.json'] = json(get('sequence:shifts') ?? 0n)
  if (config.history)
    for (const [id, entry] of store.shifts.entries()) {
      if (entry.state !== 'complete') continue
      const records = Object.create(null)
      for (const [path, hash] of Object.entries(entry.files)) {
        if (path === 'summary.md' || (!config.letters && path === 'letter')) continue
        const body = store.contents.get(hash)
        if (typeof body !== 'string' || digest(body) !== hash) throw Error('Incomplete shift')
        records[path] = body
      }
      files[`shifts/${id}.json`] = json({
        id,
        about: config.letters
          ? entry.about
          : entry.about.replace(/^description: .*$/m, 'description: Letter omitted').replace(/^session: .*$/m, 'session: restored'),
        completion: entry.completion,
        files: records,
      })
    }
  return files
}

export const queueKey = 'backup:queue'
export const queueLimit = 8 * 1024 * 1024
function enqueue(db, config, patch, subject) {
  if (!Object.keys(patch).length) return false
  const previous = db.get(queueKey)
  const q = previous?.id === config.id ? previous : { id: config.id, bytes: 0, rows: [] }
  const row = { id: randomUUID(), subject, patch }
  row.bytes = Buffer.byteLength(json(row))
  if (q.gap || q.bytes + row.bytes > queueLimit || q.rows.length >= 512) q.gap = row.id
  else {
    q.rows.push(row)
    q.bytes += row.bytes
  }
  db.putSync(queueKey, q)
  return true
}
export function delta(before, after) {
  const patch = {}
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)]))
    if (before[key] !== after[key]) patch[key] = after[key] ?? null
  return patch
}

// Store the exact transition in the same transaction. Git runs only after the writer releases its lock.
export function journal(db, config, name, subject, operation) {
  if (!config) return { result: operation(db) }
  if (name === 'history.db') {
    let before
    try {
      before = view(db, name, config)
    } catch {
      /* Mark a gap after the edit. */
    }
    const result = operation(db)
    try {
      if (before) {
        const patch = delta(before, view(db, name, config))
        // Never schedule a backup solely for a private letter or a pending shift.
        if (Object.keys(patch).every(key => ['working-sequence.json', 'shifts/sequence.json'].includes(key))) return { result }
        return { result, changed: enqueue(db, config, patch, subject) }
      }
    } catch {
      /* Preserve the working edit when export fails. */
    }
    const prior = db.get(queueKey)
    const queue = prior?.id === config.id ? prior : { id: config.id, bytes: 0, rows: [] }
    db.putSync(queueKey, { ...queue, gap: randomUUID() })
    return { result, changed: true }
  }
  const patch = {}
  const handle = new Proxy(db, {
    get(target, key) {
      if (key === 'putSync' || key === 'removeSync')
        return (field, value) => {
          const [path, text] = taskFile(name, field, value)
          patch[path] = key === 'removeSync' ? null : text
          return key === 'removeSync' ? target.removeSync(field) : target.putSync(field, value)
        }
      const value = target[key]
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const result = operation(handle)
  return { result, changed: enqueue(db, config, patch, subject) }
}
