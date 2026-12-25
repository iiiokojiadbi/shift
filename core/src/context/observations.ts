import { DIR, isSaved } from '../layout'
import type { Project } from '../project/load'

export const MOD_HOST = 'claude-code'
export const CONTEXT_HOSTS = ['pi', 'omp', 'opencode', 'codex', MOD_HOST] as const
export type ContextHost = (typeof CONTEXT_HOSTS)[number]
export type PreparedContext = { role: 'main' | 'worker'; doctrine: string; files: string | null }
// Only Shift's own message may cross this boundary, before held input or attachments are added.
export type ShiftStart = { id: string; initial?: string | undefined; continuation?: string }
type StartObservation = {
  kind: 'start'
  role: 'main'
  shift: string
  initial: string
  continuation?: string
  doctrine?: string
  files?: string | null
}
type ObservedRead = { kind: 'read'; role: 'main' | 'worker'; path: string; heading?: string; text: string }

// Record only the prepared Shift sections or the successful result of its read tool.
export async function observeContext(
  { root, store, settings }: Project,
  host: ContextHost,
  session: string | undefined,
  source: string,
  observation: PreparedContext | ObservedRead | StartObservation,
): Promise<void> {
  if (!settings.enabled || !session || !store.archive) return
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

export function startWithCounts(start: ShiftStart | undefined, counts: string) {
  return start?.continuation && counts ? { ...start, continuation: counts + '\n\n' + start.continuation } : start
}

export async function observeStart(
  project: Project,
  host: ContextHost,
  session: string | undefined,
  start: ShiftStart | undefined,
  block?: { doctrine: string; files: string | null },
) {
  if (!start?.initial || !isSaved(start.id) || (!block && !start.continuation)) return
  await observeContext(project, host, session, 'shift-start', {
    kind: 'start',
    role: 'main',
    shift: start.id,
    initial: start.initial,
    ...(start.continuation && { continuation: start.continuation }),
    ...(block && { doctrine: block.doctrine, files: block.files }),
  })
}

// Never pass tool input, session identities or results to the usage store.
export async function observeUsage({ root, store }: Project, label: string, items = 1) {
  try {
    await store.archive?.(root, JSON.stringify({ action: 'usage-count', label, items }))
  } catch {
    // Usage is best effort, including when an older runtime handles the call.
  }
}
