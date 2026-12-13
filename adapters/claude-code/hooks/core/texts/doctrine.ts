// Generated from core/src by scripts/sync-core.ts — edit the source, not this copy.
import { TOC_END, TOC_START } from '../docs'
import {
  ABOUT_MAX,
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
  OWNER_MAX_LINES,
  READ_TOOL,
  RECORD_TOOL,
  SETUP_TOOL,
  SHIFT_FILE,
  TOOL,
} from '../layout'
import { type GUIDE_SECTIONS, REVIEW_DESCRIPTION } from './tools'
import { UPGRADE_GUIDE } from './upgrade-guide'

// A list of sections in their order, each with what goes in it: a section without its text does not compile.
function described<Name extends string>(names: readonly Name[], texts: Record<Name, string>): string {
  return names.map((name, at) => `- "${name}" — ${texts[name]}${at === names.length - 1 ? '.' : ';'}`).join('\n')
}

const BOARD_RULES = `The board is a state, not a diary:
- lines are rewritten in place, nothing new is appended on top of the old;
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

When revising an older board, read its Decisions and Dead ends. Keep an active constraint in Current focus. Preserve durable design in the appropriate document and reusable lessons according to the project's knowledge rules. Keep owner policy in the owner record. Earlier boards remain available in saved shifts.`

const REVIEW_OWNER =
  'Before shifting and when a decision changes, review only the owner rules affected by the work or decision. Remove a rule whose stated condition has clearly been met. When the owner revises a decision, edit the existing rule in place. Ask the owner about an uncertain rule when the answer would change what you do.'
const TASK_TRACKING =
  'Track cases and ideas in Shift with the sft CLI. Check cases.language with sft settings --json. Find work with sft case list, read sft case show ID --json, then update the card with its current revision and record the verified result. Use sft idea for thoughts before committing to work. For one list item use sft case item or sft idea item. Writes return a short receipt. Request --json only when you need the full result. Run sft for the command map and sft case edit --help for flags and examples.'
const OWNER_PLACEMENT = `\`${OWNER}\` holds project-wide owner rules. Keep decisions and evidence specific to a case on its Shift card.`
const OWNER_FORMAT =
  'Write each rule as a bullet followed by Permanent or Until <observable outcome>. Permanent defaults to all. Keep one recipient per group of permanent rules. Repeat Permanent main or Permanent worker on each rule in a targeted group. Read the complete owner record before editing it, since the session copy omits rules for the other role. The optional prefix [tasks ID] · or [tasks ID, ID] · points to related cards.'
const CLOSE_CASE = `When closing a case, preserve any lasting project rule in \`${OWNER}\` and useful knowledge according to the project's documentation rules. Remove expired rules and empty groups without separate approval.`
const SECTION_SUMMARIES = `When you create or edit a \`##\` section in an active mapped document or a local knowledge file, put a one-line summary on the next nonblank line after the heading. Use \`<!-- shift:summary Read before changing delivery during a shift. -->\` and say when to open the section. When revising a section, check the summary against the finished text and update it if the meaning changed. When a section matches your situation, open it with \`${READ_TOOL}\` before acting.`
const NEXT_CONTENT = 'the known result so far, the next concrete action and how to tell when that action is complete'

const OWNER_RULES = `${OWNER_PLACEMENT}

Group rules under ## headings, up to ${OWNER_MAX_LINES} lines. Write "none" when empty. Quote wording that determines the rule. ${OWNER_FORMAT}

\`\`\`md
## Project tools
- Use the project launcher.
  Permanent

## Release policy
- Keep the preview private.
  Until the owner approves public access
\`\`\`

${CLOSE_CASE} ${REVIEW_OWNER}`

const OWNER_LEGACY = `A closed case settles an expiry condition when the rule names that closure. Keep an uncertain rule in force until it is clarified. Remove exact duplicates of standing instructions. Keep one-off requests in the letter or on the case card. An existing free-form record can cross its first shift and later shifts while it matches the latest saved OWNER. Convert the whole record on edit.`

