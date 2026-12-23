import { TOC_END, TOC_START } from '../docs'
import {
  ABOUT_MAX,
  atPlaces,
  BOARD_MAX_LINES,
  BOARD_SECTIONS,
  GUIDE_TOOL,
  KINDS,
  KNOWLEDGE_MAX_LINES,
  LETTER_SECTIONS,
  MENTIONS_TOOL,
  MOD,
  OUTLINE_TOOL,
  READ_TOOL,
  RECORD_TOOL,
  SETUP_TOOL,
} from '../layout'
import type { Placement, Settings } from '../settings'
import type { SupportLevel } from '../types'
import { PREPARE_FIRST } from './preparation'
import { ADDRESS_ADVICE, knowledgePlacement } from './prompts'
import { MAIN_SHIFT, MEMORY_ONLY, SHADOW_OVERVIEW, shiftCycle, shiftTerms, termsGuide, WAIT_ONLY } from './terms'
import { type GUIDE_SECTIONS, LINE_ADVICE, REVIEW_DESCRIPTION } from './tools'
import { UPGRADE_GUIDE } from './upgrade-guide'
import { builtInRules } from './user'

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
const OWNER_PLACEMENT = `\`decisions\` holds project-wide user rules. Record what the user requires. Omit explanations of Shift defaults. Never copy built-in rules into this record. Keep case decisions and evidence on the card.`
const OWNER_FORMAT =
  'Read the full record before editing. The session copy is filtered. Follow each bullet with Permanent (all) or Until <observable outcome>. For targeted groups repeat Permanent main or Permanent worker per rule. Keep older mixed recipients unless explicitly changed. Optionally prefix that line with [tasks ID, ID] · to link cards.'
const CLOSE_CASE = `When closing a case, preserve any lasting project rule in \`decisions\` and useful knowledge according to the project's documentation rules. Remove expired rules and empty groups without separate approval.`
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

const OWNER_LEGACY = `A closed case settles an expiry condition when the rule names that closure. Keep an uncertain rule in force until it is clarified. Remove exact duplicates of standing instructions. Keep one-off requests in the letter or on the case card. An existing free-form record can cross its first shift and later shifts while it matches the latest saved decisions. Convert the whole record on edit.`

const KNOWLEDGE_RULES = `At first verification, record what you would otherwise rediscover. Update an existing topic first. Keep one-offs on the case, hypotheses in Unverified, private details local and terms in \`glossary\`.

Use one named record per subject with kind and about in frontmatter. No dates. Limit records to ${KNOWLEDGE_MAX_LINES} lines.
- runbook:<subject>: trigger, steps and outcome. Each ### task needs a command or **Steps.**, then ${KINDS.runbook.join(' and ')}.
- experience:<subject>: symptom and remedy. Each ### entry needs ${KINDS.experience.join(' and ')}. Preserve legacy formats.
- mechanism:<subject>: explain hard-to-trace code. Refine the same record as you learn more. See shift_guide(section="mechanism"). Keep it self-contained. No links to docs or section hints.

For runbook and experience use ## topics with shift:summary hints. Use sft link --help for links to mapped documents or from experience to a runbook. Correct stale knowledge on use. Bind claims to code with sft source --help. Explain your check. Use sft sources PATH... for dependents or --focus for starting points. Reserve "focus":true for up to three precise selections worth opening first.`

