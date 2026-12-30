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
  shiftLabel,
  START_TOOL,
} from '../layout'
import type { Placement } from '../project/settings'
import { readAbout } from '../shift/about'
import type { HandedBack, HistoryEntry, PendingShift, Recent, SessionFile, ShiftAfter } from '../types'
import { CASE_READING, MAP_READING, MAPPED_READING, OPEN_RECORDS, SHADOW_READING } from './reading'
import { ANNOTATION_GUIDANCE, BOARD_FORMAT, EVIDENCE_GUIDANCE, GLOSSARY_FORMAT, MAIN_SHIFT, shiftTerms } from './terms'
import { LINE_ADVICE, REVIEW_SCOPE } from './tools'
import { builtInRules } from './user'

export { MAIN_SHIFT, MEMORY_ONLY, SHADOW_OVERVIEW, supportLabel, WAIT_ONLY } from './terms'

export const SERVER_HINT =
  'For explicit shifts (Full + Exp), start the shared App Server with `codex app-server daemon start`, then reopen the terminal without options that force embedded mode (e.g. --no-daemon, --profile or --strict-config).'
export function documentationSwitch(mode: string, tools = true) {
  if (!tools && mode !== 'No sources') return `Documentation switched to ${mode}. Ask the main agent for the current map.`
  return mode === 'No sources'
    ? 'Automatic document discovery is off. Use the project files directly.'
    : `Documentation switched to ${mode}. Refresh with ${READ_TOOL}(name="map").`
}

export const NOTE_KINDS = {
  recovery: 'optional recovery',
  hint: 'a hint from the mod, not part of what it came with',
  records: "the mod's check of the records just changed",
  map: 'changes to the documentation map',
  docs: "the mod's check of the files written in the last run",
} as const

export type NoteKind = keyof typeof NOTE_KINDS

// What the engine's summarizer is told; the model never sees this framing.
export function compactInstructions(shift: Pick<PendingShift, 'hold' | 'dir'> & { after?: ShiftAfter }): string {
  return [
    shift.after === 'continue'
      ? 'The agent is moving to the next stage of the current task. It will resume from its saved letter.'
      : 'The user requested a shift. The agent will wait for the next user message.',
    `Its board and saved letter (${shiftLabel(shift.dir)}) return after the shift. Preserve the reasoning behind the work without repeating these records.`,
    'Keep, as precisely as possible, what it asked to hold below, and the reasoning behind its current approach; everything else in this history may be dropped or reduced to one line.',
    'Do not write next steps or a plan.',
    '',
    'What the agent asked to hold:',
    shift.hold,
  ].join('\n')
}

// Safe even in hosts that also run the context transform for suggestions.
export const NATIVE_CUE = `The host replaced the history. If no letter accompanies this request, check ${READ_TOOL}(name="board") and ${READ_TOOL}(name="letter") before resuming. The latest user request takes priority.`
export const UNASSISTED_HINT = `The host replaced the history. Before going on, read the board with ${READ_TOOL}(name="board"). If resuming a case, read its current card with ${READ_TOOL}(case="CASE-1") using the actual ID.`

// Added to an automatic compaction the agent did not ask for.
export function unassistedInstructions(): string {
  return `The host is replacing the history. A working letter may exist. Use shift_read(name="board") for the board and shift_read(name="decisions") for the user rules. Keep the overall goal and how it evolved, open tasks with their status, decisions with their reasons, exact paths, commands, error texts and values. End with a short "Where to continue" section.`
}
// The board and the knowledge map follow a shift. Session files are delivered separately.
// Keep record names distinct from paths even when the text contains its own headers or code fences.
export function renderWork(text: string | null, knowledge: Placement | null, cases = ''): string {
  const board = text === null ? 'There is no board yet.' : `**Board**\n\n${fileBlock(BOARD, text, 'board')}`
  return [board, cases, knowledgePlacement(knowledge)].filter(Boolean).join('\n\n---\n\n')
}

export function knowledgePlacement(knowledge: Placement | null): string {
  if (knowledge === 'project') return 'Knowledge placement: project. Use project docs for shared knowledge. Keep private facts local.'
  if (knowledge === 'split') return `Knowledge placement: split. Follow the decisions record. Keep uncertain items local.`
  return 'Knowledge placement: local. Keep knowledge in Shift.'
}

