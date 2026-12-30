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
  TASKS_TOOL,
  TOOL,
} from '../layout'

export function resultHeader(label: string, index: number, count: number) {
  return `--- [${index + 1}/${count}] ${label.replace(/[\r\n\u2028\u2029]+/g, ' ')} ---`
}

export const REVIEW_SCOPE = 'affected documentation, file descriptions and marked passages, user decisions and knowledge'
export const REVIEW_DESCRIPTION = `Review ${REVIEW_SCOPE}, including skills and annotations checked this stretch. Use updated for changes this stretch, otherwise no_changes_needed. The letter alone does not count.`

const WAIT_INSTRUCTIONS = `Only when the user explicitly asks for a fresh history, call shift(action="prepare") alone for the review list and letter format. Check the records and save the letter. To shift with your working letter, omit action and pass after and review.`
export const SHIFT_INSTRUCTIONS =
  'Use wait for a user-requested shift. You may choose continue between major stages when fresh context will help with the next step. A save reminder alone never requires a shift.'
export const TOOL_DESCRIPTION = `${SHIFT_INSTRUCTIONS} Call shift(action="prepare") alone, review the records and save your letter. Then omit action and pass after and review. End the turn immediately on acceptance.`

export const GUIDE_SECTIONS = ['docs', 'editing', 'flow', 'migration'] as const
export function guideHint(section: (typeof GUIDE_SECTIONS)[number]) {
  return `See ${GUIDE_TOOL}(section="${section}").`
}

// Only main can open guides. Keep ordinary corrections inline.
export function invalidRecordRevision(action: string, name: string) {
  const record = JSON.stringify(name)
  if (action === 'apply' || action === 'discard')
    return `Invalid draft revision. Copy the exact base revision from checkout or ${RECORD_TOOL}(action="drafts", name=${record}).`
  return `Invalid record revision. Copy the exact r- value from ${READ_TOOL}(name=${record}) or ${RECORD_TOOL}(action="list", name=${record}).`
}

export function recordHelp(raw: Record<string, unknown>) {
  const action = raw.action
  if (
    action === 'pin' ||
    (action === 'annotate' && raw.lines !== undefined) ||
    (action === 'prepare' && raw.allowLarge) ||
    (raw.targets !== undefined && (action === 'inspect' || action === 'prepare' || action === 'annotate'))
  )
    return ` ${guideHint('docs')}`
  if (raw.targets !== undefined || (typeof action === 'string' && ['checkout', 'apply', 'drafts', 'discard', 'delete'].includes(action)))
    return ` ${guideHint('editing')}`
  return ''
}

export const GUIDE_DESCRIPTION =
  'Get the Shift startup instructions for your current project and level. Use docs for file descriptions, pins and virtual sections, editing for batches, drafts and deletion, flow for recovery and saved history, migration for project upgrades.'

export const LINE_ADVICE = 'After a save that moves lines, reread with numbered=true before using line numbers again.'

export const SETUP_DESCRIPTION =
  "Show the project's effective settings, defaults and the version that introduced each key, the record checks a shift makes, the files loaded into the session and any changes since they were loaded, document remarks and the layout of .shift/. Inspect the current record settings and outstanding checks."

export const TASKS_DESCRIPTION = 'Show how to list cases and open the Shift board with sft'

export const SHIFT_NOW_DESCRIPTION = 'Ask the agent to shift now and wait for your next message. Include any instructions with the request.'

export const RESUME_DESCRIPTION = 'Pick up the work from the last shift: the letter and current board go to the agent'

export const SETUP_SCHEMA = { type: 'object', properties: {} }

export const HISTORY_DESCRIPTION = `Past shifts in brief, oldest first: their IDs, outcomes and descriptions. Use take with the offered ID for a missed letter. count — how many of the latest (default ${HISTORY_DEFAULT}).`

export const STATUS_DESCRIPTION =
  'Show the current Shift mode, context usage, the automatic threshold when known, growth since the last shift, the save reminder and the largest sources of growth. Read-only.'

export const STATUS_SCHEMA = { type: 'object', properties: {} }

export const OUTLINE_DESCRIPTION =
  'Find a section in a document or knowledge record. Use filter for heading paths, then read a result by ID or heading path. A folder or ./ shows document and asset counts, descriptions and asset formats. Page numbers start at 1.'

