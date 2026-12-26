// Only the working records have an edit surface. Historical snapshots are never write targets.
import { createHash } from 'node:crypto'
import { alwaysPath, readingPath } from '../core/src/documents/access'
import { addressTargets, knowledgePath, unavailableID } from '../core/src/documents/addresses'
import { currentHints, DOCUMENT_CONFLICT, documentVersion } from '../core/src/documents/edits'
import { reviewLinks } from '../core/src/documents/link-review'
import { addressedReads, archivedKnowledge, readMapped } from '../core/src/documents/read'
import { DECISIONS, GLOSSARY, KNOWLEDGE, MAP } from '../core/src/layout'
import { headings, sectionRange, shadowMode } from '../core/src/markdown'
import { basename, dirname, documentFile, isInside } from '../core/src/paths'
import { archiveCall } from '../core/src/project/archive'
import type { Project } from '../core/src/project/load'
import { keepRecordsOut } from '../core/src/project/privacy'
import { decisionBudget } from '../core/src/records/decision-budget'
import { mechanismStatus } from '../core/src/records/mechanisms'
import { checkDecisions, checkKnowledge, isMechanism } from '../core/src/records/validation'
import { knowledgeTopicRange } from './navigation'

const conflict = 'Revision conflict: Markdown changed. Reread the whole document and reapply only the edits still needed.'
async function destination(project: Project, section: string, id?: string) {
  const { docs } = project.settings
  if (section === 'document' && id?.includes(':') && (await archivedKnowledge(project, id)))
    return { path: id, decisions: false, knowledge: true }
  const path = section === 'decisions' ? DECISIONS : id && alwaysPath(project, id) ? id : readingPath(id || '')
  if (
    !isInside(path) ||
    /[\\:\0]/.test(path) ||
    path.split('/').some(name => !name || name === '.') ||
    (section !== 'decisions' &&
      !documentFile(path, alwaysPath(project, path) || (!!docs.sources.length && path !== DECISIONS && dirname(path) !== KNOWLEDGE)))
  )
    throw Error('Invalid Markdown path')
  const decisions = path === DECISIONS
  const knowledge = dirname(path) === KNOWLEDGE
  if (path === MAP || (!decisions && path === GLOSSARY)) throw Error('Read-only record')
  return { path, decisions, knowledge }
}

// The session map shows a local title. Resolve the full heading against the
// same live, role-filtered source for the preview and the editor.
type MapTarget = { address: string | null; topic: string | null } | { link: string; heading: string }
export async function mapAddress(project: Project, path: string, selected: MapTarget, role: 'main' | 'worker') {
  if (!path) throw Error(unavailableID)
  const knowledge = knowledgePath(path)
  if ('link' in selected) {
    const { links } = await reviewLinks(project, { worker: role === 'worker', select: row => row.id === selected.link })
    const row = links[0]
    if (knowledge || !row || row.problem || row.document !== path || row.section !== selected.heading) throw Error(unavailableID)
    const fullText = await readMapped(project, path, undefined, role)
    if (!row.section) return { fullText, text: fullText }
    const range = sectionRange(fullText, row.section, shadowMode(path))
    return { fullText, range, text: fullText.split('\n').slice(range.first, range.after).join('\n').trimEnd() }
  }
  const { address, topic } = selected
  if (!knowledge && (!address || topic)) throw Error(unavailableID)
  let fullText: string
  if (address) {
    const [target] = await addressTargets(project, [address])
    if (!target || target.path !== path) throw Error(unavailableID)
    const [record] = await addressedReads(project, [target], { role })
    if (!record) throw Error(unavailableID)
    if (!knowledge) return { fullText: record.fullText, text: record.text, range: record.range }
    if (target.title) {
      // The registry tracks the heading chain, not the Markdown level. A new
      // H1 can inherit an old H2's chain while the actual topic moves below it.
      const first = headings(record.text)[0]
      if (first?.line !== 1 || first.level !== 2 || first.title !== topic) throw Error(unavailableID)
    }
    if (target.title || !topic) return { fullText: record.fullText, text: record.text, addressHeading: record.heading }
    fullText = record.fullText
  } else fullText = await readMapped(project, path, undefined, role)
  if (!topic) throw Error(unavailableID)
  const { first, after } = knowledgeTopicRange(fullText, topic)
  return { fullText, text: fullText.split('\n').slice(first, after).join('\n').trimEnd(), topic }
}

