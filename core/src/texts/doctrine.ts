import {
  ABOUT_MAX,
  atPlaces,
  GUIDE_TOOL,
  LETTER_SECTIONS,
  MENTIONS_TOOL,
  MOD,
  OUTLINE_TOOL,
  READ_TOOL,
  RECORD_TOOL,
  SETUP_TOOL,
} from '../layout'
import type { Placement, Settings } from '../project/settings'
import type { SupportLevel } from '../types'
import { ADDRESS_ADVICE, knowledgePlacement } from './prompts'
import {
  BOARD_FORMAT,
  GLOSSARY_FORMAT,
  KNOWLEDGE_FORMAT,
  MAIN_SHIFT,
  MECHANISM_FORMAT,
  MEMORY_ONLY,
  shiftCycle,
  shiftTerms,
  WAIT_ONLY,
} from './terms'
import { type GUIDE_SECTIONS, LINE_ADVICE, REVIEW_DESCRIPTION } from './tools'
import { UPGRADE_GUIDE } from './upgrade-guide'
import { builtInRules } from './user'

export const OWNER_FORMAT = `Quote wording that determines a rule. Keep built-in rules and Shift defaults out. Group "- <rule>" bullets under ## headings. On the next line write Permanent, Permanent main, Permanent worker or Until <observable outcome>. Optionally prefix that line with [tasks ID, ID] · to link cases. Case closure expires a rule only if its condition names that closure. Preserve recipients and convert legacy rules in full on edit. No dates. Write "none" when empty.`
const SECTION_SUMMARIES = `When you create or edit a \`##\` section in an active mapped document or a local runbook or experience file, put a one-line summary on the next nonblank line after the heading. Use \`<!-- shift:summary Read before changing delivery during a shift. -->\` and say when to open the section. When revising a section, check the summary against the finished text and update it if the meaning changed. When a section matches your situation, open it with \`${READ_TOOL}\` before acting.`
const NEXT_CONTENT = 'the current result, the next concrete action and how to tell when it is complete'

const SHADOW_START = `### Read from the Shadow Docs map

The map lists files with numbers and headings with short codes. Indentation shows which topics belong together. The address uses just the number and the code printed beside the heading you want. Do not concatenate parent codes. ${ADDRESS_ADVICE}

If part of the map was folded to save space, use ${OUTLINE_TOOL}(path="./") to browse folders before deciding the answer is missing. If a short address no longer works, look up the current one or use the path and title. For repeated headings you can specify a full heading path, for example section="Example → Checks". Use file paths in shared documents: another checkout may have different numbers.

### Leave a better route when the heading is not enough

Ask yourself what words you searched for that were missing from the map. A private hint gives the reader those words and a reason to open the passage. If the answer changed tomorrow, would the hint still lead you to the right place?

A file description says what the file covers and when to open it. For a section, give a missing search term and what to check there. Keep each hint useful on its own. Leave the answer in the source. If two passages are easy to find but their connection is easy to miss, consider a shared annotation even if you changed no files.

- Skip hints when the headings already give a clear route. Keep helpful words from an existing hint. Never edit the generated map or add Shift markup to project files.
- Example: check the passage and its prior hint with ${RECORD_TOOL}(action="prepare", path="docs/example.md", sections=["Checks"]). Include related headings together, including nested ones. Omit sections to prepare the file description.
- Save with action="annotate", the same path, section="Checks" in this example, the returned h- revision and your hint as replacement. For several hints on a file, prepare and save them together. Ordinary reads and save receipts do not authorize a new hint.
- After editing a mapped file, inspect pending hints or prepare known targets directly. Keep useful terms from prior hints. Prepare again after a conflict. Shift checks for changes regardless of how you read a file. If a hint is flagged, compare it with the current source before relying on it. A notice calls for judgment, not a mandatory rewrite.

A hint points to a passage. If every task needs the exact wording of a rule, action="pin" can put the passage itself on the map. For a long log, action="selective" can limit the headings shown at startup. Before either action, creating virtual sections or reviewing ambiguous matches, open ${GUIDE_TOOL}(section="docs"). Use line edits for MDX and plain text.`