const KNOWLEDGE_RULES = `Follow \`${SHIFT_FILE}\`. Keep knowledge local by default. For "project" use project docs. For "split" follow the owner's boundary. Keep private facts local. Store local knowledge under \`${KNOWLEDGE}/\`. Reuse a file for the same subject. Give each file frontmatter with kind and about, then ## topics with shift:summary hints.
- \`runbook-<subject>.md\` (kind: runbook) describes when to act, the steps and how to verify success. Include prerequisites and recovery where useful. For a ### task, give a command block or **Steps.**, then ${KINDS.runbook.join(' and ')} with the expected result.
- \`experience-<subject>.md\` (kind: experience) records a symptom or lesson. For a ### entry give ${KINDS.experience.join(' and ')}. Add limits or a source when useful. Keep shared project facts in documentation and terms in \`${GLOSSARY}\`.
Existing traps, lessons and facts appear under Experience. Preserve their fields on edit.

Use \`sft links\` and \`sft link --help\` to suggest either kind from documentation, or experience from a runbook. Link the closest unique ## heading. Keep private references out of shared Markdown. Read relevant linked topics with ${READ_TOOL} before acting.

No dates. Limit each file to ${KNOWLEDGE_MAX_LINES} lines. Fix or remove stale entries on use. Keep one copy of each lesson. Promote recurring checks to the procedure.`

const GLOSSARY_RULES = `\`${GLOSSARY}\` holds the project's own words, one article each — names, codes, abbreviations, terms that mean something particular here:

\`\`\`
## Stretch
Variants: stretches
Means: the work between two shifts.
Avoid: session
Where: the owner says «отрезок».
Unconfirmed: is a stretch ever longer than a session?
\`\`\`

Each field is one line. \`Means\` says what the thing is, not what it does, in one or two sentences; \`Avoid\` — words not to use for it, so one thing has one name; \`Variants\` and \`Where\` as needed. Labels are in English; the term and its meaning in the language the term lives in. Write an article as a term settles in the talk, not at a shift. A meaning you inferred and did not check with the owner carries \`Unconfirmed: <what to ask>\` — ask, then drop the line. Only this project's words; no general programming terms.`

const SHIFT_RULES = `\`${SHIFT_FILE}\` is how this project keeps its knowledge: rules written on the owner's word — where each kind of knowledge goes, how the documents are kept — and a map of the documents the mod writes between its markers. The map lists each document the settings name — a folder of them, or one such as \`AGENTS.md\` — with its \`description:\` (frontmatter: what is in the file and when to open it) and its \`##\` sections. With \`archived: true\` in its frontmatter, the entry shows its path, archive status, description and pins. Use \`${OUTLINE_TOOL}\` for its sections. A document without a description shows as such — give it one. A folder or a document of the settings with nothing to list is named in the map as \`no such folder\`, \`no documents\` or \`no such file\`: the project has no docs there, do not go searching. With \`[docs] dirs = []\` project documentation is off. Local knowledge topics remain in the map and can be read with \`${READ_TOOL}\`.

${SECTION_SUMMARIES}

A \`> [!IMPORTANT]\` block in one of those documents is pinned: the map shows it under its document with its section, so it is in front of you in every session without opening the document. Pin only what you would get wrong in any task without it, in a line or two; change it in the document, never in the map. Nothing is pinned until you pin it. Past \`[docs] max_pinned\` the map says so and still shows every block — unpin what is not needed in every task.

Those documents the mod keeps as you write them. After an Edit or a Write the map follows at once; with \`[docs] toc = true\` each document carries a toc between \`${TOC_START}\` and \`${TOC_END}\` under its \`# \` title, written by the mod from its \`##\` and \`###\` and the \`> \` line under a heading — never edit it by hand. The rest waits until the run is over, so a set of documents can be written in any order: with the next message the mod writes the tocs of the files you wrote — by any tool, a script's change is found by its file's stamp — and checks them, in one note — the tocs it wrote, so read such a file again before editing it, and the remarks: no description, a description or a file over the limits the settings set, a link to a document that is not there. The documents with remarks also come after a shift. Use \`${SETUP_TOOL}\` to list missing map summaries.`

