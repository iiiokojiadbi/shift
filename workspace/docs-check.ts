import { visit } from 'unist-util-visit'
import { shadowChecks } from '../core/src/documents/checks'
import { shadowIndex } from '../core/src/documents/scan'
import { shadowShape } from '../core/src/documents/shadow'
import { codeBlocks, shadowMode } from '../core/src/markdown'
import { dirname, normalize } from '../core/src/paths'
import type { Project } from '../core/src/project/load'
import { slug } from './heading-slug'
import { markdownSource } from './markdown-source'

// Only the explicit audit parses every visible source. Resolve fragments
// against that same snapshot, never by following a path outside the map.
export async function checkDocs(project: Project) {
  const { docs } = project.settings
  if (!docs.sources.length) throw Error('Select Shadow Docs first.')
  const index = await shadowIndex(project)
  const issues: { path: string; line: number; reason: string }[] = []
  const links: { path: string; line: number; url: string }[] = []
  const fragments = new Map<string, Set<string>>()
  for (const [path, entry] of Object.entries(index)) {
    const { text, hints } = entry
    const issue = (reason: string, line = 1) => issues.push({ path, line, reason })
    if (text === undefined) {
      issue('Unavailable document')
      continue
    }
    const mode = shadowMode(path)
    const shape = shadowShape(text, hints?.managed, mode)
    const checks = shadowChecks({ ...entry, shape }, docs)
    if (checks.longFile) issue(checks.lines + ' lines exceed max_lines = ' + docs.maxLines)
    if (checks.longDescription) issue(checks.descriptionLength + ' characters exceed max_description = ' + docs.maxDescription)
    if (shape.toc && shape.toc !== 'current') issue('Check toc — ' + shape.toc)
    if (mode === 'txt') continue
    const titles = new Set<string>()
    for (const [name, line] of shape.boundaries) {
      if (name && titles.has(name)) issue('Ambiguous heading — ' + name, line)
      titles.add(name)
    }
    const rows = text.split('\n')
    const code = mode === 'mdx' ? codeBlocks(rows, mode).code : undefined
    const ids = new Set<string>()
    fragments.set(path, ids)
    // Keep list and quote markers. The parser knows which fence belongs to
    // each container and where the following Markdown resumes.
    const source = (code ? rows.map((row, i) => (code.has(i) ? '' : row)).join('\n') : text).replace(/^\uFEFF/, '')
    const tree = markdownSource.parse(source)
    visit(tree, node => {
      if (node.type === 'code' && node.position) {
        const { start, end } = node.position
        const mark = /^(`{3,}|~{3,})/.exec(source.slice(start.offset, end.offset))?.[1]
        if (mark) {
          const closing = new RegExp('^[ >\\t]*' + mark[0] + '{' + mark.length + ',}\\s*$')
          // A marker at the wrong indent is content. The parser keeps it
          // in the value, while an actual closer occupies a separate line.
          const bodyLines = node.value ? node.value.split('\n').length : 0
          if (end.line - start.line <= bodyLines || !closing.test(rows[end.line - 1] ?? '')) issue('Unclosed code fence', start.line)
        }
      }
      if (node.type === 'heading') {
        let label = ''
        visit(node, part => {
          if (part.type === 'text' || part.type === 'inlineCode') label += part.value
        })
        const base = slug(label)
        let id = base
        for (let i = 1; ids.has(id); i++) id = base + '-' + i
        ids.add(id)
      }
      if (node.type === 'html') for (const match of node.value.matchAll(/\b(?:id|name)=["']([^"']+)["']/gi)) ids.add(match[1]!)
      if (node.type === 'link' || node.type === 'image' || node.type === 'definition')
        links.push({ path, line: node.position?.start.line ?? 1, url: node.url })
    })
  }
  const exists = new Map<string, boolean>()
  for (const { path, line, url } of links) {
    if (!url || /^[a-z][\w+.-]*:|^\/\//i.test(url)) continue
    let reason = ''
    try {
      const at = url.indexOf('#')
      const fragment = at < 0 ? '' : decodeURIComponent(url.slice(at + 1))
      const file = decodeURIComponent(url.split(/[?#]/)[0]!)
      const target = file ? normalize(file.startsWith('/') ? file : dirname(path) + '/' + file) : path
      if (target === null || /[\\:\0]/.test(target)) reason = 'Invalid local path'
      else {
        if (!exists.has(target)) exists.set(target, !!index[target] || (await project.store.exists(project.root + '/' + target)))
        if (!exists.get(target)) reason = 'Missing local target'
        else if (fragment && fragments.has(target) && !fragments.get(target)!.has(fragment)) reason = 'Missing fragment'
      }
    } catch {
      reason = 'Invalid local link'
    }
    if (reason) issues.push({ path, line, reason: reason + ' — ' + url })
  }
  return { documents: Object.keys(index).length, issues }
}
