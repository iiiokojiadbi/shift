import { ABOUT_MAX, LETTER, LETTER_SECTIONS, NAMES } from '../layout'
import { openingParagraph, sections } from '../markdown'
import { archiveCall, retention, savedFiles } from '../project/archive'
import type { Project } from '../project/load'
import { readRecords } from '../project/store'
import { checkLetter } from '../records/validation'
import { nativePrompt } from '../texts/prompts'
import type { NativeSnapshot } from '../types'
import { OUTCOME, renderAbout } from './about'
import { handBack } from './flows'

// Called by the main adapter only after the host has installed a replacement.
// No pending shift, prompt, wake or wait receipt belongs to this transaction.
export async function nativeShift(project: Project, boundary?: string): Promise<NativeSnapshot | undefined> {
  const { working } = project
  if (!project.started || !project.settings.enabled || project.problem || !working?.session || working.key(LETTER) !== NAMES.letter) return
  const record = (await working.all())[NAMES.letter]
  if (!record || checkLetter(record.text)) return
  const about = openingParagraph(sections(record.text).get(LETTER_SECTIONS[0]) ?? '')
  if (!about || about.length > ABOUT_MAX) return
  const work = await readRecords(project)
  if (!work) return
  const session = working.session
  const delivery = project.deliveryKey ?? project.actor ?? session
  const id = await archiveCall<string>(project, {
    action: 'native-shift',
    session,
    delivery,
    key: JSON.stringify(['native', session, boundary ?? record.revision]),
    file: NAMES.letter,
    expected: await working.revisions(),
    files: savedFiles(work, record.text, project.settingsText),
    about: renderAbout({ after: 'native', at: Date.now(), sessionId: project.actor ?? session, about, result: OUTCOME.native }),
    ...retention(project),
  })
  return id ? { id, root: project.root, session, delivery, revision: record.revision } : undefined
}

// Recheck the private channel at delivery. A later edit, rewind or explicit
// wait takes precedence over a snapshot offered by a previous event.
export async function nativeContext(project: Project, snapshot?: NativeSnapshot) {
  if (
    !snapshot ||
    !project.settings.enabled ||
    project.root !== snapshot.root ||
    project.working?.session !== snapshot.session ||
    (project.deliveryKey ?? project.actor ?? snapshot.session) !== snapshot.delivery
  )
    return
  const current = (await project.working.all())[NAMES.letter]
  if (!current || current.revision !== snapshot.revision) return
  const back = await handBack(project, snapshot.id, project.actor, false)
  if (!back.work) return
  // The project view may predate a concurrent edit. Fence it at the last
  // read, without downloading all the knowledge in the saved snapshot.
  const valid = await archiveCall<boolean>(project, {
    action: 'native-current',
    id: snapshot.id,
    session: snapshot.session,
    delivery: snapshot.delivery,
    revision: current.revision,
    board: back.work.board,
  })
  return valid ? nativePrompt(current.text, back) : undefined
}
