import {
  AFTER,
  GUIDE_TOOL,
  HISTORY_DEFAULT,
  HISTORY_MAX,
  HISTORY_TOOL,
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

export function resultHeader(label: string, index: number, count: number) {
  return `--- [${index + 1}/${count}] ${label.replace(/[\r\n\u2028\u2029]+/g, ' ')} ---`
}

export const REVIEW_SCOPE = 'affected documentation, section summaries, user decisions and knowledge'
export const REVIEW_DESCRIPTION = `Review ${REVIEW_SCOPE}, including procedures and pitfalls or mechanisms verified this stretch. Use updated for changes this stretch, otherwise no_changes_needed. The letter alone does not count.`

export const TOOL_DESCRIPTION = `First call shift(action="prepare") alone for a read-only review list. Review records and write the letter with ${GUIDE_TOOL}(section="letter"). To shift, pass letter, after and review. After acceptance end the turn with one line for continue or your full answer for wait.`

export const GUIDE_SECTIONS = [
  'terms',
  'board',
  'user',
  'glossary',
  'knowledge',
  'mechanism',
  'docs',
  'editing',
  'letter',
  'flow',
  'records',
  'migration',
] as const
export const GUIDE_DESCRIPTION =
  'Use terms for Shift concepts and the work cycle, glossary for project vocabulary, docs for the current documentation mode and navigation examples, editing for revisions and line ranges, mechanism to save and verify how code works, letter for preparation and letter format, flow for the full shift procedure, refusals and history, records for the detailed reference or migration for upgrades.'

export const LINE_ADVICE = 'After a save that moves lines, reread with numbered=true before using line numbers again.'

export const SETUP_DESCRIPTION =
  "Show the project's effective settings, defaults and the version that introduced each key, the record checks a shift makes, the files loaded into the session and any changes since they were loaded, document remarks and the layout of .shift/. Call without a section to list every missing map summary in active Managed documents and local knowledge."

export const TASKS_DESCRIPTION = 'Show how to list cases and open the Shift board with sft'

export const SHIFT_NOW_DESCRIPTION = 'Ask the agent to shift now; words typed after it go to the agent with the ask'

export const RESUME_DESCRIPTION = 'Pick up the work from the last shift: the letter and current board go to the agent'

export const SETUP_SCHEMA = { type: 'object', properties: {} }

export const HISTORY_DESCRIPTION = `Past shifts in brief, oldest first: their IDs, outcomes and descriptions. Use take with the offered ID for a missed letter. count — how many of the latest (default ${HISTORY_DEFAULT}).`

export const STATUS_DESCRIPTION =
  'Show context usage, the automatic threshold when known, growth since the last shift, upcoming reminders and the largest sources of growth. Read-only.'

export const STATUS_SCHEMA = { type: 'object', properties: {} }

export const OUTLINE_DESCRIPTION =
  "A document's description and its mapped headings with line numbers, to read only the section you need. In Shadow Docs use a folder or ./ to list visible documents, filter paths or descriptions, or select a unique section in a file. Page numbers start at 1."

export const OUTLINE_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Short file or section address from the Shadow Docs map, instead of path.' },
    name: { type: 'string', description: 'Knowledge name from the map.' },
    path: { type: 'string', description: 'File or folder from the project root.' },
    section: { type: 'string', description: 'Unique heading path in a Shadow document, including its descendants.' },
    filter: { type: 'string', description: 'Substring in folder results.' },
    page: { type: 'integer', minimum: 1, description: '50 rows per page. Omit for a complete file outline.' },
  },
}

export const MENTIONS_DESCRIPTION =
  'Pass changed paths together in files. Returns only documents that mention a filename as a whole word, ignoring folders. Use files or file, never both.'

