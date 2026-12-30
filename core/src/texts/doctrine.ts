import { ABOUT_MAX, GUIDE_TOOL, LETTER_SECTIONS, MENTIONS_TOOL, MOD, OUTLINE_TOOL, READ_TOOL, RECORD_TOOL } from '../layout'
import type { Placement } from '../project/settings'
import type { SupportLevel } from '../types'
import { knowledgePlacement } from './prompts'
import { CASE_READING, MAP_READING, MAPPED_READING, OPEN_RECORDS, SHADOW_READING } from './reading'
import {
  ANNOTATION_GUIDANCE,
  BOARD_FORMAT,
  EVIDENCE_GUIDANCE,
  GLOSSARY_FORMAT,
  MAIN_SHIFT,
  MEMORY_ONLY,
  shiftChoice,
  shiftCycle,
  shiftTerms,
} from './terms'
import { type GUIDE_SECTIONS, LINE_ADVICE, REVIEW_DESCRIPTION } from './tools'
import { UPGRADE_GUIDE } from './upgrade-guide'
import { builtInRules } from './user'

export const DECISIONS_FORMAT = `Quote wording that determines a rule. Keep built-in rules and Shift defaults out. Group "- <rule>" bullets under ## headings. On the next line write Permanent, Permanent main, Permanent worker or Until <observable outcome>. Optionally prefix that line with [tasks ID, ID] · to link cases. Case closure expires a rule only if its condition names that closure. Preserve recipients on edit. No dates. Write "none" when empty.`
const NEXT_CONTENT = 'the current result, the next concrete action and how to tell when it is complete'

const SHADOW_START = `${SHADOW_READING}### Help the next reader choose a file

Keep one private description per document. Say what the file covers and when to open it. Ask yourself what words you searched for that were missing from the map. Keep useful search terms from the previous description. If the answer changed tomorrow, would the description still point to the right file? Leave the answer and the details inside the document. Shift derives the outline from its headings.

- Use the path alone for a description. Example: use ${RECORD_TOOL}(action="prepare", path="docs/example.md") to see the description and its h- revision. Read the document with any suitable tool if needed. Use action="annotate" with the same path, revision and a one-line replacement. Example: "Check retry limits, timeout handling and recovery after a failed upload."
- After editing a file, check the description against the current source. Inspect pending passages or prepare the description directly. Prepare again on conflict. Never edit the generated map or add Shift markup to project files.
- For a passage without a useful heading, you can give a range of lines a private name. Reserve action="pin" for exact words every task needs at startup. See ${GUIDE_TOOL}(section="docs") before naming a range, pinning or reviewing an ambiguous match. Use line edits for MDX and plain text.`

const SHARED_MARKS = `### Shared marks

Example: ${RECORD_TOOL}(action="prepare", annotation="new", places=[{path:"docs/checks.md",routeOnly:true},{path:"src/retry.ts",symbol:"retry"}], replacement="Compare the retry policy with the fallback used when configuration is missing."). Check the preview. Repeat the exact fields, including text, with action="annotate" and its n- revision. After a lost creation reply retry that exact save. A fresh preparation creates a separate mark even for identical input. Omit places for text alone. Use annotation="#42" to edit. Give each place name="glossary" or a file path, optionally with lines, full section path, symbol or JSON pointer. Binary files take no selector.

For text alone, read numbered lines and use replace with the r- revision. To add places, omit replacement to keep the text. Replacing the text, even with an empty string, or using detach requires the current r- revision at prepare. Get one-based numbers from ${READ_TOOL}(annotation="#42"). Repeat the edits with action="annotate" and the n- revision. On conflict reread and merge. Delete with action="delete", annotation and its read revision.`

