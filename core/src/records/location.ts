import { workerAccess } from '../documents/access'
import { BOARD, GLOSSARY, OWNER } from '../layout'
import { archiveCall } from '../project/archive'
import { type Project } from '../project/load'
import { keepRecordsOut } from '../project/privacy'

export function diskPath(p: Project, path: string) {
  if (path === BOARD) return p.store.boardPath ?? path
  if (path === OWNER) return p.store.userPath ?? path
  return path
}

// Use the same revision fence as editable documents, without applying document
// formatting or making the glossary an ordinary entry in the document map.
export function projectGlossary(p: Project) {
  const path = p.settings.files.glossary
  return (
    p.set.has('files.glossary') && path !== GLOSSARY && path.endsWith('.md') && !path.split('/').some(part => /^\.(git|shift)$/i.test(part))
  )
}

export async function glossaryVersion(p: Project) {
  const { glossary: file, owner, shift } = p.settings.files
  if (p.problem || !p.settings.enabled || file === owner || file === shift || !(await workerAccess(p)(file, false)))
    throw Error('Choose a shared project glossary path.')
  const kept = await keepRecordsOut(p, true)
  if ('deny' in kept) throw Error(kept.deny)
  return archiveCall<{ revision: string; text: string | null }>(p, { action: 'document-read', file })
}
