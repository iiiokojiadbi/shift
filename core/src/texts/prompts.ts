import {
  ABOUT_MAX,
  BOARD,
  DIR,
  GUIDE_TOOL,
  HISTORY_MAX,
  HISTORY_TOOL,
  LETTER_SECTIONS,
  MOD,
  NAMES,
  NEXT,
  READ_TOOL,
  RECORD_TOOL,
  RESUME_COMMAND,
  SETTINGS,
  SHIFT_COMMAND,
  START_TOOL,
  TOOL,
} from '../layout'
import type { Placement } from '../project/settings'
import { readAbout } from '../shift/about'
import type { HandedBack, HistoryEntry, PendingShift, Recent, SessionFile, ShiftAfter, SupportLevel, Work } from '../types'
import { BOARD_FORMAT, GLOSSARY_FORMAT, KNOWLEDGE_FORMAT, MAIN_SHIFT, MECHANISM_FORMAT, MEMORY_ONLY, shiftTerms } from './terms'
import { LINE_ADVICE, REVIEW_SCOPE } from './tools'
import { builtInRules } from './user'

export { MAIN_SHIFT, MEMORY_ONLY, SHADOW_OVERVIEW, WAIT_ONLY } from './terms'

export const SERVER_HINT =
  'For level 3, start the shared App Server with `codex app-server daemon start`, then reopen the terminal without options that force embedded mode (e.g. --no-daemon, --profile or --strict-config).'
export const UPGRADE_NOTE =
  'Before other work, run shift_setup(section="migration") and shift_guide(section="migration"). Reconcile any waiting letter with the board. Complete the safe migration steps now. Once verified, prepare the shift, save a fresh letter preserving the original request and shift with after and review even before a hint.'

export function documentationSwitch(mode: string, tools = true) {
  if (!tools && mode !== 'Native') return `Documentation switched to ${mode}. Ask the main agent for the current map.`
  return mode === 'Native'
    ? 'Documentation switched to Native. Use the project files directly.'
    : `Documentation switched to ${mode}. Refresh with ${READ_TOOL}(name="map").`
}

export const NOTE_KINDS = {
  recovery: 'optional recovery',
  migration: 'one-time project upgrade',
  hint: 'a hint from the mod, not part of what it came with',
  records: "the mod's check of the records just changed",
  map: 'changes to the documentation map',
  docs: "the mod's check of the files written in the last run",
} as const

export type NoteKind = keyof typeof NOTE_KINDS

// What the engine's summarizer is told; the model never sees this framing.
export function compactInstructions(shift: Pick<PendingShift, 'hold' | 'board' | 'owner' | 'dir'>): string {
  return [
    'The agent is shifting: it continues this same work right after, from its own letter.',
    `Its board and saved letter (${shift.dir}) return after the shift. Preserve the reasoning behind the work without repeating these records.`,
    'Keep, as precisely as possible, what it asked to hold below, and the reasoning behind its current approach; everything else in this history may be dropped or reduced to one line.',
    'Do not write next steps or a plan.',
    '',
    'What the agent asked to hold:',
    shift.hold,
  ].join('\n')
}

// Added to an automatic compaction the agent did not ask for.
export function unassistedInstructions(): string {
  return `The agent did not shift before this point. A working letter may exist. Use shift_read(name="board") for the board and shift_read(name="decisions") for the user rules. Keep the overall goal and how it evolved, open tasks with their status, decisions with their reasons, exact paths, commands, error texts and values. End with a short "Where to continue" section.`
}
// The board and the knowledge map follow a shift. Session files are delivered separately.
// Keep record names distinct from paths even when the text contains its own headers or code fences.
export function renderWork(work: Work | null, knowledge: Placement | null): string {
  const board = work === null ? 'There is no board yet.' : `**Board**\n\n${fileBlock(BOARD, work.board, 'board')}`
  return [board, knowledgePlacement(knowledge)].join('\n\n---\n\n')
}

export function knowledgePlacement(knowledge: Placement | null): string {
  if (knowledge === 'project') return 'Knowledge placement: project. Use project docs for shared knowledge. Keep private facts local.'
  if (knowledge === 'split') return `Knowledge placement: split. Follow the decisions record. Keep uncertain items local.`
  return 'Knowledge placement: local. Keep knowledge in Shift.'
}

export const ADDRESS_ADVICE =
  'For example, heading a under b in file 1 is 1a, not 1ba. Keep any digits after the code. Read it with shift_read(ids=["1a"]) or expand the file with doc_outline(id="1"). If the address is unavailable, use the path.'
