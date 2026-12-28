import { DEFAULT_SETTINGS } from '../src/project/settings'
import { checkWork } from '../src/records/validation'
import type { Work } from '../src/types'
import { BOARD, DECISIONS, EDIT_NOTE } from './data'

export * from './data'

export const WORK: Work = {
  board: BOARD,
  decisions: DECISIONS,
  knowledge: [{ name: '1.md', text: EDIT_NOTE }],
  glossary: null,
  map: null,
}
// The records checked against a project whose settings are the defaults.
export const check = (work: Work) => checkWork(work, { settings: DEFAULT_SETTINGS, problem: null })
