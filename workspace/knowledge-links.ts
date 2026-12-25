import { linkTargets, reviewLinks } from '../core/src/documents/link-review'
import { type KnowledgeLink, linkProblem } from '../core/src/documents/links'
import { archiveCall } from '../core/src/project/archive'
import type { Project } from '../core/src/project/load'
import { keepRecordsOut } from '../core/src/project/privacy'

export function linkView(project: Project, choices = false) {
  return reviewLinks(project, { choices })
}

export async function changeLink(project: Project, action: string, input: Partial<KnowledgeLink>) {
  if (action !== 'add' && action !== 'remove') throw Error('Expected add or remove')
  const { file, topic, document, section = '', id } = input ?? {}
  let address = section
  let sectionAlias: string | undefined
  if (action === 'remove') {
    if (typeof id !== 'string' || !/^k-[0-9a-f]+$/.test(id)) throw Error('Choose a link ID from sft links.')
  } else {
    if (typeof file !== 'string' || typeof topic !== 'string' || typeof document !== 'string' || typeof section !== 'string')
      throw Error('Choose a knowledge topic and a mapped document or runbook.')
    const items = await linkTargets(project, new Set([file, document]))
    const problem = linkProblem({ file, topic, document, section }, items)
    if (problem) throw Error(`${problem}. Choose exact, unique ## headings from the current files.`)
    const addresses = items.find(item => item.path === document)?.addresses
    address = addresses?.get(section) ?? section
    if (addresses) sectionAlias = [...addresses].find(([short, full]) => short !== full && full === address)?.[0]
  }
  const kept = await keepRecordsOut(project, 'history')
  if ('deny' in kept) throw Error(kept.deny)
  return archiveCall(
    project,
    action === 'remove' ? { action: 'link-remove', id } : { action: 'link-add', file, topic, document, section: address, sectionAlias },
  )
}