export const HINT_ADVICE = `${RECORD_TOOL}(action="prepare", path, sections): include nested targets together; omit sections for file descriptions. Check prior hints against the source. Keep useful search terms, add missing ones. Save with action="annotate", the same path, the prepared h- revision, the section title and your hint as replacement. Omit section for a file description. Use the prepared revision for action="pin" too.`
export const NAVIGATION_ADVICE =
  'For logs use action="selective" for startup, automatic to reset. Pin only rules needed on every task. Include section and lines for pins. Check flagged hints against the source.'

export function renderWorkerContext(records: readonly SessionFile[], managed: boolean | 'shadow' = true, tools = true, editShared = false) {
  const canEdit = tools && editShared
  const rules = builtInRules.worker[!tools ? 'context' : editShared ? 'edit' : 'read']
  const changes = canEdit
    ? 'To correct shared knowledge or the glossary, get the current text and revision. Example: shift_read(name="experience:example", numbered=true). Use shift_record with action="replace", the real name and returned revision, the original lines and the replacement text.' +
      (managed ? ' For editable mapped documents use path instead of name in both calls.' : '') +
      ` Check for a new revision. ${LINE_ADVICE} On conflict reread the whole item and preserve the other change.` +
      (managed === 'shadow'
        ? ` Use line edits for MDX and plain text. If readers could miss that passages apply together, add the same symptom to the hints where it is missing and say what each passage helps check. Keep each hint useful on its own. ${HINT_ADVICE} ${NAVIGATION_ADVICE}`
        : '')
    : 'Report the finding, the evidence and any stale guidance to the main agent. If a reader could miss that two passages apply together, report the shared symptom and both locations. Do not save Shift records yourself.'
  const docs =
    managed === 'shadow'
      ? 'Follow project conventions without adding Shift markup or editing the generated map.' +
        (tools ? ' ' + ADDRESS_ADVICE : '') +
        (canEdit ? '' : ' Report missing descriptions and stale navigation to the main session.')
      : managed
        ? 'Follow the project style and use the map for managed docs.'
        : 'Native docs: use project tools and conventions without adding Shift markup.'
  const doctrine = `<${MOD} note="worker instructions">
${rules}

${MAIN_SHIFT} After resume or context restoration, follow your current worker permissions. The main agent owns the board, user decisions and handover.${canEdit ? '' : ' Your Shift access is read-only.'}

${shiftTerms(managed === 'shadow')}

## Use the project records

Follow the decisions addressed to you. Check the glossary if a familiar word has a special meaning here. The map is an index, not a reading assignment. Look for the symptom or action you were asked about and open only relevant sources. A heading or hint can tell you where to look, but it is not proof.${tools ? ' Follow ↳ links with shift_read. Use shift_read(annotation="#42") for a shared mark. Reading map gives changes. Use full=true to see the complete map. Example: shift_read(name="runbook:example", section="Checks") opens one topic. Example names are illustrative; use the actual entries from the map.' : ' Work from the supplied records. Tell the main agent if you need evidence you cannot access.'}

${docs}

## Leave something another reader can use

**Example: investigating an unfamiliar error.** If you verified a non-obvious cause and a fix, explain the symptom, when it occurs, how to diagnose it and what worked. That experience can spare you another investigation when the symptom returns. A runbook gives the steps for a repeatable procedure. A mechanism explains why the code behaves that way and how to check it. Choose the useful one, not all three.

${changes}

${
  canEdit
    ? `${GLOSSARY_FORMAT}

${KNOWLEDGE_FORMAT}

${MECHANISM_FORMAT}

Update an existing shared explanation when possible. Identify the scope and a repeatable check. Do not confirm mechanisms yourself. Tell the main agent what you changed and what remains unverified. If unsure whether you may edit, pass the finding to the main agent. `
    : ''
}If nothing reusable changed, no new note is needed.
</${MOD}>`
  const files = records.map(record => fileBlock(record.path, record.text, record.name)).join('\n\n')
  const observation = { role: 'worker' as const, doctrine, files: files || null }
  return { observation, text: files ? `${doctrine}\n\n${files}` : doctrine }
}

export function renderTaskCounts({ todo, hold, inProgress, ideas }: { todo: number; hold: number; inProgress: number; ideas: number }) {
  if (![todo, hold, inProgress, ideas].every(n => Number.isSafeInteger(n) && n >= 0)) return ''
  return `<${MOD} note="Cases · To Do ${todo} · Hold ${hold} · In Progress ${inProgress} | Idea groups ${ideas}"/>`
}

