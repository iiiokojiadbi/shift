import { BOARD_MAX_LINES, BOARD_SECTIONS, GLOSSARY_MAX_LINES, KINDS, KNOWLEDGE_MAX_LINES, TOOL } from '../layout'
import type { SupportLevel } from '../types'
import { REVIEW_SCOPE } from './tools'

export const BOARD_FORMAT = `List outcomes under ## ${BOARD_SECTIONS[0]}. Under ## ${BOARD_SECTIONS[1]} keep only active work and conditions that affect other chats. Record results on the case before removing finished work. No dates, at most ${BOARD_MAX_LINES} lines. Write "none" for empty sections.`

export const GLOSSARY_FORMAT = `In glossary, give each project term a ## heading. Use English labels, one line each. Write Means: with a short definition in the term’s language. Optional fields are Variants:, Avoid: and Where:. For an inferred meaning add Unconfirmed: with a question and remove it after confirmation. Keep terms and variants unique. No dates, at most ${GLOSSARY_MAX_LINES} lines.`

export const KNOWLEDGE_FORMAT = `Save only verified findings. Use one record per subject, named kind:subject, with kind and about in frontmatter. No dates, at most ${KNOWLEDGE_MAX_LINES} lines. Preserve legacy formats. In runbook and experience, put \`<!-- shift:summary When to open. -->\` on the first nonblank line under each ## topic. Name the task or symptom in the ## title or summary. A topic can stand alone. Each ### runbook task needs a command block or \`**Steps.**\` followed by \`${KINDS.runbook.join(' and ')}\` with the result. Each ### experience entry needs ${KINDS.experience.map(field => '`' + field + '`').join(' and ')}.`

export const MECHANISM_FORMAT = `For mechanism:subject use kind: mechanism, a # title and scope. Under ## Entry points use only bullets like - \`src/session.ts\` — restores the letter. Explain the steps and invariants under ## Flow. Give a repeatable check and expected result under ## Verification. Keep it self-contained without links or section hints.`

export const MAIN_SHIFT = 'Only the main chat can shift.'
export const MEMORY_ONLY =
  'Shift level 1. Maintain project knowledge, the board and your working letter. The host controls history replacement. Do not call shift.'
export const WAIT_ONLY = 'Shift level 2: use after="wait" only. The next user message resumes the work.'

export const SHADOW_OVERVIEW =
  'Shadow Docs builds the map from selected files and headings. Private navigation hints stay in this working tree across shifts. They tell readers when to open a passage so they can skip the search.'

// Helpers need the vocabulary even when they have no tools. Only main gets instructions for a shift.
export function shiftTerms(shadow: boolean) {
  return `## Shift terms
- A shift gives the main chat fresh context for the same task. A stretch is the work between shifts. The board holds goals; the letter carries progress and next steps. Hold tells the host what to keep.
- Use runbook:topic for steps and expected results, experience:topic for a symptom, cause and remedy.
- ${shadow ? SHADOW_OVERVIEW : 'Shadow Docs can map selected documents with private navigation hints.'}
- Shadow Code: mechanism records (mechanism:topic) explain how code works and how to check it. Optional source bindings flag claims to recheck after edits.`
}

export function shiftCycle(level: SupportLevel) {
  if (level === 1) return MEMORY_ONLY
  return `Shift only on request or a hint. A soft hint allows a shift between stages. At the final hint shift now. Call ${TOOL}(action="prepare") alone. Review ${REVIEW_SCOPE}. Update records, use the returned format to finish the letter and call ${TOOL} alone with after and review. ${level === 2 ? WAIT_ONLY : 'Use after="wait" for input or "continue" to resume automatically.'} End the turn immediately on acceptance.`
}
