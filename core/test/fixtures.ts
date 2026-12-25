import { DEFAULT_SETTINGS } from '../src/project/settings'
import { checkWork } from '../src/records/validation'
import type { Work } from '../src/types'
import { BOARD, DECISIONS, EXPERIENCE_EDITS } from './data'

export * from './data'

export const WORK: Work = {
  board: BOARD,
  decisions: DECISIONS,
  knowledge: [{ name: 'experience-edits.md', text: EXPERIENCE_EDITS }],
  glossary: null,
  map: null,
}
// The records checked against a project whose settings are the defaults.
export const check = (work: Work) => checkWork(work, { settings: DEFAULT_SETTINGS, problem: null })
