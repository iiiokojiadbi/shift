import { TOC_END, TOC_START } from '../docs'
import {
  ABOUT_MAX,
  atPlaces,
  BOARD,
  BOARD_MAX_LINES,
  BOARD_SECTIONS,
  GLOSSARY,
  GUIDE_TOOL,
  KINDS,
  KNOWLEDGE,
  KNOWLEDGE_MAX_LINES,
  LETTER,
  LETTER_SECTIONS,
  MENTIONS_TOOL,
  MOD,
  OUTLINE_TOOL,
  OWNER,
  READ_TOOL,
  RECORD_TOOL,
  SETUP_TOOL,
  SHIFT_FILE,
  TOOL,
} from '../layout'
import type { Placement, Settings } from '../settings'
import type { SupportLevel } from '../types'
import { ADDRESS_ADVICE, knowledgePlacement, MEMORY_ONLY, NAVIGATION_ADVICE, SHADOW_OVERVIEW, WAIT_ONLY } from './prompts'
import { type GUIDE_SECTIONS, LINE_ADVICE, REVIEW_DESCRIPTION, REVIEW_SCOPE } from './tools'
import { UPGRADE_GUIDE } from './upgrade-guide'

// A list of sections in their order, each with what goes in it: a section without its text does not compile.
function described<Name extends string>(names: readonly Name[], texts: Record<Name, string>): string {
  return names.map((name, at) => `- "${name}" — ${texts[name]}${at === names.length - 1 ? '.' : ';'}`).join('\n')
}

const BOARD_RULES = `The board returns in full after each shift. Keep only current state:
- rewrite in place when focus changes. Remove completed work and expired conditions. Leave outcomes on the case and release history in the changelog;
- keep dates off the board; each shift records its own time;
- no more than ${BOARD_MAX_LINES} lines.

Sections, as \`##\` headings, all required (an empty one says "none"):
${described(BOARD_SECTIONS, {
  Goal: 'the outcomes this stage should achieve. Default to an unordered list, one outcome per bullet, even for a single goal',
  'Current focus':
    'what the project is doing now to reach those goals. Mention concurrent directions and temporary conditions when another chat would act differently. Remove a condition when it expires',
})}

Example board:
## Goal
- Let warehouse staff record counts offline.
- Sync their counts when connectivity returns.

## Current focus
We are checking what happens when a device retries a sync. Keep the original count IDs during the trial so the receiving system can recognize a retry.

When revising an older board, read its Decisions and Dead ends. Keep an active constraint in Current focus. Preserve durable design in the appropriate document and reusable lessons according to the project's knowledge rules. Keep user policy in the user record. Earlier boards remain available in saved shifts.`

const REVIEW_OWNER =
  'Before a shift or when a decision changes, review affected rules only. Revise in place. Remove rules once their conditions are clearly met. Ask about ambiguity only if it affects your next action.'
const TASK_TRACKING =
  'Track cases and ideas in Shift with the sft CLI. Check cases.language with sft settings --json. Find work with sft case list, read sft case show ID --json, then update the card with its current revision and record the verified result. Use sft idea for thoughts before committing to work. For one list item use sft case item or sft idea item. Writes return a short receipt. Request --json only when you need the full result. Run sft for the command map and sft case edit --help for flags and examples.'
const OWNER_PLACEMENT = `\`${OWNER}\` holds project-wide user rules. Keep decisions and evidence specific to a case on its Shift card.`
const OWNER_FORMAT =
  'Read the full record before editing. The session copy is filtered. Follow each bullet with Permanent (all) or Until <observable outcome>. For targeted groups repeat Permanent main or Permanent worker per rule. Keep older mixed recipients unless explicitly changed. Optionally prefix that line with [tasks ID, ID] · to link cards.'
