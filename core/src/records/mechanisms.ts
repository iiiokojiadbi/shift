import { documentLinks, linkNotice } from '../context/link-notices'
import { sourceAccess, workerAccess } from '../documents/access'
import { DIR, KNOWLEDGE } from '../layout'
import { archiveCall } from '../project/archive'
import type { Project } from '../project/load'
import { keepRecordsOut } from '../project/privacy'
import { annotationNotice } from './annotations'
import { agentName, recordFile } from './names'
import { startRoutes } from './source-map'
import {
  existingBinding,
  hasSourceProof,
  type ReadRange,
  saveSources,
  type SourceNotice,
  sourceNotice,
  type SourceReport,
  sourceReports,
} from './sources'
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
  const file = agentName(path.slice(DIR.length + 1))
  const current = project.working?.key(path) ? (await project.working.all())[file] : undefined
  if (current && current.text !== text) throw Error('Mechanism changed. Reopen it before checking.')
  return { file, text, revision: current?.revision ?? '', sources: mechanismSources(text) }
}

export async function mechanismStatus(project: Project, path: string, text: string, reports?: SourceReport[]): Promise<MechanismStatus> {
  try {
    const entry = await request(project, path, text)
    if (await hasSourceProof(project, path)) {
      const row = (reports ?? (await sourceReports(project, path, false, text))).find(item => !item.section)
      if (!row || row.state === 'unverified' || row.owner.state !== 'match') return { state: 'unverified' }
      const changed = row.sources.filter(s => !s.routeOnly && !['match', 'moved', 'unavailable'].includes(s.state)).map(s => s.path)
      const unavailable = row.sources.filter(s => !s.routeOnly && s.state === 'unavailable').map(s => s.path)
      return { state: row.state === 'match' ? 'match' : 'check', changed, unavailable, at: row.at, ...row.provenance }
    }
    if (!entry.sources.length) return { state: 'unverified' }
    if (!(await sourceAccess(project)(entry.sources.map(path => ({ path }))))) return { state: 'unknown' }
    return await archiveCall(project, { action: 'mechanism-status', ...entry })
  } catch {
    return { state: 'unknown' }
  }
}

// The resolved source, not the selector used to open it, determines the warnings.
export type ReadReports = Map<string, { text: string; rows: Promise<SourceReport[]> }>
export async function readNotice(
  project: Project,
  path: string,
  text: string,
  range?: ReadRange | ReadRange[],
  worker = false,
  cache?: ReadReports,
  single = false,
) {
  const marks = await annotationNotice(project, path, range)
  const saved = cache?.get(path)
  const snapshot = saved?.text === text ? saved : { text, rows: sourceReports(project, path, false, text) }
  cache?.set(path, snapshot)
  const rows = await snapshot.rows.catch(() => null)
  const sources: SourceNotice = rows ? sourceNotice(project, path, text, rows, range) : { warnings: [], points: [], unavailable: true }
  if (!isMechanism(path)) {
    const advice = path.startsWith(KNOWLEDGE + '/')
      ? await linkNotice(project, path, text, range, worker)
      : path.startsWith(DIR + '/')
        ? ''
        : await documentLinks(project, path, text, range, worker)
    return { marks, sources, advice }
  }
  const status: MechanismStatus = rows ? await mechanismStatus(project, path, text, rows) : ({ state: 'unknown' } as const)
  const starts = rows && !range && single ? startRoutes(rows.find(row => !row.section)) : undefined
  const route = starts?.text
  if (starts) {
    sources.offered = starts.keys.size
    sources.points = sources.points.filter(item => item.section && !starts.keys.has(item.key))
  }
  if (status.state === 'match') return { marks, sources, route, advice: '' }
  const issues = [
    status.changed?.length && `Changed: ${status.changed.join(', ')}`,
    status.unavailable?.length && `Unavailable: ${status.unavailable.join(', ')}`,
  ]
    .filter(Boolean)
    .join('. ')
  const reason = issues || (status.state === 'unknown' ? 'Check unavailable' : 'Unverified mechanism')
  return { marks, sources, route, advice: `[${reason}. Recheck the explanation before relying on it.]\n\n` }
}

export async function verifyMechanism(project: Project, raw: Record<string, unknown>) {
  const file = recordFile(raw.name)
  const path = `${DIR}/${file}`
  if (!isMechanism(path) || project.problem) throw Error('Choose mechanism:<subject> in a configured project.')
  const text = await project.store.read(`${project.root}/${path}`)
  if (!text) throw Error('Save the mechanism before inspecting it.')
  const entry = await request(project, path, text)
  if (await hasSourceProof(project, path)) {
    const draft = await existingBinding(project, path, '', text)
    if (draft.sources.every(s => s.routeOnly)) throw Error('Bind evidence before confirming a mechanism. Routes alone cannot verify it.')
    if (raw.action === 'inspect') {
      const preview = await saveSources(project, draft, undefined, { recheck: true })
      return (
        preview.revision +
        '\n' +
        JSON.stringify({ name: raw.name, reason: draft.reason, sources: draft.sources }) +
        '\nReview the explanation and repeat its verification before confirming.'
      )
    }
    if (typeof raw.revision !== 'string') throw Error('Pass the revision from inspect.')
    await saveSources(project, draft, raw.revision, { recheck: true })
    return `${agentName(file)} confirmed.`
  }
  if (!entry.sources.length)
    throw Error('No evidence. Use shift_record(action="bind", name="' + raw.name + '", reason=…, sources=[…]) to preview a check.')
  if (!(await sourceAccess(project)(entry.sources.map(path => ({ path }))))) throw Error('Choose visible project entry points.')
  if (raw.action === 'inspect') {
    const { token } = await archiveCall<{ token: string }>(project, { action: 'mechanism-inspect', ...entry })
    return `${token}\nReview this explanation against the entry points and run its verification before confirming.`
  }
  if (typeof raw.revision !== 'string' || !/^m-[a-f0-9]{64}$/.test(raw.revision))
    throw Error('Pass the m- revision from inspect after verifying the mechanism.')
  const kept = await keepRecordsOut(project)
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
      reason: files.length ? 'Whole-file entry points. See the mechanism’s Verification section.' : 'No sources bound. See Verification.',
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
