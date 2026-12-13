// Generated from core/src by scripts/sync-core.ts — edit the source, not this copy.
import { excludedDoc, isDoc, withToc } from './docs'
import { KNOWLEDGE } from './layout'
import { dirname } from './paths'
import { keepRecordsOut } from './privacy'
import type { Project } from './project'
import { archiveCall } from './saved'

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
    !isDoc(path, docs.dirs, docs.maxDepth) ||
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
  const kept = await keepRecordsOut(project, true)
  if ('deny' in kept) throw Error(kept.deny)
  const row = await archiveCall<DocumentVersion | null>(
    project,
    change
      ? {
          action: 'document-write',
          file,
          revision: change.revision,
          text: project.settings.docs.toc ? (withToc(change.text) ?? change.text) : change.text,
        }
      : { action: 'document-read', file },
  )
  if (!row) throw Error(DOCUMENT_CONFLICT)
  if (row.text === null) throw Error('Document removed. Read the current map before editing.')
  return { text: row.text, revision: row.revision }
}
