import { BOARD_MAX_LINES, BOARD_SECTIONS, GLOSSARY_MAX_LINES, KINDS, KNOWLEDGE_MAX_LINES, TOOL } from '../layout'
import type { SupportLevel } from '../types'
import { REVIEW_SCOPE } from './tools'

export const BOARD_FORMAT = `List outcomes under ## ${BOARD_SECTIONS[0]}. Under ## ${BOARD_SECTIONS[1]} explain what matters now and why. Keep conditions that affect other chats. Leave status lists and completed work on the case tracker. No dates, at most ${BOARD_MAX_LINES} lines. Write "none" for empty sections.`

export const GLOSSARY_FORMAT = `In glossary, give each project term a ## heading. Use English labels, one line each. Write Means: with a short definition in the term’s language. Optional fields are Variants:, Avoid: and Where:. For an inferred meaning add Unconfirmed: with a question and remove it after confirmation. Keep terms and variants unique. No dates, at most ${GLOSSARY_MAX_LINES} lines.`

export const KNOWLEDGE_FORMAT = `Save only verified findings. Use one record per subject, named kind:subject, with kind and about in frontmatter. No dates, at most ${KNOWLEDGE_MAX_LINES} lines. In runbook and experience, put \`<!-- shift:summary When to open. -->\` on the first nonblank line under each ## topic. Name the task or symptom in the ## title or summary. A topic can stand alone. Each ### runbook task needs a command block or \`**Steps.**\` followed by \`${KINDS.runbook.join(' and ')}\` with the result. Each ### experience entry needs ${KINDS.experience.map(field => '`' + field + '`').join(' and ')}.`

export const MECHANISM_FORMAT = `For mechanism:subject use kind: mechanism, a # title and scope. Keep code locations in the source map so the explanation can stand on its own. Explain the steps and invariants under ## Flow. Give a repeatable check and expected result under ## Verification. Keep it self-contained without links or section hints.`

export const MAIN_SHIFT = 'Only the main chat can shift.'
export function supportLabel(level: SupportLevel) {
  return level === 1 ? 'Shift Full.' : 'Shift Full + Exp.'
}
export const MEMORY_ONLY =
  'Shift Full. Maintain project knowledge, the board and your working letter. The host controls history replacement. Do not call shift.'
export const WAIT_ONLY =
  'Shift Full + Exp. Only an explicit request for a fresh history calls for shift with after="wait". The next user message resumes the work.'

export function shiftChoice(canContinue: boolean) {
  if (!canContinue) return WAIT_ONLY
  return 'Shift Full + Exp. Use after="wait" when the user requests a fresh history and should resume with their next message. You may choose after="continue" on your own between major stages of an unfinished task, even before a reminder. Use it when the next step is clear and fresh context would help more than the details you would lose. Do not use continue while waiting for a user decision.'
}

export const SHADOW_OVERVIEW =
  'Shadow Docs builds the map from selected files. A private description helps readers choose a file and skip the search. Descriptions and named passages stay in this working tree across shifts.'

// Helpers need the vocabulary even when they have no tools. Only main gets instructions for a shift.
export function shiftTerms(shadow: boolean) {
  return `## Shift terms
- A shift gives the main chat fresh context for the same task. A stretch is the work between shifts. The board holds goals; the letter carries progress and next steps. Hold records constraints to preserve. An explicit shift also passes them to the host.
- Use runbook:topic for steps and expected results, experience:topic for a symptom, cause and remedy.
- ${shadow ? SHADOW_OVERVIEW : 'Shadow Docs can map selected documents with private navigation hints.'}
- Shadow Code: mechanism records (mechanism:topic) explain how code works and how to check it. Optional source bindings flag claims to recheck after edits.`
}

export function shiftCycle(level: SupportLevel, canContinue = true) {
  const routine = `Keep the board, letter and ${REVIEW_SCOPE} current as you finish each stage. When Shift asks you to save progress, update the board and save your private working letter now, then keep working. Revise Next if the plan changes. The host replaces history when needed. If no letter arrives after replacement, use shift_read(name="board") and shift_read(name="letter") before resuming. Check the latest request and actual results. Skip completed work.`
  if (level === 1) return `${MEMORY_ONLY} ${routine}`
  return `${routine}

${shiftChoice(canContinue)} To shift, call ${TOOL}(action="prepare") alone. Review the records, finish the letter and call ${TOOL} alone with after and review. End the turn on acceptance. For a simple pause, save the letter and answer normally.`
}