const SHARED_MARKS = `### Shared marks

Example: ${RECORD_TOOL}(action="prepare", annotation="new", places=[{path:"docs/setup.md",lines:"8-9"}]). Check the preview. Repeat the same fields with action="annotate" and its n- revision. Omit places for a text-only note in replacement. Give an existing ID such as "#42" instead of "new" to add places or revise the shared question. A place takes name for knowledge or path for a project file. Optionally select lines, a full section path, a code symbol or JSON pointer. A whole file may be binary.

When one place changes, review its relationship to the other places. To replace or recheck a place, prepare with its one-based number in detach, the new selection in places and the revision from ${READ_TOOL}(annotation="#42"). For removal omit the new selection. Keep the ID on save and use the preview revision. To delete the entire mark use action="delete", annotation and its read revision.`

const SHADOW_DOCS = `## Advanced Shadow Docs operations

Shift checks files during use without a background watcher. Use ${OUTLINE_TOOL} to locate headings hidden by the startup budget.

Use ${READ_TOOL}(reads=[{id:"125b"},{name:"board"},{path:"docs/auth.md",numbered:true}]) to mix addresses, records and paths. With ids or reads, set partial=true to keep successful reads if another fails.

### Check changed documents

With the workspace CLI, run sft docs check for local links, heading paths and fences. Inspect stale contents lists with sft shadow-toc. Review the preview before applying a revision. Use sft docs review --json to find pending hints. Leave sft docs confirm to manual review. Never use it to bypass a failed preparation.

### Prepare nested hints, virtual sections and pins

For related hints, name every target in one ${RECORD_TOOL}(action="prepare", path="docs/auth.md", sections=["Users", "Users → Refresh"]). A parent covers its children but need not show their hints. Listing both returns the shared text once and reports both hints. For a file description omit sections and check the whole file, including previousDescription if present.

Before replacing a hint, check its current wording or unverified text against the source. Keep search terms that still help. If a later target is fully covered by the current preparation and only its hint details are missing, use ${RECORD_TOOL}(action="inspect", path="docs/auth.md", sections=["Users → Refresh"]). Save related hints together with the original h-, not the inspection revision. Prepare again after a save, change or conflict, or if the source or necessary context is missing. Ordinary reads and save receipts do not authorize new hints.

Do not read a large file just because it folded. Skip low-value hints. For oversized sections choose smaller headings with ${OUTLINE_TOOL}. Use allowLarge=true only if you need the full parent to check nested hints or pins. It does not raise write limits.

- If the path alone tells too little, prepare the whole file, then use ${RECORD_TOOL}(action="annotate", path="docs/auth.md", revision=…, replacement="Check token expiry and session renewal before changing sign-in.").
- For a heading, add section="Users → Refresh" and a specific replacement such as "Session ends on retry? Check token renewal and reuse."
- For an unheaded passage, prepare the file. Use annotate with a unique section="Retry rules", lines="7-12" and a short replacement. This creates a virtual section without changing the file. Plain text has no automatic headings. Use line edits for plain text and MDX.
- For a changelog with many identical headings, choose a few unique paths or virtual titles with ${RECORD_TOOL}(action="selective", path="docs/changes.md", revision=…, sections=["Upgrade steps"]). Inspect that file first. The startup map reports how many sections are hidden. Use action="automatic" with path and revision to reset.
- For a rule needed on every task, use ${RECORD_TOOL}(action="pin", path="docs/auth.md", revision=…, section="Token safety", lines="7-8"). Choose a unique title and current lines. Shift quotes the verified source. Pins survive selection but the startup budget still applies.

Use inspect with sections to see those hints and the total review count. For several files pass targets=[{path,sections},…]. Omit sections for all pending hints. A single inspect with details=true includes earlier versions. For several documents, use ${RECORD_TOOL}(action="prepare", targets=[{path:"docs/auth.md"},…]). Save hints together with action="annotate", targets=[{path,revision,hints:[{replacement:"…"},{section:"Users → Refresh",replacement:"…"}]},…]. Each file saves once. Check every result and prepare again on conflict.

### Review a Managed migration

When the user requests cleanup, preview sft shadow-cleanup for previously imported Markdown. In Managed mode, sft shadow-import --clean also imports hints and switches the roots. Check the plan before applying it with --revision. Read the remaining markup in context. Keep public guidance, navigation and metadata that readers or other tools need. Move only private advice to verified hints. Never confirm a batch of changed sections without checking the source.

### Check changes

After editing the source, check pending hints with inspect or directly in prepare if you already know what to update. A file description needs review when the file changes. A section or virtual passage can stay verified when it moves and its text and context still match. If a hint needs review, open ${OUTLINE_TOOL} and compare any candidate with the current numbered source. Never assume a similar passage is the same one. An unverified virtual section cannot be read by name.

If text matches but dependencies changed, check the surrounding structure and any referenced definitions. For example, [steps] can point to ci.md instead of local.md without changing the paragraph. A returned definition is context, not permission to edit that range. If you cannot verify the destination, do not repeat the old claim.

Prepare the current source to annotate or pin it again. An inspection revision suffices to clear a description or summary with an empty replacement. For a removed heading, use its exact title from review. To delete a virtual section, use annotate with its title, lines="remove" and an empty replacement. For source edits use the revision from ${READ_TOOL}(path, numbered=true). ${LINE_ADVICE}`

