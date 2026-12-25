import { KNOWLEDGE } from '../layout'
import { frontmatter, headings } from '../markdown'
import { dirname } from '../paths'
import type { Project } from '../project/load'
import { isMechanism } from '../records/validation'
import { excludedDoc, workerAccess } from './access'
import { type KnowledgeLink, knowledgeLinks, linkablePath, linkProblem, type LinkTarget, linkTarget } from './links'
import { docPaths, type ShadowIndex, shadowMapIndex } from './scan'
import { shadowTarget } from './shadow'

// Resolve against the current inventory, including headings omitted from the startup map.
// A stored link is never authority to open an arbitrary path.
export async function linkTargets(project: Project, wanted?: Set<string>, snapshot?: ShadowIndex) {
  const { root, settings, store } = project
  const { dirs, maxDepth } = settings.docs
  const rows: LinkTarget[] = []
  for (const name of await store.list(`${root}/${KNOWLEDGE}`, 'file')) {
    const path = KNOWLEDGE + '/' + name
    if ((wanted && !wanted.has(path)) || isMechanism(path) || !linkablePath(path)) continue
    const text = await store.read(root + '/' + path)
    if (text !== null) rows.push(linkTarget(path, text))
  }
  const selected = wanted && [...wanted].filter(path => dirname(path) !== KNOWLEDGE)
  if (selected?.length === 0) return rows
  const shadow = settings.docs.shadow.length ? (snapshot ?? (await shadowMapIndex(project, selected))) : null
  const candidates = shadow ? (selected ?? Object.keys(shadow)) : await docPaths(store, root, dirs, maxDepth, settings.docs.exclude)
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

export type CheckedLink = KnowledgeLink & { problem: string }

type ReviewOptions = {
  choices?: boolean
  snapshot?: ShadowIndex
  worker?: boolean
  select?: (row: KnowledgeLink) => boolean
}

export async function reviewLinks(project: Project, { choices, snapshot, worker, select }: ReviewOptions = {}) {
  const allowed = worker && workerAccess(project)
  const links: KnowledgeLink[] = []
  for (const row of await knowledgeLinks(project)) {
    if (select && !select(row)) continue
    if (allowed && (!(await allowed(row.file)) || !(await allowed(row.document)))) continue
    links.push(row)
  }
  const wanted = choices ? undefined : new Set(links.flatMap(row => [row.file, row.document]))
  const items = wanted?.size === 0 ? [] : await linkTargets(project, wanted, snapshot)
  return {
    links: links.map(row => ({
      ...row,
      section: items.find(item => item.path === row.document)?.addresses?.get(row.section) ?? row.section,
      problem: linkProblem(row, items),
    })),
    ...(choices ? { targets: items.map(({ path, sections }) => ({ path, sections })) } : {}),
  }
}

// A read of a nested passage still uses its enclosing topic. Compare the
// original line ranges, never similar titles or labels shortened for display.
export function topicSelection(path: string, text: string, ranges?: { first: number; after?: number }[]) {
  const topics = new Set<string>()
  if (ranges) {
    const outline = headings(text).filter(h => h.level <= 2)
    for (const [index, heading] of outline.entries()) {
      const end = (outline[index + 1]?.line ?? Infinity) - 1
      if (heading.level === 2 && ranges.some(range => range.first < end && (range.after ?? Infinity) >= heading.line))
        topics.add(heading.title)
    }
  }
  return (row: KnowledgeLink) =>
    (row.file === path && (!ranges || topics.has(row.topic))) ||
    (row.document === path && dirname(path) === KNOWLEDGE && (!ranges || !row.section || topics.has(row.section)))
}
