// Generated from core/src by scripts/sync-core.ts — edit the source, not this copy.
import {
  AFTER,
  GUIDE_TOOL,
  HISTORY_DEFAULT,
  HISTORY_MAX,
  HISTORY_TOOL,
  LETTER,
  MENTIONS_TOOL,
  OUTLINE_TOOL,
  READ_TOOL,
  RECORD_TOOL,
  SETUP_TOOL,
  SHIFT_REVIEWS,
  SIZES_TOOL,
  START_TOOL,
  STATUS_TOOL,
  TOOL,
} from '../layout'

export const REVIEW_DESCRIPTION =
  'Confirm you reviewed the documentation, section summaries and owner decisions affected by this work. Use updated if you brought them up to date, or no_changes_needed if they were already current.'

export const TOOL_DESCRIPTION = `Make a shift: the stretch's history is let go, and you continue from your letter to yourself (after: continue) or wait for the owner (after: wait). Before the call, prepare the board and letter and confirm your review of the affected documentation and owner decisions. Read ${GUIDE_TOOL} once per project. After the call, end the turn: one line with continue; with wait, your whole answer to the owner — it is all they read. Only the main agent shifts: a subagent's call is refused.`

export const GUIDE_SECTIONS = ['flow', 'records', 'migration'] as const
export const GUIDE_DESCRIPTION = `Read once before your first shift in a project. Use section "flow" for the shift, letter, refusals and saved history. Use "records" for documentation and keeping records. Use "migration" for upgrading an existing project and retiring old files.`

export const SETUP_DESCRIPTION =
  "Show the project's effective settings, defaults and the version that introduced each key, the record checks a shift makes, the files loaded into the session and any changes since they were loaded, document remarks and the layout of .shift/. Call without a section to list every missing map summary in active mapped documents and local knowledge."

export const TASKS_DESCRIPTION = 'Show how to list cases and open the Shift board with sft'

export const SHIFT_NOW_DESCRIPTION = 'Ask the agent to shift now; words typed after it go to the agent with the ask'

export const RESUME_DESCRIPTION = 'Pick up the work from the last shift: the letter and current board go to the agent'

export const SETUP_SCHEMA = { type: 'object', properties: {} }

export const HISTORY_DESCRIPTION = `Past shifts in brief, oldest first: their IDs, outcomes and descriptions. count — how many of the latest (default ${HISTORY_DEFAULT}).`

export const STATUS_DESCRIPTION =
  'How full the history is: used of the window, where the harness lets it go by itself, the growth since the last shift, when the next shift hints come, and what the history grew from most. Read-only.'

export const STATUS_SCHEMA = { type: 'object', properties: {} }

export const OUTLINE_DESCRIPTION =
  "A document's description and its ## and ### sections with line numbers, to read only the section you need. path — from the project's root."

export const OUTLINE_SCHEMA = {
  type: 'object',
  properties: { path: { type: 'string', description: "The document, from the project's root." } },
  required: ['path'],
}

export const MENTIONS_DESCRIPTION =
  'Which documents of the project mention a file: its name without the folder, as a whole word. Call it after changing code, before calling the work done, to check those documents against the change.'

export const MENTIONS_SCHEMA = {
  type: 'object',
  properties: { file: { type: 'string', description: 'The file whose name to look for; a path or just the name.' } },
  required: ['file'],
}

export const GUIDE_SCHEMA = {
  type: 'object',
  properties: {
    section: { type: 'string', enum: [...GUIDE_SECTIONS], description: 'Optional part to read. Omit for the complete guide.' },
  },
}

export const HISTORY_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['list', 'read', 'compare', 'export', 'delete', 'search'] },
    id: { type: 'string', description: 'Saved shift ID.' },
    query: { type: 'string', description: 'Local search across saved shift records.' },
    before: { type: 'string', description: 'List shifts older than this saved ID (exclusive).' },
    other: { type: 'string', description: 'Second ID to compare against.' },
    file: { type: 'string', description: 'Record to read, default letter.md.' },
    count: {
      type: 'integer',
      minimum: 1,
      maximum: HISTORY_MAX,
      description: `How many of the latest shifts to show, default ${HISTORY_DEFAULT}.`,
    },
  },
}

export const TOOL_SCHEMA = {
  type: 'object',
  properties: {
    letter: {
      type: 'string',
      description: `The logical path of the applied working letter, usually ${LETTER}. Open "Where I am" with 2–3 short sentences about the work and its outcome. Shift uses that paragraph in history.`,
    },
    after: {
      type: 'string',
      enum: [...AFTER],
      description: 'continue — you go on right after the shift; wait — you wait for the owner.',
    },
    review: { type: 'string', enum: [...SHIFT_REVIEWS], description: REVIEW_DESCRIPTION },
    about: {
      type: 'string',
      description: `Optional legacy description. Omit when using the opening paragraph of the letter.`,
    },
  },
  required: ['letter', 'after', 'review'],
}