const MECHANISM_RULES = `Save yourself a second investigation. Read the existing mechanism first. If a step is unclear or you verify an exception, refine it in place and recheck it. Write a new one in your own words only for a distinct, hard-to-trace behavior that lacks a clear explanation.

Save mechanism:<subject> with kind: mechanism and about in frontmatter. Give it a # title and scope. Under ## Entry points use only bullets, one per key file:
- \`src/session.ts\` — resume checks for a pending letter

In ## Flow explain steps or components and what must hold, e.g. a lost letter retries until acknowledged. Under ## Verification give a check and expected result. No links or section hints.

Saving never confirms. Call shift_record(action="inspect", name=...) on the saved explanation. Review the full text against the sources and perform its check. If correct, use shift_record with action="confirm", the same name and the exact revision from inspect, including its prefix. On conflict reread, inspect and verify again. Edit file-backed Markdown directly and use the same two calls.

Use shift_read for warnings. Check sft sources PATH for evidence and dependents. Use sft source --help to bind selected code or settings. Set "focus":true on up to three precise sources worth opening first. Leave it out by default. Copy the returned inspection token exactly. Matching sources cannot prove behavior unchanged.`

const SHADOW_START = `### Read from the Shadow Docs map

The map lists files with numbers and headings with short codes. Indentation shows which topics belong together. The address uses just the number and the code printed beside the heading you want. Do not concatenate parent codes. ${ADDRESS_ADVICE}

If part of the map was folded to save space, use ${OUTLINE_TOOL}(path="./") to browse folders before deciding the answer is missing. If a short address no longer works, look up the current one or use the path and title. For repeated headings you can specify a full heading path, for example section="Example → Checks". Use file paths in shared documents: another checkout may have different numbers.

### Leave a better route when the heading is not enough

Ask yourself what words you searched for that were missing from the map. A private hint gives the reader those words and a reason to open the passage. If the answer changed tomorrow, would the hint still lead you to the right place?

Even if you changed no files, you may have needed two correct, easy-to-find passages to answer one question. If a reader could miss that connection, add the same symptom to the hints where it is missing. Say what each passage helps check. Each hint should still make sense on its own. Do not copy the conclusion or add hints just because you read two pages.

**Example (illustrative only).** A check passes on its own but fails in a group. You found the relevant conditions in one section and the procedure for reproducing the failure in another. Two possible hints: “Fails only in a group? Check which conditions differ” and “Fails only in a group? Find the steps to reproduce it”. Use the actual symptom and what you verified in each passage.

- Skip hints when the headings already give a clear route. Keep helpful words from an existing hint. Never edit the generated map or add Shift markup to project files.
- Example: check the passage and its prior hint with ${RECORD_TOOL}(action="prepare", path="docs/example.md", sections=["Checks"]). Include related headings together, including nested ones. Omit sections to prepare the file description.
- Save with action="annotate", the same path, section="Checks" in this example, the returned h- revision and your hint as replacement. For several hints on a file, prepare and save them together. Ordinary reads and save receipts do not authorize a new hint.
- Shift checks for changes during work, regardless of how you read a file. If a hint is flagged, compare it with the current source before relying on it. A notice calls for judgment, not a mandatory rewrite.

A hint points to a passage. If every task needs the exact wording of a rule, action="pin" can put the passage itself on the map. For a long log, action="selective" can limit the headings shown at startup. See ${GUIDE_TOOL}(section="docs") before using either. Use line edits for MDX and plain text.`

