// Generated from core/src by scripts/sync-core.ts — edit the source, not this copy.
import { DIR, KNOWLEDGE } from './layout'
import { keepRecordsOut } from './privacy'
import type { Project } from './project'
import { checkKnowledge, isMechanism, mechanismSources } from './records'
import { archiveCall } from './saved'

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
    return await archiveCall(project, { action: 'mechanism-status', ...(await request(project, path, text)) })
  } catch {
    return { state: 'unknown' }
  }
}

export async function mechanismNotice(project: Project, path: string, text: string) {
  const status = await mechanismStatus(project, path, text)
  if (status.state === 'match') return ''
  const issues = [
    status.changed?.length && `Changed: ${status.changed.join(', ')}`,
    status.unavailable?.length && `Unavailable: ${status.unavailable.join(', ')}`,
  ]
    .filter(Boolean)
    .join('. ')
  const reason = issues || (status.state === 'unknown' ? 'Check unavailable' : 'Unverified mechanism')
  return `[${reason}. Recheck the explanation before relying on it.]\n\n`
}

export async function verifyMechanism(project: Project, raw: Record<string, unknown>) {
  const path = `${DIR}/${String(raw.name)}`
  if (!isMechanism(path) || project.problem) throw Error('Choose knowledge/mechanism-<subject>.md in a configured project.')
  const text = await project.store.read(`${project.root}/${path}`)
  if (!text) throw Error('Save the mechanism before inspecting it.')
  const entry = await request(project, path, text)
  if (raw.action === 'inspect') {
    const { token } = await archiveCall<{ token: string }>(project, { action: 'mechanism-inspect', ...entry })
    return `${token}\nReview this explanation against the entry points and run its verification before confirming.`
  }
  if (typeof raw.revision !== 'string' || !/^m-[a-f0-9]{64}$/.test(raw.revision))
    throw Error('Pass the m- revision from inspect after verifying the mechanism.')
  const kept = await keepRecordsOut(project, 'history')
  if ('deny' in kept) throw Error(kept.deny)
  await archiveCall(project, { action: 'mechanism-confirm', key: raw.revision, ...entry })
  return `${entry.file} confirmed.`
}
