import { findAndReplace } from 'hast-util-find-and-replace'
import { toDom } from 'hast-util-to-dom'
import sanitize from 'rehype-sanitize'
import rehype from 'remark-rehype'
import { visit } from 'unist-util-visit'
import { TOC_END, TOC_START } from '../../core/src/markdown'
import { markdownSource } from '../markdown-source'

// Only the sanitizer prefixes IDs, keeping the generated footnote links and targets in sync.
const processor = markdownSource().use(rehype, { clobberPrefix: '' }).use(sanitize)
// Built-in templates use angle brackets for placeholders such as runbook-<subject>.md.
const instructions = processor().data('micromarkExtensions', [{ disable: { null: ['htmlFlow', 'htmlText'] } }])

export function markdown(text: string, linkCases: boolean | string[] = false, kind?: 'instructions') {
  const parser = kind === 'instructions' ? instructions : processor
  const safe = parser.runSync(parser.parse(text))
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
      } else if (!/^(?:#|[^:?#\\]*\.(?:mdx?|txt)(?:#|$))/i.test(href) || href.startsWith('/')) delete node.properties.href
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

export function fragment(text: string, linkCases: boolean | string[] = false, kind?: 'instructions') {
  const tree = markdown(text, linkCases, kind)
  return tree.children.length ? toDom(tree, { fragment: true }) : document.createDocumentFragment()
}

export function markdownBlocks(text: string, generatedToc = false) {
  const blocks = processor.parse(text).children.map(block => {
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
  // Group only complete marker pairs on block boundaries. Examples in code
  // fences and tables of contents maintained by the author stay editable.
  if (generatedToc) {
    const first = blocks.findIndex(b => text.slice(b.start, b.end).trim() === TOC_START)
    if (first !== -1) {
      const last = blocks.findIndex((b, i) => i > first && text.slice(b.start, b.end).trim() === TOC_END)
      const start = blocks[first]?.start
      const end = blocks[last]?.end
      if (start !== undefined && end !== undefined) blocks.splice(first, last - first + 1, { start, end, protectedSource: true })
    }
  }
  return blocks
}