const positiveInteger = { type: 'integer', minimum: 1 }
export const OUTLINE_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Short file or section address from the Shadow Docs map, instead of path.' },
    name: { type: 'string', description: 'Knowledge name from the map.' },
    path: { type: 'string', description: 'File or folder from the project root.' },
    section: { type: 'string', description: 'Unique heading path, including its descendants.' },
    filter: {
      type: 'string',
      description: 'Case-insensitive substring in heading paths or summaries. In folders, match paths or descriptions.',
    },
    page: { ...positiveInteger, description: '50 results per page. Omit page and filter for a complete file outline.' },
  },
}

export const MENTIONS_DESCRIPTION =
  'Pass changed paths together in files. Returns only documents that mention a filename as a whole word, ignoring folders. For one path use a one-item array.'

export const MENTIONS_SCHEMA = {
  type: 'object',
  properties: {
    files: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Changed paths or filenames.' },
  },
}

export const GUIDE_SCHEMA = {
  type: 'object',
  properties: {
    section: { type: 'string', enum: [...GUIDE_SECTIONS], description: 'Omit for the startup instructions.' },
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
      description: 'Saved record name, default letter. Use about for metadata, settings for saved configuration.',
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
      enum: ['prepare'],
      description: 'Use prepare alone for a read-only checklist. Omit action when submitting the shift.',
    },
    after: {
      type: 'string',
      enum: [...AFTER],
      description: 'Use wait to stop until the user writes. Use continue to resume unfinished work automatically.',
    },
    review: { type: 'string', enum: [...SHIFT_REVIEWS], description: REVIEW_DESCRIPTION },
  },
}

