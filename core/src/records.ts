import { checkGlossary } from './glossary'
import {
  atPlaces,
  BOARD,
  BOARD_MAX_LINES,
  BOARD_SECTIONS,
  DIR,
  GUIDE_TOOL,
  KINDS,
  KNOWLEDGE,
  KNOWLEDGE_GROUPS,
  KNOWLEDGE_MAX_LINES,
  knowledgeGroup,
  LETTER_SECTIONS,
  NAMES,
  OWNER_SECTION,
  SETTINGS,
} from './layout'
import {
  blocks,
  dated,
  frontmatter,
  mappedSections,
  mapSectionRows,
  missingSections,
  overLimit,
  quote,
  sections,
  title,
  unfenced,
} from './markdown'
import { isInside, normalize } from './paths'
import type { Project } from './project'
import { agentName } from './record-names'
import { readSaved, savedEntries, type SavedEntry } from './saved'
import type { Kind, KnowledgeFile, Work } from './types'

export function checkLetter(text: string): string | null {
  const missing = missingSections(text, LETTER_SECTIONS, 'The letter')
  if (missing !== null) return missing
  const found = sections(text)
  const empty = LETTER_SECTIONS.filter(name => found.get(name) === '')
  if (empty.length > 0) return `The letter has empty sections: ${quote(empty)}. Nothing to say — write "none".`

  return null
}

// The records against the previous shift's snapshot; a refusal names the files at the places the settings give.
export function checkWork(work: Work, project: Pick<Project, 'settings' | 'problem'>): string | null {
  const problem = checkRecords(work, project)

  return problem === null ? null : atPlaces(problem, project.settings.files)
}

function checkRecords(work: Work, project: Pick<Project, 'settings' | 'problem'>): string | null {
  const settingsProblem = checkSettings(project)
  if (settingsProblem !== null) return settingsProblem
  const boardProblem = checkBoard(work.board)
  if (boardProblem !== null) return boardProblem

  const ownerProblem = checkOwner(work.owner, { allowLegacy: true })
  if (ownerProblem !== null) return ownerProblem

  for (const file of work.knowledge) {
    const problem = checkKnowledge(file)
    if (problem !== null) return problem
  }

  const glossaryProblem = checkGlossary(work.glossary, 'glossary')
  if (glossaryProblem !== null) return glossaryProblem

  return null
}

// After the agent wrote one record: only the checks of that file, so a broken record is seen as it is written, not
// hundreds of K later at the shift. `path` is from the project's root; null for a file that is not a record.
export function checkWritten(path: string, work: Work, project: Pick<Project, 'settings' | 'problem'>): string | null {
  const { files } = project.settings
  const [dir, name = '', rest] = path.split('/').slice(1)
  const inShift = path.startsWith(`${DIR}/`)
  let problem: string | null = null
  if (path === SETTINGS) problem = checkSettings(project)
  else if (path === BOARD) problem = checkBoard(work.board)
  else if (path === files.owner) problem = checkOwner(work.owner)
  else if (path === files.glossary) problem = checkGlossary(work.glossary, 'glossary')
  else if (inShift && dir === NAMES.knowledge && rest === undefined && name.endsWith('.md')) {
    const file = work.knowledge.find(each => each.name === name)
    problem = file === undefined ? null : checkKnowledge(file)
  }

  return problem === null ? null : atPlaces(problem, files)
}

function checkSettings(project: Pick<Project, 'problem'>): string | null {
  return project.problem === null ? null : `${project.problem} The file is the user's: tell them, and do not shift until it is fixed.`
}

