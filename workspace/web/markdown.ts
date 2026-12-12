import { findAndReplace } from 'hast-util-find-and-replace'
import { toDom } from 'hast-util-to-dom'
import sanitize from 'rehype-sanitize'
import frontmatter from 'remark-frontmatter'
import gfm from 'remark-gfm'
import parse from 'remark-parse'
import rehype from 'remark-rehype'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'

// Only the sanitizer prefixes IDs, keeping the generated footnote links and targets in sync.
const processor = unified().use(parse).use(frontmatter).use(gfm).use(rehype, { clobberPrefix: '' }).use(sanitize)

export function markdown(text: string, linkCases: boolean | string[] = false) {
  const safe = processor.runSync(processor.parse(text))
  if (linkCases) {
    const ids = Array.isArray(linkCases) ? new Set(linkCases) : undefined
    findAndReplace(
      safe,
      [
        /\b[A-Z][A-Z0-9]{0,11}-[1-9]\d*\b/g,
        (word: string) =>
          !(ids ? ids.has(word) : word.startsWith('CASE-'))
            ? false
            : {
                type: 'element',
                tagName: 'a',
                properties: { href: `#${word}` },
                children: [{ type: 'text', value: word }],
              },
      ],
      { ignore: ['a', 'pre'] },
    )
  }
  // Never initiate requests for resources embedded in a local record.
  visit(safe, 'element', node => {
    if (node.tagName === 'img') {
      node.tagName = 'span'
      node.children = [{ type: 'text', value: String(node.properties.alt || '') }]
      node.properties = {}
    }
    if (node.tagName === 'a') {
      if (node.properties.dataFootnoteRef !== undefined || node.properties.dataFootnoteBackref !== undefined) {
        node.properties.href = String(node.properties.href).replace(/^#/, '#user-content-')
      }
      const href = String(node.properties.href || '')
      if (/^https?:\/\//i.test(href)) {
        node.properties.target = '_blank'
        node.properties.rel = ['noopener', 'noreferrer']
      } else if (!/^(?:#|[^:?#\\]*\.md(?:#|$))/i.test(href) || href.startsWith('/')) delete node.properties.href
    }
  })
  return safe
}

// References and their definitions must be rendered in the same Markdown pass.
// Map each sanitized result back to its protected block by source offset.
export function noteBlocks(text: string) {
  const blocks = new Map<number, Node>()
  if (!text.includes('[^')) return blocks
  for (const block of markdown(text).children) {
    if (block.type !== 'element') continue
    const offset = block.position?.start.offset
    if (offset !== undefined) blocks.set(offset, toDom(block))
    if (!block.properties.dataFootnotes) continue
    for (const list of block.children) {
      if (list.type !== 'element' || list.tagName !== 'ol') continue
      let index = 1
      for (const note of list.children) {
        const start = note.position?.start.offset
        if (note.type !== 'element' || start === undefined) continue
        const row = document.createElement('ol')
        row.start = index++
        row.append(toDom(note))
        blocks.set(start, row)
      }
    }
  }
  return blocks
}

export function fragment(text: string, linkCases: boolean | string[] = false) {
  const tree = markdown(text, linkCases)
  return tree.children.length ? toDom(tree, { fragment: true }) : document.createDocumentFragment()
}

// A legacy prose decision (including any examples or embedded lists) is a single editable item.
export function decisionItems(text: string) {
  if (!text.trim()) return []
  const { children } = processor.parse(text)
  if (!children.every(node => node.type === 'list')) return [text]
  return children.flatMap(list =>
    list.children.map(item => {
      const raw = text.slice(item.position?.start.offset, item.position?.end.offset)
      const marker = /^(?:[-+*]|\d+[.)])[ \t]+/.exec(raw)?.[0] ?? ''
      const indent = ' '.repeat(marker.length + (item.position?.start.column ?? 1) - 1)
      return raw
        .slice(marker.length)
        .split('\n')
        .map((line, i) => (i && line.startsWith(indent) ? line.slice(indent.length) : line))
        .join('\n')
    }),
  )
}

export function markdownBlocks(text: string) {
  return processor.parse(text).children.map(block => {
    let protectedSource = false
    visit(block, node => {
      if (
        ['yaml', 'html', 'definition', 'footnoteDefinition', 'footnoteReference', 'linkReference', 'imageReference', 'image'].includes(
          node.type,
        )
      )
        protectedSource = true
    })
    const start = block.position?.start.offset
    const end = block.position?.end.offset
    if (start === undefined || end === undefined) throw Error('Missing Markdown block position')
    return { start, end, protectedSource }
  })
}