const SHADOW_DOCS = `## Advanced Shadow Docs operations

Shift checks files during use without a background watcher. Use ${OUTLINE_TOOL} to locate a heading in a file.

Use ${READ_TOOL}(reads=[{id:"125b"},{name:"board"},{path:"docs/auth.md",numbered:true}]) to mix addresses, records and paths. With ids or reads, set partial=true to keep successful reads if another fails.

### Check changed documents

With the workspace CLI, run sft docs check for local links, heading paths and fences. Check stale contents lists against the current headings. Use sft docs review --json to find pending hints. Leave sft docs confirm to manual review. Never use it to bypass a failed preparation.

### Name a passage or pin a rule

Use ${RECORD_TOOL}(action="prepare", path="docs/auth.md") for the description alone. Add full=true to receive the numbered source, or sections=["Users → Refresh"] to receive just the selected passages. Choose smaller headings with ${OUTLINE_TOOL} for an oversized result. Explicit allowLarge returns the parent without raising the write limit.

- For an unheaded passage use action="annotate", a unique section="Retry rules", lines="7-12" and replacement="" with the h- revision that covered these lines. A title that duplicates a real heading cannot identify a passage.
- For a rule needed on every task use action="pin" with its own title, lines and prepared revision. Shift quotes the verified passage separately on the startup map. A task-specific caveat belongs with its source. Keep a virtual title without its pin by preparing the current text and using annotate with that title and range.
- Use action="inspect" for pending descriptions and ranges. Add details=true for earlier navigation. For several files prepare targets=[{path:"docs/auth.md"},…] and save with action="annotate", targets=[{path,revision,hints:[{replacement:"…"}]},…]. Each file saves once. Check each result. To update a description with a named range in one save, prepare the full file.

### Check changes

After editing the source, check pending hints with inspect or directly in prepare if you already know what to update. A file description needs review when the file changes. A named passage can stay verified when it moves and its text and context still match. If a hint needs review, open ${OUTLINE_TOOL} and compare any candidate with the current numbered source. Never assume a similar passage is the same one. An unverified virtual section cannot be read by name.

If text matches but dependencies changed, check the surrounding structure and any referenced definitions. For example, [steps] can point to ci.md instead of local.md without changing the paragraph. A returned definition is context, not permission to edit that range. If you cannot verify the destination, do not repeat the old claim.

Prepare the current source to annotate or pin it again. An inspection revision suffices to clear a file description. To delete a virtual section, use annotate with its title, lines="remove" and an empty replacement. For source edits use the revision from ${READ_TOOL}(path, numbered=true). ${LINE_ADVICE}`

const NO_SOURCES =
  'No automatic document sources. Follow project conventions. Update shared docs with code. Keep them usable without Shift.'

const FIND_KNOWLEDGE = `## When you start or return to a task

The records after this introduction belong to the project. Use what is already in front of you. You do not need to read every file or request this guide before starting. On an upgrade notice or a request to migrate an existing project, open ${GUIDE_TOOL}(section="migration") before making changes.

- \`decisions\` holds project-wide user rules. Follow the rules for your role. Revise changed rules in place. Read it in full before editing: the startup copy can be filtered. Remove expired rules and empty groups without asking. Keep case-specific decisions and evidence on the card. On closure preserve lasting rules here. ${DECISIONS_FORMAT}
- \`glossary\` explains what words mean here. If a familiar term has several possible meanings, check the agreed definition before choosing. Record a new project meaning when it is settled, not every technical term you encounter. ${GLOSSARY_FORMAT}
${MAP_READING}
- \`board\` holds shared goals and current focus. Use ${READ_TOOL}(name="board") unless supplied. ${BOARD_FORMAT} Your next private step belongs in your letter, not on the shared board.

${OPEN_RECORDS} ${GUIDE_TOOL}() returns these instructions for your current settings and access level, not your project data.`

const MAPPED_START = `${MAPPED_READING} To edit with ${RECORD_TOOL}, use path instead of name and the revision from ${READ_TOOL}(path="docs/example.md", numbered=true).

Update shared documentation when you change behavior. Keep it useful in a fresh checkout without Shift. Pass changed paths together to find pages that mention those filenames, for example ${MENTIONS_TOOL}(files=["src/a.ts", "src/b.ts"]). Also check the page that explains the behavior, even if it never names a source file.`

const CHOOSE_KNOWLEDGE = `## When you learn something worth keeping

Imagine another agent reaching this place for the first time. What would help them? Look for an existing annotation on the map. Improve it when the question is the same. Keep independent questions separate, even on the same line. ${ANNOTATION_GUIDANCE}

Use a standard skill for a reusable procedure. Before applying a skill, check the map for related annotations. Keep local details in this project. Leave installed skills and shared files untouched when adding private advice. When a client confirms a visible skill, add a project-only place such as {skill:"example",section:"Checks"} or {skill:"example",path:"references/limits.md"}. Check a global addition with shift_read(annotation="G#1") using its actual ID. Never promote project data to a global skill. Avoid repeating documentation. Explain why to open the file and link it as a place.`

