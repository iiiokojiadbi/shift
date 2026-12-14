import type { Node as Block, Schema } from '@tiptap/pm/model'
import type { Recipient } from '../../decisions'
import { markdownBlocks } from '../markdown'
import { decode, encode } from './document'

// decisionPage separates headings and lists with blank lines. Parse this structure
// before Markdown so an HTML-like placeholder cannot swallow a group or its rules.
export function decisionDocument(schema: Schema, source: string, recipients?: readonly Recipient[]) {
  let index = 0
  const parts = Array.from(source.matchAll(/[^\n]+(?:\n[^\n]+)*/g), match => ({
    start: match.index,
    end: match.index + match[0].length,
    protectedSource: false,
  }))
  const titles: { node: Block; raw: string }[] = []
  const items = new WeakMap<Block, string>()
  function parse(text: string) {
    const blocks = markdownBlocks(text)
    return blocks.length === 1 && !blocks[0]?.protectedSource ? decode(schema, text, false) : null
  }
  function ruleNode(rule: string) {
    const list = parse(rule)
    const item = list?.firstChild
    if (list?.type.name === 'bulletList' && item?.childCount === 1 && item.firstChild?.type.name === 'paragraph') return item
    const lines = rule.slice(2).split('  \n  ')
    const content = lines.flatMap((line, i) => (i ? [schema.node('hardBreak'), schema.text(line)] : [schema.text(line)]))
    return schema.node('listItem', null, schema.node('paragraph', null, content))
  }
  function read(raw: string) {
    if (raw.startsWith('## ')) {
      const decoded = parse(raw)
      const content = decoded?.type.name === 'heading' ? decoded.content : schema.text(raw.slice(3))
      const node = schema.node('heading', { level: 2, originalGroup: titles.length }, content)
      titles.push({ node, raw })
      return node
    }
    const rules = raw.split(/\n(?=- )/).map(rule => {
      const parsed = ruleNode(rule)
      const item = recipients
        ? parsed.type.create({ ...parsed.attrs, originalRecipient: recipients[index++] }, parsed.content, parsed.marks)
        : parsed
      items.set(item, rule)
      return item
    })
    return schema.node('bulletList', null, rules)
  }

  // Changing the recipient rebuilds the heading. Reordering a rule rebuilds its
  // list. Preserve the source of each unchanged title and item independently.
  function literal(node: Block | null) {
    if (!node?.textContent.includes('<') || !node.content.content.every(n => !n.marks.length && (n.isText || n.type.name === 'hardBreak')))
      return
    return node.content.content.map(n => (n.isText ? n.text : '  \n  ')).join('')
  }
  function write(node: Block): string {
    if (node.type.name === 'heading') {
      const previous = titles[node.attrs.originalGroup]
      if (previous?.node.content.eq(node.content)) return previous.raw
      const title = literal(node)
      if (title) return `## ${title}`
    }
    if (node.type.name !== 'bulletList') return encode(node)
    return node.content.content
      .map(item => {
        const saved = items.get(item)
        if (saved !== undefined) return saved
        const text = item.childCount === 1 && literal(item.firstChild)
        const rule = text ? `- ${text}` : encode(node.type.create(node.attrs, item))
        items.set(item, rule)
        return rule
      })
      .join('\n')
  }
  return { parts, read, write }
}
