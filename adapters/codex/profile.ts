import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function stateFile(
  id: string,
  dir = join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'plugins', 'data', 'shift-sessions'),
) {
  if (!id) throw new Error('Missing session identity.')
  return { dir, file: join(dir, `session-${createHash('sha256').update(id).digest('hex')}.json`) }
}
