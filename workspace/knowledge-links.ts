import { docPaths, excludedDoc } from '../core/src/docs'
import { KNOWLEDGE } from '../core/src/layout'
import { type KnowledgeLink, knowledgeLinks, linkablePath, linkProblem, linkTarget } from '../core/src/links'
import { frontmatter } from '../core/src/markdown'
import { keepRecordsOut } from '../core/src/privacy'
import type { Project } from '../core/src/project'
import { isMechanism } from '../core/src/records'
import { archiveCall } from '../core/src/saved'
import { readKnowledge } from '../core/src/store'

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