const CLOSE_CASE = `When closing a case, preserve any lasting project rule in \`${OWNER}\` and useful knowledge according to the project's documentation rules. Remove expired rules and empty groups without separate approval.`
const SECTION_SUMMARIES = `When you create or edit a \`##\` section in an active mapped document or a local runbook or experience file, put a one-line summary on the next nonblank line after the heading. Use \`<!-- shift:summary Read before changing delivery during a shift. -->\` and say when to open the section. When revising a section, check the summary against the finished text and update it if the meaning changed. When a section matches your situation, open it with \`${READ_TOOL}\` before acting.`
const NEXT_CONTENT = 'the known result so far, the next concrete action and how to tell when that action is complete'

const OWNER_RULES = `${OWNER_PLACEMENT}

Group rules under ## headings. Keep one independent requirement per bullet. Remove exact duplicates. Never combine unrelated rules to meet a token budget. Preserve all active rules for their recipients. Follow knowledge placement for procedures (Runbooks), pitfalls (Experience) and explanations (Mechanisms). Keep shared project contracts in project docs. Write "none" when empty. Quote wording that determines the rule. ${OWNER_FORMAT}

\`\`\`md
## Project tools
- Use the project launcher.
  Permanent

## Release policy
- Keep the preview private.
  Until the user approves public access
\`\`\`

${CLOSE_CASE} ${REVIEW_OWNER}`

const OWNER_LEGACY = `A closed case settles an expiry condition when the rule names that closure. Keep an uncertain rule in force until it is clarified. Remove exact duplicates of standing instructions. Keep one-off requests in the letter or on the case card. An existing free-form record can cross its first shift and later shifts while it matches the latest saved USER. Convert the whole record on edit.`

const KNOWLEDGE_RULES = `At first verification, record what you would otherwise rediscover. Update an existing topic first. Keep one-offs on the case, hypotheses in Unverified, private details local and terms in \`${GLOSSARY}\`.

In \`${KNOWLEDGE}/\` use one file per subject, frontmatter kind and about. No dates. Limit files to ${KNOWLEDGE_MAX_LINES} lines.
- runbook-<subject>.md: trigger, steps and outcome. Each ### task needs a command or **Steps.**, then ${KINDS.runbook.join(' and ')}.
- experience-<subject>.md: symptom and remedy. Each ### entry needs ${KINDS.experience.join(' and ')}. Preserve legacy formats.
- mechanism-<subject>.md: explain hard-to-trace code. Refine the same record as you learn more. See shift_guide(section="mechanism"). Keep it self-contained. No links to docs or section hints.

For runbook and experience use ## topics with shift:summary hints. Use sft link --help for links to mapped documents or from experience to a runbook. Correct stale knowledge on use. For a claim that depends on code, use sft source --help to bind its section to the relevant declarations or files. Explain how you checked it. Use sft sources PATH... to find dependents.`

const MECHANISM_RULES = `Save yourself a second investigation. Read the existing mechanism first. If a step is unclear or you verify an exception, refine it in place and recheck it. Write a new one in your own words only for a distinct, hard-to-trace behavior that lacks a clear explanation.

Save knowledge/mechanism-<subject>.md with kind: mechanism and about in frontmatter. Give it a # title and scope. Under ## Entry points use only bullets, one per key file:
- \`src/session.ts\` — resume checks for a pending letter

In ## Flow explain steps or components and what must hold, e.g. a lost letter retries until acknowledged. Under ## Verification give a check and expected result. No links or section hints.

Saving never confirms. Call shift_record(action="inspect", name=...) on the saved explanation. Review the full text against the sources and perform its check. If correct, call shift_record(action="confirm", name=..., revision="m-...") with the inspection token. On conflict reread, inspect and verify again. Edit file-backed Markdown directly and use the same two calls.

Use shift_read for warnings. Check sft sources PATH for evidence and dependents. Use sft source --help to bind selected code or settings. Copy the returned inspection token exactly. Matching sources cannot prove behavior unchanged.`