const SAVE_KNOWLEDGE = `### Leave and check an annotation

Example: ${RECORD_TOOL}(action="prepare", annotation="new", replacement="A passing suite may skip browser checks. Inspect the report.", places=[{path:"docs/tests.md",routeOnly:true},{path:"test/browser.ts",symbol:"shouldSkip"}]). Omit places for a standalone note, or omit text for a bookmark. After checking the preview, repeat the exact fields with action="annotate" and its revision. Retry a lost creation response with that same revision. To add or detach places, see ${GUIDE_TOOL}(section="docs").

For a text edit, read ${READ_TOOL}(name="#42", numbered=true) and use replace with its r- revision. Example: ${RECORD_TOOL}(action="replace", name="#42", revision="r-a", lines="2", replacement="Check the report for skipped tests."). Use the actual ID, lines and revision. After a conflict reread the record and reconcile changes. Check the new revision. Read numbered text again after moving lines. For batches, drafts or deletion open ${GUIDE_TOOL}(section="editing").

### Check evidence

${EVIDENCE_GUIDANCE} Keep conditions that change an action in the section that recommends it. Read that section on its own. A bind replaces the entire source list for one claim. For an annotation, first pass the r- revision you read, even to clear the list. Example: ${RECORD_TOOL}(action="bind",name="#42",revision="r-a",section="Checks",reason="Verified the skip condition",sources=[{path:"test/browser.ts",symbol:"shouldSkip",focus:true,note:"Trace the skip condition"}]). Check the selected code and behavior after the preview. Repeat with its s- revision. On conflict reread the annotation and reconcile all places. A note or focus edit using action="label" keeps the previous evidence. Use up to three precise starting points. When linking more than five places, ask which useful check or route would be lost without each additional place.

Use ${READ_TOOL}(sources="review") for pending checks. Review changed evidence before relying on it. Even an unchanged selection may miss another dependency. The optional CLI offers sft sources PATH and sft source --help.`

const TRACK_WORK = `## Before you move on

Check the result against the request. Can the next reader find the corrected instruction and tell when it applies? If your change invalidated an old warning, correct or remove it. Update the board if the shared focus changed. If you only used existing knowledge and it still holds, there is nothing to rewrite.

### If the project uses cases and ideas

An idea is a possibility to explore later. ${CASE_READING} When delegating work on a tracked case, give the helper its ID. Use shift_tasks in this session's project. Check the language with shift_tasks(args=["settings"]). Pass one array item per argument, for example shift_tasks(args=["case","edit","CASE-1","--revision","2","--status","Done"]). Read the current revision before editing. For ideas, use ["idea","list"] or ["idea","create","Title"]. For flags use ["case","edit","--help"]. In a project terminal use sft settings --json, sft case list, sft case show ID --json and sft case edit --help. With Shift Web installed, use sft web --no-open for a workspace URL. Shift works without the CLI or a case.`

export const LETTER_FORMAT = `Copy these four Markdown headings exactly, without trailing punctuation. Put the text on the next line. Write "none" for empty sections.

- \`## ${LETTER_SECTIONS[0]}\` — the opening paragraph becomes the history description. In 2–3 short sentences (up to ${ABOUT_MAX} characters), give the task, result and key decision. Put evidence and running processes in later paragraphs. Save next steps for Next.
- \`## ${LETTER_SECTIONS[1]}\` — ${NEXT_CONTENT}, with the case ID if applicable.
- \`## ${LETTER_SECTIONS[2]}\` — what is still a hypothesis or has not been checked.
- \`## ${LETTER_SECTIONS[3]}\` — constraints or details you cannot afford to lose.

If needed, get the revision with ${RECORD_TOOL}(action="list", name="letter"). Save with ${RECORD_TOOL}(action="replace", name="letter", revision=…, lines="all", replacement=…). Use revision="new" for a missing internal letter. On conflict reread and reconcile.`

function continueWork(level: SupportLevel, canContinue: boolean) {
  const instructions = `${shiftCycle(level, canContinue)}${
    level === 1
      ? ''
      : `

Preparation gives you a checklist for an explicit shift. Use review="updated" if you changed the reviewed material during this stretch, otherwise "no_changes_needed". Editing only the letter does not count.

Example: the user asks you to shift now and you corrected a procedure. After preparation and the letter save, call shift(after="wait", review="updated") alone. On refusal, check the reason before deciding whether a retry is appropriate. After acceptance, send your complete reply without further tool calls.`
  }

If asked to resume a specific shift, use only its matching letter. If it is missing, report the problem and stop automatic work.`
  return `## When the task outlasts this conversation

${level === 1 ? '' : MAIN_SHIFT + ' '}Workers and subagents keep a filtered map and limited Shift tools on resume. Subagents are read-only in Shift. Check what a helper reports before acting on it.

Keep a short working letter when it would be hard to reconstruct your next step. Write it for yourself, assuming you will not have the conversation.

${LETTER_FORMAT}

${instructions}

On return, check Next against the board, the latest user request and the actual result of the previous step. Example: if the letter calls for an action that may already have succeeded, verify the outcome before doing it again. Use shift_history to list saved shifts. Open ${GUIDE_TOOL}(section="flow") for a missed restore or before searching, comparing, exporting or deleting saved shifts.`
}

