// Bundle the same read paths used by the harnesses for the standalone Node CLI.
import { execFile } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { loadProject, type Project, readMapped, join as recordPath } from '../adapters/npm/core/index'
import { readSaved, savedEntries } from '../adapters/npm/core/saved'
import { nodeStore } from '../adapters/npm/store'

import { workspaceSettings } from './settings'

export { parseIdeaChanges } from './idea-input'
export { statusValues } from './options'
export { editRecord } from './record-edit'
export { workspaceSettings }

const disk = {
  ...nodeStore,
  archive: async (root: string, request: string) => {
    const parent = resolve(import.meta.dirname, '..')
    const bin = existsSync(join(parent, 'archive/cli.mjs')) ? join(parent, 'archive/cli.mjs') : join(parent, 'runtime/archive/cli.mjs')
    const proc = promisify(execFile)(process.execPath, [bin, join(root, '.shift/history.db')], {
      timeout: 150000,
      maxBuffer: 64 * 1024 * 1024,
    })
    proc.child.stdin?.on('error', () => {})
    proc.child.stdin?.end(request)
    return (await proc).stdout
  },
}
export async function workspaceProject(start: string, { exact = false } = {}) {
  if (!statSync(start, { throwIfNoEntry: false })?.isDirectory()) throw Error('Project directory not found')
  for (let path = resolve(start); ; path = dirname(path)) {
    if (existsSync(join(path, '.shift'))) {
      const project = await loadProject(disk, path)
      if (project.started) return project.settings.enabled && !project.problem ? project : null
    }
    if (exact || dirname(path) === path || existsSync(join(path, '.git'))) return null
  }
}
export async function projectView(project: Project, section: string, key?: string, heading?: string) {
  const { root } = project
  if (section === 'settings') return workspaceSettings(root)
  if (section === 'history')
    return key ? readSaved(project, key) : (await savedEntries(project)).map(({ id, state, about }) => ({ id, state, about }))
  if (section === 'document' && key) return readMapped(project, key, heading)
  if (section === 'contexts')
    return JSON.parse(
      await disk.archive(root, JSON.stringify(key ? { action: 'context-read', id: key } : { action: 'context-list', limit: 100 })),
    )
  if (section === 'decisions' || section === 'map') {
    const file = section === 'map' ? project.settings.files.shift : project.settings.files.owner
    return (await project.store.read(recordPath(root, file))) ?? ''
  }
  throw Error('Unknown project view')
}

export { addDecision, decisionPage } from './decisions'
