import frontmatter from 'remark-frontmatter'
import gfm from 'remark-gfm'
import parse from 'remark-parse'
import { unified } from 'unified'

export const markdownSource = unified().use(parse).use(frontmatter).use(gfm)

// A legacy prose decision (including examples or embedded lists) is one item.
// Keep the original slice of each list item so a sibling edit cannot reformat it.
export function decisionItems(source: string): { text: string; raw?: string }[] {
  if (!source.trim()) return []
  const { children } = markdownSource.parse(source)
  if (!children.every(node => node.type === 'list')) return [{ text: source.replace(/(?:\r?\n)+$/, '') }]
  return children.flatMap(list =>
    list.children.map(item => {
      const start = item.position?.start
      const offset = start?.offset ?? 0
      const left = (start?.column ?? 1) - 1
      const raw = source.slice(offset - left, item.position?.end.offset)
      const marker = /^(?:[-+*]|\d+[.)])[ \t]+/.exec(raw.slice(left))?.[0] ?? ''
      // In an indented code block the parser assigns part of the whitespace to the code.
      const content = item.children[0]?.position?.start.offset ?? offset + marker.length
      const width = left + Math.min(marker.length, content - offset)
      const indent = ' '.repeat(width)
      const text = raw
        .slice(width)
        .split('\n')
        .map((line, i) => (i && line.startsWith(indent) ? line.slice(indent.length) : line))
        .join('\n')
      return { text, raw }
    }),
  )
}