const SHADOW_START = `${SHADOW_OVERVIEW} ${ADDRESS_ADVICE} Open folded files or folders with ${OUTLINE_TOOL}. Update affected docs with the code. Use line edits for MDX and plain text. For private hints, ${RECORD_TOOL}(action="inspect", path), then annotate with its revision and a one-line replacement. Add section for a heading or a unique title and numbered lines for a passage. ${NAVIGATION_ADVICE} See ${GUIDE_TOOL}(section="docs") for examples.`

const SHADOW_DOCS = `## How Shadow Docs works

${SHADOW_OVERVIEW} Keep shared facts in the source so someone with a fresh checkout can follow them. Shift finds headings automatically. You supply the reason to open a particular passage.

### Find the answer

Shift checks files during use, without a background watcher. The startup map stays in the conversation as delivered. Changes arrive as notices. Read ${READ_TOOL}(path="${SHIFT_FILE}") for the current full map. Large outlines can fold to fit the startup budget. Open its outline to see what was left out.

${ADDRESS_ADVICE} Use ${OUTLINE_TOOL}(path="./") to browse folders or ${OUTLINE_TOOL}(path="docs/auth.md") for headings and line numbers. Read by path and a unique title or heading path such as Users → Refresh. Use paths in shared links because short addresses belong to this working tree.

Use ${READ_TOOL}(reads=[{id:"125b"},{path:"docs/auth.md",numbered:true}]) to mix addresses and paths. Set partial=true to keep successful reads if another fails.

### Check changed documents

With the workspace CLI, run sft docs check for local links, heading paths and fences. Inspect stale contents lists with sft shadow-toc. Review the preview before applying a revision. Use sft docs review --json to find pending hints. Read the changed sources first. Use sft docs confirm --from FILE only for the entries you verified. Reread conflicts before retrying.

### Leave a useful route for the next shift

Update the document when behavior changes. Check related pages with ${MENTIONS_TOOL}(files=[...]) and verify links. If independent topics are hard to find together, propose separate pages. Keep generated files and unified references intact.

Suppose you had to search a long manual to learn why a renewed session fails. Help the next reader go straight there. Start with ${RECORD_TOOL}(action="inspect", path="docs/auth.md"). Use the revision from inspect for navigation, and the revision from a numbered read for source edits. Each save returns a new revision. Inspect again if unsure.

- Describe the file when the path alone tells too little. Use ${RECORD_TOOL}(action="annotate", path="docs/auth.md", revision=…, replacement="Check token expiry and session renewal before changing sign-in.").
- If a heading already exists, add section="Users → Refresh" and a more specific replacement such as "Check why retrying an old token ends the session." Skip obvious headings.
- For an unheaded passage, read ${READ_TOOL}(path="docs/auth.md", numbered=true). Use annotate with a unique section="Retry rules", lines="7-12" and a short replacement. This creates a virtual section without changing the file. Plain text has no automatic headings. Use line edits for plain text and MDX.
- For a changelog with many identical headings, choose a few unique paths or virtual titles with ${RECORD_TOOL}(action="selective", path="docs/changes.md", revision=…, sections=["Upgrade steps"]). Inspect that file first. The startup map reports how many sections are hidden. Use action="automatic" with path and revision to reset.
- For a rule needed on every task, use ${RECORD_TOOL}(action="pin", path="docs/auth.md", revision=…, section="Token safety", lines="7-8"). Choose a unique title and current lines. Shift quotes the verified source. Pins survive selection but the startup budget still applies.

For several documents, use ${RECORD_TOOL}(action="inspect", targets=[{path:"docs/auth.md",sections:["Users → Refresh"]},…]). Inspect reports pending hints and requested sections. A single inspect with details=true includes earlier versions. Save several hints together with action="annotate", targets=[{path,revision,hints:[{replacement:"…"},{section:"Users → Refresh",replacement:"…"}]},…]. Each file saves once. Check every result and reread conflicts.

### Review a Managed migration

When the user requests cleanup, preview sft shadow-cleanup for previously imported Markdown. In Managed mode, sft shadow-import --clean also imports hints and switches the roots. Check the plan before applying it with --revision. Read the remaining markup in context. Keep public guidance, navigation and metadata that readers or other tools need. Move only private advice to verified hints. Never confirm a batch of changed sections without checking the source.

### Check changes

After editing the source, inspect again. A file description needs review when the file changes. A section or virtual passage can stay verified when it moves and its text and context still match. If a hint needs review, open ${OUTLINE_TOOL} and compare any candidate with the current numbered source. Never assume a similar passage is the same one. An unverified virtual section cannot be read by name.

Confirm by annotating or pinning the checked passage again. An empty replacement clears a description or summary. For a removed heading, use its exact title from review. To delete a virtual section, use annotate with its title, lines="remove" and an empty replacement. For source edits use the revision from ${READ_TOOL}(path, numbered=true). ${LINE_ADVICE}`

