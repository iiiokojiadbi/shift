import { join } from 'node:path'
import { runtime } from '../storage/backup.mjs'
import { projectIdentity } from '../storage/catalog.mjs'

const { archiveCall } = await import(new URL('archive.mjs', runtime))

// The server sends one operation at a time. Never retain a project or a database
// handle between calls. A queued request may outlive the registration at its path.
process.on('disconnect', () => process.exit(0))
process.on('message', async ({ id, project, root, request }) => {
  let result, error
  try {
    if (projectIdentity(root) !== project) throw Error('Project unavailable at its registered path')
    const value = await archiveCall(join(root, '.shift/history.db'), JSON.parse(request))
    result = JSON.stringify(value)
    if (Buffer.byteLength(result) > 64 * 1024 * 1024) throw Error('Archive response exceeds 64 MiB')
  } catch (cause) {
    result = undefined
    error = cause.message || 'Archive request failed'
  }
  // Large record reads can leave several generations of temporary strings.
  // Reclaim them before the server decides whether to replace this process.
  if (process.memoryUsage.rss() > 192 * 1024 * 1024) Bun.gc(true)
  process.send({ id, result, error, rss: process.memoryUsage.rss() })
})