const SHADOW_DOCS = `## How Shadow Docs works

${SHADOW_OVERVIEW} Keep shared facts in the source so someone with a fresh checkout can follow them. Shift finds headings automatically. You supply the reason to open a particular passage.

### Find the answer

Shift checks files during use, without a background watcher. The startup map stays in the conversation as delivered. Changes arrive as notices. Read ${READ_TOOL}(name="map") for the current full map. Large outlines can fold to fit the startup budget. Open its outline to see what was left out.

${ADDRESS_ADVICE} Use ${OUTLINE_TOOL}(path="./") to browse folders or ${OUTLINE_TOOL}(path="docs/auth.md") for headings and line numbers. Read by path and a unique title or heading path such as Users → Refresh. Use paths in shared links because short addresses belong to this working tree.

Use ${READ_TOOL}(reads=[{id:"125b"},{name:"board"},{path:"docs/auth.md",numbered:true}]) to mix addresses, records and paths. Set partial=true to keep successful reads if another fails.

### Check changed documents

With the workspace CLI, run sft docs check for local links, heading paths and fences. Inspect stale contents lists with sft shadow-toc. Review the preview before applying a revision. Use sft docs review --json to find pending hints. Leave sft docs confirm to manual review. Never use it to bypass a failed preparation.

### Leave a useful route for the next shift

Update the document when behavior changes. Check related pages with ${MENTIONS_TOOL}(files=[...]) and verify links. If independent topics are hard to find together, propose separate pages. Keep generated files and unified references intact.

If the right section was hard to find, which words did you search for that were missing from the map? Once you have checked the answer, use those words in a hint. Skip it if the heading already suffices. Would the hint still lead here if the answer changed tomorrow? Leave changing values, causes and instructions in the source. After an edit, consider new reasons to open the section.

If two sections need to be read together but the connection is easy to miss, use the same symptom in both hints. Add it only where missing. Give each reader a reason to open that particular section, not a copy of the other section's conclusion.

For related hints, name every target in one ${RECORD_TOOL}(action="prepare", path="docs/auth.md", sections=["Users", "Users → Refresh"]). A parent covers its children but need not show their hints. Listing both returns the shared text once and reports both hints. For a file description omit sections and check the whole file, including previousDescription if present.

Before replacing a hint, check its current wording or unverified text against the source. Keep search terms that still help. If a later target is fully covered by the current preparation and only its hint details are missing, use ${RECORD_TOOL}(action="inspect", path="docs/auth.md", sections=["Users → Refresh"]). Save related hints together with the original h-, not the inspection revision. Prepare again after a save, change or conflict, or if the source or necessary context is missing. Ordinary reads and save receipts do not authorize new hints.

Do not read a large file just because it folded. Skip low-value hints. For oversized sections choose smaller headings with ${OUTLINE_TOOL}. Use allowLarge=true only if you need the full parent to check nested hints or pins. It does not raise write limits.

- If the path alone tells too little, prepare the whole file, then use ${RECORD_TOOL}(action="annotate", path="docs/auth.md", revision=…, replacement="Check token expiry and session renewal before changing sign-in.").
- For a heading, add section="Users → Refresh" and a specific replacement such as "Session ends on retry? Check token renewal and reuse."
- For an unheaded passage, prepare the file. Use annotate with a unique section="Retry rules", lines="7-12" and a short replacement. This creates a virtual section without changing the file. Plain text has no automatic headings. Use line edits for plain text and MDX.
- For a changelog with many identical headings, choose a few unique paths or virtual titles with ${RECORD_TOOL}(action="selective", path="docs/changes.md", revision=…, sections=["Upgrade steps"]). Inspect that file first. The startup map reports how many sections are hidden. Use action="automatic" with path and revision to reset.
- For a rule needed on every task, use ${RECORD_TOOL}(action="pin", path="docs/auth.md", revision=…, section="Token safety", lines="7-8"). Choose a unique title and current lines. Shift quotes the verified source. Pins survive selection but the startup budget still applies.

Inspect with sections for only those hints and the total review count. Omit sections for all pending hints. A single inspect with details=true includes earlier versions. For several documents, use ${RECORD_TOOL}(action="prepare", targets=[{path:"docs/auth.md"},…]). Save hints together with action="annotate", targets=[{path,revision,hints:[{replacement:"…"},{section:"Users → Refresh",replacement:"…"}]},…]. Each file saves once. Check every result and prepare again on conflict.

### Review a Managed migration

When the user requests cleanup, preview sft shadow-cleanup for previously imported Markdown. In Managed mode, sft shadow-import --clean also imports hints and switches the roots. Check the plan before applying it with --revision. Read the remaining markup in context. Keep public guidance, navigation and metadata that readers or other tools need. Move only private advice to verified hints. Never confirm a batch of changed sections without checking the source.

### Check changes

After editing the source, check pending hints with inspect or directly in prepare if you already know what to update. A file description needs review when the file changes. A section or virtual passage can stay verified when it moves and its text and context still match. If a hint needs review, open ${OUTLINE_TOOL} and compare any candidate with the current numbered source. Never assume a similar passage is the same one. An unverified virtual section cannot be read by name.

If text matches but dependencies changed, check the surrounding structure and any referenced definitions. For example, [steps] can point to ci.md instead of local.md without changing the paragraph. A returned definition is context, not permission to edit that range. If you cannot verify the destination, do not repeat the old claim.

Prepare the current source to annotate or pin it again. An inspection revision suffices to clear a description or summary with an empty replacement. For a removed heading, use its exact title from review. To delete a virtual section, use annotate with its title, lines="remove" and an empty replacement. For source edits use the revision from ${READ_TOOL}(path, numbered=true). ${LINE_ADVICE}`

