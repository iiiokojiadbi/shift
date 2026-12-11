import { randomUUID } from 'node:crypto'
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { privateDirectory, transact } from './transactions.mjs'
export function stateDirectory() {
  return process.env.SHIFT_WORKSPACE_HOME || join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'shift', 'workspace')
}

export function projectIdentity(root, create = false) {
  const dir = privateDirectory(root),
    path = join(dir, 'workspace-id')
  if (create && !existsSync(path)) {
    const id = randomUUID(),
      temp = join(dir, `.workspace-id-${id}`)
    writeFileSync(temp, `${id}\n`, { flag: 'wx', mode: 0o600 })
    try {
      linkSync(temp, path)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    } finally {
      unlinkSync(temp)
    }
  }
  if (!lstatSync(path).isFile()) throw Error('Expected a regular workspace identity file')
  const id = readFileSync(path, 'utf8').trim()
  if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/.test(id)) throw Error('Invalid workspace identity')
  return id
}

function catalog(operation) {
  const state = stateDirectory()
  mkdirSync(state, { recursive: true, mode: 0o700 })
  return transact(join(state, 'catalog'), operation)
}
export function registeredProject(id) {
  return catalog(db => db.get(`project/${id}`))
}
export function projects(root) {
  return catalog(db => {
    if (!root) return Array.from(db.getRange({ start: 'project/', end: 'project0' }), row => row.value)
    const location = realpathSync(root)
    const id = projectIdentity(location, true)
    const known = db.get(`project/${id}`)
    if (known?.root === location) return known
    if (known && existsSync(known.root) && existsSync(join(known.root, '.shift/workspace-id')) && projectIdentity(known.root) === id)
      throw Error(
        'This project is already registered at ' +
          known.root +
          '. Give an independent copy its own .shift/workspace-id before registering it.',
      )
    const project = { id, name: basename(location), root: location }
    db.putSync(`project/${project.id}`, project)
    return project
  })
}