export const WAIT_TOOL = {
  description: `${WAIT_INSTRUCTIONS} After acceptance, send your full answer and wait for the user.`,
  schema: {
    ...TOOL_SCHEMA,
    properties: {
      ...TOOL_SCHEMA.properties,
      after: { ...TOOL_SCHEMA.properties.after, enum: ['wait'], description: 'Wait for the next user message after the requested shift.' },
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
  description: 'map, board, letter, decisions, glossary or a visible annotation ID such as #42.',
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
    full: flag,
    allowLarge: flag,
    hints: entries(hintFields, ['replacement']),
    edits,
    find: textField,
    ...hintFields,
  }),
  description: 'Use targets alone. Prepare by path and save descriptions or ranges with one revision per file. Check each result.',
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
  [TASKS_TOOL]: {
    label: 'Cases and ideas',
    description:
      'Manage cases and ideas in this session’s project. Pass sft arguments individually, without sft or shell quoting. Use ["case","list"], ["case","show","CASE-1"], ["case","edit","CASE-1","--revision","2","--status","Done"] or ["idea","list"]. Use ["settings"] for case language and defaults. Append --help for flags. Inline text only.',
    schema: { type: 'object', properties: { args: { type: 'array', items: { type: 'string' } } } },
  },
  [READ_TOOL]: {
    label: 'Read knowledge or documentation',
    description:
      'Read a Shift record by name, a project file by path or short map addresses by ids. A standalone map read refreshes changed entries. Use reads for a mixed batch. Use section for one exact heading, numbered for absolute lines. Editable records return a revision; use numbered for a document revision.',
    schema: {
      type: 'object',
      properties: {
        case: {
          ...textField,
          description:
            'Read only. Use alone with "list" for current cards, "archived" for archived cards or an exact case or epic ID for details.',
        },
        annotation: {
          ...textField,
          description:
            'Use "graph" for visible connections (filter by path, name="#42" or source), "#42" for the full text and all numbered places (use name="#42" for the explanation alone), "annotations" for all, "review" for pending marks or "at" with a project path or the name of a knowledge record or glossary.',
        },
        sources: {
          ...textField,
          description:
            'Use "review" for pending bindings, optionally filtered by source path. With a claim name or path and optional exact section, use "map" for places. Copy a returned ID or continuation into sources.',
        },
        query: { ...textField, description: 'Search saved paths, selectors and notes with sources="map". Exact names come first.' },
        source: { ...textField, description: 'For graph, a place ID.' },
        after: { ...textField, description: 'Only for annotation="at" or "review". Continue after the last ID shown, e.g. "#19".' },
        missing: {
          ...textField,
          description: 'With name="map", fetch missing entries and linked marks by file path, folder/ or knowledge name. Use * for all.',
        },
        full: { ...flag, description: 'Only with name="map". Return the full map including folded entries.' },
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
        partial: { ...flag, description: 'With ids or reads, keep successes and errors in request order.' },
      },
    },
  },
  [RECORD_TOOL]: {
    label: 'Working records',
    description: `Read with shift_read first or list revisions here. Replace at that revision using lines, unique find or edits. For mapped edits use path and the shift_read(numbered=true) revision. For hints start with prepare. ${LINE_ADVICE} On conflict reread or prepare again.`,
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
            'inspect',
            'prepare',
            'annotate',
            'pin',
            'bind',
            'label',
          ],
        },
        sources: {
          ...entries({
            path: textField,
            section: textField,
            lines: textField,
            symbol: textField,
            pointer: textField,
            focus: flag,
            routeOnly: flag,
            note: textField,
          }),
          minItems: 0,
          description:
            'Main only. Bind replaces all sources for a claim. For #ID, preview with the r- revision you read, even for []. Verify the sources, then confirm with s-. routeOnly tracks navigation.',
        },
        reason: { ...textField, description: 'One verifiable claim for bind.' },
        source: {
          ...textField,
          description: 'For label, copy the place ID from the source map. Preview then repeat with revision. Use replacement for its note.',
        },
        focus: { ...flag, description: 'For label, change starting point priority without confirmation.' },
        entry: {
          ...textField,
          description:
            'Main only. Asset or manually listed project path, ending in / for a folder. Prepare, then annotate with revision and a one-line replacement. Empty removes it. No recursive scan.',
        },
        annotation: {
          ...textField,
          description:
            'Shared mark ID (#42 or new). For an existing ID, prepare with its read revision (r-) to replace text or detach. Omit replacement to retain text. Repeat edits with annotate and the n- revision. Retry a lost creation with that same revision. Delete by current revision.',
        },
        places: {
          ...entries({
            skill: textField,
            path: textField,
            name: textField,
            section: textField,
            lines: textField,
            symbol: textField,
            pointer: textField,
            claim: textField,
            note: textField,
            routeOnly: flag,
            focus: flag,
          }),
          description:
            'For a skill confirmed by the host, use skill and an optional path inside it. To replace or recheck, also detach their prior numbers. Give a project path or name="glossary" and at most one selector. Use claim for an annotation heading, note for why to open it, routeOnly for navigation alone.',
        },
        detach: {
          ...sectionList,
          items: positiveInteger,
          description: 'One-based place numbers to remove from this annotation.',
        },
        path: {
          type: 'string',
          description:
            'Mapped document instead of name. Prepare by path for a description, full=true or sections for ranges. Use a unique title and lines for a passage or pin.',
        },
        name: recordName,
        revision: {
          type: 'string',
          description:
            'Keep the prefix. For annotations use r- from the read, n- from prepare or s- from bind. Use prepare for hints, "new" only for missing records.',
        },
        lines: {
          type: 'string',
          description:
            'Use the current numbered text. One-based "7" or "7-12" inclusive. For replace also "all", without find or section. For annotate use a section title, or "remove" with its title and empty replacement to delete a virtual section.',
        },
        find: { type: 'string', description: 'One exact match in a named record. Use with replacement outside edits.' },
        replacement: { type: 'string', description: 'New Markdown, or a one-line hint for annotate. Empty clears the selection or hint.' },
        section: { type: 'string' },
        sections: {
          ...sectionList,
          description: 'Limit inspection or preparation to these passages.',
        },
        details: { ...flag, description: 'Include all sections and earlier hints for one whole document.' },
        full: {
          ...flag,
          description:
            'Prepare with path alone for the description. Use full=true for the entire numbered file or sections for selected passages.',
        },
        allowLarge: { ...flag, description: 'Read an oversized parent to choose a smaller passage.' },
        edits: {
          ...edits,
          description:
            'Choose one format for all edits. Use lines with replacement for disjoint ranges, or section with replacement or append for unique leaf headings.',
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
    description: `${SETUP_DESCRIPTION} Use backup for backup health or migration for a read-only upgrade check.`,
    schema: { type: 'object', properties: { section: { type: 'string', enum: ['backup', 'migration'] } } },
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