const NATIVE_DOCS = 'Native documentation. Follow project conventions. Update shared docs with code. Keep them usable without Shift.'

const GLOSSARY_RULES = `Use \`glossary\` for project vocabulary and meanings agreed with the user. Leave built-in Shift terms in ${GUIDE_TOOL}(section="terms"). Skip general programming terms.

\`\`\`
## Depot
Variants: depots
Means: a warehouse that accepts returns.
Avoid: store
Where: returns reports
Unconfirmed: Do temporary collection points count?
\`\`\`

Write an article when a term comes up. Use one line per field. Means defines the term in one or two sentences. Add Variants for other spellings, Avoid for misleading names and Where for scope. Use English labels and the term's own language for its meaning. Flag an inferred meaning with Unconfirmed, ask the user and remove that line once confirmed.`

const SHIFT_RULES = `\`map\` is how this project keeps its knowledge: rules written on the user's word — where each kind of knowledge goes, how the documents are kept — and a map of the documents the mod writes between its markers. The map lists each document the settings name — a folder of them, or one such as \`AGENTS.md\` — with its \`description:\` (frontmatter: what is in the file and when to open it) and its \`##\` sections. With \`archived: true\` in its frontmatter, the entry shows its path, archive status, description and pins. Use \`${OUTLINE_TOOL}\` for its sections. A document without a description shows as such — give it one. A folder or a document of the settings with nothing to list is named in the map as \`no such folder\`, \`no documents\` or \`no such file\`: the project has no docs there, do not go searching. With \`[docs] dirs = []\` project documentation is off. Local knowledge topics remain in the map and can be read with \`${READ_TOOL}\`.

${SECTION_SUMMARIES}

A \`> [!IMPORTANT]\` block in one of those documents is pinned: the map shows it under its document with its section, so it is in front of you in every session without opening the document. Pin only what you would get wrong in any task without it, in a line or two; change it in the document, never in the map. Nothing is pinned until you pin it. Past \`[docs] max_pinned\` the map says so and still shows every block — unpin what is not needed in every task.

Those documents the mod keeps as you write them. After an Edit or a Write the map follows at once; with \`[docs] toc = true\` each document carries a toc between \`${TOC_START}\` and \`${TOC_END}\` under its \`# \` title, written by the mod from its \`##\` and \`###\` and the \`> \` line under a heading — never edit it by hand. The rest waits until the run is over, so a set of documents can be written in any order: with the next message the mod writes the tocs of the files you wrote — by any tool, a script's change is found by its file's stamp — and checks them, in one note — the tocs it wrote, so read such a file again before editing it, and the remarks: no description, a description or a file over the limits the settings set, a link to a document that is not there. The documents with remarks also come after a shift. Use \`${SETUP_TOOL}\` to list missing map summaries.`