export function withTaskCounts(block: string | null, counts: string): string | null {
  // A background request may already have prepared the block before a waiting letter arrives.
  const files = block?.replace(/(?:^|\n\n)<shift note="Cases · [^"\n]+"\/>$/, '')
  return [files, counts].filter(Boolean).join('\n\n') || null
}

// The files loaded into a main session, each in its tag.
export function renderSessionFiles(files: readonly SessionFile[], counts = ''): string | null {
  if (files.length === 0) return counts || null

  return withTaskCounts(
    [
      `<${MOD} note="loaded at the session's start and after each shift; read current records if they have changed since">`,
      ...files.map(each => fileBlock(each.path, each.text, each.name)),
      `</${MOD}>`,
    ].join('\n\n'),
    counts,
  )
}

export function fileBlock(path: string, text: string, name?: string): string {
  if (name) return `<shift-record name="${name}">\n${text.trim()}\n</shift-record>`
  return `<file path="${path}">\n${text.trim()}\n</file>`
}

// What a shift hands back, as paths inside the records folder: the owner's row names them.
export function deliveredFiles(work: Work | null): string[] {
  if (work === null) return [NAMES.letter]
  return [NAMES.letter, NAMES.board]
}

export function renderHistoryEntry(entry: HistoryEntry) {
  // No `after`: a row of past waits would pull the agent towards waiting when it could go on.
  return entry.letter === undefined
    ? `- ${entry.name} · ${readAbout(entry.about ?? '').description ?? 'no description'}`
    : `<previous_letter shift="${entry.name}">\n${entry.letter.trim()}\n</previous_letter>`
}

// What the agent did before this stretch: a line per recent shift, oldest first, from its about.md.
export function renderRecent(recent: Recent): string {
  if (recent.entries.length === 0) return 'No earlier shifts.'
  const earlier = recent.total - recent.entries.length
  const shifts = (n: number) => (n === 1 ? '1 shift' : `${n} shifts`)
  const lines = recent.entries.map(renderHistoryEntry)

  return [
    `What you did before: the last ${shifts(recent.entries.length)}, oldest first.`,
    ...(earlier > 0
      ? [
          `${shifts(earlier)} before them ${earlier === 1 ? 'is' : 'are'} not listed: ${HISTORY_TOOL} reads them, up to ${HISTORY_MAX} at a time.`,
        ]
      : []),
    ...(recent.entries.some(entry => entry.letter !== undefined)
      ? ['Earlier letters describe past work. The letter for this shift follows below.']
      : []),
    '<shifts>',
    ...lines,
    '</shifts>',
  ].join('\n')
}

function checkNext(changed = false) {
  const check = changed
    ? `Your working letter changed after this snapshot. Read it now with ${READ_TOOL}(name="letter").`
    : `If work has moved on or the branch changed, check this branch's working letter if available. Use ${READ_TOOL}(name="letter").`
  return `${check} Check "${NEXT}" against the current board and actual results. The user's latest request takes priority. Skip completed steps.`
}

// Everything a shift hands back, in one tag that names the mod: the agent sees at once what came from where.
// Ordered by how a context is read: the records first as reference, the recent shifts in the middle, the letter last,
// right before the turn, so its "Next" is what the agent sees closest to acting.
function shiftMessage(opening: string, letter: string, back: HandedBack, closing: string[] = []): string {
  const { work, recent, dir, remarks } = back

  return [
    `<${MOD} id="${dir}">`,
    opening,
    '',
    'The board and project records below reflect the state when Shift prepared this message.',
    '',
    renderWork(work, back.knowledge),
    '',
    renderRecent(recent),
    '',
    ...(remarks === null ? [] : ['Documents with remarks from the mod — fix them as the work passes by them:', '', remarks, '']),
    'Your letter as saved when Shift accepted this shift:',
    '',
    `<letter shift="${dir}">`,
    letter.trim(),
    '</letter>',
    '',
    `Read saved records with shift_history using ID ${dir}.`,
    ...closing,
    checkNext(recent.letterChanged),
    `</${MOD}>`,
  ].join('\n')
}

export function continuePrompt(letter: string, back: HandedBack): string {
  return shiftMessage('Shift done. Resume only unfinished work.', letter, back)
}

// A wake can reach the agent even if the hook supplying the letter did not run.
export function wakeFor(id: string) {
  return `Resume only if the letter's shift ID matches ${id}. Otherwise stop automatic work and report the missing letter. Never substitute another shift or infer "${NEXT}".`
}