export const MENTIONS_SCHEMA = {
  type: 'object',
  properties: {
    files: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Changed paths or filenames.' },
    file: { type: 'string', description: 'Single path or filename.' },
  },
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
    action: { type: 'string', enum: ['list', 'read', 'compare', 'export', 'delete', 'search', 'take'] },
    id: { type: 'string', description: 'Saved shift ID.' },
    query: { type: 'string', description: 'Local search across saved shift records.' },
    before: { type: 'string', description: 'List shifts older than this saved ID (exclusive).' },
    other: { type: 'string', description: 'Second ID to compare against.' },
    name: {
      type: 'string',
      description:
        'Saved record name, default letter. Use about for metadata, settings for saved configuration or summary for a legacy digest.',
    },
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
    action: {
      type: 'string',
      enum: ['prepare', 'execute'],
      description: 'prepare alone: review without shifting. execute (default): requires letter, after and review.',
    },
    letter: {
      type: 'string',
      description: `Use "letter" for the current working letter, or an explicit project file path. Open "Where I am" with 2–3 short sentences about the work and its outcome. Shift uses that paragraph in history.`,
    },
    after: {
      type: 'string',
      enum: [...AFTER],
      description: 'continue — you go on right after the shift; wait — you wait for the user.',
    },
    review: { type: 'string', enum: [...SHIFT_REVIEWS], description: REVIEW_DESCRIPTION },
    about: {
      type: 'string',
      description: `Optional legacy description. Omit when using the opening paragraph of the letter.`,
    },
  },
}

// The host label and the description and argument schema offered to the model.
export type ToolText = { label: string; description: string; schema: Record<string, unknown> }

export const START_DESCRIPTION =
  'Initialize Shift in this project when the user explicitly asks to start using it. Do not call it otherwise.'

const textField = { type: 'string' }
const flag = { type: 'boolean' }
const sectionList = { type: 'array', items: textField }

function entries(properties: Record<string, unknown>, required?: string[]) {
  return {
    type: 'array',
    minItems: 1,
    items: { type: 'object', ...(required ? { required } : {}), properties, additionalProperties: false },
  }
}

const recordName = {
  type: 'string',
  description:
    'map, board, letter, decisions, glossary, runbook:subject, experience:subject or mechanism:subject. Copy older names from the map.',
}
const readFields = { section: textField, numbered: flag }
const hintFields = { section: textField, lines: textField, replacement: textField }
const edits = entries({ ...hintFields, append: textField })
const targets = {
  ...entries({
    path: textField,
    name: textField,
    revision: textField,
    sections: sectionList,
    allowLarge: flag,
    hints: entries(hintFields, ['replacement']),
    edits,
    find: textField,
    ...hintFields,
  }),
  description:
    'Use targets alone. Inspect or prepare sections by path. Annotate with hints and one prepared revision per file. Check each result.',
}