export function doctrineBody(shadow: boolean, knowledge: Placement = 'local', level: SupportLevel = 2, canContinue = true): string {
  const docs = shadow ? `${MAPPED_START}\n\n${SHADOW_START}` : NO_SOURCES
  return `# Shift

${builtInRules.main[level]}

${shiftTerms(shadow)}

${FIND_KNOWLEDGE}

${docs}

### Describe what you have already explored

If you understand an undescribed file or image you just examined, describe its purpose while it is fresh. ${shadow ? 'For a mapped document use the file description above. ' : ''}For an asset or a path outside the configured sources, use ${RECORD_TOOL}(action="prepare", entry="src/payments/"), then action="annotate" with the same entry, the returned revision and a one-line replacement. An empty replacement removes the entry. Example paths: "docs/icons/", "docs/icons/expired.svg" and "src/payments/retry.ts". Use ordinary project tools to inspect these paths.

A manual entry lists only that path. What should a reader look for here? Would the description still help if the answer changed? Keep current values, conditions and conclusions in the source or a record with checkable evidence. When working there, correct outdated descriptions using what you verified. Group assets only when they serve one purpose. If a folder contains documentation, label only dedicated asset subfolders. Describe important exceptions separately. Never use a folder label in place of project documentation. Keep individual documents discoverable. No audit is required.

${CHOOSE_KNOWLEDGE}

${knowledgePlacement(knowledge)}

${SAVE_KNOWLEDGE}

${TRACK_WORK}

${continueWork(level, canContinue)}`
}

// In a tag that names the mod: the agent tells this section from the owner's own instructions.
export function doctrine(body: string): string {
  return `<${MOD} note="how the ${MOD} mod works: records and when to shift">
${body}
</${MOD}>`
}

export const GRAPH_LAYOUT = `Shift keeps records and saved shifts in .shift/history.db. Each chat writes its own letter. Use names for records and paths for project documents.`

function editingRules(mappedDocs: boolean) {
  const mapped = mappedDocs ? ` For existing mapped documents use ${READ_TOOL}(path, numbered=true).` : ''
  return `For several changes to one record, use edits with disjoint ranges such as lines="7-12" and lines="15-16" from the same original text. Alternatively, edit unique leaf sections with replacement or append. Internal records also accept a unique find outside edits.${mapped}

${LINE_ADVICE} If you insert two lines above line 12, the old line 12 is now 14.

Batch replace with targets=[{name,revision,edits},{path,revision,lines,replacement}]. Group edits per target. Check each result.

Copy the r- revision of a named record exactly as shown. For a draft use checkout, edit the returned file, then apply with its base revision. Recover that revision with drafts or use it to discard the draft. Delete a mark using annotation and its read revision. The working copy stays unchanged until a draft is applied.`
}
export function preparedLetter(canContinue = true) {
  return `${LETTER_FORMAT}

${shiftChoice(canContinue)} Shift uses this working letter. Call shift alone with after and review. ${REVIEW_DESCRIPTION} After acceptance follow the tool result and end the turn without further tools.`
}
function flow(level: SupportLevel, canContinue: boolean) {
  return `## Recovery and saved shifts

The host controls routine history replacement. Keep working after updating your letter. Shift can save a snapshot on a confirmed replacement. If the letter is unavailable or has changed, use ${READ_TOOL}(name="board") and ${READ_TOOL}(name="letter"). Verify Next against actual progress. A snapshot alone never starts a turn.

${level === 1 ? `${MEMORY_ONLY}\n\n` : `${shiftChoice(canContinue)}\n\n`}For a missed restore use shift_history(action="take", id=…) once with the offered ID. The original chat keeps its wait. Check the restored letter against the current board and the latest request. When it names a case, check sft case show ID --json. Use only the requested letter. If it is missing, report that and stop automatic work.

List saved shifts with shift_history. Pass the oldest listed ID as before for an older page. Use action="search" with query to search records locally. Use action="read" with id for a retained letter or add name for another record. Compare with action="compare", id and other. Use action="export" or action="delete" with id for a completed shift.

The history window retains [history] full + brief shifts. Completed shifts supply the earlier descriptions and full letters, in that order. An explicit wait expires after a full window of later completions. Pending shifts remain protected.`
}

export function guideFor(
  section: (typeof GUIDE_SECTIONS)[number],
  mappedDocs: boolean,
  level: SupportLevel = 2,
  canContinue = true,
): string {
  if (section === 'migration') return UPGRADE_GUIDE

  if (section === 'flow') return flow(level, canContinue)
  if (section === 'editing') return editingRules(!!mappedDocs)
  return (mappedDocs ? SHADOW_DOCS : NO_SOURCES) + '\n\n' + SHARED_MARKS
}