const FIND_KNOWLEDGE = `## When you start or return to a task

The records after this introduction belong to the project. Use what is already in front of you. You do not need to read every file or request this guide before starting.

- \`decisions\` holds project-wide user rules. Follow the rules for your role. If the user changes a standing requirement, revise the existing rule rather than adding a conflicting one. Read it in full before editing: the startup copy can be filtered. Remove expired rules. Keep one-off requests out of it. See ${GUIDE_TOOL}(section="user").
- \`glossary\` explains what words mean here. If a familiar term has several possible meanings, check the agreed definition before choosing. Record a new project meaning when it is settled, not every technical term you encounter. See ${GUIDE_TOOL}(section="glossary").
- \`map\` is an index of documents and reusable knowledge, not a list of everything you must read. Start with the symptom or decision in the request. Look at headings, the hints beside them and related topics marked ↳. A hint tells you where to look; open the source to find out what is true.
- \`board\` holds shared goals and current focus. Use ${READ_TOOL}(name="board") unless supplied. Create missing boards with the format in ${GUIDE_TOOL}(section="board"). Keep the board short and current. Your next private step belongs in your letter, not on the shared board.

### Open the part you need

Use ${READ_TOOL} with a name from the map. A Shift name is not a file path. Examples in this introduction illustrate how to use Shift, not facts about this project. Get real names and headings from the map and check the project's own sources before acting.

**Example:** ${READ_TOOL}(name="runbook:example", section="Checks") opens one topic and its children. Omit section for the whole record.

Read project files with any suitable tool. Use ${READ_TOOL} for Shift records. An ordinary read can warn you that the sources behind an explanation have changed. A numbered read is for editing, not for checking those warnings. If a procedure looks relevant, check its prerequisites against your situation before following it. If the map has no useful lead, search the project normally.

The startup copy stays in the conversation. Later changes arrive as notices. If a relevant record changed, read its current version. Use ${READ_TOOL}(name="map") for a fresh map. ${GUIDE_TOOL}() returns these instructions for your current settings and access level, not your project data.`

const MAPPED_START = `**Example: a mapped document.** Open a section by path with ${READ_TOOL}(path="docs/example.md", section="Checks"). ${OUTLINE_TOOL}(path="docs/example.md") shows the headings and line numbers. If a title occurs twice, read a unique parent section or the whole file. To edit with ${RECORD_TOOL}, use path instead of name and the revision from ${READ_TOOL}(path="docs/example.md", numbered=true).

Update shared documentation when you change behavior. Keep it useful in a fresh checkout without Shift. Pass changed paths together to find pages that mention those filenames, for example ${MENTIONS_TOOL}(files=["src/a.ts", "src/b.ts"]). Also check the page that explains the behavior, even if it never names a source file.`

const CHOOSE_KNOWLEDGE = `## When you learn something worth keeping

Ask yourself: “If I came back tomorrow without this conversation, what would I have to work out again?” Save that, not a transcript of what you tried. Keep a fact in one place. Correct the source if it is wrong; a hint pointing at a wrong answer is not a fix.

**Example: investigating an unfamiliar error.** You found a cause that was not obvious from the symptom and verified a fix. Think about what took the effort. What would save you that work next time?

- **Experience — what could mislead me?** If finding the cause was the hard part, put the symptom in the topic title or summary so you can find it again. Record when it occurs, how you identified the cause and the remedy you verified. Say how to tell this case from similar failures. The next time you see the symptom, you can check whether the diagnosis fits instead of repeating the investigation.
- **Runbook — how do I do this safely?** If the hard part was getting several steps right, give the starting conditions, the steps in order and what success looks like. Include any checks that determine whether to proceed, stop or undo a step.
- **Mechanism — why does the system behave this way?** If tracing the behavior across files was the hard part, explain where to start reading, how the parts interact and what must hold for the explanation to apply. Give a check someone else can repeat and the result they should see.

Choose the most useful form. Do not create three records for one finding. If the existing guide already explains the issue, you may only need to improve its wording or the route to it. Do not turn a guess into project knowledge. Keep an open question with the current work until you can verify it.`