const NATIVE_DOCS = `Native documentation. Find, read and update project docs using project tools and conventions. Update affected guidance alongside the code. Leave existing structure intact. Shift does not map these docs or require metadata, section hints or a table of contents. Use shift_read for local knowledge. Keep shared requirements accessible without Shift.`

const GLOSSARY_RULES = `\`${GLOSSARY}\` holds the project's own words, one article each — names, codes, abbreviations, terms that mean something particular here:

\`\`\`
## Stretch
Variants: stretches
Means: the work between two shifts.
Avoid: session
Where: the user says «отрезок».
Unconfirmed: is a stretch ever longer than a session?
\`\`\`

Each field is one line. \`Means\` says what the thing is, not what it does, in one or two sentences; \`Avoid\` — words not to use for it, so one thing has one name; \`Variants\` and \`Where\` as needed. Labels are in English; the term and its meaning in the language the term lives in. Write an article as a term settles in the talk, not at a shift. A meaning you inferred and did not check with the user carries \`Unconfirmed: <what to ask>\` — ask, then drop the line. Only this project's words; no general programming terms.`

const SHIFT_RULES = `\`${SHIFT_FILE}\` is how this project keeps its knowledge: rules written on the user's word — where each kind of knowledge goes, how the documents are kept — and a map of the documents the mod writes between its markers. The map lists each document the settings name — a folder of them, or one such as \`AGENTS.md\` — with its \`description:\` (frontmatter: what is in the file and when to open it) and its \`##\` sections. With \`archived: true\` in its frontmatter, the entry shows its path, archive status, description and pins. Use \`${OUTLINE_TOOL}\` for its sections. A document without a description shows as such — give it one. A folder or a document of the settings with nothing to list is named in the map as \`no such folder\`, \`no documents\` or \`no such file\`: the project has no docs there, do not go searching. With \`[docs] dirs = []\` project documentation is off. Local knowledge topics remain in the map and can be read with \`${READ_TOOL}\`.

${SECTION_SUMMARIES}

A \`> [!IMPORTANT]\` block in one of those documents is pinned: the map shows it under its document with its section, so it is in front of you in every session without opening the document. Pin only what you would get wrong in any task without it, in a line or two; change it in the document, never in the map. Nothing is pinned until you pin it. Past \`[docs] max_pinned\` the map says so and still shows every block — unpin what is not needed in every task.

Those documents the mod keeps as you write them. After an Edit or a Write the map follows at once; with \`[docs] toc = true\` each document carries a toc between \`${TOC_START}\` and \`${TOC_END}\` under its \`# \` title, written by the mod from its \`##\` and \`###\` and the \`> \` line under a heading — never edit it by hand. The rest waits until the run is over, so a set of documents can be written in any order: with the next message the mod writes the tocs of the files you wrote — by any tool, a script's change is found by its file's stamp — and checks them, in one note — the tocs it wrote, so read such a file again before editing it, and the remarks: no description, a description or a file over the limits the settings set, a link to a document that is not there. The documents with remarks also come after a shift. Use \`${SETUP_TOOL}\` to list missing map summaries.`

