import { Editor, Extension } from '@tiptap/core'
import { TaskItem } from '@tiptap/extension-list'
import { closeHistory, isHistoryTransaction } from '@tiptap/pm/history'
import type { Node as Block } from '@tiptap/pm/model'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { onSettled } from 'solid-js'
import { caseList, type ListField, type ListItem } from '../case-list'
import { commands } from './composer/commands'
import { decode, encode, extensions, paste } from './composer/document'
import { dropLine } from './composer/drop-line'
import { t } from './i18n'
import { markdownBlocks } from './markdown'
import { icon } from './ui'
import canvas from './composer/visual.module.css'
import styles from './editor.module.css'

interface ListProps {
  epic?: boolean
  field: ListField
  source: string
  change: (key: ListField, value: string) => void
}

function tools(
  removed: boolean,
  movable: boolean,
  move: (from: number, to: number) => void,
  mark: (index: number) => void,
  guide: ReturnType<typeof dropLine>,
) {
  const bar = document.createElement('span')
  bar.className = styles.tools || ''
  const row = () => bar.closest<HTMLElement>('li[data-item]')
  const index = () => Number(row()?.dataset.item)
  function control(label: string, symbol: string) {
    const button = document.createElement('button')
    button.title = label
    button.setAttribute('aria-label', label)
    button.append(icon(symbol))
    button.onmousedown = event => event.preventDefault()
    bar.append(button)
    return button
  }
  if (movable && !removed) {
    const grip = control(t('moveItem'), 'grip')
    grip.className = styles.grip || ''
    let target: HTMLElement | undefined
    function clear() {
      guide.clear()
      target = undefined
    }
    grip.onkeydown = event => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      event.preventDefault()
      move(index(), index() + (event.key === 'ArrowUp' ? -1 : 1))
    }
    grip.onpointerdown = event => {
      if (event.isPrimary && event.button === 0) grip.setPointerCapture(event.pointerId)
    }
    grip.onpointermove = event => {
      if (!grip.hasPointerCapture(event.pointerId)) return
      const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('li[data-item]')
      if (!hit || hit === row() || hit.parentElement !== row()?.parentElement) return clear()
      target = hit
      guide.show(hit, Number(hit.dataset.item) > index())
    }
    grip.onpointerup = () => {
      if (!target) return
      const to = Number(target.dataset.item)
      clear()
      move(index(), to)
    }
    grip.onlostpointercapture = clear
  }
  control(t(removed ? 'restorePoint' : 'deletePoint'), removed ? 'undo' : 'trash').onclick = () => mark(index())
  return bar
}

// The task item owns its checkbox. Mutating it after an update makes the editor
// reparse the row and discard attributes that only exist in the document model.
const criterion = TaskItem.extend({
  addNodeView() {
    const render = this.parent?.()
    if (!render) throw Error('Missing task item view')
    return props => {
      const view = render(props)
      const checkbox = view.dom.querySelector('input')
      function sync(node: Block) {
        if (checkbox) checkbox.disabled = node.attrs.removed || !node.textContent
      }
      sync(props.node)
      return {
        ...view,
        update(node, outer, inner) {
          if (!view.update?.(node, outer, inner)) return false
          sync(node)
          return true
        },
      }
    }
  },
})

