import { type Editor, getSchema, Node } from '@tiptap/core'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import { MarkdownManager } from '@tiptap/markdown'
import type { Node as Block, Schema } from '@tiptap/pm/model'
import { DOMSerializer, Fragment } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import { StarterKit } from '@tiptap/starter-kit'
import { TOC_END, TOC_START } from '../../../core/src/markdown'
import { t } from '../i18n'
import { fragment, markdownBlocks, noteBlocks } from '../markdown'
import { icon, localize } from '../ui'

const notes = new WeakMap<Block, globalThis.Node>()
export function isMetadata(node: Block | null) {
  return node?.type.name === 'sourceBlock' && /^---[ \t]*\r?\n/.test(node.attrs.source)
}

const sourceBlock = Node.create({
  name: 'sourceBlock',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes() {
    return { source: { default: '' } }
  },
  renderHTML({ node }) {
    const raw = String(node.attrs.source)
    const box = document.createElement('div')
    box.dataset.sourceBlock = ''
    box.contentEditable = 'false'
    // Without its own focus target, a click puts a caret in a neighboring editable heading.
    if (node.type.spec.selectable === false) box.tabIndex = -1
    const toc = raw.trimStart().startsWith(TOC_START) && raw.trimEnd().endsWith(TOC_END)
    const note = notes.get(node)
    const label = isMetadata(node) ? 'metadataBlock' : /^\s*<!--/.test(raw) ? 'annotationBlock' : undefined
    const caption = document.createTextNode('')
    box.append(icon('lock'), caption)
    localize(box, () => {
      box.title = t('sourceOnly')
      caption.data = toc ? t('generatedToc') : label ? t(label) : ''
    })
    if (toc) box.append(fragment(raw.trim().slice(TOC_START.length, -TOC_END.length)))
    else if (note) box.append(note.cloneNode(true))
    else if (!label) {
      // An isolated note has no reference/definition partner for the Markdown parser.
      const display = raw.replace(/^\[\^([^\]]+)\]:\s*/gm, '$1. ').replace(/\[\^([^\]]+)\]/g, '⁽$1⁾')
      box.append(fragment(display))
      if (!box.textContent?.trim()) caption.data = t('sourceOnly')
    }
    return box
  },
  renderText({ node }) {
    return node.attrs.source
  },
})

export function extensions(task = TaskItem, record = false) {
  return [
    StarterKit.configure({ trailingNode: false, underline: false, link: { openOnClick: false, autolink: false, linkOnPaste: false } }),
    TaskList,
    task.configure({ nested: true }),
    TableKit,
    record ? sourceBlock.extend({ selectable: false }) : sourceBlock,
  ]
}