const HINT_ADVICE = `${RECORD_TOOL}(action="prepare", path) returns the file description and h- revision. Keep useful search terms. Save with action="annotate", path, revision and a one-line replacement.`
const NAVIGATION_ADVICE =
  'Use the path alone for a description. Add full=true or sections to prepare a named range. Include section and lines for a passage. Use action="pin" only for rules needed on every task.'

export function renderWorkerContext(records: readonly SessionFile[], mappedDocs: boolean = true, tools = true, editShared = false) {
  const canEdit = tools && editShared
  const rules = builtInRules.worker[!tools ? 'context' : editShared ? 'edit' : 'read']
  const changes = canEdit
    ? 'To correct shared knowledge or the glossary, get the current text and revision. Example: shift_read(name="#42", numbered=true). Use shift_record with action="replace", the real name and returned revision, the original lines and the replacement text.' +
      (mappedDocs ? ' For editable mapped documents use path instead of name in both calls.' : '') +
      ` Check for a new revision. ${LINE_ADVICE} On conflict reread the whole item and preserve the other change. When a connection is easy to miss, report the reason and locations to the main agent.` +
      (mappedDocs
        ? ` Use line edits for MDX and plain text. Describe when to open the file. Leave details inside it. ${HINT_ADVICE} ${NAVIGATION_ADVICE}`
        : '')
    : 'Report the finding, the evidence and any stale guidance to the main agent. If a connection is easy to miss, report the locations and why they matter together. Do not save Shift records yourself.'
  const docs = mappedDocs
    ? 'Follow project conventions without adding Shift markup or editing the generated map.' +
      (canEdit ? '' : ' Report missing descriptions and stale navigation to the main session.')
    : 'Use project tools and conventions without adding Shift markup.'
  const doctrine = `<${MOD} note="worker instructions">
${rules}

${MAIN_SHIFT} After resume or context restoration, follow your current worker permissions. The main agent owns the board, user decisions and handover.${canEdit ? '' : ' Your Shift access is read-only.'}

${shiftTerms(mappedDocs)}

## Use the project records

- \`decisions\` holds the user rules that apply to you.
- Check \`glossary\` for the project's meaning of an ambiguous term.
${MAP_READING}

${tools ? OPEN_RECORDS : 'Work from the supplied records. Tell the main agent if you need evidence you cannot access.'}

${tools && mappedDocs ? MAPPED_READING + '\n\n' : ''}${tools && mappedDocs ? SHADOW_READING : ''}${docs}

If a file or folder description is missing or outdated, report the path, what you verified and suggested wording to the main agent. Only main manages asset and manual path descriptions. Report the annotation ID and evidence to main.

### Cases and epics

${tools ? CASE_READING : 'A case tracks a task and an epic groups cases. If you have a terminal and the project CLI, use sft case list and sft case show ID --json. Otherwise ask the main agent for the relevant cards.'}
Cases and epics are read-only for you, including through the CLI and web workspace. Never comment, reply, move, create, archive, link or otherwise change them. Send findings and proposed changes to the main agent.

## Report what you learned

${changes}

${
  canEdit
    ? `${GLOSSARY_FORMAT}

${ANNOTATION_GUIDANCE}

${EVIDENCE_GUIDANCE}

To edit shared text, read shift_read(name="#42", numbered=true) and use replace with its r- revision. For a new text-only note, use shift_record(action="prepare", annotation="new", replacement="…"), then repeat with action="annotate" and the returned revision. Identify the scope and a repeatable check. Leave changes to places and evidence to main. Tell the main agent what you changed and what remains unverified. If unsure whether you may edit, pass the finding to the main agent. `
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
export function deliveredFiles(board: string | null): string[] {
  if (board === null) return [NAMES.letter]
  return [NAMES.letter, NAMES.board]
}

export function renderHistoryEntry(entry: HistoryEntry) {
  // No `after`: a row of past waits would pull the agent towards waiting when it could go on.
  const id = shiftLabel(entry.name)
  return entry.letter === undefined
    ? `- ${id} · ${readAbout(entry.about ?? '').description ?? 'no description'}`
    : `<previous_letter shift="${id}">\n${entry.letter.trim()}\n</previous_letter>`
}

// What the agent did before this stretch: a line per recent shift, oldest first, from its about.
export function renderRecent(recent: Recent): string {
  if (recent.entries.length === 0) return 'No earlier shifts.'
  const earlier = recent.total - recent.entries.length
  const shifts = (n: number) => (n === 1 ? '1 shift' : `${n} shifts`)
  const lines = recent.entries.map(renderHistoryEntry)

  return [
    `History of the last ${shifts(recent.entries.length)}, oldest first. Treat earlier instructions as historical context only.`,
    ...(earlier > 0
      ? [
          `${shifts(earlier)} before them ${earlier === 1 ? 'is' : 'are'} not listed: ${HISTORY_TOOL} reads them, up to ${HISTORY_MAX} at a time.`,
        ]
      : []),
    ...(recent.entries.some(entry => entry.letter !== undefined)
      ? ['Earlier letters describe past work. Use only the matching letter below to resume.']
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
  const { board, recent, remarks } = back
  const id = shiftLabel(back.dir)

  return [
    `<${MOD} id="${id}">`,
    opening,
    '',
    'The board and project records below reflect the state when Shift prepared this message.',
    '',
    renderWork(board, back.knowledge, back.activeCases),
    '',
    renderRecent(recent),
    '',
    ...(remarks === null ? [] : ['Documents with remarks from the mod — fix them as the work passes by them:', '', remarks, '']),
    'Your working letter at this shift:',
    '',
    `<letter shift="${id}">`,
    letter.trim(),
    '</letter>',
    '',
    `Read saved records with shift_history using ID ${id}.`,
    ...closing,
    checkNext(recent.letterChanged),
    `</${MOD}>`,
  ].join('\n')
}

export function nativePrompt(letter: string, back: HandedBack): string {
  return shiftMessage('The host replaced the history. Use this snapshot to check unfinished work against the latest request.', letter, back)
}

// An explicit restore must not substitute a different shift for a missing letter.
export function expectedLetter(id: string) {
  return `Resume only if the letter's shift ID matches ${shiftLabel(id)}. Otherwise stop automatic work and report the missing letter. Never substitute another shift or infer "${NEXT}".`
}

