import { createHash } from 'node:crypto'
import {
  type ConfirmedEdit,
  observeMap as compareMap,
  contentCheck,
  docStamps,
  type MapPrints,
  type Project,
  refreshDocs,
  type SessionFile,
  sameDocumentStamps,
  staleLayout,
  wrap,
} from '../../core/src'
import type { EditEvidence } from './edits'

export type { MapPrints } from '../../core/src'

export const mapHash = (text: string) => createHash('sha256').update(text).digest('hex')

// Keep the hash used by previously installed hook checkpoints.
export async function observeMap(
  project: Project,
  previous: MapPrints | undefined,
  files: SessionFile[],
  stamps: Record<string, string>,
  confirmed?: ConfirmedEdit,
  legacyStamps?: Record<string, string>,
) {
  const update = await compareMap(project, previous, files, stamps, confirmed, legacyStamps, mapHash)
  return { prints: update.prints, note: update.note && wrap({ kind: 'map', body: update.note }) }
}

// Take the document baseline at tool boundaries. Settling tocs and diagnostics still belongs to the next prompt.
export async function mapAtTool(project: Project, previous: MapPrints, edits: () => Promise<EditEvidence>) {
  const stamps = await docStamps(project)
  const same = previous.documents && sameDocumentStamps(previous.documents, stamps)
  if (!previous.documents || (same && !contentCheck(previous).due) || (await staleLayout(project))) return { prints: previous, note: '' }
  if (!same) await refreshDocs(project, { tocs: false })
  const path = project.settings.files.shift
  const text = await project.store.read(`${project.root}/${path}`)
  const evidence = await edits()
  return observeMap(project, previous, text === null ? [] : [{ path, text }], stamps, evidence.confirmed)
}
