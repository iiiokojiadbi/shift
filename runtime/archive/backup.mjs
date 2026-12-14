import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { baseFor, configuration, digest, journal, json, queueKey, regular, status, stores, view } from './backup-data.mjs'
import { repository } from './backup-git.mjs'
import dependency from './dependencies.cjs'
import { openStore, readStore } from './store.mjs'

export { status }

function atomic(path, value) {
  const temp = `${path}.${randomUUID()}`
  writeFileSync(temp, json(value), { mode: 0o600, flag: 'wx' })
  renameSync(temp, path)
}
function later(config) {
  try {
    const wake = join(config.base, 'scheduled')
    const queued = lstatSync(wake, { throwIfNoEntry: false })
    if (queued && Date.now() - queued.mtimeMs < 60000) return
    if (queued) unlinkSync(wake)
    writeFileSync(wake, '', { flag: 'wx', mode: 0o600 })
    const child = spawn(process.execPath, [fileURLToPath(new URL('./publish-memory.mjs', import.meta.url)), config.dir], {
      stdio: 'ignore',
      detached: true,
      windowsHide: true,
    })
    child.on('error', () => {})
    child.unref()
  } catch {
    /* A later sync can recover the durable queue. */
  }
}
export function commitWrite(db, dir, name, subject, operation) {
  let config
  try {
    config = configuration(dir)
  } catch {
    /* A broken registration never blocks a working edit. */
  }
  if (!config) return db.transactionSync(() => operation(db))
  const { result, changed } = db.transactionSync(() => journal(db, config, name, subject, operation))
  if (changed) later(config)
  return result
}

function locked(base, fn) {
  const fd = openSync(join(base, 'publish.lock'), 'a', 0o600)
  return (async () => {
    try {
      const locking = dependency('fs-ext-extra-prebuilt')
      if (process.platform === 'win32') locking.lockFileExSync(fd, 2, 0, 0, 1, 0)
      else locking.flockSync(fd, 'ex')
      return await fn()
    } finally {
      closeSync(fd)
    }
  })()
}
const branch = cfg => `refs/heads/shift/${cfg.id}`
function remotePath(value) {
  if (!value || (!isAbsolute(value) && !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(?:\.git)?$/.test(value)))
    throw Error('Use an absolute path or a private GitHub HTTPS URL without credentials')
  return value
}
function projectFiles(config) {
  const files = { 'format.json': json({ format: 1, history: config.history, letters: config.letters }) }
  for (const name of ['settings.toml', 'workspace.toml']) {
    const text = regular(join(config.dir, name))
    if (text !== null) files[name] = text
  }
  if (!files['settings.toml']) throw Error('Missing Shift settings')
  return files
}

