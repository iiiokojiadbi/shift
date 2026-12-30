import type { Project } from '../../../core/src/index'
import { BOARD, shiftLabel } from '../../../core/src/layout'
import { archiveCall, hasArchive, type SavedEntry } from '../../../core/src/project/archive'
import { shiftMetadata } from '../../../core/src/shift/about'

// Read a small projection of the target. Do not start a chat, prepare a
// prompt, fetch a private letter or advance an observer on the project's behalf.
export async function report(project: Project, card: unknown, offset: unknown = 0) {
  if (!project.started) return { state: 'not_started' }
  if (!project.settings.enabled) return { state: 'disabled' }
  if (!(await hasArchive(project))) return { state: 'missing_archive' }
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) throw Error('Invalid case offset.')
  if (card !== undefined) {
    if (offset || typeof card !== 'string' || !/^[A-Z][A-Z0-9]{0,11}-[1-9]\d*$/.test(card)) throw Error('Expected a case ID.')
    return { state: 'ready', card: await archiveCall(project, { action: 'case-read', key: card }) }
  }
  const board = await project.store.read(`${project.root}/${BOARD}`)
  const cases = await archiveCall(project, { action: 'project-cases', offset })
  const { entries, total } = await archiveCall<{ entries: SavedEntry[]; total: number }>(project, { action: 'page', limit: 3 })
  const shifts = entries.reverse().map(({ id, state, about }) => {
    const meta = shiftMetadata(about)
    return { id: shiftLabel(id), state, description: meta.get('description') ?? null, at: meta.get('at') ?? null }
  })
  return { state: 'ready', board, cases, shifts, total }
}
