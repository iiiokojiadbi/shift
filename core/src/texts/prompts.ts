import { readAbout } from '../about'
import {
  ABOUT_MAX,
  atPlaces,
  BOARD,
  DIR,
  GUIDE_TOOL,
  HISTORY_MAX,
  HISTORY_TOOL,
  LETTER,
  LETTER_SECTIONS,
  MOD,
  NAMES,
  NEXT,
  OWNER,
  RECORD_TOOL,
  RESUME_COMMAND,
  SETTINGS,
  SHIFT_COMMAND,
  START_TOOL,
  TOOL,
} from '../layout'
import type { Placement, Settings } from '../settings'
import type { HandedBack, HistoryEntry, PendingShift, Recent, SessionFile, ShiftAfter, SupportLevel, Work } from '../types'
import { LINE_ADVICE, REVIEW_SCOPE } from './tools'

// The `note=` of each kind of note the mod tells the agent, so it tells the note from what the note came with.
export const MEMORY_ONLY =
  'Shift level 1: project memory only. Keep the board and working letter current as you work. The host controls history replacement. Do not call shift.'
export const SERVER_HINT =
  'For level 3, start the shared App Server with `codex app-server daemon start`, then reopen the terminal without options that force embedded mode (e.g. --no-daemon, --profile or --strict-config).'
export const WAIT_ONLY = 'Shift level 2: use after="wait" only. The next user message resumes the work.'
export const UPGRADE_NOTE =
  'Before other work, run shift_setup(section="migration") and shift_guide(section="migration"). Reconcile any waiting letter with the board. Complete the safe migration steps now. Once verified, write a fresh letter preserving the original request and shift with review, even before a hint.'

export function documentationSwitch(mode: string, map: string) {
  return mode === 'Native'
    ? 'Documentation switched to Native. Use the project files directly.'
    : `Documentation switched to ${mode}. Reread the current map in ${map}.`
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
    `Its board (${shift.board}) and saved letter (${shift.dir}) return after the shift. Preserve the reasoning behind the work without repeating these records.`,
    'Keep, as precisely as possible, what it asked to hold below, and the reasoning behind its current approach; everything else in this history may be dropped or reduced to one line.',
    'Do not write next steps or a plan.',
    '',
    'What the agent asked to hold:',
    shift.hold,
  ].join('\n')
}

// Added to an automatic compaction the agent did not ask for.
export function unassistedInstructions(files: Settings['files']): string {
  return atPlaces(
    `The agent did not shift before this point. A working letter may exist. Its current board is identified by ${BOARD}, the user's decisions at ${OWNER}. Keep the overall goal and how it evolved, open tasks with their status, decisions with their reasons, exact paths, commands, error texts and values. End with a short "Where to continue" section.`,
    files,
  )
}

// The board and the knowledge map follow a shift. Session files are delivered separately.
// Each file goes in a tag with its path: the records carry headings and code blocks of their own, so neither can mark where a file ends.
export function renderWork(work: Work | null, knowledge: Placement | null, owner: string): string {
  const board = work === null ? `There is no board at ${BOARD}.` : `**Board**\n\n${fileBlock(BOARD, work.board)}`
  return [board, knowledgePlacement(knowledge, owner)].join('\n\n---\n\n')
}

export function knowledgePlacement(knowledge: Placement | null, owner = OWNER): string {
  if (knowledge === 'project') return 'Knowledge placement: project. Use project docs for shared knowledge. Keep private facts local.'
  if (knowledge === 'split') return `Knowledge placement: split. Follow ${owner}. Keep uncertain items local.`
  return 'Knowledge placement: local. Keep knowledge in Shift.'
}

export const SHADOW_OVERVIEW =
  'Shadow Docs: Shift builds the map from selected files and their headings. Private hints stay in this working tree across shifts. Explain when to open a section so the next reader can skip the search. Follow project conventions without adding Shift markup or editing the generated map.'
export const ADDRESS_ADVICE =
  'Combine the file number with a section code at any depth. Use shift_read(ids=["125b","127c"]) or doc_outline(id="125"). Copy any trailing generation digits. If unavailable, refresh the outline or use paths.'
