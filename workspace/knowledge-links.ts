import { docPaths, excludedDoc } from '../adapters/npm/core/docs'
import { KNOWLEDGE } from '../adapters/npm/core/layout'
import { type KnowledgeLink, knowledgeLinks, linkablePath, linkProblem, linkTarget } from '../adapters/npm/core/links'
import { frontmatter } from '../adapters/npm/core/markdown'
import { keepRecordsOut } from '../adapters/npm/core/privacy'
import type { Project } from '../adapters/npm/core/project'
import { isMechanism } from '../adapters/npm/core/records'
import { archiveCall } from '../adapters/npm/core/saved'
import { readKnowledge } from '../adapters/npm/core/store'

// Resolve names from the configured sources, never from unchecked client paths.
// A saved map can be one refresh behind a rename in the editor.
async function targets(project: Project, wanted?: Set<string>) {
  const { root, settings, store } = project
  const { dirs, maxDepth } = settings.docs
  const rows = (await readKnowledge(project))
    .filter(({ name }) => !isMechanism(`${KNOWLEDGE}/${name}`) && linkablePath(`${KNOWLEDGE}/${name}`))
    .map(({ name, text }) => linkTarget(`${KNOWLEDGE}/${name}`, text))
  for (const path of await docPaths(store, root, dirs, maxDepth)) {
    if (wanted && !wanted.has(path)) continue
    if (!linkablePath(path) || path.startsWith(`${KNOWLEDGE}/`) || excludedDoc(settings, path)) continue
    const text = await store.read(`${root}/${path}`)
    if (text !== null && frontmatter(text).get('archived') !== 'true') rows.push(linkTarget(path, text))
  }
  return rows
}

export async function linkView(project: Project, choices = false) {
  const links = await knowledgeLinks(project)
  const items = choices ? await targets(project) : links.length ? await targets(project, new Set(links.map(row => row.document))) : []
  return { links: links.map(row => ({ ...row, problem: linkProblem(row, items) })), ...(choices ? { targets: items } : {}) }
}

export async function changeLink(project: Project, action: string, input: Partial<KnowledgeLink>) {
  if (action !== 'add' && action !== 'remove') throw Error('Expected add or remove')
  const { file, topic, document, section = '', id } = input ?? {}
  if (action === 'remove') {
    if (typeof id !== 'string' || !/^k-[0-9a-f]+$/.test(id)) throw Error('Choose a link ID from sft links.')
  } else {
    if (typeof file !== 'string' || typeof topic !== 'string' || typeof document !== 'string' || typeof section !== 'string')
      throw Error('Choose a knowledge topic and a mapped document or runbook.')
    const problem = linkProblem({ file, topic, document, section }, await targets(project, new Set([document])))
    if (problem) throw Error(`${problem}. Choose exact, unique ## headings from the current files.`)
  }
  const kept = await keepRecordsOut(project, 'history')
  if ('deny' in kept) throw Error(kept.deny)
  return archiveCall(project, action === 'remove' ? { action: 'link-remove', id } : { action: 'link-add', file, topic, document, section })
}