const NATIVE_DOCS = 'Native documentation. Follow project conventions. Update shared docs with code. Keep them usable without Shift.'

const FIND_KNOWLEDGE = `## When you start or return to a task

The records after this introduction belong to the project. Use what is already in front of you. You do not need to read every file or request this guide before starting. On an upgrade notice or a request to migrate an existing project, open ${GUIDE_TOOL}(section="migration") before making changes.

- \`decisions\` holds project-wide user rules. Follow the rules for your role. Revise changed rules in place. Read it in full before editing: the startup copy can be filtered. Remove expired rules and empty groups without asking. Keep case-specific decisions and evidence on the card. On closure preserve lasting rules here. ${OWNER_FORMAT}
- \`glossary\` explains what words mean here. If a familiar term has several possible meanings, check the agreed definition before choosing. Record a new project meaning when it is settled, not every technical term you encounter. ${GLOSSARY_FORMAT}
- \`map\` is an index of documents and reusable knowledge, not a list of everything you must read. Start with the symptom or decision in the request. Look at headings, the hints beside them and related topics marked ↳. A hint tells you where to look; open the source to find out what is true.
- \`board\` holds shared goals and current focus. Use ${READ_TOOL}(name="board") unless supplied. ${BOARD_FORMAT} Your next private step belongs in your letter, not on the shared board.

### Open the part you need

Use ${READ_TOOL} with a name from the map. A Shift name is not a file path. Examples in this introduction illustrate how to use Shift, not facts about this project. Get real names and headings from the map and check the project's own sources before acting.

**Example:** ${READ_TOOL}(name="runbook:example", section="Checks") opens one topic and its children. Omit section for the whole record.

Read project files with any suitable tool. Use ${READ_TOOL} for Shift records. An ordinary read can warn you that the sources behind an explanation have changed. A numbered read is for editing, not for checking those warnings. If a procedure looks relevant, check its prerequisites against your situation before following it. If the map has no useful lead, search the project normally.

The startup copy stays in the conversation. Later changes arrive as notices. If a relevant record changed, read its current version. Use ${READ_TOOL}(name="map") for changed entries since startup or the last refresh. Use missing="docs/" for unseen details in a folder, missing="*" for all gaps, or full=true for the entire map. Read #42 with ${READ_TOOL}(annotation="#42") and list marks with annotation="annotations". ${GUIDE_TOOL}() returns these instructions for your current settings and access level, not your project data.`

const MAPPED_START = `**Example: a mapped document.** Open a section by path with ${READ_TOOL}(path="docs/example.md", section="Checks"). ${OUTLINE_TOOL}(path="docs/example.md") shows the headings and line numbers. If a title occurs twice, read a unique parent section or the whole file. To edit with ${RECORD_TOOL}, use path instead of name and the revision from ${READ_TOOL}(path="docs/example.md", numbered=true).

Update shared documentation when you change behavior. Keep it useful in a fresh checkout without Shift. Pass changed paths together to find pages that mention those filenames, for example ${MENTIONS_TOOL}(files=["src/a.ts", "src/b.ts"]). Also check the page that explains the behavior, even if it never names a source file.`

