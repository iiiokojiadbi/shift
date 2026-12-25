import { archiveCall } from './archive'
import type { Project } from './load'

type Health = {
  overflow?: boolean
  count?: number
  bytes?: number
  state: string
  since?: number
  gap?: string
  savedAt?: string
  pushedAt?: string
}
async function health(project: Project, retry = false): Promise<Health> {
  if (!project.settings.enabled || !(await project.store.exists(`${project.root}/.shift/backup-id`))) return { state: 'off' }
  return archiveCall(project, { action: 'backup-status', retry })
}
function warning(state: Health) {
  if (state.overflow) return 'Shift backup queue is full. Intermediate revisions may be lost.'
  if (state.state === 'configuration') return 'Shift backup registration needs attention.'
  if (state.state === 'local-error') return 'Shift local Git backup failed. Working records remain available.'
  if (state.state === 'remote-error' && Date.now() - (state.since ?? 0) > 15 * 60_000)
    return 'Shift backup push is delayed. Commits are local.'
  if (state.gap) return 'Shift backup resumed with a gap in revision history.'
  return ''
}
export async function backupNotice(project: Project) {
  return warning(await health(project, true))
}
export async function backupReport(project: Project) {
  const state = await health(project)
  if (state.state === 'off') return 'Shift backup is off.'
  return [
    warning(state),
    `Shift backup: ${state.state}`,
    state.count && `Queued changes: ${state.count}`,
    state.savedAt && `Local: ${state.savedAt}`,
    state.pushedAt && `Remote: ${state.pushedAt}`,
    'Run sft backup status. Retry a failed backup with sft backup sync. Ask the user before changing a remote, deleting data or rewriting history.',
  ]
    .filter(Boolean)
    .join('\n')
}
