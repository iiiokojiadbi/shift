import { KNOWLEDGE, knowledgeGroup } from '../layout'
import { headings } from '../markdown'
import { basename, documentFile, isInside, normalize } from '../paths'
import { archiveCall, hasArchive } from '../project/archive'
import type { Project } from '../project/load'
import { agentName } from '../records/names'
import { shadowShape, shadowTarget } from './shadow'

export function isLinkId(value: string) {
  return /^k-[0-9a-f]+$/.test(value)
}

export type KnowledgeLink = { id: string; file: string; topic: string; document: string; section: string }
export type LinkTarget = { path: string; sections: string[]; addresses?: Map<string, string> }

export async function knowledgeLinks(project: Project): Promise<KnowledgeLink[]> {
  if (project.working) {
    await project.working.all()
    return project.working.links
  }
  if (!project.store.archive || !(await hasArchive(project))) return []
  return archiveCall(project, { action: 'links-list' })
}

// A link must be readable by shift_read and representable in a map file row.
export function linkablePath(path: string, shadow = false) {
  return isInside(path) && normalize(path) === path && documentFile(path, shadow) && !/[\\:\0\r\n`]/.test(path)
}

// Only headings that shift_read can address unambiguously are offered.
export function linkTarget(path: string, text: string, shadow = false): LinkTarget {
  if (shadow) return shadowTarget(path, shadowShape(text))
  const all = headings(text)
  const counts = new Map<string, number>()
  for (const h of all) counts.set(h.title, (counts.get(h.title) ?? 0) + 1)
  return { path, sections: all.filter(h => h.level === 2 && counts.get(h.title) === 1).map(h => h.title) }
}

// The source topic is suggested at the target. A document can point to either
// kind of knowledge. A runbook can additionally point to experience.
export function linkSource(a: string, b: string) {
  const group = (path: string) => (path.startsWith(`${KNOWLEDGE}/`) ? knowledgeGroup(path.slice(KNOWLEDGE.length + 1)) : 'document')
  const left = group(a)
  const right = group(b)
  if (!left || !right || left === 'mechanism' || right === 'mechanism' || left === right) return null
  return left === 'experience' || right === 'document' ? a : b
}

export function linkProblem(row: Omit<KnowledgeLink, 'id'>, targets: LinkTarget[]) {
  if ([row.file, row.document].some(path => path.startsWith(`${KNOWLEDGE}/`) && knowledgeGroup(basename(path)) === 'mechanism'))
    return 'Mechanisms are standalone and cannot be linked'
  const knowledge = targets.find(item => item.path === row.file && item.path.startsWith(`${KNOWLEDGE}/`))
  const doc = targets.find(item => item.path === row.document)
  if (!knowledge) return 'Missing knowledge file'
  if (!knowledge.sections.includes(row.topic)) return 'Missing or ambiguous knowledge topic'
  if (!doc) return 'Missing or inactive document'
  if (linkSource(row.file, row.document) !== row.file) return 'Link experience to a runbook, or either kind to a document'
  if (row.section && !doc.sections.includes(row.section) && !doc.addresses?.has(row.section)) return 'Missing or ambiguous document section'
  return ''
}

// Only project hints into a delivered map. Its generated Markdown, record revisions
// and archived snapshots remain independent of private link metadata.
export function annotateMap(lines: string[], start: number, end: number, links: KnowledgeLink[]) {
  const files = new Map<string, Map<string, number>>()
  let current: Map<string, number> | undefined
  for (let i = start + 1; i < end; i++) {
    const line = lines[i]?.trimEnd() ?? ''
    if (line && !line.startsWith(' ')) {
      const path = /^- `([^`]+)`/.exec(line)?.[1]
      current = undefined
      if (path && !line.includes(' — [archived]')) {
        current = new Map([['', i]])
        files.set(path, current)
      }
    }
    if (current && line.startsWith('  - ')) {
      const summary = line.endsWith('\\') && lines[i + 1]?.startsWith('    ')
      const heading = line.slice(4, summary ? -1 : undefined)
      current.set(heading, current.has(heading) ? -1 : i + Number(summary))
    }
  }
  const hints = new Map<number, KnowledgeLink[]>()
  for (const row of links) {
    const topic = files.get(row.file)?.get(row.topic)
    const at = files.get(row.document)?.get(row.section)
    if (topic === undefined || topic < 0 || at === undefined || at < 0) continue
    const owner = row.document.startsWith(KNOWLEDGE + '/') ? at : topic
    const list = hints.get(owner) ?? []
    list.push(row)
    hints.set(owner, list)
  }
  // Render both projections from the original edges. A filename or a topic
  // can itself contain the separator, even the entire string ".md → ".
  return (agent: boolean, mark?: (link: KnowledgeLink) => string) => {
    const result: string[] = []
    for (const [i, line] of lines.entries()) {
      result.push(line)
      const rows = hints.get(i)
      if (!rows) continue
      for (const row of rows) {
        if (!row.document.startsWith(KNOWLEDGE + '/')) {
          const location = row.section ? ' → ' + row.section : ''
          result.push('    ← ' + (mark?.(row) ?? '') + row.document + location + ' · ' + row.id)
          continue
        }
        const file = basename(row.file)
        const label = agent ? agentName('knowledge/' + file) : file
        result.push(`${row.section ? '    ' : '  '}↳ ${mark?.(row) ?? ''}${label} → ${row.topic}`)
      }
    }
    return result.join('\n')
  }
}
