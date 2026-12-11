// Generated from core/src by scripts/sync-core.ts — edit the source, not this copy.
import { DIR } from './layout'
import type { Project } from './project'

export type ContextHost = 'pi' | 'opencode' | 'codex' | 'claude-code'
export type PreparedContext = { role: 'main'; doctrine: string; files: string | null } | { role: 'worker'; map: string }
type ObservedRead = { kind: 'read'; role: 'main' | 'worker'; path: string; heading?: string; text: string }

// Record only the prepared Shift sections or the successful result of its read tool.
export async function observeContext(
  { root, store }: Project,
  host: ContextHost,
  session: string | undefined,
  source: string,
  observation: PreparedContext | ObservedRead,
): Promise<void> {
  if (!session || !store.archive) return
  try {
    if (!(await store.exists(`${root}/${DIR}/workspace-id`))) return
    await store.archive(root, JSON.stringify({ action: 'context-put', host, session, source, ...observation }))
  } catch {
    // Observation failures must leave the host's output intact.
  }
}