const markdown = new MarkdownManager({ extensions: extensions() })
export function encode(node: Block) {
  if (node.type.name === 'sourceBlock') return String(node.attrs.source)
  const value = markdown.serialize(node.toJSON()).replace(/^\n+|\n+$/g, '')
  // The serializer drops continuation indentation after a hard break. Without
  // it the parser splits issue numbers such as #123 out of the list.
  return node.type.name === 'bulletList' ? value.replace(/ {2}\n(?=#\S)/g, '  \n  ') : value
}
export function decode(schema: Schema, source: string, protectedSource: boolean) {
  if (!protectedSource) {
    try {
      const doc = schema.nodeFromJSON(markdown.parse(source))
      doc.check()
      const node = doc.firstChild
      if (node && doc.childCount === 1 && schema.nodeFromJSON(markdown.parse(encode(node))).eq(doc)) return node
    } catch {
      // Keep the original bytes when a block cannot round-trip.
    }
  }
  return schema.node('sourceBlock', { source })
}

// Use the same nodes and marks as the editor without mounting an EditorView for every row.
let previewSchema: Schema | undefined
export function preview(source: string) {
  previewSchema ??= getSchema(extensions())
  const schema = previewSchema
  const serializer = DOMSerializer.fromSchema(schema)
  const content = document.createDocumentFragment()
  for (const { start, end, protectedSource } of markdownBlocks(source)) {
    const node = decode(schema, source.slice(start, end), protectedSource)
    content.append(serializer.serializeNode(node))
  }
  for (const input of content.querySelectorAll('input')) input.disabled = true
  for (const link of content.querySelectorAll('a')) {
    const href = link.getAttribute('href') || ''
    if (!/^(https?:\/\/|#(case|doc|idea|shift)\/)/i.test(href)) link.removeAttribute('href')
  }
  return Array.from(content.childNodes)
}

export type SourceBlock = Pick<ReturnType<typeof markdownBlocks>[number], 'start' | 'end'>

interface LoadOptions {
  record: boolean
  prepare?: (node: Block) => Block
  generatedToc?: boolean
  decisions?: {
    parts: ReturnType<typeof markdownBlocks>
    read: (raw: string) => Block
    write: (node: Block) => string
  }
}

// Only rewrite modified blocks. ProseMirror reuses untouched nodes across transactions.
export function loadDocument(editor: Editor, source: string, { record, prepare, generatedToc, decisions }: LoadOptions) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const parts = decisions?.parts ?? markdownBlocks(source, generatedToc)
  const rendered = !decisions && record ? noteBlocks(source) : undefined
  const original = parts.map(({ start, end, protectedSource }, index) => {
    const raw = source.slice(start, end)
    const before = source.slice(parts[index - 1]?.end ?? 0, start)
    const decoded = decisions?.read(raw) ?? decode(editor.schema, raw, protectedSource)
    const node = prepare ? prepare(decoded) : decoded
    const note = protectedSource && raw.includes('[^') && rendered?.get(start)
    if (note) notes.set(node, note)
    return { node, raw, before }
  })
  const suffix = source.slice(parts.at(-1)?.end ?? source.length)
  const nodes = original.map(part => part.node)
  if (!nodes.length || nodes.at(-1)?.isAtom || suffix.endsWith(eol + eol)) {
    nodes.push(editor.schema.node('paragraph'))
  }
  const initial = editor.schema.topNodeType.create(null, nodes)
  editor.view.dispatch(editor.state.tr.replaceWith(0, editor.state.doc.content.size, initial.content).setMeta('addToHistory', false))
  // contentEditable=false protects the inside of an atom, but Backspace or a
  // range replacement can still remove the atom itself from a project file.
  if (record) {
    const metadata = isMetadata(initial.firstChild) ? initial.firstChild : null
    const protectedNodes = nodes.filter(node => node.type.name === 'sourceBlock')
    if (protectedNodes.length)
      editor.registerPlugin(
        new Plugin({
          filterTransaction(tr) {
            if (!tr.docChanged) return true
            if (metadata && tr.doc.firstChild !== metadata) return false
            const remaining = tr.doc.content.content.filter(node => node.type.name === 'sourceBlock')
            return remaining.length === protectedNodes.length && remaining.every((node, i) => node === protectedNodes[i])
          },
        }),
      )
  }
  const positions = new WeakMap(original.map((part, index) => [part.node, index]))
  const write = decisions?.write ?? encode
  const cached = new WeakMap<Block, string>()
  for (const part of original) cached.set(part.node, part.raw)
  function serialize(doc: Block) {
    if (doc.eq(initial)) return source
    const blocks = doc.content.content
    if (blocks.length === 1 && blocks[0]?.type.name === 'paragraph' && !blocks[0].content.size) return ''
    const sameLayout = blocks.length === nodes.length
    const trailing = blocks.length > original.length && suffix.endsWith(eol + eol) ? suffix.slice(0, -2 * eol.length) : suffix
    return (
      blocks
        .map((node, i) => {
          const part = original[i]
          if (sameLayout && !part && nodes[i]?.eq(node) && !suffix.endsWith(eol + eol)) return ''
          const index = positions.get(node)
          const previous = blocks[i - 1]
          const neighbors = index !== undefined && previous && positions.get(previous) === index - 1
          const gap = !i ? (original[0]?.before ?? '') : neighbors ? original[index]?.before : sameLayout && part ? part.before : eol + eol
          const text = cached.get(node) ?? (part?.node.eq(node) ? part.raw : write(node).replaceAll('\n', eol))
          cached.set(node, text)
          return (gap ?? eol + eol) + text
        })
        .join('') + trailing
    )
  }
  return { serialize, parts }
}

export function paste(editor: Editor, event: ClipboardEvent, single = false) {
  const data = event.clipboardData
  if (!data) return false
  event.preventDefault()
  const raw = data.getData('text/plain')
  const text = single ? raw.replace(/[\r\n]+/g, ' ') : raw
  if (!text) return true
  const { schema } = editor
  if (editor.isActive('codeBlock') || editor.isActive('code')) {
    editor.view.dispatch(editor.state.tr.insertText(text))
    return true
  }
  const nodes = markdownBlocks(text).map(({ start, end, protectedSource }) => decode(schema, text.slice(start, end), protectedSource))
  const first = nodes[0]
  if (!first || (single && first.type.name !== 'paragraph')) editor.view.dispatch(editor.state.tr.insertText(text))
  else if (nodes.length === 1 && first.type.name === 'paragraph') editor.commands.insertContent(first.content)
  else editor.commands.insertContent(Fragment.fromArray(nodes))
  return true
}
