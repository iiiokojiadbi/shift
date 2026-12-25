import { KNOWLEDGE } from '../layout'
import { type MappedSection, mappedSections } from '../markdown'
import { type Project } from '../project/load'
import { readKnowledge } from '../project/store'
import { agentName, recordLabel } from '../records/names'
import { isMechanism } from '../records/validation'
import { excludedDoc, isDoc } from './access'
import { missingSummaryRows, shadowRemarks } from './checks'
import { knowledgeLinks, linkablePath, linkProblem, type LinkTarget, linkTarget } from './links'
import { type ShadowIndex, shadowMapIndex } from './scan'
import { shadowTarget } from './shadow'

export async function followWrite(project: Project, file: string): Promise<string | null> {
  const { root, settings } = project
  if (project.problem || !settings.enabled || !file.startsWith(root + '/')) return null
  const path = file.slice(root.length + 1)
  return !excludedDoc(settings, path) && isDoc(path, settings.docs.sources, settings.docs.maxDepth, true) ? path : null
}

export async function settleDocs(project: Project, paths: readonly string[]) {
  const { docs, enabled } = project.settings
  const lines =
    !project.problem && enabled && docs.sources.length && paths.length && (docs.toc || docs.maxLines || docs.maxDescription)
      ? shadowRemarks(await shadowMapIndex(project, [...new Set(paths)]), docs)
      : []
  return { lines }
}

export async function docsReport(
  project: Project,
  scope: 'shift' | 'setup' | 'migration' = 'shift',
  preview?: ShadowIndex,
): Promise<string | null> {
  const { settings } = project
  const docs = settings.docs
  const docsOff = !docs.sources.length
  const offNote = 'Automatic document discovery is off ([docs] sources = []).'
  if (project.problem || !settings.enabled) return null
  if (scope === 'shift' && (docsOff || (!docs.toc && !docs.maxDescription && !docs.maxLines))) return null
  const index = docsOff || scope === 'migration' ? {} : (preview ?? (await shadowMapIndex(project).catch(() => null)))
  if (!index) return 'Shadow Docs checks unavailable. Retry with sft docs check.'
  const checks = shadowRemarks(index, docs, scope === 'setup')
  if (scope === 'shift') return checks.join('\n') || null
  const links = scope === 'setup' ? await knowledgeLinks(project) : []
  const targets: LinkTarget[] = []
  if (links.length) {
    for (const [path, { shape }] of Object.entries(index)) {
      if (shape && !shape.archived && links.some(link => link.document === path)) targets.push(shadowTarget(path, shape))
    }
  }
  const gaps: string[] = []
  const unresolved: string[] = []
  if (scope === 'setup') {
    for (const { name, text } of await readKnowledge(project)) {
      if (isMechanism(`${KNOWLEDGE}/${name}`)) continue
      gaps.push(...missingSummaryRows(agentName(`knowledge/${name}`), mappedSections(text)))
      if (links.length && linkablePath(`${KNOWLEDGE}/${name}`)) targets.push(linkTarget(`${KNOWLEDGE}/${name}`, text))
    }
    for (const row of links) {
      const issue = linkProblem(row, targets)
      if (issue)
        unresolved.push(
          `- ${row.id}: ${issue} — ${recordLabel(row.file, settings.files)} → ${row.topic} / ${recordLabel(row.document, settings.files)} ${row.section}. Check sft links ${row.id}.`,
        )
    }
  }
  if (scope === 'migration') {
    const count = (topics: readonly MappedSection[]) => topics.filter(topic => !topic.summary).length
    const inKnowledge = (await readKnowledge(project)).reduce(
      (n, file) => n + (isMechanism(`${KNOWLEDGE}/${file.name}`) ? 0 : count(mappedSections(file.text))),
      0,
    )
    return inKnowledge ? `Missing summaries in knowledge: ${inKnowledge}. See shift_setup for details.` : null
  }
  const report = [
    ...checks,
    ...(docsOff ? [offNote] : []),
    ...(unresolved.length ? ['Unresolved knowledge links:', ...unresolved] : []),
    ...(gaps.length ? ['Sections missing a map summary:', ...gaps] : []),
  ]

  return report.length === 0 ? null : report.join('\n')
}