const SAVE_KNOWLEDGE = `### Read, change and check the result

1. Read the current record. For example, ${READ_TOOL}(name="experience:example", numbered=true) gives you line numbers and the revision identifying the text you saw. Never infer a revision from the map.
2. Change only the passage that needs it. Example: ${RECORD_TOOL}(action="replace", name="experience:example", revision=…, lines="7", replacement="Check the conditions before applying the fix."). Substitute the real name, revision, line number and verified advice. Lines start at 1; a revision or result header is not part of the text.
3. Look for the saved name and new revision. On conflict reread the whole item and reconcile the other change. After a save that moves lines, read the numbered text again. Do not reuse old line numbers with a newer revision. If Shift reports that a record is file-backed, edit its source file instead.

For a genuinely missing record, use revision="new", lines="all" and the complete text. Before creating one, check the format with ${GUIDE_TOOL}(section="knowledge"). For a runbook or experience note, use a short subject, set kind and about in the frontmatter, and put a hint such as \`<!-- shift:summary When to open. -->\` under each ## topic. For other ways to edit, including batches, see ${GUIDE_TOOL}(section="editing").

### Check an explanation against the code

With Shadow Code, saving a mechanism and verifying it are separate steps. Read ${GUIDE_TOOL}(section="mechanism") for the structure. After saving, inspect the record. Example: ${RECORD_TOOL}(action="inspect", name="mechanism:example"). Compare the full explanation with the current sources and perform its check. Only if it holds, confirm with action="confirm", the same name and the exact revision from that inspection. Keep its prefix: the token differs for a mechanism with bound sources. If the evidence changed, inspect and verify again.

When the optional CLI is available, sft sources PATH shows claims tied to a changed source. Use sft source --help to bind an explanation to the code that supports it. A changed binding asks for a review; it does not mean the explanation is false. An unchanged binding does not prove it is still true.`

const TRACK_WORK = `## Before you move on

Check the result against the request. Can the next reader find the corrected instruction and tell when it applies? If your change invalidated an old warning, correct or remove it. Update the board if the shared focus changed. If you only used existing knowledge and it still holds, there is nothing to rewrite.

### If the project uses cases and ideas

An idea is a possibility to explore later. Use sft idea. A case tracks a piece of work, its acceptance criteria, decisions and verified result. Check cases.language with sft settings --json. Find the case with sft case list and read it with sft case show ID --json. Use the current card revision to save changes. Run sft for the command map or sft case edit --help for examples. Shift works without the CLI or a case.`

function continueWork(level: SupportLevel) {
  const instructions =
    level === 1
      ? MEMORY_ONLY
      : `${shiftCycle(level)}

Preparation is a checklist, not the shift itself. Check what you learned even if you changed no documents. Use review="updated" if you changed the reviewed material during this stretch, otherwise "no_changes_needed". Editing only the letter does not count.

Example: if a shift is due, you corrected a procedure and you need the user to choose what happens next, save the letter, then call shift(letter="letter", after="wait", review="updated") alone. If refused, resolve the reported issue before trying again. After acceptance, send ${level === 2 ? 'your complete reply' : 'one line for continue or your complete reply for wait'} without further tool calls.

If asked to resume a specific shift, use only its matching letter. If it is missing, report the problem and stop automatic work.`
  return `## When the task outlasts this conversation

${level === 1 ? '' : MAIN_SHIFT + ' '}Workers and subagents keep a filtered map and limited Shift tools on resume. Subagents are read-only in Shift. Check what a helper reports before acting on it.

Keep a short working letter when it would be hard to reconstruct your next step. Write it for yourself, assuming you will not have the conversation. The board tells you what the project is trying to achieve; the letter tells you where to pick up this task. Use ${GUIDE_TOOL}(section="letter") for the exact format and ${RECORD_TOOL} with name="letter" to save it. Give each of these four sections a ## heading:

- **Where I am:** the result so far and what supports it.
- **Next:** the next concrete action, the case ID if any and how to tell when you are done.
- **Unverified:** what is still a hypothesis or has not been checked.
- **Hold:** constraints or details you cannot afford to lose.

${instructions}

On return, check Next against the board, the latest user request and the actual result of the previous step. Example: if the letter calls for an action that may already have succeeded, verify the outcome before doing it again. Use ${GUIDE_TOOL}(section="flow") for recovery and saved history.`
}