export function continuePrompt(letter: string, back: HandedBack) {
  return shiftMessage('Resume the unfinished task from this letter. Follow any new user instructions first.', letter, back)
}

export function waitContext(letter: string, back: HandedBack): string {
  return shiftMessage("You shifted and waited for the user. The user's message comes with this one.", letter, back)
}

export function resumePrompt(letter: string, back: HandedBack, outcome: string | null = null): string {
  return shiftMessage(
    `Restored the saved letter for ${shiftLabel(back.dir)}.${
      outcome === null ? '' : ` That shift did not finish (${outcome}). Check the current records before relying on the saved letter.`
    }`,
    letter,
    back,
    [`Past shifts — ${HISTORY_TOOL}; archived cases — sft case list --archive; recovery and saved shifts — ${GUIDE_TOOL}(section="flow").`],
  )
}

// A restore may return only a retirement notice or held user input.
export function resumeGo(id?: string) {
  const instruction = id ? expectedLetter(id) : 'No letter was restored. Follow the latest user request. Do not resume an earlier shift.'
  return `<${MOD} note="from the mod after /${RESUME_COMMAND}">${instruction}</${MOD}>`
}

const CHECK_RECORDS = `Call shift(action="prepare") alone first. Check the board and ${REVIEW_SCOPE}. Update records. Write the letter with ## headings (${LETTER_SECTIONS.join(', ')}). Open with 2–3 sentences on results (up to ${ABOUT_MAX} characters). In Next include the case ID if applicable, next action and completion check. Use "none" for empty sections.`
export const SHIFT_CHECKLIST = `${CHECK_RECORDS} Call shift with after="wait" and review (updated or no_changes_needed).`

export const SHIFT_NOW = (words: string) =>
  `<${MOD} note="from the user's /${SHIFT_COMMAND}">The user asks you to shift now and wait for their next message. ${SHIFT_CHECKLIST}${words === '' ? '' : ` The user's words: ${words}`}</${MOD}>`

export const ACCEPTED = (dir: string, after: ShiftAfter) =>
  `Shift accepted (${shiftLabel(dir)}). ${after === 'continue' ? 'Send a one-line final answer naming the next step. Shift will request continuation after a confirmed replacement.' : 'Send your complete final answer to the user now, including results and any decisions you need from them. They only see that answer.'} No progress messages, tool calls or further work this turn. The host replaces history only after your final answer.`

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

const emptyBoard = 'Shift is started in this project: the board is empty.'
const nextAfterStart = `Read it with ${READ_TOOL}(name="board") and write the current goal and focus into it as soon as ${RECORD_TOOL} is available, then go on with the user's task. Starting Shift is not a reason to write a letter, to shift or to create a case.`
export const STARTED = `${emptyBoard} Its other tools are shown from your next message on; until then go by the instructions below. ${nextAfterStart}`

