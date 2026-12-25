import { addressTargets, validAddress } from '../core/src/documents/addresses'
import { addressedReads } from '../core/src/documents/read'
import { shadowMapIndex } from '../core/src/documents/scan'
import { archiveCall } from '../core/src/project/archive'
import type { Project } from '../core/src/project/load'

interface PendingHints {
  documents: { path: string; pending: { title: string; previous?: string }[] }[]
  unavailable: string[]
}

// The registry alone cannot establish visibility or section identity. Use
// the shared reader and return only the location, never the document body.
async function destination(project: Project, id: string) {
  const targets = await addressTargets(project, [id], true)
  if (!targets.length) return null
  const [read] = await addressedReads(project, targets, { role: 'worker', partial: true })
  if (!read) return null
  return { path: read.path, section: read.heading, line: (read.range?.first ?? 0) + 1 }
}

export async function hintMentions(project: Project, id: string) {
  if (!project.settings.docs.sources.length) throw Error('Select Shadow Docs first.')
  if (!validAddress(id)) throw Error('Supply one complete short address from the map.')
  const target = await destination(project, id).catch(() => null)
  const candidates: { path: string; section: string; hint: string; state: 'current' | 'pending' }[] = []
  // Keep generations intact and skip components of dotted version numbers.
  const token = new RegExp(String.raw`(?<![\p{L}\p{N}_]|\d\.)${id}(?![\p{L}\p{N}_]|\.\d)`, 'u')
  function add(path: string, section: string, hint: string | undefined, state: 'current' | 'pending') {
    if (hint && token.test(hint)) candidates.push({ path, section, hint, state })
  }

  // Read the full visible index, including files omitted from the startup map.
  const visible = await shadowMapIndex(project, undefined, 'review')
  const pending: string[] = []
  const unavailable: string[] = []
  for (const [path, { hints, shape }] of Object.entries(visible)) {
    if (!shape) unavailable.push(path)
    if (!hints) continue
    add(path, '', hints.description, 'current')
    for (const row of hints.sections) add(path, row.title, row.summary, 'current')
    if (hints.reviews?.length) pending.push(path)
  }
  if (pending.length) {
    const report = await archiveCall<PendingHints>(project, { action: 'shadow-review', paths: pending, query: id })
    unavailable.push(...report.unavailable)
    for (const { path, pending: rows } of report.documents) {
      for (const row of rows) add(path, row.title, row.previous, 'pending')
    }
  }
  return { id, target, candidates, unavailable }
}