export function doctrineBody(tools: readonly string[]): string {
  return `# Shift

Your records are your project memory. After a shift, use your letter to pick up where you left off.

Read \`${BOARD}\` at startup. Create it if missing. Keep goals and focus there, next steps in the letter. On return check Next against the current board. Record the outcome before moving on.

Follow \`${SHIFT_FILE}\`. Keep knowledge local by default. Open relevant sections and linked ↳ topics with ${READ_TOOL} before acting. Update docs alongside interface, workflow and design changes. Verify and fix stale guidance. ${tools.includes(MENTIONS_TOOL) ? `Check ${MENTIONS_TOOL} for other references. ` : ''}For new or revised ## sections in active docs and knowledge, maintain \`<!-- shift:summary When to open this section. -->\` below the heading.

Track cases and ideas with sft. Check cases.language with sft settings --json. Use sft case list, then sft case show ID --json. Record decisions and results at the current revision. Run sft for commands or sft case edit --help for examples.

\`${OWNER}\` holds project-wide owner rules. Read it in full before editing. This copy is filtered. Revise rules in place and remove expired rules when decisions change or cases close. Keep terms in \`${GLOSSARY}\`.

Use ${RECORD_TOOL} for internal records and configured paths for file-backed records. After any revision conflict reread the whole item and reassess the edit. Never just substitute a newer revision. Before unfamiliar edits use ${GUIDE_TOOL}(section="board") or select owner, glossary, knowledge, docs or editing.

Keep working until a hint unless the owner requests a shift. A soft hint allows a shift at a stage boundary. At the final hint shift now. Review affected docs, section summaries and owner rules, update records, write the letter and call ${TOOL} with review. For the format use ${GUIDE_TOOL}(section="letter").`
}

// In a tag that names the mod: the agent tells this section from the owner's own instructions.
export function doctrine(tools: readonly string[]): string {
  return `<${MOD} note="how the ${MOD} mod works: records and when to shift">
${doctrineBody(tools)}
</${MOD}>`
}

const DOC_WRITING = `When you change what someone using or maintaining the project needs to know, update the relevant document in the same change, before taking the next item. When you encounter stale guidance, check the implementation and correct it within the project's knowledge rules. Keep descriptions and headings accurate so you can find the details again after a shift.

1. Name the reader's question. If a message can arrive during a shift, for example, the reader needs to know whether the agent receives its letter before answering. Use the map to find the document that explains that behavior. Where enabled, use \`${MENTIONS_TOOL}\` to catch other documents naming a changed file. A document can explain the behavior without naming the file.
2. Rewrite the affected passage in place. Say what happens, under which conditions, and why the distinction matters. Put exact commands and limits with the interface they belong to. For example, attach a character limit to the specific field and file. Link other mentions to that passage. Create a document when a distinct topic has no home. Give it a short \`description:\` saying what question it answers and when to open it. For example: "Which message reaches the agent first. Read before changing delivery during a shift." Use \`##\` headings a reader can choose from the map, such as "Messages received during a shift". Verify any command, field name or limit you publish against its source.
3. Keep durable behavior in its document. Update Current focus when the change affects what other chats should do during this stage. For example, while two adapters still deliver messages in different orders, say which adapter needs the ordering check. Retire the line once both pass.
4. When the owner gives a decision, find earlier wording on the same subject. Name the scope (project, harness, task or field), fold refinements into the existing rule, and keep a quote where its wording matters. Recover an ambiguous reference from its source when possible. Ask if the evidence leaves two meanings that would lead to different actions.
5. When a design is superseded and its rationale is still useful, mark the reference \`archived: true\` and describe when to consult it. Keep current instructions in the active document. Read the resulting map entry as a new agent would: can you find the right document and tell when its instructions apply? Edit the description, heading or section summary that needs clarification.`

export const GRAPH_LAYOUT = `Default internal Markdown records live in .shift/history.db. Each chat writes its own letter. Record paths in the guide identify their logical names. An explicit project file source, or commit = true, stays file-backed. .shift/history.db stores letters and versioned project records for retained shifts. Copy the whole project with all writers stopped to transfer both stores and configured files.`