export const NAVIGATION_ADVICE =
  'If a passage took work to find, leave a hint while you have it open. Describe large or folded files. For repetitive logs or archives, use shift_record(action="selective", path, revision, sections) to show useful entry points at startup. Use automatic to reset. Pin only short rules needed on every task with shift_record(action="pin", path, revision, section, lines). Check hints marked for review against the current source.'

export const MAIN_SHIFT = 'Only the main chat can shift.'

export function renderWorkerContext(records: readonly SessionFile[], managed: boolean | 'shadow' = true, tools = true, editShared = false) {
  const changes =
    tools && editShared
      ? 'Use shift_record (read or list by name, then replace at the current revision) for GLOSSARY.md and knowledge/*.md.' +
        (managed ? ' For mapped documents use shift_read(numbered=true), then shift_record with path and the returned revision.' : '') +
        ' ' +
        LINE_ADVICE +
        (managed === 'shadow'
          ? ' Use line edits for MDX and plain text. For hints, shift_record inspect by path, then annotate with its revision, replacement and optional section. Use a unique title and current numbered lines for a virtual section or pin. ' +
            NAVIGATION_ADVICE
          : '') +
        ' Reread after conflicts. Report changes and any remaining work to the main session.'
      : 'Your Shift access is read-only. Report results, conflicts, verified procedures and pitfalls, and needed record changes to the main session. Flag mechanisms worth explaining or clarifying so the next stretch can skip retracing code.'
  const docs =
    managed === 'shadow'
      ? SHADOW_OVERVIEW +
        (tools ? ' ' + ADDRESS_ADVICE : '') +
        (tools && editShared ? '' : ' Report missing descriptions and stale navigation to the main session.')
      : managed
        ? 'Follow the project style and use the map for managed docs.'
        : 'Native docs: use project tools and conventions without adding Shift markup.'
  const doctrine = `<${MOD} note="worker instructions">
${MAIN_SHIFT} After resume or context restoration, follow your current worker permissions.
Follow the user's decisions and use the project glossary. ${docs}${tools ? ' Open relevant knowledge and linked ↳ topics with shift_read when available.' : ''} ${changes}
</${MOD}>`
  const files = records.length ? records.map(each => fileBlock(each.path, each.text)).join('\n\n') : null
  const observation = { role: 'worker' as const, doctrine, files }
  return { observation, text: files === null ? doctrine : `${doctrine}\n\n${files}` }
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
      ...files.map(each => fileBlock(each.path, each.text)),
      `</${MOD}>`,
    ].join('\n\n'),
    counts,
  )
}

export function fileBlock(path: string, text: string): string {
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
    ? `- ${entry.name} · ${readAbout(entry.about ?? '').description ?? 'no about.md'}`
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
      ? ['Earlier letters describe past work. Continue from the current letter below.']
      : []),
    '<shifts>',
    ...lines,
    '</shifts>',
  ].join('\n')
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
    'Your current board follows. The session files were read again after this shift.',
    '',
    renderWork(work, back.knowledge, back.owner),
    '',
    renderRecent(recent),
    '',
    ...(remarks === null ? [] : ['Documents with remarks from the mod — fix them as the work passes by them:', '', remarks, '']),
    'Your letter to yourself, written right before the shift:',
    '',
    `<letter shift="${dir}">`,
    letter.trim(),
    '</letter>',
    '',
    `Read saved records with shift_history using ID ${dir}.`,
    ...closing,
    `</${MOD}>`,
  ].join('\n')
}

export function continuePrompt(letter: string, back: HandedBack): string {
  return shiftMessage('Shift done. You continue from where you stopped.', letter, back, [`Continue from "${NEXT}".`])
}

// The turn after a let-go whose message the harness already put into the replacement history: the letter, the board
// and the other records are above this line, so only the turn has to be started, never the message told twice.
export const WAKE = `The shift is done and your letter is above. Continue from "${NEXT}".`
export const OMP_WAKE = 'Resume the work from the Shift letter accompanying this turn.'

export function waitContext(letter: string, back: HandedBack): string {
  return shiftMessage("You shifted and waited for the user; the user's message comes with this one.", letter, back, [])
}

