import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import { trackDescription } from './activity.mjs'
import { checkSettings, fileSignature, physical } from './documents/files.mjs'
import { contentID } from './records.mjs'

// These labels describe paths, not evidence about their contents. A folder
// never authorizes a scan. Only the configured roots supply inventory.
const key = 'meta:map-entries'
const conflict = 'Map entry or target changed. Prepare the entry again.'

function target(root, path) {
  const folder = path.endsWith('/')
  const name = folder ? path.slice(0, -1) : path
  if (/[\x60\p{Cc}\u2028\u2029]/u.test(name) || name.split('/').some(part => !part || part.startsWith('.'))) return
  const file = physical(root, name, false)
  if (!file) return
  const info = lstatSync(file, { bigint: true, throwIfNoEntry: false })
  if (!info) return
  if (folder) return info.isDirectory() ? [String(info.dev), String(info.ino)] : undefined
  if (info.isFile() && info.nlink === 1n) return fileSignature(info)
}

export function mapEntries(db, store, request) {
  const rows = store?.proof(key) ?? []
  const root = realpathSync(dirname(dirname(db)))
  if (request.action === 'map-entries') {
    if (rows.length) checkSettings(root, request.settings, conflict)
    return rows.filter(row => {
      try {
        return !!target(root, row.path)
      } catch {
        return false
      }
    })
  }
  const { path, settings, replacement } = request
  checkSettings(root, settings, conflict)
  const previous = rows.find(row => row.path === path)
  const identity = target(root, path)
  if (!identity && !previous) throw Error('Choose an existing project file or folder. End folder paths with /.')
  const revision = 'e-' + contentID(JSON.stringify([root, settings, path, identity, previous?.revision]))
  if (request.action === 'map-entry-prepare')
    return { entry: path, description: previous?.description ?? '', available: !!identity, revision }
  if (request.revision !== revision) throw Error(conflict)
  if (typeof replacement !== 'string' || /[\p{Cc}\u2028\u2029]/u.test(replacement) || replacement.length > 400)
    throw Error('Use a one-line description of at most 400 characters.')
  const description = replacement.trim()
  if (!identity && description) throw Error('The target is unavailable. Only removal is allowed.')
  const updated = rows.filter(row => row.path !== path)
  if (description) updated.push({ path, description, revision: 'e-' + randomUUID() })
  store.setProof(key, updated)
  if (description && !path.endsWith('/') && previous?.description !== description) trackDescription(store, request, path, !!previous)
  return { entry: path, description, removed: !description }
}