async function readSection(config, name, repo) {
  const path = join(config.dir, name)
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) {
    if (name === 'history.db' || Object.keys(repo.tree(repo.head())).some(key => key.startsWith(`${name}/`)))
      throw Error('Missing backup source')
    return {}
  }
  if (!(info.isDirectory() ? lstatSync(join(path, 'data.mdb')) : info).isFile()) throw Error('Invalid store')
  const db = openStore(path)
  try {
    const { files, queue } = readStore(db, transaction => ({
      files: view(db, name, config, transaction),
      queue: db.get(queueKey, { transaction }),
    }))
    if (name === 'history.db' && !files['records/BOARD.md']) throw Error('Missing working board')
    if (queue?.id !== config.id) return { files }
    for (const row of queue.rows) {
      repo.commit(row.patch, row.subject, row.id)
      db.transactionSync(() => {
        const current = db.get(queueKey)
        if (current.rows[0]?.id !== row.id) throw Error('Queue changed')
        current.rows.shift()
        current.bytes -= row.bytes
        db.putSync(queueKey, current)
      })
    }
    return { files, gap: queue.gap }
  } finally {
    await db.close()
  }
}
async function clearGap(config, name, id) {
  const db = openStore(join(config.dir, name))
  try {
    db.transactionSync(() => {
      const current = db.get(queueKey)
      if (current?.gap === id) db.removeSync(queueKey)
    })
  } finally {
    await db.close()
  }
}
export async function sync(dir, { automatic = false, scheduled = false } = {}) {
  const config = configuration(dir)
  if (!config) throw Error('Backups are off')
  return locked(config.base, async () => {
    const cfg = configuration(dir)
    if (cfg?.id !== config.id) throw Error('Backup settings changed')
    const wake = join(cfg.base, 'scheduled')
    if (existsSync(wake)) unlinkSync(wake)
    else if (scheduled) return status(dir)
    const repo = repository(cfg.base)
    const previous = status(dir)
    // Persist the attempt before draining any queue. A crash during push must leave a retry signal.
    const attempt = join(cfg.base, 'in-progress')
    atomic(attempt, true)
    const report = { ...previous, state: 'local-error', remote: Boolean(cfg.remote) }
    const save = () => {
      atomic(join(cfg.base, 'status.json'), report)
      unlinkSync(attempt)
      return report
    }
    try {
      const files = projectFiles(cfg)
      report.settings = digest(json(files))
      const gaps = []
      for (const name of stores) {
        const section = await readSection(cfg, name, repo)
        Object.assign(files, section.files)
        if (section.gap) gaps.push([name, section.gap])
      }
      const gap = gaps.length ? digest(json(gaps)) : undefined
      report.commit = repo.commit(files, gap ? 'Recover current state after a history gap' : 'Save project memory', gap, true)
      if (report.commit !== previous.commit) report.savedAt = new Date().toISOString()
      if (gap) {
        report.gap = report.commit
        atomic(join(cfg.base, 'status.json'), report)
      }
      for (const [name, id] of gaps) await clearGap(cfg, name, id)
      report.state = 'local'
      if (cfg.remote) {
        report.state = 'remote-error'
        if (!automatic || previous.pushed !== report.commit) {
          repo.git(['push', '--', remotePath(cfg.remote), `refs/heads/main:${branch(cfg)}`])
          report.pushed = report.commit
          report.pushedAt = new Date().toISOString()
        }
        report.state = 'synced'
      }
    } catch {
      /* Never expose git stderr, credentials, paths or task text through status. */
    }
    if (report.state.endsWith('-error')) {
      if (report.state !== previous.state) report.since = Date.now()
    } else delete report.since
    return save()
  })
}
export async function enable(dir, options) {
  if (!lstatSync(dir).isDirectory()) throw Error('Expected a project-local .shift')
  if (configuration(dir)) throw Error('Already enabled')
  const base = baseFor(dir)
  const cfg = { id: randomUUID(), history: !!options.history, letters: !!options.letters }
  mkdirSync(base, { recursive: true, mode: 0o700 })
  const repo = repository(base)
  if (!existsSync(repo.directory)) repo.init(cfg.id)
  else {
    const old = JSON.parse(regular(join(base, 'config.json')))
    if (!old?.disabled) throw Error('A backup already exists at this location')
    if (cfg.history !== old.history || cfg.letters !== old.letters) throw Error('Re-enable with the original privacy options')
    delete old.remote
    Object.assign(cfg, old, { disabled: false })
  }
  atomic(join(base, 'status.json'), { state: 'pending' })
  atomic(join(base, 'config.json'), cfg)
  writeFileSync(join(dir, 'backup-id'), cfg.id, { mode: 0o600, flag: 'wx' })
  return sync(dir)
}
export function configure(dir, remote) {
  const cfg = configuration(dir)
  if (!cfg) throw Error('Backups are off')
  return locked(cfg.base, async () => {
    const { base, id, ...rest } = configuration(dir)
    delete rest.dir
    if (remote !== null) {
      remotePath(remote)
      if (rest.remote && rest.remote !== remote) throw Error('Remote already configured')
      if (!rest.remote) {
        const repo = repository(base)
        const tip = repo
          .git(['ls-remote', '--', remote, branch({ id })])
          .trim()
          .split('\t')[0]
        if (tip) {
          if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tip)) throw Error('Unexpected remote response')
          try {
            repo.git(['merge-base', '--is-ancestor', tip, 'HEAD'])
          } catch {
            throw Error('Remote branch diverged. Check its history before retrying.')
          }
        }
        const current = status(dir)
        delete current.pushed
        delete current.pushedAt
        atomic(join(base, 'status.json'), { ...current, state: 'pending', remote: true })
      }
      atomic(join(base, 'config.json'), { ...rest, id, remote })
    } else {
      atomic(join(base, 'config.json'), { ...rest, id, disabled: true })
      unlinkSync(join(dir, 'backup-id'))
    }
    return info(dir)
  })
}
function observed(dir) {
  const summary = status(dir)
  if (['off', 'configuration'].includes(summary.state)) return summary
  const cfg = configuration(dir)
  if (existsSync(join(cfg.base, 'in-progress'))) return { ...summary, state: 'pending' }
  return summary
}
export function info(dir) {
  const summary = observed(dir)
  if (summary.state === 'off' || summary.state === 'configuration') return summary
  const cfg = configuration(dir)
  return {
    ...summary,
    remote: !!cfg.remote,
    branch: branch(cfg).slice('refs/heads/'.length),
    repository: repository(cfg.base).directory,
    letters: cfg.letters,
    history: cfg.history,
  }
}
export async function retryIfNeeded(dir) {
  const current = observed(dir)
  if (current.state === 'off' || current.state === 'configuration') return current
  const registration = configuration(dir)
  let settingsChanged
  try {
    settingsChanged = current.settings !== digest(json(projectFiles(registration)))
  } catch {
    return { ...current, state: 'local-error' }
  }
  const pending = await queuedChanges(dir).catch(() => ({ state: 'local-error' }))
  if (
    pending.state === 'local-error' ||
    settingsChanged ||
    pending.count ||
    pending.overflow ||
    current.state === 'pending' ||
    (current.since && Date.now() - current.since > 60000)
  ) {
    const cfg = configuration(dir)
    if (cfg && Date.now() - (lstatSync(join(cfg.base, 'retry'), { throwIfNoEntry: false })?.mtimeMs ?? 0) > 60000) {
      atomic(join(cfg.base, 'retry'), true)
      later(cfg)
    }
  }
  return { ...current, ...pending }
}

