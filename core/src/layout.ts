// The mod's name: the tag its texts in the model's context are wrapped in name it.
export const MOD = 'shift'

// Reserve zero for the size report's prospective shift. It cannot be opened.
export const NEXT_SAVED = 's-0000000000000000'
export const isSaved = (id: string) => /^s-[a-f0-9]{16}$/.test(id)

// Use the exact padded key for storage, ordering and delivery receipts.
// Never parse a counter as a number or repair a partially padded ID.
export function shiftLabel(id: string): string {
  return isSaved(id) ? id.replace(/^s-0+(?=[a-f0-9])/, 's-') : id
}

export function savedShiftId(value: unknown): string | undefined {
  if (typeof value !== 'string' || value === NEXT_SAVED) return
  if (isSaved(value)) return value
  if (/^s-[1-9a-f][a-f0-9]{0,14}$/.test(value)) return 's-' + value.slice(2).padStart(16, '0')
}

export const TOOL = 'shift'

// The one tool a project that has not started Shift shows.
export const START_TOOL = 'shift_start'

export const READ_TOOL = 'shift_read'

export const RECORD_TOOL = 'shift_record'

export const GUIDE_TOOL = 'shift_guide'

export const HISTORY_TOOL = 'shift_history'

export const STATUS_TOOL = 'shift_status'

export const SIZES_TOOL = 'shift_sizes'

export const SETUP_TOOL = 'shift_setup'

export const OUTLINE_TOOL = 'doc_outline'

export const MENTIONS_TOOL = 'docs_mentioning'

export const RESUME_COMMAND = 'unshift'

export const TASKS_TOOL = 'shift_tasks'

export const TASKS_COMMAND = 'shift-tasks'

export const SHIFT_COMMAND = 'shift'

// The board is the state of the work; past this it has turned into a diary.
export const BOARD_MAX_LINES = 150

// The glossary comes into every session whole.
export const GLOSSARY_MAX_LINES = 400

// The pinned blocks of the docs, in characters; past it the map says so, and shows them all still.
export const DOCS_PINNED_MAX_CHARS = 4000

// How many folders deep a docs folder is walked: a store may follow a link to a folder, and a link back up must not make
// a walk endless. A document deeper is not mapped.
export const DOCS_MAX_DEPTH = 8

export const DIR = '.shift'

// Shared selectors use a reserved namespace to separate records from project paths.
export const NAMES = {
  board: 'board',
  letter: 'letter',
  decisions: 'decisions',
  glossary: 'glossary',
  map: 'map',
  settings: 'settings',
  knowledge: 'annotations',
  about: 'about',
} as const
export const BOARD = `${DIR}/${NAMES.board}`
export const LETTER = `${DIR}/${NAMES.letter}`
export const SETTINGS = `${DIR}/settings.toml`
export const DECISIONS = `${DIR}/${NAMES.decisions}`
export const GLOSSARY = `${DIR}/${NAMES.glossary}`
export const MAP = `${DIR}/${NAMES.map}`

export const KNOWLEDGE = `${DIR}/${NAMES.knowledge}`

export const BOARD_SECTIONS = ['Goal', 'Current focus'] as const

// The board a start writes: both sections, each saying there is nothing in it yet.
export const EMPTY_BOARD = `${BOARD_SECTIONS.map(name => `## ${name}\n\nnone`).join('\n\n')}\n`

// Detect rules left in the board and direct the author to decisions.
export const DECISIONS_SECTION = 'Owner decisions'

export const LETTER_SECTIONS = ['Where I am', 'Next', 'Unverified', 'Hold'] as const
// The letter's steps, the ones the agent continues from, and what the summarizer is told to keep.
export const NEXT = LETTER_SECTIONS[1]
export const HOLD = LETTER_SECTIONS[3]
export const AFTER = ['wait', 'continue'] as const
export const SHIFT_REVIEWS = ['updated', 'no_changes_needed'] as const
export const annotationFilename = (file: string) => /^[1-9]\d*\.md$/.test(file)

// The length limit for the description shown in shift history.
export const ABOUT_MAX = 400

export const HISTORY_DEFAULT = 10

export const HISTORY_MAX = 50
