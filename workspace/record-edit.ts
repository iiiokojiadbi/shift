// Only the working records have an edit surface. Historical snapshots are never write targets.
import { createHash } from 'node:crypto'
import { lstatSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { alwaysPath, readingPath } from '../core/src/documents/access'
import { addressTargets, knowledgePath, unavailableID } from '../core/src/documents/addresses'
import { currentHints, DOCUMENT_CONFLICT, documentVersion } from '../core/src/documents/edits'
import { addressedReads, archivedKnowledge, readMapped } from '../core/src/documents/read'
import { KNOWLEDGE, OWNER } from '../core/src/layout'
import { headings } from '../core/src/markdown'
import { basename, dirname, documentFile, isInside } from '../core/src/paths'
import { archiveCall } from '../core/src/project/archive'
import type { Project } from '../core/src/project/load'
import { keepRecordsOut } from '../core/src/project/privacy'
import { docRoots } from '../core/src/project/settings'
import { mechanismStatus } from '../core/src/records/mechanisms'
import { ownerBudget } from '../core/src/records/owner-budget'
import { checkKnowledge, checkOwner, isMechanism } from '../core/src/records/validation'
import { knowledgeTopicRange } from './navigation'

const conflict = 'Revision conflict: Markdown changed. Reread the whole document and reapply only the edits still needed.'
// Serialize the disk store's final expected-text check and rename across CLI and web processes.
// New files already use exclusive creation. Archive records use transactional revisions.
function claim(file: string) {
  const lock = `${file}.shift-lock`
  const stage = mkdtempSync(`${lock}-`)
  const token = `${process.pid}-${stage.slice(-6)}`
  try {
    writeFileSync(join(stage, token), '')
    // Publish a nonempty directory atomically. A cleaner can only unlink the
    // unique token it observed, never the next writer's token.
    try {
      renameSync(stage, lock)
    } catch (error) {
      if (!lstatSync(lock, { throwIfNoEntry: false })?.isDirectory()) throw error
      const names = readdirSync(lock)
      const old = names[0]
      if (old) {
        if (names.length !== 1 || !/^[1-9]\d*-[a-zA-Z0-9]{6}$/.test(old)) throw Error(conflict)
        try {
          process.kill(Number(old.split('-')[0]), 0)
          throw Error(conflict)
        } catch (cause) {
          if ((cause as NodeJS.ErrnoException).code !== 'ESRCH') throw Error(conflict)
        }
        unlinkSync(join(lock, old))
      }
      rmdirSync(lock)
      renameSync(stage, lock)
    }
  } catch (error) {
    rmSync(stage, { recursive: true, force: true })
    if (['ENOTEMPTY', 'EEXIST', 'ENOENT', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw Error(conflict)
    throw error
  }
  return () => {
    unlinkSync(join(lock, token))
    try {
      rmdirSync(lock)
    } catch (error) {
      if (!['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    }
  }
}

async function destination(project: Project, section: string, id?: string) {
  const { docs, files } = project.settings
  if (section === 'document' && id?.includes(':') && (await archivedKnowledge(project, id)))
    return { path: id, owner: false, knowledge: true, file: undefined }
  const path =
    section === 'decisions' ? files.owner : id && alwaysPath(project, id) ? id : readingPath(id || '', docRoots(docs), docs.maxDepth)
  if (
    !isInside(path) ||
    /[\\:\0]/.test(path) ||
    path.split('/').some(name => !name || name === '.') ||
    !documentFile(path, alwaysPath(project, path) || (!!docs.shadow.length && path !== files.owner && dirname(path) !== KNOWLEDGE))
  )
    throw Error('Invalid Markdown path')
  const owner = path === files.owner
  const knowledge = dirname(path) === KNOWLEDGE
  if (path === files.shift || (!owner && path === files.glossary)) throw Error('Read-only record')
  // The normal reader can follow links. Writes must stay inside the registered project.
  let file = realpathSync(project.root)
  const physical = path === OWNER ? (project.store.userPath ?? path) : path
  for (const part of physical.split('/')) {
    file = join(file, part)
    const stats = lstatSync(file, { throwIfNoEntry: false })
    if (stats?.isSymbolicLink() || (stats && !(stats.isDirectory() || stats.isFile()))) throw Error('Linked or invalid Markdown path')
  }
  return { path, owner, knowledge, file }
}

// The session map shows a local title. Resolve the full heading against the
// same live, role-filtered source for the preview and the editor.
type MapTarget = { address: string | null; topic: string | null }
export async function mapAddress(project: Project, path: string, { address, topic }: MapTarget, role: 'main' | 'worker') {
  if (!path) throw Error(unavailableID)
  const knowledge = knowledgePath(path)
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
  const { path, file, owner, knowledge } = await destination(project, section, id)
  const selected = selection ? await mapAddress(project, path, selection, 'main') : undefined
  if (!owner && !knowledge) {
    if (alwaysPath(project, path)) {
      const kept = await keepRecordsOut(project, true)
      if ('deny' in kept) throw Error(kept.deny)
      const row = await archiveCall<{ revision: string; text: string } | null>(
        project,
        change
          ? { action: 'document-write', file: path, revision: change.revision, text: change.text }
          : { action: 'document-read', file: path, shadow: true },
      )
      if (row?.text == null) throw Error(DOCUMENT_CONFLICT)
      return { revision: row.revision, text: row.text, generatedToc: false, shadow: false, sourceFile: true }
    }
    const saved = await documentVersion(project, path, change, report && !!project.settings.docs.shadow.length)
    if (project.settings.docs.shadow.length) {
      const hints = report && change ? await currentHints(project, path, saved.text).catch(() => undefined) : saved.hints
      if (selected && saved.text !== selected.fullText) throw Error(unavailableID)
      return { ...saved, generatedToc: false, shadow: true, hints, range: selected?.range }
    }
    return { ...saved, generatedToc: project.settings.docs.toc }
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
    ...(owner && report ? { budget: await ownerBudget(project, text, true) } : {}),
    ...(knowledge && isMechanism(path) ? { mechanism: await mechanismStatus(project, path, text) } : {}),
  })
  if (!change) return result(base ?? '', revision)
  if (change.revision !== revision) throw Error(conflict)
  if (typeof change.text !== 'string' || !change.text.trim() || change.text.includes('\0')) throw Error('Expected nonempty Markdown')
  if (change.text === base) return result(base, revision)
  const problem = owner ? checkOwner(change.text) : knowledge ? checkKnowledge({ name: basename(path), text: change.text }) : null
  if (problem) throw Error(problem)
  const text = change.text
  const release = file && !record && base !== null ? claim(file) : undefined
  try {
    if (name && (record || base === null) && project.working)
      await project.working.put({ [name]: { revision: record?.revision ?? '', text } }, undefined, report ? 'Web' : 'CLI')
    else await project.store.write(location, text, base)
  } catch (error) {
    if (error instanceof Error && /changed during initialization|changed\. Reread the whole record/.test(error.message))
      throw Error(conflict)
    throw error
  } finally {
    release?.()
  }
  const saved = name && (await project.working?.all())?.[name]
  return result(text, version(text, saved ? saved.revision : undefined))
}