const EDITING_RULES = `Use ${RECORD_TOOL}(action="read", name="BOARD.md", numbered=true) for stored records. For existing mapped documents use ${READ_TOOL}(path, numbered=true). Keep the revision. Replace with ${RECORD_TOOL}(action="replace", revision=..., lines="7-12", replacement=...) and the same name or path. Supply only new Markdown. Lines start at 1 and include both ends. Use "7" for one line or "all" for the whole text. Internal records also accept a unique find instead of lines. Use revision="new" for a missing record. After a conflict reread the whole item and reassess the edit.

For a draft, use checkout on the record, edit its returned path and apply its revision. Recover interrupted edits with drafts or remove them with discard. Import validates all candidate records before adopting them together. To retire current knowledge, move any loose original first, then delete at its revision. Edit file-backed records directly.`

const DOC_FORMAT = `Follow the knowledge rules in \`${SHIFT_FILE}\`. Give each mapped document a frontmatter description saying when to open it. Group topics under ## headings. ${SECTION_SUMMARIES}

Update the relevant passage when behavior changes. Verify commands and limits. Use ${MENTIONS_TOOL} where enabled to check other references. Keep pins (> [!IMPORTANT]) brief and essential. Shift generates the map and any enabled table of contents. Leave both to Shift. Use ${SETUP_TOOL} for missing summaries and the records section for detailed writing guidance.`

export const GUIDE_RECORDS = [
  '## What goes where',
  GRAPH_LAYOUT,
  EDITING_RULES,
  `Write the next step in the letter. ${TASK_TRACKING}`,
  BOARD_RULES,
  OWNER_RULES,
  OWNER_LEGACY,
  GLOSSARY_RULES,
  KNOWLEDGE_RULES,
  SHIFT_RULES,
  DOC_WRITING,
].join('\n\n')

const LETTER_RULES = `Check the board and update affected records. Write ${LETTER} with four nonempty sections under ## headings. Write "none" where empty.
${described(LETTER_SECTIONS, {
  'Where I am': `open with 2–3 short sentences in one paragraph (up to ${ABOUT_MAX} characters) describing the work, evidence and current state. It becomes the history description`,
  Next: `include the case ID if applicable, ${NEXT_CONTENT}`,
  Unverified: 'what still needs evidence',
  Hold: 'details and constraints to keep through the shift',
})}

Use shift_record(action="list") for the revision, then shift_record(action="replace", name="letter.md", revision=..., lines="all", replacement=...) with the new letter. Use revision="new" if missing. On conflict reread and reconcile. Edit a file-backed letter directly.

Call shift with the letter path, after and review. ${REVIEW_DESCRIPTION} Choose continue for autonomous work and wait for the owner's input.`

export const GUIDE_FLOW = `## How to shift

${REVIEW_OWNER}

${LETTER_RULES} After acceptance end the turn with one line for continue, or your complete answer to the owner for wait. If refused, correct the named record and call again. Shift checks the board, owner rules, glossary, knowledge, settings, letter and recorded progress. Read the restored letter with the board and current project records. When the letter names a case, read its current card with sft case show ID --json.

List saved shifts with shift_history. For an older page, pass the oldest listed ID as before. Use its stable IDs to read a record, compare any pair, export or delete a completed entry. Search saved records locally with action="search" and query. The history window retains [history] full + brief shifts. Completed shifts supply the earlier descriptions and full letters, in that order. Continue from the current letter, delivered last. Read any retained letter by ID. Pending letters stay protected. To resume from a fresh chat use the unshift action.`

export const GUIDE = `${GUIDE_FLOW.trimEnd()}\n\n${GUIDE_RECORDS}\n\n${UPGRADE_GUIDE}`

export const GUIDES: Record<(typeof GUIDE_SECTIONS)[number], string> = {
  board: BOARD_RULES,
  owner: OWNER_RULES,
  glossary: GLOSSARY_RULES,
  knowledge: KNOWLEDGE_RULES,
  docs: DOC_FORMAT,
  editing: EDITING_RULES,
  letter: LETTER_RULES,
  flow: GUIDE_FLOW,
  records: GUIDE_RECORDS,
  migration: UPGRADE_GUIDE,
}
