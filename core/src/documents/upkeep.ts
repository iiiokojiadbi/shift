import { type Project } from '../project/load'
import { excludedDoc, isDoc } from './access'
import { shadowRemarks } from './checks'
import { type ShadowIndex, shadowMapIndex } from './scan'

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
  const report = [...checks, ...(docsOff ? [offNote] : [])]
  return report.length ? report.join('\n') : null
}
