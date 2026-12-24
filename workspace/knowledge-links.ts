import { excludedDoc } from '../core/src/documents/access'
import { type KnowledgeLink, knowledgeLinks, linkablePath, linkProblem, linkTarget } from '../core/src/documents/links'
import { docPaths, shadowMapIndex } from '../core/src/documents/scan'
import { shadowTarget } from '../core/src/documents/shadow'
import { KNOWLEDGE } from '../core/src/layout'
import { frontmatter } from '../core/src/markdown'
import { archiveCall } from '../core/src/project/archive'
import type { Project } from '../core/src/project/load'
import { keepRecordsOut } from '../core/src/project/privacy'
import { readKnowledge } from '../core/src/project/store'
import { isMechanism } from '../core/src/records/validation'

// Resolve names from the configured sources, never from unchecked client paths.
// A saved map can be one refresh behind a rename in the editor.
async function targets(project: Project, wanted?: Set<string>) {
  const { root, settings, store } = project
  const { dirs, maxDepth } = settings.docs
  const rows = (await readKnowledge(project))
    .filter(({ name }) => !isMechanism(`${KNOWLEDGE}/${name}`) && linkablePath(`${KNOWLEDGE}/${name}`))
    .map(({ name, text }) => linkTarget(`${KNOWLEDGE}/${name}`, text))
  const shadow = settings.docs.shadow.length ? await shadowMapIndex(project) : null
  const candidates = shadow ? Object.keys(shadow) : await docPaths(store, root, dirs, maxDepth, settings.docs.exclude)
  for (const path of candidates) {
    if (wanted && !wanted.has(path)) continue
    if (!linkablePath(path, !!shadow) || path.startsWith(`${KNOWLEDGE}/`) || excludedDoc(settings, path)) continue
    if (shadow) {
      const shape = shadow[path]?.shape
      if (shape && !shape.archived) rows.push(shadowTarget(path, shape))
    } else {
      const text = await store.read(`${root}/${path}`)
      if (text !== null && frontmatter(text).get('archived') !== 'true') rows.push(linkTarget(path, text))
    }
  }
  return rows
}

export async function linkView(project: Project, choices = false) {
  const links = await knowledgeLinks(project)
  const items = choices ? await targets(project) : links.length ? await targets(project, new Set(links.map(row => row.document))) : []
  return {
    links: links.map(row => ({
      ...row,
      section: items.find(item => item.path === row.document)?.addresses?.get(row.section) ?? row.section,
      problem: linkProblem(row, items),
    })),
    ...(choices ? { targets: items.map(({ path, sections }) => ({ path, sections })) } : {}),
  }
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
    const items = await targets(project, new Set([document]))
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
