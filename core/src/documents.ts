import { excludedDoc, isDoc, SHADOW_PATH_ERROR, withToc, workerAccess } from './docs'
import { KNOWLEDGE } from './layout'
import { shadowHeading, shadowHeadings, type ShadowHints, shadowMode } from './markdown'
import { dirname } from './paths'
import { keepRecordsOut } from './privacy'
import type { Project } from './project'
import { archiveCall } from './saved'
import { docRoots } from './settings'

type DocumentVersion = { text: string; revision: string; hints?: ShadowHints }
export const DOCUMENT_CONFLICT = 'Revision conflict: reread the whole document, review the changes and reapply only the edits still needed.'

// Only mapped project documents use this port. Never treat an internal record,
// a role-filtered file or a generated map as an ordinary Markdown document.
export function documentPath(project: Project, path: string) {
  const { settings, problem } = project
  const { docs, files } = settings
  if (
    problem ||
    !project.started ||
    !settings.enabled ||
    !isDoc(path, docRoots(docs), docs.maxDepth, !!docs.shadow.length) ||
    excludedDoc(settings, path) ||
    [files.shift, files.owner, files.glossary].includes(path) ||
    /[\\:\0]/.test(path) ||
    path.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git') ||
    dirname(path).toLowerCase() === KNOWLEDGE ||
    project.working?.key(path)
  )
    throw Error(docs.shadow.length ? SHADOW_PATH_ERROR : 'Use an existing editable Markdown document from the project map.')
  return path
}

export async function documentVersion(
  project: Project,
  path: string,
  change?: DocumentVersion,
  navigation = false,
): Promise<DocumentVersion> {
  const file = documentPath(project, path)
  if (project.settings.docs.shadow.length && !(await workerAccess(project)(path))) throw Error(SHADOW_PATH_ERROR)
  const kept = await keepRecordsOut(project, true)
  if ('deny' in kept) throw Error(kept.deny)
  const row = await archiveCall<DocumentVersion | null>(
    project,
    change
      ? {
          action: 'document-write',
          file,
          revision: change.revision,
          text: !project.settings.docs.shadow.length && project.settings.docs.toc ? (withToc(change.text) ?? change.text) : change.text,
        }
      : { action: 'document-read', file, navigation, shadow: !!project.settings.docs.shadow.length },
  )
  if (!row) throw Error(DOCUMENT_CONFLICT)
  if (row.text === null)
    throw Error(project.settings.docs.shadow.length ? SHADOW_PATH_ERROR : 'Document removed. Read the current map before editing.')
  return { text: row.text, revision: row.revision, ...(row.hints ? { hints: row.hints } : {}) }
}

type Bounds = { first: number; after: number }
type Position = Partial<Bounds> & { title: string; virtual?: boolean; location: string; state: string; candidate?: Bounds }
type Inspection = { text: string; revision: string; hints: ShadowHints; positions: Position[]; previous: ShadowHints[] }

export async function currentHints(project: Project, file: string, text: string) {
  const row = await archiveCall<Inspection>(project, { action: 'shadow-inspect', file })
  return row.text === text ? row.hints : undefined
}

export async function shadowRecord(
  project: Project,
  path: string,
  change?: { revision: string; pin?: boolean; section?: string | undefined; lines?: string | undefined; replacement: string },
) {
  const file = documentPath(project, path)
  if (!project.settings.docs.shadow.length || !(await workerAccess(project)(file))) throw Error(SHADOW_PATH_ERROR)
  const { text, revision, hints, positions, previous } = await archiveCall<Inspection>(project, { action: 'shadow-inspect', file })
  if (change) {
    if (change.revision !== revision) throw Error(DOCUMENT_CONFLICT)
    if (change.section !== undefined && !change.section.trim()) throw Error('Name a section.')
    const section =
      change.section === undefined ? '' : change.lines ? change.section : shadowHeading(text, change.section, shadowMode(path)).address
    const kept = await keepRecordsOut(project, 'history')
    if ('deny' in kept) throw Error(kept.deny)
    const saved = await archiveCall<{ revision: string }>(project, {
      action: change.pin ? 'shadow-pin' : 'shadow-write',
      file,
      revision,
      section,
      lines: change.lines,
      text: change.replacement,
    })
    return `${path} ${saved.revision}`
  }
  const byTitle = new Map(hints.sections.map(row => [row.title, row.summary]))
  const lines = (bounds: Bounds) => String(bounds.first + 1) + (bounds.after === bounds.first + 1 ? '' : '-' + bounds.after)
  const positionsByTitle = new Map(positions.map(row => [row.title, row]))
  function report(title: string) {
    const pos = positionsByTitle.get(title)
    if (!pos) return { title, summary: byTitle.get(title) ?? '' }
    const { first, after, candidate, ...rest } = pos
    return {
      ...rest,
      summary: byTitle.get(title) ?? '',
      ...(first !== undefined && after !== undefined ? { lines: lines({ first, after }) } : {}),
      ...(candidate ? { candidate: lines(candidate) } : {}),
    }
  }
  const titles = new Set(shadowHeadings(text, shadowMode(path)).map(({ address }) => address))
  const sections = [...titles].map(report).concat(positions.filter(p => !titles.has(p.title)).map(p => report(p.title)))
  return JSON.stringify({
    path,
    revision,
    description: hints.description,
    ...(hints.reviews?.some(row => !row.title) ? { descriptionState: 'review' } : {}),
    sections,
    ...(previous.length ? { unverified: previous } : {}),
  })
}
