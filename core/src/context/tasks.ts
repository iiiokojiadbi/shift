import { archiveCall } from '../project/archive'
import { type Project } from '../project/load'
import { renderTaskCounts } from '../texts/prompts'

// Sample only when preparing the main session block. The optional board must never block a shift.
export async function taskCounts(project: Project): Promise<string> {
  if (!project.started || !project.settings.enabled || !project.store.archive) return ''
  try {
    const counts = await archiveCall<Parameters<typeof renderTaskCounts>[0]>(project, { action: 'task-counts' })
    return renderTaskCounts(counts)
  } catch {
    return ''
  }
}

export async function tasksView(_project: Project): Promise<string> {
  return 'Run sft case list in the project to see your cases or sft web to open the Shift board. For help, run sft case --help or sft idea --help.'
}

export async function readCases(project: Project, key: string) {
  const result = await archiveCall<unknown>(project, { action: 'case-read', key })
  if (result === null) throw Error('Case or epic not found.')
  return JSON.stringify(result)
}