export function waitContext(letter: string, back: HandedBack): string {
  return shiftMessage("You shifted and waited for the user. The user's message comes with this one.", letter, back)
}

export function resumePrompt(letter: string, back: HandedBack, outcome: string | null = null): string {
  return shiftMessage(
    `Restored the saved letter for ${back.dir}.${
      outcome === null ? '' : ` That shift did not finish (${outcome}). Check the current records before relying on the saved letter.`
    }`,
    letter,
    back,
    [`Past shifts — ${HISTORY_TOOL}; archived cases — sft case list --archive; recovery and saved shifts — ${GUIDE_TOOL}(section="flow").`],
  )
}

// A restore may return only a retirement notice or held user input.
export function resumeGo(id?: string) {
  const instruction = id ? wakeFor(id) : 'No letter was restored. Follow the latest user request. Do not resume an earlier shift.'
  return `<${MOD} note="from the mod after /${RESUME_COMMAND}">${instruction}</${MOD}>`
}

const CHECK_RECORDS = `Call shift(action="prepare") alone first. Check the board and ${REVIEW_SCOPE}. Update records. Write the letter with ## headings (${LETTER_SECTIONS.join(', ')}). Open with 2–3 sentences on results (up to ${ABOUT_MAX} characters). In Next include the case ID if applicable, next action and completion check. Use "none" for empty sections.`
export const SHIFT_CHECKLIST = `${CHECK_RECORDS} Call \`${TOOL}\` with \`review\` (updated or no_changes_needed) and \`after\` (continue independently or wait for the user).`

export function checklist(level: SupportLevel = 3) {
  if (level === 1) return MEMORY_ONLY
  return level === 2 ? `${CHECK_RECORDS} Call shift with review and after="wait".` : SHIFT_CHECKLIST
}

// The owner's /shift: their word to shift now, the first hint or not, with what they typed after the command.
export const SHIFT_NOW = (words: string, level: 2 | 3 = 3) =>
  `<${MOD} note="from the user's /${SHIFT_COMMAND}">The user asks you to shift now, whether a hint has come or not. ${checklist(level)}${words === '' ? '' : ` The user's words: ${words}`}</${MOD}>`

// How the turn ends once a shift is accepted. The owner reads the turn's last message, not the letter or the records:
// with `wait` it is the answer they come back to.
const TURN_END: Record<ShiftAfter, string> = {
  continue: 'Send a one-line final answer now.',
  wait: 'Send your complete final answer to the user now, including results and any decisions you need from them. They only see that answer.',
}

export const ACCEPTED = (dir: string, after: ShiftAfter) =>
  `Shift accepted (${dir}). ${TURN_END[after]} No progress messages, tool calls or further work this turn. The host replaces history only after your final answer.`

// A project that never started Shift: said only to an agent that called a tool it was not shown, and to an owner
// who typed one of its commands.
export const NOT_STARTED = `Shift is not started in this project. Its tools work only after ${START_TOOL}, which is for the user's explicit request to start using Shift here.`

export const OWNER_NOT_STARTED = `Shift is not started in this project. Ask the agent to start it.`

// The owner's own off switch stands: starting is not turning it on.
export const OFF_START = `Shift is off in this project: ${SETTINGS} has enabled = false. It is the user's switch — ask them to turn it on.`

export const FIRST_DECISION = {
  ru: '# Решения пользователя\n\n## Язык решений\n\n- Вести решения на языке пользователя до прямой отмены этого решения.\n  Permanent\n',
  en: "# User decisions\n\n## Decision language\n\n- Write decisions in the user's language until the user explicitly revokes this rule.\n  Permanent\n",
}

export const STARTED = `Shift is started in this project: the board is empty. Its other tools are shown from your next message on; until then go by the instructions below. Read it with ${READ_TOOL}(name="board") and write the current goal and focus into it as soon as ${RECORD_TOOL} is available, then go on with the user's task. Starting Shift is not a reason to write a letter, to shift or to create a case.`

export const ALREADY_STARTED =
  'Shift is already running in this project; the start wrote nothing. Its instructions and current records follow.'

// A project of its own without a board: the board is the agent's to write, not a start's to invent.
export const NO_BOARD = `Shift is already running in this project, and it has no board; the start wrote nothing. Create the board before continuing. ${BOARD_FORMAT} Its instructions and current records follow.`

// A tool a harness still offers in a project the owner turned off.
export const DISABLED = `Shift is off in this project: ${SETTINGS} has enabled = false.`

