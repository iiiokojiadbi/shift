import { BOARD, BOARD_MAX_LINES, BOARD_SECTIONS, DECISIONS, DECISIONS_SECTION, GLOSSARY, LETTER_SECTIONS, NAMES, SETTINGS } from '../layout'
import { dated, missingSections, overLimit, quote, sections } from '../markdown'
import type { Project } from '../project/load'
import type { Work } from '../types'
import { checkGlossary } from './glossary'

export function checkLetter(text: string): string | null {
  const missing = missingSections(text, LETTER_SECTIONS, 'The letter')
  if (missing !== null) return missing
  const found = sections(text)
  const empty = LETTER_SECTIONS.filter(name => found.get(name) === '')
  if (empty.length > 0) return `The letter has empty sections: ${quote(empty)}. Nothing to say — write "none".`

  return null
}

// The records against the previous shift's snapshot; a refusal names the files at the places the settings give.
export function checkWork(
  work: Pick<Work, 'board' | 'glossary' | 'decisions'>,
  project: Pick<Project, 'settings' | 'problem'>,
): string | null {
  const settingsProblem = checkSettings(project)
  if (settingsProblem !== null) return settingsProblem
  const boardProblem = checkBoard(work.board)
  if (boardProblem !== null) return boardProblem

  const decisionsProblem = checkDecisions(work.decisions)
  if (decisionsProblem !== null) return decisionsProblem

  const glossaryProblem = checkGlossary(work.glossary, 'glossary')
  if (glossaryProblem !== null) return glossaryProblem

  return null
}

// After the agent wrote one record: only the checks of that file, so a broken record is seen as it is written, not
// hundreds of K later at the shift. `path` is from the project's root; null for a file that is not a record.
export function checkWritten(
  path: string,
  work: Pick<Work, 'board' | 'glossary' | 'decisions'>,
  project: Pick<Project, 'settings' | 'problem'>,
): string | null {
  let problem: string | null = null
  if (path === SETTINGS) problem = checkSettings(project)
  else if (path === BOARD) problem = checkBoard(work.board)
  else if (path === DECISIONS) problem = checkDecisions(work.decisions)
  else if (path === GLOSSARY) problem = checkGlossary(work.glossary, 'glossary')
  return problem
}

function checkSettings(project: Pick<Project, 'problem'>): string | null {
  return project.problem === null ? null : `${project.problem} The file is the user's: tell them, and do not shift until it is fixed.`
}

export function checkBoard(board: string): string | null {
  const headings = sections(board)
  const misplaced = headings.has('User decisions') ? 'User decisions' : DECISIONS_SECTION
  if (headings.has(misplaced)) {
    return `The board has an "## ${misplaced}" section. Move project-wide rules to the decisions record. Move case-specific decisions to their Shift cards. Then remove the section from the board and call again.`
  }
  const boardMissing = missingSections(board, BOARD_SECTIONS, 'The board')
  if (boardMissing !== null) return boardMissing

  return (
    overLimit(
      'The board',
      board,
      BOARD_MAX_LINES,
      'it has become a diary. Keep the stage goals and shared focus. Put the next step in the letter.',
    ) ?? dated('the board', board, "The board has no dates — each shift's time is recorded by itself.")
  )
}

export type Recipient = 'main' | 'all' | 'worker'
export function decisionScope(line: string) {
  const match = /^(\[tasks [\w.-]+(?:, [\w.-]+)*\] · )?(?:Permanent(?: (main|worker|all))?|Until (\S.*))$/.exec(line)
  if (!match) return null
  return { tasks: match[1] ?? '', recipient: (match[2] ?? 'all') as Recipient, until: match[3] ?? '' }
}

// Select only the delivered copy. Keep the original record intact for edits and snapshots.
export function decisionsForSession(text: string, role: 'main' | 'worker', compact = false) {
  const lines = text.split('\n')
  const selected: string[] = []
  let heading: string | undefined
  let omitted = false
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ''
    const line = raw.trim()
    if (line.startsWith('## ')) {
      heading = raw
      continue
    }
    if (!line) continue
    const scope = line.startsWith('- ') && decisionScope(lines[i + 1]?.trim() ?? '')
    if (scope && scope.recipient !== 'all' && scope.recipient !== role) {
      omitted = true
      i++
      continue
    }
    if (heading) {
      if (selected.length) selected.push('')
      selected.push(heading, '')
      heading = undefined
    }
    selected.push(raw)
  }
  if (!omitted && !compact) return text
  return selected.some(line => line.trim().startsWith('- ')) ? selected.join('\n') : 'none'
}

export function checkDecisions(decisions: string | null): string | null {
  if (decisions === null) return `No decisions: create it with the user's decisions every new main chat needs to know, or "none".`
  if (decisions.trim() === '') return `decisions is empty. No decisions yet — write "none".`
  const general = dated('decisions', decisions, "The user's decisions have no dates: a newer word rewrites the older line.")
  if (general) return general

  const lines = decisions.split('\n').map(line => line.trim())
  if (lines.filter(line => line && !/^#{1,2} /.test(line)).join('\n') === 'none') return null
  let rules = 0
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? ''
    if (!line || /^#{1,2} /.test(line)) continue
    if (!/^- \S/.test(line)) return `decisions line ${index + 1}: write a decision as "- <rule>" or "none" for an empty record.`
    const scope = lines[++index] ?? ''
    if (!decisionScope(scope))
      return `decisions line ${index + 1}: follow the decision with "Permanent", "Permanent main", "Permanent worker" or "Until <observable outcome>". Use "Until" for temporary project rules. Optionally prefix it with "[tasks ID, ID] · ".`
    rules++
  }
  return rules ? null : `decisions: write a decision or "none".`
}

export function recordProblem(name: string, text: string) {
  switch (name) {
    case NAMES.board:
      return checkBoard(text)
    case NAMES.decisions:
      return checkDecisions(text)
    case NAMES.glossary:
      return checkGlossary(text, 'glossary')
    case NAMES.letter:
      return checkLetter(text)
    case NAMES.map:
      return null
    default:
      return /^annotations\/[1-9]\d*\.md$/.test(name) && text.trim() ? null : 'Supply a nonempty annotation.'
  }
}
