import { excludedDoc, isDoc, withToc, workerAccess } from './docs'
import { KNOWLEDGE } from './layout'
import { shadowHeading, shadowHeadings } from './markdown'
import { dirname } from './paths'
import { keepRecordsOut } from './privacy'
import type { Project } from './project'
import { archiveCall } from './saved'
import { docRoots } from './settings'

type DocumentVersion = { text: string; revision: string }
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
    !isDoc(path, docRoots(docs), docs.maxDepth) ||
    excludedDoc(settings, path) ||
    [files.shift, files.owner, files.glossary].includes(path) ||
    /[\\:\0]/.test(path) ||
    path.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git') ||
    dirname(path).toLowerCase() === KNOWLEDGE ||
    project.working?.key(path)
  )
    throw Error('Use an existing editable Markdown document from the project map.')
  return path
}

export async function documentVersion(project: Project, path: string, change?: DocumentVersion): Promise<DocumentVersion> {
  const file = documentPath(project, path)
  if (project.settings.docs.shadow.length && !(await workerAccess(project)(path))) throw Error('Choose a visible document.')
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
      : { action: 'document-read', file },
  )
  if (!row) throw Error(DOCUMENT_CONFLICT)
  if (row.text === null) throw Error('Document removed. Read the current map before editing.')
  return { text: row.text, revision: row.revision }
}

export type ShadowHints = { description: string; sections: { title: string; summary: string }[] }
type Inspection = { text: string; revision: string; hints: ShadowHints; previous: ShadowHints[] }

export async function currentHints(project: Project, file: string, text: string) {
  const row = await archiveCall<Inspection>(project, { action: 'shadow-inspect', file })
  return row.text === text ? row.hints : undefined
}

export async function shadowRecord(
  project: Project,
  path: string,
  change?: { revision: string; section?: string | undefined; replacement: string },
) {
  const file = documentPath(project, path)
  if (!project.settings.docs.shadow.length || !(await workerAccess(project)(file))) throw Error('Choose a visible Shadow Docs path.')
  const { text, revision, hints, previous } = await archiveCall<Inspection>(project, { action: 'shadow-inspect', file })
  if (change) {
    if (change.revision !== revision) throw Error(DOCUMENT_CONFLICT)
    const section = change.section === undefined ? '' : shadowHeading(text, change.section).address
    const kept = await keepRecordsOut(project, 'history')
    if ('deny' in kept) throw Error(kept.deny)
    const saved = await archiveCall<{ revision: string }>(project, {
      action: 'shadow-write',
      file,
      revision,
      section,
      text: change.replacement,
    })
    return `${path} ${saved.revision}`
  }
  const byTitle = new Map(hints.sections.map(row => [row.title, row.summary]))
  const sections = shadowHeadings(text).map(({ address }) => ({ title: address, summary: byTitle.get(address) ?? '' }))
  return JSON.stringify({ path, revision, description: hints.description, sections, ...(previous.length ? { unverified: previous } : {}) })
}