export const NOT_IGNORED = `${DIR}/ could not be excluded from this project's git. Check the local exclude file and any overriding rules. Add "${DIR}/" to the project's .gitignore, or ask the user to set commit = true in ${SETTINGS}, and call again.`

// The records were not ignored and the mod excluded them: told to the agent and to the owner.
export const EXCLUDED = (file: string) =>
  `${DIR}/ was not ignored by this project's git: the mod added "${DIR}/" to ${file}, which stays local. To commit the records with the project, the user sets commit = true in ${SETTINGS}.`

export const OMP_SEPARATE_SHIFT = 'Shift not started: wait for other tools, including todo, to finish. Call shift directly and by itself.'

export const OMP_OPEN_TODOS =
  'Shift not started: unfinished todos can restart the turn. Mark only finished work done. Put unfinished work in the letter’s Next section, then use todo drop with the exact items you transferred. Retry shift after the todo call finishes.'

export const OMP_NEW_INPUT = 'new input arrived before the shift. Review the input and update the letter before retrying'

export const OMP_DIGEST_LIMIT =
  'OMP hit the digest output limit (stopReason: length). Before retrying, ask the user to approve a larger compaction.summaryMaxTokens for this session or lower /effort'

// The shift refused before anything is written: the harness would not let this history go.
export const SHIFT_TOO_EARLY = (why: string) =>
  `Nothing to shift yet: ${why} Nothing was written. Keep working with the records as they are, and shift once the history has grown — after the first hint.`

// A reason the harness gives, in the mod's words: it reaches the model, which reads only "shift" and "let go". A word
// inside a path or a file's name is left as it is, so the path still names the file.
const OUTSIDE_NAME = (word: string) => new RegExp(`(?<![\\w./-])(?:${word})(?![\\w/-]|\\.\\w)`, 'gi')
export function ourWords(why: string): string {
  return why
    .replace(OUTSIDE_NAME('compaction|summarization|compression'), 'let-go')
    .replace(OUTSIDE_NAME('(?:compact|summari[sz]e|compress)(?:s|ed|ing)?'), 'let go')
    .replace(OUTSIDE_NAME('summary'), 'digest')
}

// A shift accepted and then not made: the agent was told it was accepted, so it is told it was not.
export const NOT_MADE_NOTE = (name: string, why: string) =>
  `<${MOD} note="from the mod: the shift was not made">
Shift ${name} was not made — ${why}. Nothing was let go: your history is whole, and your records stay as you wrote them; its saved records remain in history. Go on from where you stopped, and shift again later.
</${MOD}>`

export const UNCONFIRMED_NOTE = (dir: string) =>
  `<${MOD} note="unconfirmed shift">
The host did not confirm whether it let the history go. Read ${HISTORY_TOOL}(action="read", id="${dir}") and ${READ_TOOL}(name="board"). Do not repeat the shift automatically. ${checkNext()}
</${MOD}>`

// A shift let go and its message not built: the agent has lost its history and got nothing back.
export const UNSETTLED_NOTE = (name: string, why: string, dir: string) =>
  `<${MOD} note="from the mod: the history was let go, the records were not handed back">
Shift ${name}: the history was let go, but the mod could not hand your records back — ${why}. Read ${HISTORY_TOOL}(action="read", id="${dir}") and ${READ_TOOL}(name="board"). ${wakeFor(dir)} ${checkNext()}
</${MOD}>`
// The owner's messages held back while the history was let go, after the letter: their words as they wrote them.
export const HELD_NOTE = (texts: readonly string[]) =>
  `<${MOD} note="from the mod: the user wrote while you shifted">The user sent ${texts.length === 1 ? 'this message' : `these ${texts.length} messages`} while the history was let go; the mod held ${texts.length === 1 ? 'it' : 'them'} back to reach you after your letter. Follow the user's latest request first.</${MOD}>\n\n${texts.join('\n\n')}`

// What the owner's row names when a failure's note went with their message.
export const FAILURE_NOTE = 'the note that the shift failed'

export function sinceLetter(text: string, newer?: boolean) {
  return newer
    ? `${text}\n\nOther shifts completed after this letter. Check Next against the current board and the user’s message before acting.`
    : text
}

export function retiredLetter(reason: 'expired' | 'discarded') {
  return (
    (reason === 'expired' ? 'The waiting letter aged out of project history.' : 'The user removed the interrupted shift.') +
    ' Do not act on an earlier letter. Check the board and the user’s latest request.'
  )
}
