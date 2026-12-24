import { createHash } from 'node:crypto'
import {
  type ConfirmedEdit,
  currentMap,
  type MapPrints,
  observeMap as compareMap,
  type Project,
  type SessionSnapshot,
  wrap,
} from '../../core/src'
import type { EditEvidence } from './edits'

export const checkpointHash = (text: string) => createHash('sha256').update(text).digest('hex')

// Keep the hash used by previously installed hook checkpoints.
export async function observeMap(
  project: Project,
  previous: MapPrints | undefined,
  session: SessionSnapshot | undefined,
  stamps: Record<string, string>,
  confirmed?: ConfirmedEdit,
  legacyStamps?: Record<string, string>,
) {
  const update = await compareMap(project, previous, session, stamps, confirmed, legacyStamps, checkpointHash)
  return wrapUpdate(update)
}

function wrapUpdate(update: Awaited<ReturnType<typeof compareMap>>) {
  return { prints: update.prints, note: update.note && wrap({ kind: 'map', body: update.note }) }
}

// Take the document baseline at tool boundaries. Settling tocs and diagnostics still belongs to the next prompt.
export async function mapAtTool(project: Project, previous: MapPrints, edits: () => Promise<EditEvidence>) {
  if (!previous.documents) return { prints: previous, note: '' }
  return wrapUpdate(
    await currentMap(project, previous, {
      evidence: async () => (await edits()).confirmed,
      fingerprint: checkpointHash,
    }),
  )
}