const CHOOSE_KNOWLEDGE = `## When you learn something worth keeping

A shared annotation can start as a note or highlight. Connect places under one #ID when readers could miss why they matter together. If useful, add one line saying what to notice or compare. Keep different reasons separate even if they share a passage. Use ${GUIDE_TOOL}(section="docs") before editing marks.

Ask yourself: “If I came back tomorrow without this conversation, what would I have to work out again?” Save that, not a transcript of what you tried. Keep a fact in one place. Follow project conventions. When documenting behavior, give the conditions, action and observable result. Put exceptions beside the rule. Correct the source if it is wrong; a hint pointing at a wrong answer is not a fix.

**Example: investigating an unfamiliar error.** You found a cause that was not obvious from the symptom and verified a fix. Think about what took the effort. What would save you that work next time?

- **Experience — what could mislead me?** If finding the cause was the hard part, put the symptom in the topic title or summary so you can find it again. Record when it occurs, how you identified the cause and the remedy you verified. Say how to tell this case from similar failures. The next time you see the symptom, you can check whether the diagnosis fits instead of repeating the investigation.
- **Runbook — how do I do this safely?** If the hard part was getting several steps right, give the starting conditions, the steps in order and what success looks like. Include any checks that determine whether to proceed, stop or undo a step.
- **Mechanism — why does the system behave this way?** If tracing the behavior across files was the hard part, explain where to start reading, how the parts interact and what must hold for the explanation to apply. Give a check someone else can repeat and the result they should see.

Choose the most useful form. Do not create three records for one finding. If the existing guide already explains the issue, you may only need to improve its wording or the route to it. Keep one-offs on the case, hypotheses in your letter’s Unverified section and private details local. Correct stale advice when you use it.`

const SAVE_KNOWLEDGE = `### Read, change and check the result

1. Read the current record. For example, ${READ_TOOL}(name="experience:example", numbered=true) gives you line numbers and the revision identifying the text you saw. Never infer a revision from the map.
2. Change only the passage that needs it. Keep useful terms and exceptions. Recheck affected examples, headings and summaries if meaning changes. Example: ${RECORD_TOOL}(action="replace", name="experience:example", revision=…, lines="7", replacement="Check the conditions before applying the fix."). Substitute the real name, revision, line number and verified advice. Lines start at 1; a revision or result header is not part of the text.
3. Look for the saved name and new revision. On conflict reread the whole item and reconcile the other change. After a save that moves lines, read the numbered text again. Do not reuse old line numbers with a newer revision. If Shift reports that a record is file-backed, edit its source file instead.

For a genuinely missing record, use revision="new", lines="all" and the complete text. For multiple edits to one record, use disjoint line ranges from the same numbered read in edits. Before changing several records with targets, using drafts, importing or deleting records, open ${GUIDE_TOOL}(section="editing").

${KNOWLEDGE_FORMAT}

### Check an explanation against the code

With Shadow Code, saving a mechanism and verifying it are separate steps. ${MECHANISM_FORMAT}

After saving, inspect the record. Example: ${RECORD_TOOL}(action="inspect", name="mechanism:example"). Compare the full explanation with the current sources and perform its check. Only if it holds, confirm with action="confirm", the same name and the exact revision from that inspection. Keep its prefix: the token differs for a mechanism with bound sources. If the evidence changed, inspect and verify again.

With the optional CLI, use sft link --help for topic links. sft sources PATH shows claims tied to a changed source. Use sft source --help to bind an explanation to the code that supports it. Reserve "focus":true for up to three precise starting points. A changed binding asks for a review; it does not mean the explanation is false. An unchanged binding does not prove it is still true.`