// What the model and the owner read of each tool: the label a harness shows, the description, the line of the
// doctrine's tool list, and the schema of its arguments.
export type ToolText = { label: string; description: string; brief: string; schema: Record<string, unknown> }

export const START_DESCRIPTION =
  'Initialize Shift in this project when the owner explicitly asks to start using it. Do not call it otherwise.'

export const TOOL_TEXTS: Record<string, ToolText> = {
  [START_TOOL]: {
    label: 'Start Shift',
    brief: "start Shift here, on the owner's explicit request.",
    description: START_DESCRIPTION,
    schema: { type: 'object', properties: {} },
  },
  [READ_TOOL]: {
    label: 'Read knowledge or documentation',
    brief: 'read the project map, a mapped file, or a section by heading.',
    description:
      'Read the project map at .shift/SHIFT.md or a project document or local knowledge file it lists. Pass an exact heading to read its text and nested entries. Omit section for the whole file. Use numbered=true for absolute line numbers. For the main session this opens an editable project document and returns its revision.',
    schema: {
      type: 'object',
      properties: { path: { type: 'string' }, section: { type: 'string' }, numbered: { type: 'boolean' } },
      required: ['path'],
    },
  },
  [RECORD_TOOL]: {
    label: 'Working records',
    brief: 'read, edit and import current Markdown records.',
    description:
      'For mapped project documents use replace with path, revision from shift_read(numbered=true), lines and replacement. After conflicts reread the whole document and reconsider the edit. Read internal Markdown by logical name. Replace at the current revision with replacement and either lines or a unique literal find. For a full letter use list to get its revision, then replace with lines="all". For a draft, checkout a temporary file, edit it and apply using the returned revision. Use drafts to recover a draft or discard to remove it. Import validates existing internal files before adopting them together. Delete removes a current knowledge record at its revision after its loose source has been retired.',
    schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'read', 'replace', 'checkout', 'apply', 'drafts', 'discard', 'delete', 'import'] },
        path: { type: 'string', description: 'Editable mapped document, instead of name. Only for replace with lines.' },
        name: { type: 'string', description: 'board.md, letter.md, OWNER.md, GLOSSARY.md, SHIFT.md or knowledge/<name>.md' },
        revision: { type: 'string', description: 'Current revision from list or read. Use "new" only for a missing record.' },
        numbered: { type: 'boolean', description: 'Read with 1-based line numbers, excluding the revision header.' },
        lines: { type: 'string', description: 'Replace whole lines "7", "7-12" inclusive, or "all". Omit find and section.' },
        find: { type: 'string' },
        replacement: { type: 'string', description: 'New Markdown without line numbers. An empty string deletes the selection.' },
        section: { type: 'string' },
      },
      required: ['action'],
    },
  },
  [GUIDE_TOOL]: {
    label: 'Shift guide',
    description: GUIDE_DESCRIPTION,
    brief: 'the shift procedure and record formats, optionally by section.',
    schema: GUIDE_SCHEMA,
  },
  [TOOL]: { label: 'Shift', description: TOOL_DESCRIPTION, brief: 'make a shift.', schema: TOOL_SCHEMA },
  [HISTORY_TOOL]: {
    label: 'Shift history',
    description: HISTORY_DESCRIPTION,
    brief: 'what happened in past shifts, briefly.',
    schema: HISTORY_SCHEMA,
  },
  [STATUS_TOOL]: {
    label: 'Shift status',
    description: STATUS_DESCRIPTION,
    brief: 'how full the history is, when the next hints come, and what it grew from.',
    schema: STATUS_SCHEMA,
  },
  [SIZES_TOOL]: {
    label: 'Shift sizes',
    description:
      'Report estimated token counts by entity for the session and continuation, and for the last three saved letters. Returns sizes and paths only.',
    brief: 'sizes of delivered records and saved letters.',
    schema: SETUP_SCHEMA,
  },
  [SETUP_TOOL]: {
    label: 'Shift setup',
    description: `${SETUP_DESCRIPTION} Use section runtime for archive information or tasks for Shift board commands.`,
    brief: 'report project setup, record checks and missing map summaries on request.',
    schema: { type: 'object', properties: { section: { type: 'string', enum: ['runtime', 'tasks', 'sbd'] } } },
  },
  [OUTLINE_TOOL]: {
    label: 'Document outline',
    description: OUTLINE_DESCRIPTION,
    brief: "a document's description and sections with line numbers: read only the section you need.",
    schema: OUTLINE_SCHEMA,
  },
  [MENTIONS_TOOL]: {
    label: 'Documents mentioning a file',
    description: MENTIONS_DESCRIPTION,
    brief: 'which documents mention a file: call it after changing code, before calling the work done.',
    schema: MENTIONS_SCHEMA,
  },
}