export function checkBoard(board: string): string | null {
  const headings = sections(board)
  const misplaced = headings.has('User decisions') ? 'User decisions' : OWNER_SECTION
  if (headings.has(misplaced)) {
    return `The board has an "## ${misplaced}" section. Move project-wide rules to the decisions record. Move case-specific decisions to their Shift cards. Then remove the section from the board and call again.`
  }
  // Existing boards stay usable until their next editorial revision.
  const legacy = headings.has('Decisions') && headings.has('Dead ends')
  const boardMissing = missingSections(board, legacy ? ['Goal'] : BOARD_SECTIONS, 'The board')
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
export function ownerForSession(text: string, role: 'main' | 'worker', compact = false) {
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

export function checkOwner(owner: string | null, { allowLegacy = false } = {}): string | null {
  if (owner === null) return `No decisions: create it with the user's decisions every new main chat needs to know, or "none".`
  if (owner.trim() === '') return `decisions is empty. No decisions yet — write "none".`
  const general = dated('decisions', owner, "The user's decisions have no dates: a newer word rewrites the older line.")
  if (general) return general

  const lines = owner.split('\n').map(line => line.trim())
  // Existing free-form records can still shift. Validate the entire record when it is edited.
  if (allowLegacy && !lines.some(line => /^(?:permanent\b|until\b|\[tasks\b)/i.test(line))) return null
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

export const isKind = (kind: string): kind is Kind => Object.hasOwn(KINDS, kind)

export function isMechanism(path: string) {
  return path.startsWith(`${KNOWLEDGE}/`) && /^mechanism(?:-[^/\\:`\p{Cc}]+)?\.md$/u.test(path.slice(KNOWLEDGE.length + 1))
}

// Entry points are part of the explanation. Never infer dependencies from
// examples, arbitrary inline code, links or filenames mentioned in prose.
export function mechanismSources(text: string): string[] {
  if (frontmatter(text).get('kind') !== 'mechanism' || !title(text)) throw Error('Expected kind: mechanism and a # title.')
  const topics = blocks(text, 2)
  function body(name: string) {
    const hits = topics.filter(row => row.title === name)
    const value = hits[0]?.body.replace(/<!--[\s\S]*?-->/g, '').trim()
    if (hits.length !== 1 || !value) throw Error(`Provide one nonempty ## ${name} section.`)
    return value
  }
  body('Verification')
  const paths = new Set<string>()
  for (const line of unfenced(body('Entry points')).split('\n')) {
    if (!line.trim()) continue
    const path = /^\s*[-*+]\s+`([^`]+)`(?:\s|$)/.exec(line)?.[1]
    if (
      !path ||
      !isInside(path) ||
      normalize(path) !== path ||
      /[\\:\p{Cc}]/u.test(path) ||
      path.split('/').some(p => /^\.(git|shift)$/i.test(p))
    )
      throw Error('List each entry point as - `src/file.ts` followed by its role. Use project paths outside .git and .shift.')
    paths.add(path)
  }
  if (!paths.size) throw Error('List the source files under ## Entry points.')
  return [...paths]
}

// A runbook entry can describe manual steps or include a command.
const hasCommand = (body: string) => /^ {0,3}(```|~~~)/m.test(body) || /^ {4}\S/m.test(body)

export function checkKnowledge({ name, text }: KnowledgeFile): string | null {
  const where = agentName(`knowledge/${name}`)
  const meta = frontmatter(text)
  const kind = meta.get('kind') ?? ''
  if (kind === 'glossary')
    return `${where} is a glossary: terms live in glossary now, one article each — see ${GUIDE_TOOL}(section="glossary"). Move them there and remove the file.`
  if (!isKind(kind)) return `${where} needs a frontmatter "kind": one of ${Object.keys(KINDS).join(', ')}.`
  if (name !== `${kind}.md` && !name.startsWith(`${kind}-`)) {
    return `${where} is of kind "${kind}": use ${kind} or ${kind}:<topic>.`
  }
  if ((meta.get('about') ?? '') === '') return `${where} needs a frontmatter "about": what is in it and where the neighbouring files are.`
  const size =
    overLimit(where, text, KNOWLEDGE_MAX_LINES, `drop what is dead, then split the rest by topic into ${kind}:<topic> records.`) ??
    dated(where, text, 'Knowledge has no dates: an entry that lied is fixed or removed when it is used.')
  if (size !== null) return size

  if (kind === 'mechanism') {
    if (!isMechanism(`${KNOWLEDGE}/${name}`)) return `${where} needs a valid mechanism:<subject> name.`
    try {
      mechanismSources(text)
      return null
    } catch (error) {
      return `${where} ${String(error)} See shift_guide(section="mechanism").`
    }
  }
  const fields: readonly string[] = KINDS[kind]
  const lacking = blocks(text, 3).filter(
    e => fields.some(f => !e.body.includes(f)) || (kind === 'runbook' && !hasCommand(e.body) && !e.body.includes('**Steps.**')),
  )
  if (lacking.length > 0) {
    const need = kind === 'runbook' ? `a command block or **Steps.**, followed by ${quote(fields)}` : quote(fields)
    return `Entries in ${where} lack ${need}: ${lacking.map(e => `"### ${e.title}"`).join(', ')}.`
  }

  return null
}

// The session map names topics; individual entries are read on demand.
export function knowledgeMap(files: readonly KnowledgeFile[]): string {
  return KNOWLEDGE_GROUPS.flatMap(group => {
    const entries = files
      .filter(file => knowledgeGroup(file.name) === group)
      .map(({ name, text }) => {
        const about = frontmatter(text).get('about')
        // Escape legacy keys before a Markdown delimiter can split the filename.
        const label = /[`\p{Cc}]/u.test(name) ? agentName(`knowledge/${name}`) : `${KNOWLEDGE}/${name}`
        return [
          `- \`${label}\` — ${[title(text), about].filter(Boolean).join(' — ')}`,
          ...(group === 'mechanism' ? [] : mapSectionRows(mappedSections(text))),
        ].join('\n')
      })
    if (!entries.length) return []
    return [{ runbook: '### Runbooks', experience: '### Experience', mechanism: '### Mechanisms' }[group], ...entries]
  }).join('\n\n')
}

export function recordProblem(name: string, text: string, allowLegacy = false) {
  switch (name) {
    case NAMES.board:
      return checkBoard(text)
    case NAMES.owner:
      return checkOwner(text, { allowLegacy })
    case NAMES.glossary:
      return checkGlossary(text, 'glossary')
    case NAMES.letter:
      return checkLetter(text)
    case NAMES.shift:
      return null
    default:
      return checkKnowledge({ name: name.slice('knowledge/'.length), text })
  }
}

export async function ownerRevisionProblem(project: Project, owner: string | null, entries?: SavedEntry[]) {
  const format = checkOwner(owner)
  if (!format) return null
  const latest = (entries ?? (await savedEntries(project))).at(-1)
  return latest && (await readSaved(project, latest.id, NAMES.owner)).files[NAMES.owner] !== owner
    ? atPlaces(format, project.settings.files)
    : null
}
