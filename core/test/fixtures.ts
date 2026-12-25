import { DEFAULT_SETTINGS } from '../src/project/settings'
import { checkWork } from '../src/records/validation'
import type { Work } from '../src/types'
import { BOARD, EXPERIENCE_EDITS, OWNER } from './data'

export * from './data'

export const WORK: Work = {
  board: BOARD,
  owner: OWNER,
  knowledge: [{ name: 'experience-edits.md', text: EXPERIENCE_EDITS }],
  glossary: null,
  shift: null,
}
// The records checked against a project whose settings are the defaults.
export const check = (work: Work) => checkWork(work, { settings: DEFAULT_SETTINGS, problem: null })
