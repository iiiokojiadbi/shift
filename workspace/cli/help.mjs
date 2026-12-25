import { statuses } from '../storage/cases.mjs'
export const commands = {
  'backup enable': [
    '[--history] [--letters]',
    'Start local Git backups of internal records, settings, cases, links and ideas',
    0,
    0,
    'backup enable',
  ],
  'backup status': ['', 'Check backup health, repository path and project branch', 0, 0, 'backup status'],
  'backup sync': ['', 'Drain queued changes and retry a configured push', 0, 0, 'backup sync'],
  'backup remote': [
    'PRIVATE-REPO',
    'Connect a user-approved private repository for automatic pushes',
    1,
    1,
    'backup remote /path/to/private.git',
  ],
  'backup log': ['', 'List recent backup commits', 0, 0, 'backup log'],
  'backup diff': ['COMMIT', 'Inspect the changes introduced by a backup commit', 1, 1, 'backup diff abc1234'],
  'backup read': ['NAME', 'Read a complete internal record and current revision before a revert', 1, 1, 'backup read BOARD.md'],
  'backup revert': [
    'COMMIT NAME --revision REV',
    'Replace one current record with its saved text after reading its current revision',
    2,
    2,
    'backup revert abc1234 BOARD.md --revision r-0000000000000012',
  ],
  'backup restore': [
    'BARE-REPO TARGET [COMMIT|shift/PROJECT-ID]',
    'Rebuild and verify a trusted local backup in a project without .shift',
    2,
    3,
    'backup restore /path/to/memory.git ./recovered',
  ],
  'backup disable': ['', 'Stop backups and retain the local repository', 0, 0, 'backup disable'],
  web: ['[enable|disable] [--no-open]', 'Open the workspace or enable/disable automatic startup', 0, 1, 'web enable'],
  usage: ['', 'Local calls and requested items across projects. Use --project PATH for one project.', 0, 0, 'usage --json'],
  settings: ['', 'Show project settings or global defaults', 0, 0, 'settings --json'],
  projects: ['', 'List registered Shift projects', 0, 0, 'projects --json'],
  'case prefix': ['[PREFIX]', 'Read or set the project prefix for new cards', 0, 1, 'case prefix SHIFT'],
  'case edit-comment': [
    'ID NUMBER TEXT --revision N',
    'Replace a comment by its one-based number',
    3,
    3,
    'case edit-comment CASE-1 1 "Updated" --revision 2',
  ],
  'case delete-comment': [
    'ID NUMBER --revision N',
    'Remove a comment by its one-based number',
    2,
    2,
    'case delete-comment CASE-1 1 --revision 3',
  ],
  'case list': ['[--archive]', 'Filter or sort active or archived cases', 0, 0, 'case list --archive'],
  'case show': ['ID', 'Read a case, its decisions and comments', 1, 1, 'case show CASE-1 --json'],
  'case create': [
    'TITLE [--description TEXT]',
    'Create a case',
    1,
    1,
    'case create "Verify the archive" --criteria "Read the saved letter"',
  ],
  'case edit': [
    'ID --revision N [--title TEXT] [--status STATUS]',
    'Change fields from the revision you read',
    1,
    1,
    'case edit CASE-1 --revision 2 --status "In Progress"',
  ],
  'case item': [
    'ID criteria|decision [N|new [TEXT]]',
    'List numbered items or edit one at its revision',
    2,
    4,
    'case item CASE-1 criteria 2 --check --revision 3',
  ],
  'case comment': ['ID TEXT', 'Append a comment', 2, 2, 'case comment CASE-1 "Verified the saved letter"'],
  'case archive': ['ID --revision N', 'Move a case to the archive', 1, 1, 'case archive CASE-1 --revision 3'],
  'case restore': ['ID --revision N', 'Restore an archived case', 1, 1, 'case restore CASE-1 --revision 4'],
  'idea list': ['[--search TEXT]', 'List ideas or search headings and points', 0, 0, 'idea list --search storage'],
  'idea show': ['ID', 'Read an idea, its points and revision', 1, 1, 'idea show 1 --json'],
  'idea create': [
    'TITLE [--point MD]',
    'Capture a thought without opening a case',
    1,
    1,
    'idea create "Release" --point "Check notes" --point "Check links"',
  ],
  'idea delete': ['ID --revision N', 'Delete an idea and its points', 1, 1, 'idea delete 1 --revision 2'],
  'idea edit': ['ID --revision N', 'Rename a group or replace its points', 1, 1, 'idea edit 1 --revision 1 --point "Check links"'],
  'idea item': ['ID [N|new [TEXT]]', 'List numbered points or edit one at its revision', 1, 3, 'idea item 1 2 "Updated" --revision 1'],
  'idea save': ['--from FILE', 'Apply several changes in one transaction', 0, 0, 'idea save --from changes.json'],
  decisions: [
    '[permanent [[RULE] --group NAME [--recipient main|all|worker]] | temporary [RULE --group NAME --until EVENT]]',
    'Read rules, add one or choose a group recipient',
    0,
    2,
    'decisions temporary "Keep the old path" --group Storage --until "Migration is verified"',
  ],
  records: ['[NAME | --knowledge]', 'List or read current Shift records', 0, 1, 'records BOARD.md'],
  'glossary-export': ['[--revision REV]', 'Preview or export the glossary and its source checks to GLOSSARY.md', 0, 0, 'glossary-export'],
  glossary: ['', 'Read the project glossary', 0, 0, 'glossary'],
  'shadow-import': [
    '[--clean] [--revision REV]',
    'Preview Managed hints or import them privately. Only --clean switches to Shadow Docs and edits Markdown.',
    0,
    0,
    'shadow-import',
  ],
  'shadow-toc': ['[--revision REV]', 'Preview or update existing contents lists in imported Markdown', 0, 0, 'shadow-toc'],
  'docs mentions': ['ID', 'Find a short address in visible private hints and locate its current target', 1, 1, 'docs mentions 125b'],
  'docs check': ['', 'Audit visible Shadow Docs, local links, heading paths and code fences', 0, 0, 'docs check'],
  'docs review': ['[PATH [--from BEFORE]] [--search TEXT]', 'Find pending hints and inspect changes', 0, 1, 'docs review --json'],
  'docs confirm': [
    '--from FILE | PATH --from BEFORE --reflow TITLE --revision REV',
    'Confirm selected hints after reading the changed files. Each file commits separately.',
    0,
    1,
    'docs confirm --from -',
  ],
  'shadow-cleanup': [
    '[--toc] [--revision REV]',
    'Preview or remove recognized shift:summary lines or contents lists (--toc) from imported Markdown',
    0,
    0,
    'shadow-cleanup',
  ],
  map: ['[--startup main|worker]', 'Read the documentation map', 0, 0, 'map'],
  annotations: [
    'PATH | --glossary | --review',
    'List shared marks on a file or marks needing review. Use sft sources for source bindings.',
    0,
    1,
    'annotations src/check.ts',
  ],
  sources: [
    '[NAME|PATH...] [--focus|--review]',
    'Check claims once across records, case:ID and project source paths',
    0,
    Infinity,
    'sources src/auth.ts package.json',
  ],
  source: ['--from FILE [--revision REV]', 'Preview a source binding and confirm after verification', 0, 0, 'source --from -'],
  links: ['[LINK-ID|NAME|PATH] [--review]', 'Inspect one link or list knowledge links', 0, 1, 'links k-12'],
  link: [
    'KNOWLEDGE TOPIC TARGET [SECTION]',
    'Suggest a knowledge topic from a document or runbook',
    3,
    4,
    'link experience:releases Releasing runbook:releases "Publish the npm release"',
  ],
  unlink: ['LINK-ID', 'Remove a connection without deleting either text', 1, 1, 'unlink k-1'],
  document: [
    'PATH_OR_NAME [HEADING]',
    'Read a mapped document or knowledge by name or storage key',
    1,
    2,
    'document docs/guide.md "Getting started"',
  ],
  contexts: ['[ID]', 'Inspect prepared blocks and successful Shift document reads', 0, 1, 'contexts --json'],
  history: ['[SHIFT-ID]', 'Read saved shifts or one snapshot', 0, 1, 'history s-0000000000000001'],
}
export const fields = ['title', 'description', 'source', 'criteria', 'decision', 'summary', 'status', 'kind', 'parent']
export function optionsFor(key) {
  if (key === 'records') return ['knowledge']
  if (key === 'map') return ['startup']
  if (key === 'backup enable') return ['history', 'letters']
  if (key === 'links') return ['review']
  if (key === 'annotations') return ['glossary', 'review', 'after']
  if (key === 'sources') return ['focus', 'review']
  if (key === 'source') return ['from', 'revision']
  if (key === 'docs review') return ['from', 'search']
  if (key === 'docs confirm') return ['from', 'reflow', 'revision']
  if (key === 'shadow-cleanup') return ['toc', 'revision']
  if (key === 'shadow-import') return ['clean', 'revision']
  if (key === 'backup revert' || key === 'shadow-toc' || key === 'glossary-export') return ['revision']
  if (key === 'case item') return ['revision', 'check', 'uncheck', 'delete']
  if (key === 'idea item') return ['revision', 'delete']
  if (key === 'case comment') return ['reply', 'revision', 'from']
  if (key === 'case edit-comment') return ['revision', 'from']
  if (key === 'case prefix') return ['previous']
  if (key === 'idea list') return ['search']
  if (key === 'idea create') return ['point']
  if (key === 'idea edit') return ['revision', 'title', 'point', 'clear-points']
  if (key === 'idea delete') return ['revision']
  if (key === 'idea save') return ['from']
  if (key === 'contexts') return ['kind']
  if (key === 'decisions') return ['group', 'until', 'recipient']
  if (key === 'case create') return [...fields.filter(field => field !== 'title'), 'link', 'from', 'summary-from']
  if (key === 'case edit') return ['revision', ...fields, 'link', 'unlink', 'from', 'summary-from']
  if (['case archive', 'case restore', 'case delete-comment'].includes(key)) return ['revision']
  if (key === 'case list') return ['archive', 'open', 'status', 'criteria', 'order']
  if (key === 'web') return ['no-open']
  return []
}
const sections = [
  ['WORKSPACE', ['projects', 'settings', 'web', 'usage']],
  [
    'CASES AND EPICS',
    [
      'case list',
      'case show',
      'case create',
      'case edit',
      'case item',
      'case comment',
      'case edit-comment',
      'case delete-comment',
      'case archive',
      'case restore',
      'case prefix',
    ],
  ],
  ['IDEAS', ['idea list', 'idea show', 'idea create', 'idea edit', 'idea item', 'idea delete', 'idea save']],
  [
    'PROJECT KNOWLEDGE',
    [
      'records',
      'glossary',
      'glossary-export',
      'decisions',
      'map',
      'shadow-import',
      'shadow-cleanup',
      'shadow-toc',
      'document',
      'annotations',
      'sources',
      'source',
      'links',
      'link',
      'unlink',
    ],
  ],
  ['SHADOW DOCS', ['docs check', 'docs mentions', 'docs review', 'docs confirm']],
  ['PRIVATE BACKUPS', Object.keys(commands).filter(key => key.startsWith('backup '))],
  ['SESSION RECORDS', ['contexts', 'history']],
]
const hints = {
  focus: '       Show only selected Shadow Code starting points.',
  toc: '       Remove existing contents lists only. Preview first.',
  glossary: '   List marks on the active glossary, including individual terms.',
  knowledge: '   List knowledge names only. Open one with sft document NAME [HEADING].',
  startup: 'main|worker   Preview the current startup map and its token cost for this role.',
  clean: '       Switch Managed roots and remove recognized shift:summary lines. Preview first.',
  history: ' Include retained completed shifts. Letters require --letters.',
  letters: ' Include working letters and any letters in saved shifts.',
  project: 'PATH   Use another started project.',
  json: '       Return full structured results. Writes normally print a short receipt.',
  check: '       Mark a criterion complete.',
  uncheck: '     Reopen a criterion.',
  delete: '      Delete the numbered item.',
  previous: 'PREFIX   Refuse if the current prefix has changed.',
  reflow: 'TITLE   Recheck one plain Markdown paragraph using the earlier document supplied with --from.',
  reply: 'NUMBER   Quote this comment by its one-based number. Also pass --revision.',
  revision: 'REV   Use the revision you read. On conflict, read again and merge your changes.',
  source: 'TEXT   Repeat for several sources. Pass "" to clear them.',
  title: 'TEXT   Replace the title.',
  description: 'MD   Replace the Markdown description.',
  criteria: 'MD   Replace the checklist. Use one "- [ ] item" or "- [x] item" per line.',
  decision: 'MD   Replace the list of decisions using Markdown bullets.',
  summary: 'MD   Replace the final result.',
  kind: 'case|epic   Only cases accept comments and criteria.',
  parent: 'ID   Assign a case to an epic. Pass "" to detach it.',
  link: 'ID[:REV]   Attach an unassigned case to this epic. Repeat for more cases.',
  unlink: 'ID[:REV]   Detach a case from this epic. Repeat for more cases.',
  archive: '      List archived cases instead of active ones.',
  open: '         Exclude Done.',
  order: 'number|title|recent   Sort the results.',
  search: 'TEXT   Match the heading or any point, ignoring case.',
  point: 'MD   Repeat for each point in order. Replaces the entire list on edit.',
  'clear-points': '   Remove every point while keeping the heading.',
  group: 'NAME   Choose the heading for the decision.',
  until: 'EVENT   Required end condition for a temporary decision.',
  recipient: 'main|all|worker   Set the whole permanent group. Omit the rule to change an existing group.',
  'no-open': '    Print the URL without opening a browser.',
  'summary-from': 'FILE   Read the summary from a Markdown file or stdin (-).',
  from: 'FILE   Read from a file or from stdin with --from -.',
}

