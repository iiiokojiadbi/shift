import type { Settings } from '../project/settings'
import { doctrine, doctrineBody, guideFor } from '../texts/doctrine'
import { renderWorkerContext } from '../texts/prompts'
import type { GUIDE_SECTIONS } from '../texts/tools'
import type { SessionFile, SupportLevel } from '../types'

// Preview and measurement use the same profiles as delivery, without loading a project or registering tools.
function documentMode({ docs }: Settings) {
  return !!docs.sources.length
}

export function sessionDoctrine(settings: Settings, level: SupportLevel = 2, canContinue = true) {
  const mode = documentMode(settings)
  const body = doctrineBody(settings.enabled && mode, settings.knowledge, level, canContinue)
  return { doctrine: doctrine(body), doctrineBody: body }
}

export function guideText(
  settings: Settings,
  section: (typeof GUIDE_SECTIONS)[number] | undefined,
  level: SupportLevel = 2,
  canContinue = true,
) {
  return section
    ? guideFor(section, documentMode(settings), level, canContinue).trimEnd()
    : sessionDoctrine(settings, level, canContinue).doctrineBody
}

export type WorkerProfile = 'context' | 'read' | 'edit'

export function workerProfile({ tools = true, editShared = false }: { tools?: boolean; editShared?: boolean } = {}): WorkerProfile {
  return !tools ? 'context' : editShared ? 'edit' : 'read'
}

export function workerContext(settings: Settings, files: readonly SessionFile[], profile: WorkerProfile) {
  return renderWorkerContext(files, documentMode(settings), profile !== 'context', profile === 'edit')
}
