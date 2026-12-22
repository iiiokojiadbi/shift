import { GUIDE_TOOL, TOOL } from '../layout'
import type { SupportLevel } from '../types'
import { REVIEW_SCOPE } from './tools'

export const MAIN_SHIFT = 'Only the main chat can shift.'
export const MEMORY_ONLY =
  'Shift level 1. Maintain project knowledge, the board and your working letter. The host controls history replacement. Do not call shift.'
export const WAIT_ONLY = 'Shift level 2: use after="wait" only. The next user message resumes the work.'

export const SHADOW_OVERVIEW =
  'Shadow Docs builds the map from selected files and headings. Private navigation hints stay in this working tree across shifts. They tell readers when to open a passage so they can skip the search.'

// Helpers need the vocabulary even when they have no tools. Only main gets instructions for a shift.
export function shiftTerms(shadow: boolean) {
  return `## Shift terms
- A shift gives the main chat fresh context for the same task. A stretch is the work between shifts.
- The board holds shared goals and focus. Before shifting, the main chat writes itself a letter with progress and next steps. The letter returns with project records. Hold tells the host what to keep.
- ${shadow ? SHADOW_OVERVIEW : 'Shadow Docs can map selected documents with private navigation hints.'}
- Shadow Code uses mechanism records to explain how code works. Optional source bindings flag claims to recheck after edits.`
}

export function shiftCycle(level: SupportLevel) {
  if (level === 1) return MEMORY_ONLY
  return `History growth triggers shift hints. Wait for a hint or user request before starting a context shift. A soft hint allows a shift between stages. At the final hint shift now. Review ${REVIEW_SCOPE}. Update records, finish the letter (${GUIDE_TOOL}(section="letter")) and call ${TOOL} with review. ${level === 2 ? WAIT_ONLY : 'Use after="wait" for user input or "continue" to resume automatically.'}`
}

export function termsGuide(level: SupportLevel, shadow: boolean) {
  return `${shiftTerms(shadow)}

Sessions include the map, rules and glossary. Runbooks give steps; experience explains pitfalls. Cases track tasks; ideas capture possibilities.

${shiftCycle(level)}${level === 1 ? '' : ' Use review="updated" for edits to those records this stretch, otherwise "no_changes_needed". The letter alone does not count.'}

Write progress in Where I am, actions in Next, checks in Unverified and constraints in Hold. Check Next against the board and latest request on return.`
}