export function doctrineBody(tools: readonly string[], knowledge: Placement = 'local', level: SupportLevel = 3, shadow = false): string {
  const docs = shadow
    ? SHADOW_START
    : tools.includes(MENTIONS_TOOL)
      ? `Managed docs: update mapped documents with the code. Pass all changed paths to ${MENTIONS_TOOL} in one files array. Maintain shift:summary under each new or revised ## in mapped docs.`
      : NATIVE_DOCS
  const action =
    level === 1
      ? MEMORY_ONLY
      : `Keep working until a hint unless the user requests a shift. A soft hint allows a shift at a stage boundary. At the final hint shift now. Review ${REVIEW_SCOPE}. Update records, finish the letter and call ${TOOL} with review. For the format use ${GUIDE_TOOL}(section="letter").${level === 2 ? ' ' + WAIT_ONLY : ''}`
  return `# Shift

Your records are your project memory. After a shift, use your letter to pick up where you left off.

Read \`${BOARD}\` at startup or create it. Keep current goals and focus only. Remove finished work and save results on the case when tracked. On return check Next against the board. Update your short working letter as next steps or risks change.

Follow \`${SHIFT_FILE}\`. ${knowledgePlacement(knowledge)} Open relevant sections and linked ↳ topics with ${READ_TOOL} before acting. ${docs} Check and fix stale guidance. Record verified reusable procedures and non-obvious pitfalls as you discover them. In runbooks and experience keep \`<!-- shift:summary When to open this section. -->\` under ## headings. Save mechanisms so your next stretch can skip retracing complex code. Refine existing explanations in place when needed. See shift_guide(section="mechanism").

Track cases and ideas with sft. Check cases.language with sft settings --json. Run sft case list, then sft case show ID --json. Save decisions and results at that revision. Run sft for commands or sft case edit --help for examples.

\`${OWNER}\` holds project-wide user rules. Read it in full before editing. This copy is filtered. Keep independent rules separate even when reviewing token cost. Revise rules in place and remove expired rules when decisions change or cases close. Keep terms in \`${GLOSSARY}\`.

Use ${RECORD_TOOL} for internal records, configured paths for files. After any revision conflict reread the whole item and reassess the edit. Never just substitute a newer revision. For unfamiliar edits see ${GUIDE_TOOL}(section="board") or select user, glossary, knowledge, docs or editing.

${action}`
}

// In a tag that names the mod: the agent tells this section from the owner's own instructions.
export function doctrine(tools: readonly string[], knowledge: Placement = 'local', level: SupportLevel = 3, shadow = false): string {
  return `<${MOD} note="how the ${MOD} mod works: records and when to shift">
${doctrineBody(tools, knowledge, level, shadow)}
</${MOD}>`
}

const DOC_WRITING = `When you change what someone using or maintaining the project needs to know, update the relevant document in the same change, before taking the next item. When you encounter stale guidance, check the implementation and correct it within the project's knowledge rules. Keep descriptions and headings accurate so you can find the details again after a shift.

1. Name the reader's question. If a message can arrive during a shift, for example, the reader needs to know whether the agent receives its letter before answering. Use the map to find the document that explains that behavior. Where enabled, use \`${MENTIONS_TOOL}\` once with all changed paths in \`files\` to catch other documents naming those files. A document can explain the behavior without naming the file.
2. Rewrite the affected passage in place. Say what happens, under which conditions, and why the distinction matters. Put exact commands and limits with the interface they belong to. For example, attach a character limit to the specific field and file. Link other mentions to that passage. Create a document when a distinct topic has no home. Give it a short \`description:\` saying what question it answers and when to open it. For example: "Which message reaches the agent first. Read before changing delivery during a shift." Use \`##\` headings a reader can choose from the map, such as "Messages received during a shift". Verify any command, field name or limit you publish against its source.
3. Keep durable behavior in its document. Update Current focus when the change affects what other chats should do during this stage. For example, while two adapters still deliver messages in different orders, say which adapter needs the ordering check. Retire the line once both pass.
4. When the user gives a decision, find earlier wording on the same subject. Name the scope (project, harness, task or field), fold refinements into the existing rule, and keep a quote where its wording matters. Recover an ambiguous reference from its source when possible. Ask if the evidence leaves two meanings that would lead to different actions.
5. When a design is superseded and its rationale is still useful, mark the reference \`archived: true\` and describe when to consult it. Keep current instructions in the active document. Read the resulting map entry as a new agent would: can you find the right document and tell when its instructions apply? Edit the description, heading or section summary that needs clarification.`

