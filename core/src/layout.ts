// The mod's name: the tag its texts in the model's context are wrapped in name it.
export const MOD = 'shift'

export const isSaved = (id: string) => /^s-[a-f0-9]{16}$/.test(id)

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

export const TASKS_COMMAND = 'shift-tasks'

export const SHIFT_COMMAND = 'shift'

// The board is the state of the work; past this it has turned into a diary.
export const BOARD_MAX_LINES = 150

// GLOSSARY.md comes into every session whole.
export const GLOSSARY_MAX_LINES = 400

// The pinned blocks of the docs, in characters; past it the map says so, and shows them all still.
export const DOCS_PINNED_MAX_CHARS = 4000

// How many folders deep a docs folder is walked: a store may follow a link to a folder, and a link back up must not make
// a walk endless. A document deeper is not mapped.
export const DOCS_MAX_DEPTH = 8

// A knowledge file past this is split by topic.
export const KNOWLEDGE_MAX_LINES = 400

export const DIR = '.shift'

// Canonical file identities for working records, saved shifts and the workspace.
export const NAMES = {
  board: 'BOARD.md',
  letter: 'letter.md',
  owner: 'USER.md',
  glossary: 'GLOSSARY.md',
  shift: 'SHIFT.md',
  settings: 'settings.toml',
  knowledge: 'knowledge',
  about: 'about.md',
} as const

// Keep the original storage key for existing revisions, draft hashes and snapshot identities.
export const BOARD_KEY = 'board.md'
export const USER_KEY = 'OWNER.md'
export const LEGACY_USER = `${DIR}/${USER_KEY}`
export const recordName = (name: string) => (name === BOARD_KEY ? NAMES.board : name === USER_KEY ? NAMES.owner : name)
export const storageName = (name: string) => (name === NAMES.board ? BOARD_KEY : name === NAMES.owner ? USER_KEY : name)

export function logicalRecords<T>(records: Record<string, T>): Record<string, T> {
  if (!Object.hasOwn(records, BOARD_KEY) && !Object.hasOwn(records, USER_KEY)) return records
  return Object.fromEntries(Object.entries(records).map(([name, value]) => [recordName(name), value]))
}

export const BOARD = `${DIR}/${NAMES.board}`

export const LETTER = `${DIR}/${NAMES.letter}`
// The owner's settings for the project.
export const SETTINGS = `${DIR}/${NAMES.settings}`
// Loaded into every session, at these places unless the settings move them.
export const SHIFT_FILE = `${DIR}/${NAMES.shift}`
export const GLOSSARY = `${DIR}/${NAMES.glossary}`

export const OWNER = `${DIR}/${NAMES.owner}`

// A project predating USER.md may have explicitly assigned that path to its glossary.
export function decisionPaths({ owner, glossary }: { owner: string; glossary: string }) {
  return glossary.toLowerCase() === OWNER.toLowerCase() ? [owner, LEGACY_USER] : [owner, OWNER, LEGACY_USER]
}

// A text written with the default places of USER.md, GLOSSARY.md and SHIFT.md, at the places the project's settings
// give instead: every text names its files once, by the defaults, and is moved here.
// One pass, so a moved path is never moved again, whatever it looks like.
export function atPlaces(text: string, files: { owner: string; glossary: string; shift: string }): string {
  const places: Record<string, string> = { [OWNER]: files.owner, [GLOSSARY]: files.glossary, [SHIFT_FILE]: files.shift }

  return text.replace(new RegExp([OWNER, GLOSSARY, SHIFT_FILE].map(escapeRegExp).join('|'), 'g'), found => places[found] ?? found)
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export const KNOWLEDGE = `${DIR}/${NAMES.knowledge}`

export const BOARD_SECTIONS = ['Goal', 'Current focus'] as const

// The board a start writes: both sections, each saying there is nothing in it yet.
export const EMPTY_BOARD = `${BOARD_SECTIONS.map(name => `## ${name}\n\nnone`).join('\n\n')}\n`

// Owner decisions moved from the board to their own file; a board that still has the section is refused with the move to make.
export const OWNER_SECTION = 'Owner decisions'

export const LETTER_SECTIONS = ['Where I am', 'Next', 'Unverified', 'Hold'] as const
// The letter's steps, the ones the agent continues from, and what the summarizer is told to keep.
export const NEXT = LETTER_SECTIONS[1]
export const HOLD = LETTER_SECTIONS[3]
export const AFTER = ['continue', 'wait'] as const
export const SHIFT_REVIEWS = ['updated', 'no_changes_needed'] as const
// Existing records keep their names, revisions and entry formats.
export const KNOWLEDGE_GROUPS = ['runbook', 'experience', 'mechanism'] as const
export function knowledgeGroup(name: string) {
  if (/^mechanism(?:-|\.)/.test(name)) return 'mechanism'
  return /^runbook(?:-|\.)/.test(name) ? 'runbook' : 'experience'
}
export const KINDS = {
  traps: ['**Cause.**', '**Do.**'],
  lessons: ['**Why.**', '**Not when.**'],
  runbook: ['**Shows.**'],
  facts: ['**Source.**'],
  experience: ['**Why.**', '**Do.**'],
  mechanism: [],
} as const satisfies Record<string, readonly string[]>

// The length limit for the description shown in shift history.
export const ABOUT_MAX = 400

export const HISTORY_DEFAULT = 10

export const HISTORY_MAX = 50
