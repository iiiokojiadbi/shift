import { DIR } from './layout'
import type { Project } from './project'

export const MOD_HOST = 'claude-code'
export const CONTEXT_HOSTS = ['pi', 'omp', 'opencode', 'codex', MOD_HOST] as const
export type ContextHost = (typeof CONTEXT_HOSTS)[number]
export type PreparedContext = { role: 'main' | 'worker'; doctrine: string; files: string | null }
type ObservedRead = { kind: 'read'; role: 'main' | 'worker'; path: string; heading?: string; text: string }

// Record only the prepared Shift sections or the successful result of its read tool.
export async function observeContext(
  { root, store, settings }: Project,
  host: ContextHost,
  session: string | undefined,
  source: string,
  observation: PreparedContext | ObservedRead,
): Promise<void> {
  if (!session || !store.archive) return
  try {
    if (!(await store.exists(`${root}/${DIR}/workspace-id`))) return
    await store.archive(
      root,
      JSON.stringify({ action: 'context-put', host, session, source, glossaryPath: settings.files.glossary, ...observation }),
    )
  } catch {
    // Observation failures must leave the host's output intact.
  }
}

// Never pass tool input, session identities or results to the usage store.
export async function observeUsage({ root, store }: Project, label: string, items = 1) {
  try {
    await store.archive?.(root, JSON.stringify({ action: 'usage-count', label, items }))
  } catch {
    // Usage is best effort, including when an older runtime handles the call.
  }
}