export const GRAPH_LAYOUT = `Default internal Markdown records live in .shift/history.db. Each chat writes its own letter. Record paths in the guide identify their logical names. An explicit project file source, or commit = true, stays file-backed. .shift/history.db stores letters and versioned project records for retained shifts. Copy the whole project with all writers stopped to transfer both stores and configured files.`

function editingRules(managed: boolean) {
  const mapped = managed ? ` For existing mapped documents use ${READ_TOOL}(path, numbered=true).` : ''
  return `Read stored records with ${RECORD_TOOL}(action="read", name="BOARD.md", numbered=true).${mapped} Select topics with section or sections. Batch files with reads. Use that revision in ${RECORD_TOOL}(action="replace", revision=…, lines="7-12", replacement=…). Count lines from 1 including blanks and both endpoints. Ignore revision and batch headers. Use "7" for one line or "all" for the whole text.

${LINE_ADVICE} Reusing old numbers with a new revision can overwrite or duplicate text. If you insert two lines above line 12, the old line 12 is now 14. For one save, put disjoint ranges from the same original text in edits. Alternatively, edit unique leaf sections with replacement or append. Internal records accept a unique find. Use revision="new" for a missing record. After a conflict reread the whole item and reassess.

Batch replace with targets=[{name,revision,edits},{path,revision,lines,replacement}]. Group edits per target. Check each result.

For a draft use checkout, edit the returned file, then apply with its revision. Recover with drafts or remove with discard. Import validates all candidate records before adopting them together. To retire current knowledge, move any loose original first, then delete at its revision. Edit file-backed records directly.`
}
const DOC_FORMAT = `Managed documentation. Follow the knowledge rules in \`${SHIFT_FILE}\`. Give each mapped document a frontmatter description saying when to open it. Group topics under ## headings. ${SECTION_SUMMARIES}

Update the relevant passage when behavior changes. Verify commands and limits. Where enabled, pass all changed paths to ${MENTIONS_TOOL} in one files array. Keep pins (> [!IMPORTANT]) brief and essential. Shift generates the map and any enabled table of contents. Leave both to Shift. Use ${SETUP_TOOL} for missing summaries and the records section for detailed writing guidance. If the user requests a switch to Shadow Docs with cleanup, preview sft shadow-import --clean and review the plan before applying it with --revision.`