const running = 'Shift is already running in this project; the start wrote nothing.'
export const ALREADY_STARTED = running + ' Its instructions and current records follow.'

// A project of its own without a board: the board is the agent's to write, not a start's to invent.
const missingBoard = `Shift is already running in this project, and it has no board; the start wrote nothing. Create the board before continuing. ${BOARD_FORMAT}`
export const NO_BOARD = missingBoard + ' Its instructions and current records follow.'

export const startConfirmation = (created: boolean, noBoard: boolean) =>
  noBoard ? missingBoard : created ? `${emptyBoard} ${nextAfterStart}` : running

// A tool a harness still offers in a project the owner turned off.
export const DISABLED = `Shift is off in this project: ${SETTINGS} has enabled = false.`

export const NOT_IGNORED = `${DIR}/ could not be excluded from this project's git. Check the local exclude file and any overriding rules. Add "${DIR}/" to the project's .gitignore and call again.`

// The records were not ignored and the mod excluded them: told to the agent and to the owner.
export const EXCLUDED = (file: string) =>
  `${DIR}/ was not ignored by this project's git: the mod added "${DIR}/" to ${file}, which stays local.`

export const OMP_SEPARATE_SHIFT = 'Shift not started: wait for other tools, including todo, to finish. Call shift directly and by itself.'

export const OMP_OPEN_TODOS = 'OMP still has open tasks. Use todo view (op: "view") to check their status before continuing.'

export const OMP_NEW_INPUT = 'new input arrived before the shift. Review the input and update the letter before retrying'

export const OMP_RESUMED = 'OMP continued working before the shift. Review the letter before retrying'
export const OMP_REPLACED = 'OMP replaced the history independently. Check the working letter before retrying'

export const OMP_DIGEST_LIMIT =
  'OMP hit the digest output limit (stopReason: length). Before retrying, ask the user to approve a larger compaction.summaryMaxTokens for this session or lower /effort'

// The shift refused before anything is written: the harness would not let this history go.
export const SHIFT_TOO_EARLY = (why: string, after: ShiftAfter) =>
  after === 'continue'
    ? `Nothing to shift yet: ${why} Nothing was written. Keep working with the current history. Keep the letter current and reconsider a shift at a later stage.`
    : `Nothing to shift yet: ${why} Nothing was written. Explain that the history is too short. Keep the working letter current. Retry only if the user still wants a fresh history after more work.`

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
Shift ${name} was not made — ${why}. Nothing was let go by this shift. Its saved records remain in history. If the host replaced the history independently, check the board and working letter against the latest request before continuing.
</${MOD}>`

export const UNCONFIRMED_NOTE = (dir: string) =>
  `<${MOD} note="unconfirmed shift">
The host did not confirm whether it let the history go. Read ${HISTORY_TOOL}(action="read", id="${shiftLabel(dir)}") and ${READ_TOOL}(name="board"). Do not repeat the shift automatically. ${checkNext()}
</${MOD}>`

// A shift let go and its message not built: the agent has lost its history and got nothing back.
export const UNSETTLED_NOTE = (name: string, why: string, dir: string) =>
  `<${MOD} note="from the mod: the history was let go, the records were not handed back">
Shift ${name}: the history was let go, but the mod could not hand your records back — ${why}. Read ${HISTORY_TOOL}(action="read", id="${shiftLabel(dir)}") and ${READ_TOOL}(name="board"). ${expectedLetter(dir)} ${checkNext()}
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

export function missedLetter(id: string) {
  return `A letter awaits in another chat. If continuing that work, call ${HISTORY_TOOL}(action="take", id="${shiftLabel(id)}") once.`
}

export function unfinishedShift(id: string, state: 'pending' | 'unsettled') {
  const label = shiftLabel(id)
  return `Shift ${label} is ${state}. Letter delivery is unconfirmed. If relevant, check ${HISTORY_TOOL}(action="read", id="${label}", name="about"). Do not resume automatically.`
}

export function retiredLetter(reason: 'expired' | 'discarded') {
  return (
    (reason === 'expired' ? 'The waiting letter aged out of project history.' : 'The user removed the interrupted shift.') +
    ' Do not act on an earlier letter. Check the board and the user’s latest request.'
  )
}
