import { HOLD, NAMES, type Project, readAbout, sections, settleShift, shiftMetadata, shiftNotMade } from '../../../core/src/index'
import { readSaved } from '../../../core/src/project/archive'

// The native transcript holds an identifier, never a second copy of the pending letter.
export async function finish(project: Project, id: string, identity: string, failed: boolean) {
  const saved = await readSaved(project, id, NAMES.letter, 'delivery')
  const meta = readAbout(saved.about)
  const letter = saved.files[NAMES.letter]
  if (
    !project.actor ||
    meta.session !== project.actor ||
    saved.initial !== identity ||
    !letter ||
    !meta.description ||
    !meta.after ||
    meta.after === 'native'
  )
    throw Error('Shift identity does not match this branch.')
  if (saved.state === (failed ? 'failed' : 'complete')) return { state: saved.state, repeated: true }
  if (saved.state !== 'pending') throw Error('This shift is no longer pending.')
  const shift = {
    dir: id,
    sessionId: project.actor,
    initial: identity,
    about: meta.description,
    review: meta.review ?? undefined,
    after: meta.after,
    at: Date.parse(shiftMetadata(saved.about).get('at')!),
    letter,
    hold: sections(letter).get(HOLD) ?? '',
  }
  if (failed) {
    const row = await shiftNotMade(project, shift, 'Host did not replace history.', undefined)
    if ((await readSaved(project, id, NAMES.letter, 'delivery')).state !== 'failed') throw Error(row)
    return { state: 'failed', row }
  }
  const outcome = await settleShift(project, { shift, before: undefined, after: undefined })
  return { state: 'complete', row: outcome.row }
}
