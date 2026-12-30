import { BOARD_SECTIONS } from '../layout'
import { blocks, unfenced } from '../markdown'
import { archiveCall } from '../project/archive'
import { type Project } from '../project/load'
import { renderTaskCounts } from '../texts/prompts'
import { noticeHeading } from '../texts/suggestions'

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
  return 'Use shift_tasks(args=["case","list"]) here. Run sft case list in the project to see your cases or sft web to open the Shift board. For help, run sft case --help or sft idea --help.'
}

export async function readCases(project: Project, key: string) {
  const result = await archiveCall<unknown>(project, { action: 'case-read', key })
  if (result === null) throw Error('Case or epic not found.')
  return JSON.stringify(result)
}

export async function activeCases(project: Project, checkRead?: (path: string) => Promise<void>) {
  try {
    await checkRead?.('.shift/cases/data.mdb')
    const snapshot = await archiveCall<{ active: { id: string; title: string }[]; total: number } | null>(project, {
      action: 'board-cases',
    })
    if (!snapshot?.total) return ''
    const { active, total } = snapshot
    const more = total - active.length
    return [
      'In Progress (case snapshot, outside the board, no priority order)',
      ...active.map(({ id, title }) => `- ${id} · ${noticeHeading(title.replace(/\s+/gu, ' ').replaceAll('<', '&lt;'))}`),
      ...(more ? [`+${more} more. Use shift_read(case="list").`] : []),
    ].join('\n')
  } catch {
    return ''
  }
}

export async function reviewFocus(project: Project, board: string) {
  // Preserve repeated focus blocks. Paired underscores can emphasize a
  // standalone ID, while a larger identifier can contain the same bytes.
  const ids = new Set<string>()
  for (const { title, body } of blocks(unfenced(board), 2)) {
    if (title !== BOARD_SECTIONS[1]) continue
    for (const match of body.matchAll(/(?<![\p{L}\p{N}_])(_{0,3})([A-Z][A-Z0-9]{0,11}-[1-9]\d*)\1(?![\p{L}\p{N}_])/gu)) ids.add(match[2]!)
  }
  const references = [...ids]
  if (!references.length) return ''
  const closed = await archiveCall<string[] | null>(project, { action: 'board-cases', references }).catch(() => null)
  if (!closed?.length) return ''
  const more = closed.length > 5 ? ` +${closed.length - 5} more` : ''
  return `Current focus mentions closed cards ${closed.slice(0, 5).join(', ')}${more}. Keep conditions that still apply.`
}
