import { linkNotice } from '../context/link-notices'
import { sourceAccess, workerAccess } from '../documents/access'
import { DIR, GLOSSARY, KNOWLEDGE } from '../layout'
import { archiveCall } from '../project/archive'
import type { Project } from '../project/load'
import { keepRecordsOut } from '../project/privacy'
import { annotationNotice } from './annotations'
import { agentName, recordFile } from './names'
import { hasSourceProof, type ReadRange, saveSources, sourceNotice, sourceReports } from './sources'
import { checkKnowledge, isMechanism, mechanismSources } from './validation'

export type MechanismStatus = {
  state: 'unverified' | 'check' | 'match' | 'unknown'
  changed?: string[]
  unavailable?: string[]
  at?: string
  branch?: string | null
  commit?: string | null
  dirty?: boolean | null
}

async function request(project: Project, path: string, text: string) {
  const problem = checkKnowledge({ name: path.slice(KNOWLEDGE.length + 1), text })
  if (problem) throw Error(problem)
  const file = path.slice(DIR.length + 1)
  const current = project.working?.key(path) ? (await project.working.all())[file] : undefined
  if (current && current.text !== text) throw Error('Mechanism changed. Reopen it before checking.')
  return { file, text, revision: current?.revision ?? '', sources: mechanismSources(text) }
}

export async function mechanismStatus(project: Project, path: string, text: string): Promise<MechanismStatus> {
  try {
    const entry = await request(project, path, text)
    if (await hasSourceProof(project, path)) {
      const row = (await sourceReports(project, path, false, text)).find(item => !item.section)
      if (!row || row.state === 'unverified' || row.owner.state !== 'match') return { state: 'unverified' }
      const changed = row.sources.filter(s => !['match', 'moved', 'unavailable'].includes(s.state)).map(s => s.path)
      const unavailable = row.sources.filter(s => s.state === 'unavailable').map(s => s.path)
      return { state: row.state === 'match' ? 'match' : 'check', changed, unavailable, at: row.at }
    }
    if (!(await sourceAccess(project)(entry.sources.map(path => ({ path }))))) return { state: 'unknown' }
    return await archiveCall(project, { action: 'mechanism-status', ...entry })
  } catch {
    return { state: 'unknown' }
  }
}

// The resolved source, not the selector used to open it, determines the warnings.
export async function readNotice(project: Project, path: string, text: string, range?: ReadRange | ReadRange[], worker = false) {
  const marks = await annotationNotice(project, path, range)
  if (!path.startsWith(KNOWLEDGE + '/') && path !== GLOSSARY) return marks
  const notice = marks + (await sourceNotice(project, path, text, range))
  if (!isMechanism(path)) return path.startsWith(KNOWLEDGE + '/') ? notice + (await linkNotice(project, path, text, range, worker)) : notice
  const status = await mechanismStatus(project, path, text)
  if (status.state === 'match') return notice
  const issues = [
    status.changed?.length && `Changed: ${status.changed.join(', ')}`,
    status.unavailable?.length && `Unavailable: ${status.unavailable.join(', ')}`,
  ]
    .filter(Boolean)
    .join('. ')
  const reason = issues || (status.state === 'unknown' ? 'Check unavailable' : 'Unverified mechanism')
  return `${notice}[${reason}. Recheck the explanation before relying on it.]\n\n`
}

export async function verifyMechanism(project: Project, raw: Record<string, unknown>) {
  const file = recordFile(raw.name)
  const path = `${DIR}/${file}`
  if (!isMechanism(path) || project.problem) throw Error('Choose mechanism:<subject> in a configured project.')
  const text = await project.store.read(`${project.root}/${path}`)
  if (!text) throw Error('Save the mechanism before inspecting it.')
  const entry = await request(project, path, text)
  if (await hasSourceProof(project, path)) {
    const row = (await sourceReports(project, path, false, text)).find(item => !item.section)
    if (!row || row.sources.some(target => target.lines && !['match', 'moved'].includes(target.state)))
      throw Error('Check the current source selections with sft sources and preview them again with sft source.')
    const sources = row.sources.map(({ path, lines, currentLines, symbol, pointer, section, focus }) => ({
      path,
      ...(lines && { lines: currentLines }),
      ...(symbol && { symbol }),
      ...(pointer && { pointer }),
      ...(section && { section }),
      ...(focus && { focus }),
    }))
    const draft = { path, reason: row.reason, sources }
    if (raw.action === 'inspect') {
      const preview = await saveSources(project, draft)
      return (
        preview.revision +
        '\n' +
        JSON.stringify({ name: raw.name, reason: row.reason, sources }) +
        '\nReview the explanation and repeat its verification before confirming.'
      )
    }
    if (typeof raw.revision !== 'string') throw Error('Pass the revision from inspect.')
    await saveSources(project, draft, raw.revision)
    return `${agentName(file)} confirmed.`
  }
  if (!(await sourceAccess(project)(entry.sources.map(path => ({ path }))))) throw Error('Choose visible project entry points.')
  if (raw.action === 'inspect') {
    const { token } = await archiveCall<{ token: string }>(project, { action: 'mechanism-inspect', ...entry })
    return `${token}\nReview this explanation against the entry points and run its verification before confirming.`
  }
  if (typeof raw.revision !== 'string' || !/^m-[a-f0-9]{64}$/.test(raw.revision))
    throw Error('Pass the m- revision from inspect after verifying the mechanism.')
  const kept = await keepRecordsOut(project, 'history')
  if ('deny' in kept) throw Error(kept.deny)
  await archiveCall(project, { action: 'mechanism-confirm', key: raw.revision, ...entry })
  return `${agentName(file)} confirmed.`
}
// Include older mechanisms in explicit reverse lookups without creating
// bindings, inventing a verification reason or changing their baselines.
export async function sourceInventory(project: Project, query: string | string[] = [], cli = true) {
  const paths = new Set(typeof query === 'string' ? [query] : query)
  const rows = await sourceReports(project, paths, cli)
  if (project.problem || !project.settings.enabled) return rows
  const visible = workerAccess(project)
  const allowed = sourceAccess(project)
  for (const name of await project.store.list(project.root + '/' + KNOWLEDGE, 'file')) {
    const path = KNOWLEDGE + '/' + name
    if (!isMechanism(path) || !(await visible(path)) || (await hasSourceProof(project, path))) continue
    const text = await project.store.read(project.root + '/' + path)
    if (!text || checkKnowledge({ name, text })) continue
    const files = mechanismSources(text)
    if (paths.size && !paths.has(path) && !files.some(file => paths.has(file))) continue
    if (!(await allowed(files.map(path => ({ path }))))) continue
    const status = await mechanismStatus(project, path, text)
    const verified = status.state === 'match' || status.state === 'check'
    rows.push({
      id: path,
      path,
      at: status.at ?? '',
      reason: 'Whole-file entry points. See the mechanism’s Verification section.',
      state: !verified ? 'unverified' : status.state === 'match' ? 'match' : 'review',
      owner: { state: verified ? 'match' : status.state },
      sources: files.map(path => ({
        path,
        state: !verified
          ? 'unverified'
          : status.changed?.includes(path)
            ? 'changed'
            : status.unavailable?.includes(path)
              ? 'unavailable'
              : 'match',
      })),
    })
  }
  return rows
}
