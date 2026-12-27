import { retainedReminder } from '../../core/src/index'

// Only messages delivered on this branch since its last replacement count.
// The same tool note is a result block in pi and a developer message in OMP.
export function branchReminder(branch: readonly unknown[]) {
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i]
    if (!entry || typeof entry !== 'object' || !('type' in entry)) continue
    if (entry.type === 'compaction' || entry.type === 'reset_boundary') break
    if (entry.type === 'custom_message' && 'customType' in entry && entry.customType === 'shift' && 'content' in entry) {
      const hint = retainedReminder(entry.content)
      if (hint !== undefined) return hint
    }
    if (entry.type !== 'message' || !('message' in entry)) continue
    const row = entry.message
    if (!row || typeof row !== 'object' || !('role' in row) || !('content' in row)) continue
    if (row.role === 'toolResult' || row.role === 'developer') {
      const hint = retainedReminder(row.content)
      if (hint !== undefined) return hint
    }
  }
  return
}
