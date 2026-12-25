import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import type { Node as Block } from '@tiptap/pm/model'
import { Selection, type Transaction } from '@tiptap/pm/state'
import { t } from '../i18n'
import { icon, localize } from '../ui'
import { isMetadata } from './document'
import { dropLine } from './drop-line'
import type { Option, popup } from './popup'

export function blockCommands(editor: Editor, index: number, slash?: { from: number; to: number }): Option[] {
  function chain() {
    editor.view.focus()
    const c = editor.chain()
    if (slash) return c.deleteRange(slash)
    const { doc } = editor.state
    const pos = doc.resolve(0).posAtIndex(index)
    const node = doc.child(index)
    if (node.isTextblock && !node.content.size) return c.setTextSelection(pos + 1).clearNodes()
    const end = pos + node.nodeSize
    return c.insertContentAt(end, editor.schema.node('paragraph')).setTextSelection(end + 1)
  }
  return [
    { label: t('paragraph'), glyph: '¶', command: 'text', run: () => chain().setParagraph().run() },
    ...([1, 2, 3] as const).map(level => ({
      label: t(`heading${level}`),
      glyph: `H${level}`,
      command: `h${level}`,
      run: () => chain().setHeading({ level }).run(),
    })),
    { label: t('bulletList'), glyph: '•', command: 'bullet', run: () => chain().toggleBulletList().run() },
    { label: t('numberedList'), glyph: '1.', command: 'number', run: () => chain().toggleOrderedList().run() },
    { label: t('taskList'), glyph: '☑', command: 'task', run: () => chain().toggleTaskList().run() },
    { label: t('quote'), glyph: '❝', command: 'quote', run: () => chain().toggleBlockquote().run() },
    { label: t('codeBlock'), glyph: '<>', command: 'code', run: () => chain().setCodeBlock().run() },
    { label: t('table'), glyph: '▦', command: 'table', run: () => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
    { label: t('divider'), glyph: '—', command: 'divider', run: () => chain().setHorizontalRule().run() },
  ]
}

// Measure the first line of content, including any cell or code block padding.
// A wrapped heading and a one-line heading share the same controls position.
function lineCenter(block: Element) {
  const line = block.querySelector('p, h1, h2, h3, pre') ?? block
  const first = document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode()
  if (first?.textContent) {
    const range = document.createRange()
    range.setStart(first, 0)
    range.setEnd(first, 1)
    const rect = range.getBoundingClientRect()
    if (rect.height) {
      // A text range excludes the underline below a leading link.
      const link = first.parentElement?.closest('a')
      const offset = link ? Number.parseFloat(getComputedStyle(link).textUnderlineOffset) || 0 : 0
      return rect.top + (rect.height + offset) / 2
    }
  }
  const rect = (line.querySelector('br') ?? line).getBoundingClientRect()
  return rect.top + rect.height / 2
}

// A heading moves the entire section, but a rule can still move on its own.
interface Group {
  first: number
  last: number
  from: number
  to: number
}

interface Row {
  node: Block
  from: number
  index: number
  group?: Group | undefined
}

function rowsOf(doc: Block, decisions: boolean) {
  const rows: Row[] = []
  let group: Group | undefined
  doc.forEach((node, from, index) => {
    if (decisions && node.type.name === 'heading' && node.attrs.level === 2) {
      group = { first: rows.length, last: rows.length, from, to: from }
    }
    if (decisions && node.type.name === 'bulletList') {
      node.forEach((item, offset) => {
        rows.push({ node: item, from: from + 1 + offset, index, group })
      })
    } else rows.push({ node, from, index, group })
    if (group) {
      group.last = rows.length - 1
      group.to = from + node.nodeSize
    }
  })
  return rows
}

function insertRow(tr: Transaction, at: number, node: Block) {
  const pos = tr.doc.resolve(at)
  const item = node.type.name === 'listItem'
  if (pos.parent.type.name === 'bulletList' && !item) {
    // A heading between two rules starts a new group.
    if (!pos.parentOffset) at = pos.before()
    else if (pos.parentOffset === pos.parent.content.size) at = pos.after()
    else {
      tr.split(at)
      at++
    }
  } else if (pos.depth === 0 && item) {
    node = tr.doc.type.schema.node('bulletList', null, node)
  }
  tr.insert(at, node)
  return at
}

function focusRow(editor: Editor, tr: Transaction, at: number) {
  tr.setSelection(Selection.near(tr.doc.resolve(Math.min(at + 1, tr.doc.content.size))))
  editor.view.dispatch(tr.scrollIntoView())
  editor.view.focus()
}

function ruleOptions(editor: Editor, row: Row): Option[] {
  function add(group: boolean) {
    const { schema, tr } = editor.state
    const node = group ? schema.node('heading', { level: 2 }) : schema.node('listItem', null, schema.node('paragraph'))
    closeHistory(tr)
    const at = insertRow(tr, row.from + row.node.nodeSize, node)
    focusRow(editor, tr, at)
  }
  return [
    { label: t('decisionGroup'), glyph: 'H2', command: 'h2', run: () => add(true) },
    { label: t('decisionRule'), glyph: '•', command: 'bullet', run: () => add(false) },
  ]
}

export function gutter(
  editor: Editor,
  root: HTMLElement,
  menu: ReturnType<typeof popup>,
  { record, decisions, locked }: { record: boolean; decisions: boolean; locked: () => boolean },
  open: (index: number, rect: DOMRect) => void,
) {
  const doc = editor.view.dom
  const rail = document.createElement('div')
  rail.className = 'md-rail'
  const button = (label: 'addBlock' | 'blockActions', key: string) => {
    const b = document.createElement('button')
    localize(b, () => {
      b.title = t(label)
      b.setAttribute('aria-label', b.title)
    })
    b.append(icon(key))
    b.onmousedown = e => e.preventDefault()
    rail.append(b)
    return b
  }
  const plus = button('addBlock', 'plus')
  const grip = button('blockActions', 'grip')
  root.append(rail)
  const firstMovable = record && isMetadata(editor.state.doc.firstChild) ? 1 : 0
  let rows = rowsOf(editor.state.doc, decisions)
  function element(index: number) {
    const row = rows[index]
    const dom = row && editor.view.nodeDOM(row.from)
    return dom instanceof Element ? dom : undefined
  }
  let active = 0
  let anchor: Element | undefined
  function align() {
    if (!anchor) return
    // Both decisions views start on the same grid, even when one opens on an empty paragraph.
    const center =
      decisions && anchor === doc.firstElementChild
        ? Number.parseFloat(getComputedStyle(doc).lineHeight) / 2
        : lineCenter(anchor) - root.getBoundingClientRect().top
    rail.style.top = `${center}px`
  }
  function track(index: number, force = false) {
    const block = index < 0 ? root.querySelector('[data-append]:not([hidden])') : element(index)
    if (!block || (!force && block === anchor)) return
    anchor = block
    active = index < 0 ? rows.length - 1 : index
    plus.hidden = record && block.hasAttribute('data-source-block')
    grip.hidden = index < 0 || plus.hidden
    align()
  }
  function indexAt(y: number) {
    // Rows are in document order. Only measure the few that bracket the pointer.
    let start = 0
    let end = rows.length
    while (start < end) {
      const mid = (start + end) >>> 1
      const block = element(mid)
      if (block && block.getBoundingClientRect().bottom > y) end = mid
      else start = mid + 1
    }
    return start === rows.length ? -1 : start
  }
  function follow(e: PointerEvent) {
    if (drag || menu.visible() || rail.contains(e.target as Node)) return
    if (decisions && (e.target as Element).closest('[role=listbox]')) return
    track(indexAt(e.clientY))
  }
  function current() {
    rows = rowsOf(editor.state.doc, decisions)
    if (!drag) {
      const pos = editor.state.selection.from
      const index = rows.findIndex(row => pos < row.from + row.node.nodeSize)
      track(index < 0 ? rows.length - 1 : index, true)
    }
  }
  track(0)
  const resize = new ResizeObserver(align)
  resize.observe(root)
  root.addEventListener('pointermove', follow)
  editor.on('selectionUpdate', current)
  editor.on('update', current)
  plus.onclick = () => {
    if (locked()) return
    const row = rows[active]
    if (!row) return
    const rect = plus.getBoundingClientRect()
    if (!grip.hidden && row.node.type.name === 'listItem') menu.show(rect, ruleOptions(editor, row), 'search')
    else open(row.index, rect)
  }
  function modify(index: number, action: number | 'remove' | 'duplicate') {
    const row = rows[index]
    if (!row) return
    const { doc, tr } = editor.state
    const { node, from } = row
    closeHistory(tr)
    const group = row.group
    if (typeof action === 'number' && group?.first === index) {
      const target = rows[action]?.group
      if (!target || target === group) return
      const content = doc.slice(group.from, group.to).content
      tr.delete(group.from, group.to)
      const at = tr.mapping.map(action < index ? target.from : target.to)
      tr.insert(at, content)
      focusRow(editor, tr, at)
      return
    }
    let dest = from
    if (action !== 'duplicate') {
      // Removing the only item must remove its list wrapper too.
      const only = node.type.name === 'listItem' && doc.child(row.index).childCount === 1
      tr.delete(only ? from - 1 : from, from + node.nodeSize + (only ? 1 : 0))
    }
    if (typeof action === 'number') {
      const target = rows[action]
      if (!target) return
      dest = tr.mapping.map(target.from + (action > index ? target.node.nodeSize : 0))
    }
    if (action !== 'remove') dest = insertRow(tr, dest, node)
    focusRow(editor, tr, dest)
  }
  function actions() {
    const list: Option[] = []
    const i = active
    const row = rows[i]
    const group = row?.group?.first === i ? row.group : undefined
    const down = (group?.last ?? i) + 1
    if (i > firstMovable && (!group || rows[i - 1]?.group)) list.push({ label: t('moveUp'), glyph: '↑', run: () => modify(i, i - 1) })
    if (down < rows.length) list.push({ label: t('moveDown'), glyph: '↓', run: () => modify(i, down) })
    if (row?.node.type.name === 'table') {
      const pos = row.from + 4
      const c = () =>
        editor
          .chain()
          .focus()
          .setTextSelection(
            editor.isActive('table') && editor.state.selection.$from.index(0) === row.index ? editor.state.selection.from : pos,
          )
      list.push(
        { label: t('addRow'), glyph: '↧', run: () => c().addRowAfter().run() },
        { label: t('addColumn'), glyph: '⇥', run: () => c().addColumnAfter().run() },
      )
    }
    list.push(
      { label: t('duplicateBlock'), glyph: '⧉', run: () => modify(i, 'duplicate') },
      { label: t('removeBlock'), glyph: '×', run: () => modify(i, 'remove') },
    )
    menu.show(grip.getBoundingClientRect(), list, 'menu')
  }
  let drag: { start: number; target?: number } | undefined
  const guide = dropLine(root)
  function clear() {
    drag = undefined
    guide.clear()
  }
  grip.onpointerdown = e => {
    if (e.button !== 0 || !e.isPrimary || locked()) return
    drag = { start: e.clientY }
    grip.setPointerCapture(e.pointerId)
  }
  grip.onpointermove = e => {
    if (!drag || (Math.abs(e.clientY - drag.start) < 4 && drag.target === undefined)) return
    const i = indexAt(e.clientY)
    let target = i < 0 ? rows.length - 1 : Math.max(firstMovable, i)
    const group = rows[active]?.group
    if (group?.first === active) {
      const other = rows[target]?.group
      if (!other) target = rows.findIndex(row => row.group)
      else if (other === group) target = active
      else target = target < active ? other.first : other.last
    }
    drag.target = target
    const block = target !== active && element(target)
    if (block) guide.show(block, target > active)
    else guide.clear()
  }
  grip.onpointerup = () => {
    if (!drag) return
    const { target } = drag
    clear()
    if (locked()) return
    if (target === undefined) actions()
    else if (target !== active) modify(active, target)
  }
  grip.onlostpointercapture = clear
  grip.onclick = e => {
    if (e.detail === 0 && !locked()) actions()
  }
  return () => {
    clear()
    resize.disconnect()
    editor.off('selectionUpdate', current)
    editor.off('update', current)
    root.removeEventListener('pointermove', follow)
    rail.remove()
  }
}