const TRACK_WORK = `## Before you move on

Check the result against the request. Can the next reader find the corrected instruction and tell when it applies? If your change invalidated an old warning, correct or remove it. Update the board if the shared focus changed. If you only used existing knowledge and it still holds, there is nothing to rewrite.

### If the project uses cases and ideas

An idea is a possibility to explore later. Use sft idea. A case tracks a piece of work, its acceptance criteria, decisions and verified result. Check cases.language with sft settings --json. Use sft case list, then sft case show ID --json. Save at the current revision. Use sft web --no-open for a workspace URL. Run sft for the command map or sft case edit --help for examples. Shift works without the CLI or a case.`

export const LETTER_FORMAT = `Use four ## headings. Write "none" for empty sections.

- **${LETTER_SECTIONS[0]}:** open with 2–3 short sentences on results and evidence in one paragraph (up to ${ABOUT_MAX} characters). This becomes the history description.
- **${LETTER_SECTIONS[1]}:** ${NEXT_CONTENT}, with the case ID if applicable.
- **${LETTER_SECTIONS[2]}:** what is still a hypothesis or has not been checked.
- **${LETTER_SECTIONS[3]}:** constraints or details you cannot afford to lose.

If needed, get the revision with ${RECORD_TOOL}(action="list", name="letter"). Save with ${RECORD_TOOL}(action="replace", name="letter", revision=…, lines="all", replacement=…). Use revision="new" for a missing internal letter. On conflict reread and reconcile. Edit file-backed letters directly.`

function continueWork(level: SupportLevel) {
  const instructions =
    level === 1
      ? MEMORY_ONLY
      : `${shiftCycle(level)}

Preparation is a checklist, not the shift itself. Check what you learned even if you changed no documents. Use review="updated" if you changed the reviewed material during this stretch, otherwise "no_changes_needed". Editing only the letter does not count.

Example: if a shift is due, you corrected a procedure and you need the user to choose what happens next, save the letter, then call shift(after="wait", review="updated") alone. If refused, resolve the reported issue before trying again. After acceptance, send ${level === 2 ? 'your complete reply' : 'one line for continue or your complete reply for wait'} without further tool calls.

If asked to resume a specific shift, use only its matching letter. If it is missing, report the problem and stop automatic work.`
  return `## When the task outlasts this conversation

${level === 1 ? '' : MAIN_SHIFT + ' '}Workers and subagents keep a filtered map and limited Shift tools on resume. Subagents are read-only in Shift. Check what a helper reports before acting on it.

Keep a short working letter when it would be hard to reconstruct your next step. Write it for yourself, assuming you will not have the conversation.

${LETTER_FORMAT}

${instructions}

On return, check Next against the board, the latest user request and the actual result of the previous step. Example: if the letter calls for an action that may already have succeeded, verify the outcome before doing it again. Use shift_history to list saved shifts. Open ${GUIDE_TOOL}(section="flow") for a missed restore or before searching, comparing, exporting or deleting saved shifts.`
}

export function doctrineBody(mode: boolean | 'shadow', knowledge: Placement = 'local', level: SupportLevel = 3): string {
  const shadow = mode === 'shadow'
  const docs = shadow
    ? `${MAPPED_START}\n\n${SHADOW_START}`
    : mode
      ? `${MAPPED_START}\n\nIn Managed docs, write a frontmatter description and a \`<!-- shift:summary When to open. -->\` line below each ## heading. Keep the generated map and table of contents out of your edits. Open ${GUIDE_TOOL}(section="docs") before pinning passages or changing contents lists.`
      : NATIVE_DOCS
  return `# Shift

${builtInRules.main[level]}

${shiftTerms(shadow)}

${FIND_KNOWLEDGE}

${docs}

${CHOOSE_KNOWLEDGE}

${knowledgePlacement(knowledge)}

${SAVE_KNOWLEDGE}

${TRACK_WORK}

${continueWork(level)}`
}

// In a tag that names the mod: the agent tells this section from the owner's own instructions.
export function doctrine(body: string): string {
  return `<${MOD} note="how the ${MOD} mod works: records and when to shift">
${body}
</${MOD}>`
}

export const GRAPH_LAYOUT = `Default internal Markdown records live in the SQLite archive at .shift/history.db. Each chat writes its own letter. Use Shift names for records, paths for project documents. An explicit project file source, or commit = true, stays file-backed. .shift/history.db stores letters and versioned project records for retained shifts. Copy the whole project with all writers stopped to transfer both stores and configured files.`