export function resumePrompt(letter: string, back: HandedBack, outcome: string | null = null): string {
  return shiftMessage(
    `You pick up the work from the last shift: this is a new session, you have no history of the previous one, only the records.${
      outcome === null
        ? ''
        : ` That shift did not finish — "${outcome}": its letter was written when it was accepted, the records below are as they are now; where they differ, the records are the later state.`
    }`,
    letter,
    back,
    [
      `Past shifts — ${HISTORY_TOOL}; archived cases — sft case list --archive; how a shift works — ${GUIDE_TOOL}(section="flow").`,
      `Check "${NEXT}" against what is on disk now and continue from the first step not done; the user's accompanying request takes priority.`,
    ],
  )
}

// What starts the turn after /unshift when the owner wrote nothing with it: the letter is already in the history.
export const RESUME_GO = `<${MOD} note="from the mod after /${RESUME_COMMAND}">Pick up from the shift above: continue from "${NEXT}".</${MOD}>`

const CHECK_RECORDS = `Check the board and ${REVIEW_SCOPE}. Update records. Write ${LETTER} with ## headings (${LETTER_SECTIONS.join(', ')}). Open with 2–3 sentences on results (up to ${ABOUT_MAX} characters). In Next include the case ID if applicable, next action and completion check. Use "none" for empty sections.`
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
  continue: 'End the turn with one line and do nothing more',
  wait: 'End the turn with your answer to the user, whole — what you did and found, what you ask them to decide — and do nothing more: it is all the user reads before you wait, they see neither your records nor this call',
}

export const ACCEPTED = (dir: string, after: ShiftAfter) =>
  `Shift accepted, read its records with shift_history ID ${dir}. ${TURN_END[after]}. After the turn the stretch's history is let go, and you continue from the letter${after === 'wait' ? " with the user's next message" : ''}.`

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

export const STARTED = `Shift is started in this project: ${BOARD} is an empty board. Its other tools are shown from your next message on; until then go by the instructions below. Read the board — it says "none" — and write the current goal and focus into it as soon as ${RECORD_TOOL} is available, then go on with the user's task. Starting Shift is not a reason to write a letter, to shift or to create a case.`

export const ALREADY_STARTED =
  'Shift is already running in this project; the start wrote nothing. Its instructions and current records follow.'

// A project of its own without a board: the board is the agent's to write, not a start's to invent.
export const NO_BOARD = `Shift is already running in this project, and it has no board; the start wrote nothing. Create ${BOARD} with the current goal and focus — the format is in ${GUIDE_TOOL}(section="board") — then go on. Its instructions and current records follow.`

// A tool a harness still offers in a project the owner turned off.
export const DISABLED = `Shift is off in this project: ${SETTINGS} has enabled = false.`

export const NOT_IGNORED = `${DIR}/ could not be excluded from this project's git. Check the local exclude file and any overriding rules. Add "${DIR}/" to the project's .gitignore, or ask the user to set commit = true in ${SETTINGS}, and call again.`

// The records were not ignored and the mod excluded them: told to the agent and to the owner.
export const EXCLUDED = (file: string) =>
  `${DIR}/ was not ignored by this project's git: the mod added "${DIR}/" to ${file}, which stays local. To commit the records with the project, the user sets commit = true in ${SETTINGS}.`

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
The host did not confirm whether it let the history go. Check shift_history(action="read", id="${dir}"), ${BOARD} and the user's latest message before continuing. Do not repeat the shift automatically.
</${MOD}>`

// A shift let go and its message not built: the agent has lost its history and got nothing back.
export const UNSETTLED_NOTE = (name: string, why: string, dir: string) =>
  `<${MOD} note="from the mod: the history was let go, the records were not handed back">
Shift ${name}: the history was let go, but the mod could not hand your records back — ${why}. Read the letter of this shift, shift_history(action="read", id="${dir}") — the one it accepted, whatever ${LETTER} holds now — then ${BOARD}, and continue from "${NEXT}".
</${MOD}>`

// The owner's messages held back while the history was let go, after the letter: their words as they wrote them.
export const HELD_NOTE = (texts: readonly string[]) =>
  `<${MOD} note="from the mod: the user wrote while you shifted">The user sent ${texts.length === 1 ? 'this message' : `these ${texts.length} messages`} while the history was let go; the mod held ${texts.length === 1 ? 'it' : 'them'} back to reach you after your letter. ${texts.length === 1 ? 'It goes' : 'They go'} first, before "${NEXT}".</${MOD}>\n\n${texts.join('\n\n')}`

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
    ' Check the current board and the user’s message before continuing.'
  )
}