export async function queuedChanges(dir) {
  const cfg = configuration(dir)
  const result = { count: 0, bytes: 0, overflow: false }
  if (!cfg) return result
  for (const name of stores) {
    const path = join(dir, name)
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (!info) {
      if (name === 'history.db') throw Error('Missing working records')
      continue
    }
    if (!(info.isDirectory() ? lstatSync(join(path, 'data.mdb')) : info).isFile()) throw Error('Invalid store')
    const db = openStore(path, true)
    try {
      const queue = db.get(queueKey)
      if (queue?.id === cfg.id) {
        result.count += queue.rows.length
        result.bytes += queue.bytes
        if (queue.gap) result.overflow = true
      }
    } finally {
      await db.close()
    }
  }
  return result
}

function local(dir) {
  const cfg = configuration(dir)
  if (!cfg) throw Error('Backups are off')
  return repository(cfg.base)
}
export const history = dir => local(dir).history()
export const diff = (dir, id) => local(dir).diff(id)
export function previous(dir, id, name) {
  const repo = local(dir)
  if (!/^(?:BOARD|OWNER|GLOSSARY|SHIFT|knowledge\/[^/\\\p{Cc}]+)\.md$/u.test(name)) throw Error('Expected an internal Markdown record name')
  return repo.content(repo.resolveCommit(id), `records/${name}`)
}
export async function report(dir) {
  const current = info(dir)
  if (!current.repository) return current
  try {
    return { ...current, ...(await queuedChanges(dir)) }
  } catch {
    return { ...current, state: 'local-error' }
  }
}