function editingRules(managed: boolean) {
  const mapped = managed ? ` For existing mapped documents use ${READ_TOOL}(path, numbered=true).` : ''
  return `For several changes to one record, use edits with disjoint ranges such as lines="7-12" and lines="15-16" from the same original text. Alternatively, edit unique leaf sections with replacement or append. Internal records also accept a unique find outside edits.${mapped}

${LINE_ADVICE} If you insert two lines above line 12, the old line 12 is now 14.

Batch replace with targets=[{name,revision,edits},{path,revision,lines,replacement}]. Group edits per target. Check each result.

For a draft use checkout, edit the returned file, then apply with its revision. Recover with drafts or remove with discard. Import validates all candidate records before adopting them together. To retire current knowledge, move any loose original first, then delete at its revision. Edit file-backed records directly. For a project upgrade, check ${GUIDE_TOOL}(section="migration") before importing loose records.

Use about to distinguish nearby records. Put the task or symptom in the ## title or summary so readers can find it without seeing ### entries. In experience name the clue that distinguishes this cause. Put stop conditions before the relevant runbook step. For a mechanism, test a condition that changes the outcome.`
}
const DOC_FORMAT = `Managed documentation. Follow the knowledge rules in \`map\`. Give each mapped document a frontmatter description saying when to open it. Group topics under ## headings. ${SECTION_SUMMARIES}

Update the relevant passage when behavior changes. Verify commands and limits. Where enabled, pass all changed paths to ${MENTIONS_TOOL} in one files array. A > [!IMPORTANT] block in the document appears on every startup map. Keep pins brief and essential. Check max_pinned warnings. Shift generates the map and any enabled table of contents. Leave both to Shift. Use ${SETUP_TOOL} for missing summaries. With toc enabled, reread changed files after Shift updates their contents lists. Mark superseded references archived: true and explain when to consult them. Use ${OUTLINE_TOOL} to browse their headings. If the user requests a switch to Shadow Docs with cleanup, preview sft shadow-import --clean and review the plan before applying it with --revision.`

export function preparedLetter(level: 2 | 3) {
  const mode = level === 2 ? WAIT_ONLY : "Choose continue for autonomous work and wait for the user's input."
  return `${LETTER_FORMAT}

Shift uses this working letter. Call shift alone with after and review. ${REVIEW_DESCRIPTION} ${mode} After acceptance send ${level === 2 ? 'your complete answer' : 'one line for continue or your complete answer for wait'} immediately, without further tools.`
}
function flow(level: SupportLevel) {
  return `## Recovery and saved shifts

${level === 1 ? `${MEMORY_ONLY}\n\n` : ''}For a missed restore use shift_history(action="take", id=…) once with the offered ID. The original chat keeps its wait. Check the restored letter against the current board and the latest request. When it names a case, check sft case show ID --json. Use only the requested letter. If it is missing, report that and stop automatic work.

List saved shifts with shift_history. Pass the oldest listed ID as before for an older page. Use action="search" with query to search records locally. Use action="read" with id for a retained letter or add name for another record. Compare with action="compare", id and other. Use action="export" or action="delete" with id for a completed shift.

The history window retains [history] full + brief shifts. Completed shifts supply the earlier descriptions and full letters, in that order. An explicit wait expires after a full window of later completions. Pending shifts remain protected.`
}

// Upgrade steps refer to literal destinations even when a configured source lives elsewhere.
export function guideFor(
  section: (typeof GUIDE_SECTIONS)[number],
  managed: boolean | 'shadow',
  files?: Settings['files'],
  level: SupportLevel = 3,
): string {
  if (section === 'migration') return UPGRADE_GUIDE
  const place = (text: string) => (files ? atPlaces(text, files) : text)
  if (section === 'flow') return place(flow(level))
  if (section === 'editing') return place(editingRules(!!managed))
  return place(managed === 'shadow' ? SHADOW_DOCS : managed ? DOC_FORMAT : NATIVE_DOCS) + '\n\n' + SHARED_MARKS
}