function mount(root: HTMLElement, props: ListProps, label: string) {
  const { field, source } = props
  const guide = dropLine(root)
  const checks = field === 'criteria'
  const itemName = checks ? 'taskItem' : 'listItem'
  const listName = checks ? 'taskList' : 'bulletList'
  const { initial, serialize } = caseList(field, source)
  let nextId = initial.length
  const locked = () => !!root.closest('fieldset:disabled')
  const editor: Editor = new Editor({
    element: root,
    injectCSS: false,
    enableInputRules: false,
    extensions: [
      ...extensions(checks ? criterion : undefined),
      Extension.create({
        name: 'caseRows',
        addGlobalAttributes: () => [
          {
            types: [itemName],
            attributes: { rowId: { default: null, rendered: false }, removed: { default: false, rendered: false } },
          },
        ],
      }),
    ],
    editorProps: {
      attributes: { name: field, role: 'textbox', 'aria-label': label, 'aria-multiline': 'true' },
      editable: () => !locked(),
      handleDOMEvents: {
        // A non-editable checkbox before an empty paragraph can leave Chromium
        // without a caret until the next frame, swallowing immediate input.
        mousedown(view, event) {
          if (locked() || event.button !== 0 || !(event.target instanceof Element)) return false
          const entry = event.target.closest('li[data-placeholder]')
          const paragraph = entry?.querySelector('p')
          if (!paragraph) return false
          event.preventDefault()
          view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.posAtDOM(paragraph, 0))))
          view.focus()
          return true
        },
        drop: (_, event) => {
          event.preventDefault()
          return true
        },
        beforeinput: (_, event) => event.inputType === 'insertText' && multiline(event, event.data),
        paste: (_, event): boolean =>
          multiline(event, event.clipboardData?.getData('text/plain')) || (!locked() && paste(editor, event, true)),
      },
      handleKeyDown: (_, event) => keydown(event),
    },
  })
  const { schema, view } = editor
  const originals = new Map<number, Block>()
  function row(item: ListItem): Block {
    const parts = markdownBlocks(item.text).map(({ start, end, protectedSource }) =>
      decode(schema, item.text.slice(start, end), protectedSource),
    )
    if (checks && parts.length && parts[0]?.type.name !== 'paragraph') {
      parts.splice(0, parts.length, schema.node('paragraph', null, schema.text(item.text)))
    }
    if (parts[0]?.type.name !== 'paragraph') parts.unshift(schema.node('paragraph'))
    const node = schema.node(itemName, { rowId: item.id, checked: item.done }, parts)
    originals.set(item.id, node)
    return node
  }
  const emptyRow = () => row({ id: nextId++, done: false, text: '' })
  const list = schema.node(listName, null, [...initial.map(row), emptyRow()])
  view.dispatch(editor.state.tr.replaceWith(0, editor.state.doc.content.size, list).setMeta('addToHistory', false))
  const rows = (doc: Block) => doc.child(0).content.content
  const start = (doc: Block, i: number) => doc.resolve(1).posAtIndex(i, 1)
  function move(from: number, to: number) {
    const { doc, tr } = editor.state
    const nodes = [...rows(doc)]
    if (to < 0 || to >= nodes.length - 1 || to === from || locked()) return
    nodes.splice(to, 0, ...nodes.splice(from, 1))
    view.dispatch(
      closeHistory(tr)
        .replaceWith(1, doc.content.size - 1, nodes)
        .setMeta('caseRows', true),
    )
    root.querySelector<HTMLElement>(`li[data-item="${to}"] button`)?.focus()
  }
  function mark(index: number) {
    const { doc, tr } = editor.state
    const pos = start(doc, index)
    const node = doc.nodeAt(pos)
    if (!node || locked()) return
    view.dispatch(closeHistory(tr).setNodeAttribute(pos, 'removed', !node.attrs.removed).setMeta('caseRows', true))
  }
  const blank = (node: Block) => node.childCount === 1 && !node.firstChild?.content.size
  // Keep one native list and one trailing input row. Row deletion is reversible until Save.
  editor.registerPlugin(
    new Plugin({
      filterTransaction(tr, state) {
        if (!tr.docChanged || tr.getMeta('caseRows') || isHistoryTransaction(tr)) return true
        if (tr.doc.childCount !== 1 || tr.doc.firstChild?.type.name !== listName) return false
        const previous = rows(state.doc)
        const next = rows(tr.doc)
        return (
          next.length === previous.length &&
          next.every((node, i) => {
            const before = previous[i]
            if (!before) return false
            return (
              node.attrs.rowId === before.attrs.rowId &&
              (!before.attrs.removed || node.eq(before)) &&
              (!checks || (node.childCount === 1 && node.firstChild?.type.name === 'paragraph'))
            )
          })
        )
      },
      appendTransaction(changes, _, state) {
        if (!changes.some(tr => tr.docChanged)) return
        const nodes = rows(state.doc)
        const end = state.doc.content.size - 1
        const last = nodes.at(-1)
        if (!last) return
        const previous = nodes.at(-2)
        if (!blank(last) || last.attrs.removed) return state.tr.insert(end, emptyRow()).setMeta('caseRows', true)
        if (previous && !previous.attrs.removed && previous.attrs.rowId >= initial.length && blank(previous))
          return state.tr.delete(end - last.nodeSize, end).setMeta('caseRows', true)
      },
      props: {
        decorations(state) {
          const decorations: Decoration[] = []
          const list = state.doc.child(0)
          decorations.push(Decoration.node(0, list.nodeSize, { 'aria-label': label }))
          list.forEach((node, offset, i) => {
            const pos = offset + 1
            const last = i === list.childCount - 1
            const removed = node.attrs.removed
            const attrs: Record<string, string> = last ? { 'data-placeholder': '' } : { 'data-item': String(i) }
            if (removed) {
              attrs['data-removed'] = ''
              attrs.contenteditable = 'false'
            }
            decorations.push(Decoration.node(pos, pos + node.nodeSize, attrs))
            if (!last) {
              const movable = list.childCount > 2
              decorations.push(
                Decoration.widget(pos + 1, () => tools(removed, movable, move, mark, guide), {
                  key: `${node.attrs.rowId}:${removed}:${movable}`,
                  side: -1,
                  stopEvent: () => true,
                }),
              )
            }
          })
          return DecorationSet.create(state.doc, decorations)
        },
      },
    }),
  )
  let before: Block | undefined
  function selected() {
    const { doc, selection } = editor.state
    return selection.$from.depth >= 2 ? rows(doc)[selection.$from.index(1)] : undefined
  }
  function remember() {
    const current = selected()
    if (before?.attrs.rowId !== current?.attrs.rowId) before = current
  }
  function multiline(event: Event, text?: string | null) {
    if (!text || !/[\r\n]/.test(text) || locked()) return false
    event.preventDefault()
    const lines = text.split(/\r\n?|\n/)
    if (checks) view.dispatch(editor.state.tr.insertText(lines.join(' ')))
    else {
      const tr = editor.state.tr
      for (const [i, line] of lines.entries()) {
        if (i) tr.split(tr.selection.from)
        if (line) tr.insertText(line)
      }
      view.dispatch(tr)
    }
    return true
  }
  function keydown(event: KeyboardEvent) {
    const selectRow = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a'
    if (event.isComposing || !(selectRow || event.key === 'Escape' || event.key === 'Enter')) return false
    event.preventDefault()
    event.stopPropagation()
    const { doc, tr, selection } = editor.state
    const node = selected()
    if (!node || locked()) return true
    if (selectRow) {
      const pos = start(doc, selection.$from.index(1))
      view.dispatch(tr.setSelection(TextSelection.between(doc.resolve(pos + 1), doc.resolve(pos + node.nodeSize - 1))))
    } else if (event.key === 'Escape') {
      if (before && before.attrs.rowId === node.attrs.rowId && !node.attrs.removed) {
        const pos = start(doc, selection.$from.index(1))
        view.dispatch(
          closeHistory(tr)
            .replaceWith(pos, pos + node.nodeSize, before)
            .setMeta('caseRows', true),
        )
      }
      view.dom.blur()
    } else if (!checks && event.shiftKey) editor.commands.splitBlock()
    else {
      const pos = start(doc, rows(doc).length - 1) + 2
      view.dispatch(closeHistory(tr).setSelection(TextSelection.create(doc, pos)).scrollIntoView())
    }
    return true
  }
  const cached = new WeakMap<Block, string>()
  function text(node: Block) {
    const id = node.attrs.rowId
    if (originals.get(id)?.content.eq(node.content)) return initial[id]?.text ?? ''
    return node.content.content
      .map(block => {
        let value = cached.get(block)
        if (value === undefined) {
          value = encode(block)
          cached.set(block, value)
        }
        return value
      })
      .join('\n\n')
      .replace(/^\n+|\n+$/g, '')
  }
  editor.on('focus', remember)
  editor.on('selectionUpdate', remember)
  editor.on('update', () => {
    props.change(
      field,
      serialize(
        rows(editor.state.doc)
          .slice(0, -1)
          .map(node => ({
            id: node.attrs.rowId,
            done: !!node.attrs.checked,
            removed: node.attrs.removed,
            text: text(node) || initial[node.attrs.rowId]?.text || '',
          })),
      ),
    )
  })
  const cleanup = commands(editor, root, 'list')
  return () => {
    cleanup()
    editor.destroy()
  }
}

export function CaseList(props: ListProps) {
  let root!: HTMLDivElement
  const label = () => t(props.field === 'criteria' ? 'acceptance' : props.epic ? 'epicDecision' : 'decision')
  onSettled(() => mount(root, props, label()))
  return (
    <section class={styles.section}>
      <h3>{label()}</h3>
      <div
        ref={element => {
          root = element
        }}
        data-list=""
        style={{ '--empty-hint': JSON.stringify(t(props.field === 'criteria' ? 'addCriterion' : 'addDecision')) }}
        class={`${canvas.canvas} ${styles.points}`}
      />
    </section>
  )
}