export function doctrineBody(tools: readonly string[], knowledge: Placement = 'local', level: SupportLevel = 3, shadow = false): string {
  const docs = shadow
    ? `${MAPPED_START}\n\n${SHADOW_START}`
    : tools.includes(MENTIONS_TOOL)
      ? `${MAPPED_START}\n\nManaged docs use a frontmatter description and topic summaries in the document. Keep the generated map and table of contents out of your edits. See ${GUIDE_TOOL}(section="docs").`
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

const DOC_WRITING = `When you change what someone using or maintaining the project needs to know, update the relevant document in the same change, before taking the next item. When you encounter stale guidance, check the implementation and correct it within the project's knowledge rules. Keep descriptions and headings accurate so you can find the details again after a shift.

1. Name the reader's question. If a message can arrive during a shift, for example, the reader needs to know whether the agent receives its letter before answering. Use the map to find the document that explains that behavior. Where enabled, use \`${MENTIONS_TOOL}\` once with all changed paths in \`files\` to catch other documents naming those files. A document can explain the behavior without naming the file.
2. Rewrite the affected passage in place. Say what happens, under which conditions, and why the distinction matters. Put exact commands and limits with the interface they belong to. For example, attach a character limit to the specific field and file. Link other mentions to that passage. Create a document when a distinct topic has no home. Give it a short \`description:\` saying what question it answers and when to open it. For example: "Which message reaches the agent first. Read before changing delivery during a shift." Use \`##\` headings a reader can choose from the map, such as "Messages received during a shift". Verify any command, field name or limit you publish against its source.
3. Keep durable behavior in its document. Update Current focus when the change affects what other chats should do during this stage. For example, while two adapters still deliver messages in different orders, say which adapter needs the ordering check. Retire the line once both pass.
4. When the user gives a decision, find earlier wording on the same subject. Name the scope (project, harness, task or field), fold refinements into the existing rule, and keep a quote where its wording matters. Recover an ambiguous reference from its source when possible. Ask if the evidence leaves two meanings that would lead to different actions.
5. When a design is superseded and its rationale is still useful, mark the reference \`archived: true\` and describe when to consult it. Keep current instructions in the active document. Read the resulting map entry as a new agent would: can you find the right document and tell when its instructions apply? Edit the description, heading or section summary that needs clarification.`

export const GRAPH_LAYOUT = `Default internal Markdown records live in .shift/history.db. Each chat writes its own letter. Use Shift names for records, paths for project documents. An explicit project file source, or commit = true, stays file-backed. .shift/history.db stores letters and versioned project records for retained shifts. Copy the whole project with all writers stopped to transfer both stores and configured files.`

function editingRules(managed: boolean) {
  const mapped = managed ? ` For existing mapped documents use ${READ_TOOL}(path, numbered=true).` : ''
  return `Read records with ${READ_TOOL}(name="board", numbered=true).${mapped} Select topics with section or sections. Batch files with reads. Use that revision in ${RECORD_TOOL}(action="replace", revision=…, lines="7-12", replacement=…). Count lines from 1 including blanks and both endpoints. Ignore revision and batch headers. Use "7" for one line or "all" for the whole text.

${LINE_ADVICE} Reusing old numbers with a new revision can overwrite or duplicate text. If you insert two lines above line 12, the old line 12 is now 14. For one save, put disjoint ranges from the same original text in edits. Alternatively, edit unique leaf sections with replacement or append. Internal records accept a unique find. Create a missing record with revision="new", lines="all" and its complete text in replacement. After a conflict reread the whole item and reassess.

Batch replace with targets=[{name,revision,edits},{path,revision,lines,replacement}]. Group edits per target. Check each result.

For a draft use checkout, edit the returned file, then apply with its revision. Recover with drafts or remove with discard. Import validates all candidate records before adopting them together. To retire current knowledge, move any loose original first, then delete at its revision. Edit file-backed records directly.`
}
const DOC_FORMAT = `Managed documentation. Follow the knowledge rules in \`map\`. Give each mapped document a frontmatter description saying when to open it. Group topics under ## headings. ${SECTION_SUMMARIES}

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
const LETTER_FORMAT = `Check the board and update affected records. Write the letter with four nonempty sections under ## headings. Write "none" where empty.
${described(LETTER_SECTIONS, {
  'Where I am': `open with 2–3 short sentences in one paragraph (up to ${ABOUT_MAX} characters) describing the work, evidence and current state. It becomes the history description`,
  Next: `include the case ID if applicable, ${NEXT_CONTENT}`,
  Unverified: 'what still needs evidence',
  Hold: 'details and constraints to keep through the shift',
})}

Start fresh. Get the revision with shift_record(action="list", name="letter"), then replace with lines="all". Reuse the new revision for edits. On conflict reread and reconcile. Edit file-backed letters directly.`
function letterRules(level: SupportLevel) {
  if (level === 1)
    return `${LETTER_FORMAT}

${MEMORY_ONLY}`
  const mode = level === 2 ? WAIT_ONLY : "Choose continue for autonomous work and wait for the user's input."
  return `${PREPARE_FIRST}

${LETTER_FORMAT}

Call shift with letter="letter", after and review. ${REVIEW_DESCRIPTION} ${mode}`
}
const LETTER_RULES = letterRules(3)
function flow(level: SupportLevel) {
  if (level === 1)
    return `## Working memory

${letterRules(level)}

Check Next against the current board and the user's request after a reset. Use shift_history to inspect existing saved shifts.`
  return `## How to shift

${REVIEW_OWNER}

${letterRules(level)} After acceptance send your final answer immediately, without a progress message or another tool call. Use ${level === 2 ? 'your complete answer to the user' : 'one line for continue, or your complete answer to the user for wait'}. If refused, correct the named record and call again. Shift checks the board, user rules, glossary, knowledge, settings, letter and recorded progress. Read the restored letter with the board and current project records. When the letter names a case, read its current card with sft case show ID --json.

List saved shifts with shift_history. For an older page, pass the oldest listed ID as before. Use its stable IDs to read a record, compare any pair, export or delete a completed entry. Search saved records locally with action="search" and query. The history window retains [history] full + brief shifts. Completed shifts supply the earlier descriptions and full letters, in that order. Use only the letter for the requested shift. If it is missing, report that and stop automatic work. Read any retained letter by ID. An explicit wait expires after a full window of later completions. Pending shifts remain protected. For a missed restore use action="take" once with the offered ID. Check Next against the current board and the user's request. The original chat keeps its wait.`
}
export const GUIDE_FLOW = flow(3)

export const GUIDES: Record<(typeof GUIDE_SECTIONS)[number], string> = {
  terms: termsGuide(3, false),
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
  section: (typeof GUIDE_SECTIONS)[number],
  managed: boolean | 'shadow',
  files?: Settings['files'],
  level: SupportLevel = 3,
): string {
  if (section === 'migration') return UPGRADE_GUIDE
  const place = (text: string) => (files ? atPlaces(text, files) : text)
  if (section === 'terms') return termsGuide(level, managed === 'shadow')
  if (section === 'letter') return place(letterRules(level))
  if (section === 'flow') return place(flow(level))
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