export async function editRecord(
  project: Project,
  section: string,
  id?: string,
  change?: { revision: string; text: string },
  report = false,
  selection?: MapTarget,
) {
  const { path, decisions, knowledge } = await destination(project, section, id)
  const selected = selection ? await mapAddress(project, path, selection, 'main') : undefined
  if (!decisions && !knowledge) {
    if (alwaysPath(project, path)) {
      const kept = await keepRecordsOut(project)
      if ('deny' in kept) throw Error(kept.deny)
      const row = await archiveCall<{ revision: string; text: string } | null>(
        project,
        change
          ? { action: 'document-write', file: path, revision: change.revision, text: change.text }
          : { action: 'document-read', file: path, shadow: true },
      )
      if (row?.text == null) throw Error(DOCUMENT_CONFLICT)
      return { revision: row.revision, text: row.text, shadow: false, sourceFile: true }
    }
    const saved = await documentVersion(project, path, change, report)
    {
      const hints = report && change ? await currentHints(project, path, saved.text).catch(() => undefined) : saved.hints
      if (selected && saved.text !== selected.fullText) throw Error(unavailableID)
      return { ...saved, shadow: true, hints, range: selected?.range }
    }
  }
  const location = `${project.root}/${path}`
  const base = selected?.fullText ?? (section === 'decisions' ? await project.store.read(location) : await readMapped(project, path))
  if (base === null && (await project.store.exists(location, 'checked'))) throw Error('Unreadable user record')
  if (base?.includes('\ufffd') || base?.includes('\0')) throw Error('Expected UTF-8 Markdown')
  const name = project.working?.key(path)
  const record = name ? (await project.working?.all())?.[name] : undefined
  const version = (text: string | null, rev?: string) =>
    createHash('sha256')
      .update(JSON.stringify([path, rev ?? 'file', text]))
      .digest('hex')
  const revision = version(base, record ? record.revision : undefined)
  const result = async (text: string, revision: string) => ({
    text,
    revision,
    ...(selected ? { addressHeading: selected.addressHeading, topic: selected.topic } : {}),
    ...(decisions && report ? { budget: await decisionBudget(project, text, true) } : {}),
    ...(knowledge && isMechanism(path) ? { mechanism: await mechanismStatus(project, path, text) } : {}),
  })
  if (!change) return result(base ?? '', revision)
  if (change.revision !== revision) throw Error(conflict)
  if (typeof change.text !== 'string' || !change.text.trim() || change.text.includes('\0')) throw Error('Expected nonempty Markdown')
  if (change.text === base) return result(base, revision)
  const problem = decisions ? checkDecisions(change.text) : knowledge ? checkKnowledge({ name: basename(path), text: change.text }) : null
  if (problem) throw Error(problem)
  const text = change.text
  if (!name || !project.working) throw Error('Unknown record')
  const kept = await keepRecordsOut(project)
  if ('deny' in kept) throw Error(kept.deny)
  try {
    await project.working.put({ [name]: { revision: record?.revision ?? '', text } }, undefined, report ? 'Web' : 'CLI')
  } catch (error) {
    if (error instanceof Error && /changed during initialization|changed\. Reread the whole record/.test(error.message))
      throw Error(conflict)
    throw error
  }
  const saved = name && (await project.working?.all())?.[name]
  return result(text, version(text, saved ? saved.revision : undefined))
}