export function help(key = '') {
  if (!key || key === 'docs' || key === 'backup' || key === 'case' || key === 'idea') {
    const lines = []
    for (const [title, names] of sections) {
      if (key && !names[0].startsWith(`${key} `)) continue
      lines.push(title)
      const rows = names.map(name => {
        const [args, hint] = commands[name]
        const usage = key ? `sft ${name} ${args}`.trim() : `sft ${name}`
        return { usage, hint }
      })
      const width = key ? Math.max(...rows.map(row => row.usage.length)) : 23
      for (const { usage, hint } of rows) lines.push(`  ${usage.padEnd(width)}  ${hint}`)
      lines.push('')
    }
    if (key) return lines.concat([`Run sft ${key} COMMAND --help for flags and examples.`]).join('\n')
    return lines
      .concat([
        'Run sft COMMAND --help for flags and examples. Use --project PATH or --json on any command.',
        'Writes print short receipts. Use --json for the full result.',
        'Before writing, check sft settings --json for cases.language. Read the current revision before editing.',
        'Example: sft case show CASE-1 --json  →  sft case edit CASE-1 --revision 2 --status "In Progress"',
      ])
      .join('\n')
  }
  if (!Object.hasOwn(commands, key)) throw Error(`Unknown command "${key}". Run sft for the command map.`)
  const [args, hint, , , example] = commands[key]
  const flag = name => {
    if (name === 'from' && key.startsWith('case '))
      return key.endsWith('comment')
        ? 'FILE   Read the comment instead of TEXT. Use - for stdin.'
        : 'FILE   Read the description from Markdown. Use - for stdin.'
    if (name === 'revision' && key === 'case comment') return 'N   Only with --reply. Verify the comment number at this revision.'
    if (name === 'review' && key === 'sources') return '   List claims to review, then unverified claims. Use separately from --focus.'
    if (name === 'review' && key === 'links')
      return '   Group unresolved links by target. Supply a link ID, path or knowledge name for details. JSON keeps individual rows.'
    if (name === 'review') return '   List marks needing review instead of selecting a path.'
    if (name === 'after') return 'N   Continue after annotation number N in the current results.'
    if (name === 'status') return `STATUS   ${statuses.join(' | ')}`
    if (name === 'search' && key === 'docs review') return 'TEXT   Match pending titles or previous advice literally, ignoring case.'
    if (name === 'criteria' && key === 'case list') return 'any|todo|none   With criteria, unfinished criteria or no criteria.'
    if (name === 'kind' && key === 'contexts') return 'prepared|read   Session context or the document activity log.'
    return hints[name]
  }
  return [
    hint,
    `Usage: sft ${key} ${args}`.trimEnd(),
    '',
    ...[...optionsFor(key), 'project', 'json'].map(name => {
      const [arg, detail] = flag(name).split(/ {2,}/)
      return `  ${`--${name} ${arg}`.padEnd(29)} ${detail}`
    }),
    '',
    `Example: sft ${example}`,
    ...(examples[key] ?? []),
  ].join('\n')
}
const examples = {
  'glossary-export': [
    'Preview first. After review, run sft glossary-export --revision REV.',
    'For an earlier export, preview again to find private checks. Transfer them only after comparing both copies.',
    'Moving checks keeps the original evidence. Use sft sources --review GLOSSARY.md after export.',
  ],
  sources: [
    'sft sources --review experience:build ./src/check.ts',
    'A match only compares selected evidence. Verify the claim before relying on it.',
    'For shared annotations use sft annotations PATH.',
  ],
  annotations: ['sft annotations --review --after 19'],
  records: ['Find names under Knowledge on the startup map or in sft map. Open a topic with sft document NAME [HEADING].'],
  map: [
    'sft map --startup worker previews the next startup using current records. It cannot verify delivery.',
    'Full map, including individual assets. Use sft map --json for full heading paths.',
    'For startup cost compare the map row in shift_sizes(role="main", details=true) or use role="worker". Documents covers only part of the map.',
  ],
  source: [
    '{"path":"docs/setup.md","section":"Setup → Install","reason":"Checked the entry point.","sources":[{"path":"package.json","pointer":"/omp/extensions"}]}',
    'Select one of pointer, symbol, section or lines per source. Omit for the entire file. Use sources: [] to remove a binding.',
    'Mark up to three precise selections with "focus":true for navigation from a mechanism or a knowledge or document section.',
    'Use a knowledge name or path for the claim. Nested source paths always name files.',
    'Verify the whole claim and repeat with --revision REV. A match only compares evidence. Saving replaces the entire source list.',
  ],
  'shadow-import': [
    'sft shadow-import --clean',
    'sft shadow-import --clean --revision REV',
    'After switching, preview any remaining changes with sft shadow-cleanup.',
  ],
  'docs mentions': [
    'Include the generation suffix. Candidates can be examples or quoted errors. Pending hints are unverified.',
    'Check the reason against the source. Use sft links PATH and sft sources PATH for declared relations.',
  ],
  'docs review': [
    'sft docs review --search "retry delay"',
    'Check the current source. Previous advice, extra lines and matching prose are review clues, not confirmation.',
    'sft docs review docs/a.md --from earlier.md --json',
    'Use the full earlier source or pipe it with --from -. Token changes and nine-token overlap measure text, not trust.',
  ],
  'docs confirm': [
    'sft docs confirm docs/a.md --from earlier.md --reflow "Guide → Setup" --revision REV',
    'Use --reflow only for a section marked reflow in the comparison. Otherwise --from takes a JSON selection:',
    'Read the current sources and sft docs review --json. Select pending entries only. Virtual sections require current lines.',
    '[{"path":"docs/a.md","revision":"a-...","description":"When to read this","sections":[{"title":"A → B","summary":"Check this first"}]}]',
  ],
  'shadow-toc': ['sft shadow-toc --revision REV'],
  'shadow-cleanup': [
    'sft shadow-cleanup --toc --revision REV',
    'sft shadow-cleanup --revision REV',
    'Review other markup separately. After interruption, preview again.',
  ],
  links: ['sft links --review k-12', 'sft links --review', 'sft links --review docs/guide.md', 'sft links --review --json'],
  link: [
    'Choose exact, unique ## headings. Use knowledge names and document paths from sft map. Omit SECTION for the entire target.',
    'Connect experience to a runbook, or either kind to a mapped document.',
    'sft link runbook:releases "Prepare the release" docs/development.md Release',
    'Run sft links to check both directions. Adding the same link again returns its existing ID.',
  ],
  'case create': ['sft case create "Verify" --from description.md'],
  'case edit-comment': ['sft case edit-comment CASE-1 2 --revision 5 --from notes.md'],
  'case comment': [
    'Plain comment: sft case comment ID TEXT',
    'Quote: sft case comment ID TEXT --reply NUMBER --revision N',
    'sft case comment CASE-1 --from -',
    'sft case comment CASE-1 "Checked" --reply 1 --revision 3',
  ],
  'case edit': [
    'sft case edit CASE-1 --revision 2 --from description.md --summary-from result.md',
    'Read first: sft case show CASE-1 --json',
    'For one criterion or decision: sft case item --help',
  ],
  'idea edit': ['Read first: sft idea show 1 --json', 'For one point: sft idea item --help'],
  'case item': [
    'Read numbers and revision: sft case item CASE-1 criteria',
    'Use the displayed number (starting at 1) or new to append. Pass --revision N for every change.',
    'sft case item CASE-1 decision new "Keep the original" --revision 3',
    'sft case item CASE-1 criteria 2 "Run tests" --revision 4',
    'sft case item CASE-1 decision 1 --delete --revision 5',
  ],
  'idea item': [
    'Read numbers and revision: sft idea item 1',
    'Use the displayed number (starting at 1) or new to append. Pass --revision N for every change.',
    'sft idea item 1 new "Check storage" --revision 2',
    'sft idea item 1 2 --delete --revision 3',
  ],
  'idea save': [
    'Pass an array of changes. Updates replace a whole group. A conflict cancels the batch. Results follow input order, one per change.',
    '[{"action":"create","input":{"text":"Next","points":["Check"]}},{"action":"update","input":{"id":1,"revision":2,"text":"Renamed","points":[]}},{"action":"delete","input":{"id":2,"revision":1}}]',
  ],
  decisions: [
    'sft decisions permanent --group Storage --recipient main',
    'Read and revise the working USER.md with shift_record, or edit its configured file.',
  ],
  document: ['In an agent session use shift_read for mapped files and shift_record for internal records.'],
}