function recordGuide(managed: boolean | 'shadow') {
  return [
    '## What goes where',
    GRAPH_LAYOUT,
    editingRules(!!managed),
    `Write the next step in the letter. ${TASK_TRACKING}`,
    BOARD_RULES,
    OWNER_RULES,
    OWNER_LEGACY,
    GLOSSARY_RULES,
    KNOWLEDGE_RULES,
    MECHANISM_RULES,
    ...(managed === 'shadow' ? [SHADOW_DOCS] : managed ? [SHIFT_RULES, DOC_WRITING] : [NATIVE_DOCS]),
  ].join('\n\n')
}
export const GUIDE_RECORDS = recordGuide(true)
const LETTER_FORMAT = `Check the board and update affected records. Write ${LETTER} with four nonempty sections under ## headings. Write "none" where empty.
${described(LETTER_SECTIONS, {
  'Where I am': `open with 2–3 short sentences in one paragraph (up to ${ABOUT_MAX} characters) describing the work, evidence and current state. It becomes the history description`,
  Next: `include the case ID if applicable, ${NEXT_CONTENT}`,
  Unverified: 'what still needs evidence',
  Hold: 'details and constraints to keep through the shift',
})}

Start fresh this stretch. Use shift_record(action="list", name="letter.md") for the revision, then replace with lines="all". Reuse the receipt revision and update changed sections with edits. Check all four before shifting. On conflict reread and reconcile. Edit file-backed letters directly.`
function letterRules(level: SupportLevel) {
  if (level === 1)
    return `${LETTER_FORMAT}

${MEMORY_ONLY}`
  if (level === 2)
    return `${LETTER_FORMAT}

Call shift with the letter path, after and review. ${REVIEW_DESCRIPTION} ${WAIT_ONLY}`
  return `${LETTER_FORMAT}

Call shift with the letter path, after and review. ${REVIEW_DESCRIPTION} Choose continue for autonomous work and wait for the user's input.`
}
const LETTER_RULES = letterRules(3)
function flow(level: SupportLevel) {
  if (level === 1)
    return `## Working memory

${letterRules(level)}

Check Next against the current board and the user's request after a reset. Use shift_history to inspect existing saved shifts.`
  return `## How to shift

${REVIEW_OWNER}

${letterRules(level)} After acceptance end the turn with ${level === 2 ? 'your complete answer to the user' : 'one line for continue, or your complete answer to the user for wait'}. If refused, correct the named record and call again. Shift checks the board, user rules, glossary, knowledge, settings, letter and recorded progress. Read the restored letter with the board and current project records. When the letter names a case, read its current card with sft case show ID --json.

List saved shifts with shift_history. For an older page, pass the oldest listed ID as before. Use its stable IDs to read a record, compare any pair, export or delete a completed entry. Search saved records locally with action="search" and query. The history window retains [history] full + brief shifts. Completed shifts supply the earlier descriptions and full letters, in that order. Continue from the current letter, delivered last. Read any retained letter by ID. An explicit wait expires after a full window of later completions. Pending shifts remain protected. For a missed restore use action="take" once with the offered ID. Check Next against the current board and the user's request. The original chat keeps its wait.`
}
export const GUIDE_FLOW = flow(3)
export const GUIDE = `${GUIDE_FLOW.trimEnd()}\n\n${GUIDE_RECORDS}\n\n${UPGRADE_GUIDE}`

export const GUIDES: Record<(typeof GUIDE_SECTIONS)[number], string> = {
  board: BOARD_RULES,
  user: OWNER_RULES,
  glossary: GLOSSARY_RULES,
  knowledge: KNOWLEDGE_RULES,
  mechanism: MECHANISM_RULES,
  docs: DOC_FORMAT,
  editing: editingRules(true),
  letter: LETTER_RULES,
  flow: GUIDE_FLOW,
  records: GUIDE_RECORDS,
  migration: UPGRADE_GUIDE,
}

// Upgrade steps refer to literal destinations even when a configured source lives elsewhere.
export function guideFor(
  section: (typeof GUIDE_SECTIONS)[number] | undefined,
  managed: boolean | 'shadow',
  files?: Settings['files'],
  level: SupportLevel = 3,
): string {
  const migration = UPGRADE_GUIDE
  if (section === 'migration') return migration
  const place = (text: string) => (files ? atPlaces(text, files) : text)
  if (section === 'letter') return place(letterRules(level))
  if (section === 'flow') return place(flow(level))
  if (!section) return [place(flow(level).trimEnd()), place(recordGuide(managed)), migration].join('\n\n')
  if (managed === 'shadow') {
    if (section === 'docs') return place(SHADOW_DOCS)
    if (section === 'records') return place(recordGuide(managed))
  }
  if (!managed) {
    if (section === 'docs') return place(NATIVE_DOCS)
    if (section === 'editing') return place(editingRules(false))
    if (section === 'records') return place(recordGuide(false))
  }
  return place(GUIDES[section])
}