export const TOOL_TEXTS: Record<string, ToolText> = {
  [START_TOOL]: {
    label: 'Start Shift',
    description: START_DESCRIPTION,
    schema: {
      type: 'object',
      properties: {
        sources: {
          type: 'array',
          items: { type: 'string' },
          description:
            'New project only. Map project-relative folders or .md, .mdx and .txt files without changing them. Omit for ["docs"]. Use [] for local knowledge only.',
        },
        language: {
          type: 'string',
          enum: ['ru', 'en'],
          description: "Initial rule wording: ru (default) for Russian, en otherwise. Future decisions follow the user's language.",
        },
      },
    },
  },
  [READ_TOOL]: {
    label: 'Read knowledge or documentation',
    description:
      'Read a Shift record by name, a project file by path or short map addresses by ids. Use reads for a mixed batch. Use section for one exact heading, numbered for absolute lines. Editable records return a revision; use numbered for a document revision.',
    schema: {
      type: 'object',
      properties: {
        ids: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'Short addresses only, e.g. ["125b","127c"]. Do not mix with other selectors.',
        },
        name: recordName,
        sections: { ...sectionList, description: 'Select several headings in a single named record.' },
        path: { type: 'string', description: 'Project file, e.g. docs/service.md.' },
        section: { type: 'string' },
        numbered: { type: 'boolean' },
        reads: {
          ...entries({ id: textField, name: recordName, path: textField, ...readFields }),
          description: 'Mix id alone, name or path with optional section and numbered. No top-level selectors.',
        },
        partial: { ...flag, description: 'With reads, return successful blocks and errors in order.' },
      },
    },
  },
  [RECORD_TOOL]: {
    label: 'Working records',
    description: `Read with shift_read first or list revisions here. Replace at that revision using lines, unique find or edits. For mapped edits use path and the shift_read(numbered=true) revision. For hints start with prepare. ${LINE_ADVICE} On conflict reread or prepare again. See shift_guide for editing and mechanism checks.`,
    schema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'list',
            'replace',
            'checkout',
            'apply',
            'drafts',
            'discard',
            'delete',
            'import',
            'inspect',
            'prepare',
            'confirm',
            'annotate',
            'pin',
            'selective',
            'automatic',
          ],
        },
        path: {
          type: 'string',
          description:
            'Mapped document instead of name. Prepare sections together for hints, or the file for a description. Use a unique title and lines for a passage or pin.',
        },
        name: recordName,
        revision: {
          type: 'string',
          description: 'Include the prefix. Use prepare for hints, inspect for confirm, "new" only for missing records.',
        },
        lines: {
          type: 'string',
          description:
            'Use the current numbered text. One-based "7" or "7-12" inclusive. For replace also "all", without find or section. For annotate use a section title, or "remove" with its title and empty replacement to delete a virtual section.',
        },
        find: { type: 'string' },
        replacement: { type: 'string', description: 'New Markdown, or a one-line hint for annotate. Empty clears the selection or hint.' },
        section: { type: 'string' },
        sections: {
          ...sectionList,
          description: 'Limit inspection or preparation. For selective, choose startup sections.',
        },
        details: { ...flag, description: 'Include all sections and earlier hints for one whole document.' },
        allowLarge: { ...flag, description: 'Prepare oversized parents for nested hints only.' },
        edits: {
          ...edits,
          description:
            'Atomic edits. Use disjoint original line ranges with replacement or unique leaf sections with replacement or append.',
        },
        targets,
      },
      required: ['action'],
    },
  },
  [GUIDE_TOOL]: {
    label: 'Shift guide',
    description: GUIDE_DESCRIPTION,
    schema: GUIDE_SCHEMA,
  },
  [TOOL]: { label: 'Shift', description: TOOL_DESCRIPTION, schema: TOOL_SCHEMA },
  [HISTORY_TOOL]: {
    label: 'Shift history',
    description: HISTORY_DESCRIPTION,
    schema: HISTORY_SCHEMA,
  },
  [STATUS_TOOL]: {
    label: 'Shift status',
    description: STATUS_DESCRIPTION,
    schema: STATUS_SCHEMA,
  },
  [SIZES_TOOL]: {
    label: 'Shift sizes',
    description:
      'Estimate Shift text tokens for main or worker. Use details=true for map entries and full files available on request. No file contents.',
    schema: { type: 'object', properties: { role: { type: 'string', enum: ['main', 'worker'] }, details: { type: 'boolean' } } },
  },
  [SETUP_TOOL]: {
    label: 'Shift setup',
    description: `${SETUP_DESCRIPTION} Use backup for backup health, migration for a read-only upgrade check, runtime for archive information or tasks for Shift board commands.`,
    schema: { type: 'object', properties: { section: { type: 'string', enum: ['backup', 'migration', 'runtime', 'tasks', 'sbd'] } } },
  },
  [OUTLINE_TOOL]: {
    label: 'Document outline',
    description: OUTLINE_DESCRIPTION,
    schema: OUTLINE_SCHEMA,
  },
  [MENTIONS_TOOL]: {
    label: 'Documents mentioning files',
    description: MENTIONS_DESCRIPTION,
    schema: MENTIONS_SCHEMA,
  },
}
