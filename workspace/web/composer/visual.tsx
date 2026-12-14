import type { OwnerTotals } from '../../../core/src/owner-budget'
import type { Duration, Recipient } from '../../decisions'
import { t } from '../i18n'
import { commands } from './commands'
import { recipientEditor, recipients } from './recipient'
import './controls.css'
import { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { onSettled } from 'solid-js'
import { decisionDocument } from './decision-document'
import { extensions, loadDocument, paste } from './document'
import { type EditFocus, findCaret } from './inline'
import { ownerRules, protectDecisionEdge } from './owner'
import styles from './visual.module.css'

export interface VisualProps {
  placeholder?: string
  owner?: Duration
  generatedToc?: boolean
  initialRecipients?: readonly Recipient[][]
  groupCosts?: readonly (OwnerTotals | undefined)[]
  recipientsChanged?: (value: (Recipient | null)[]) => void
  ready?: (editor: Editor) => void
  focus?: EditFocus
  name: string
  value: string
  label: string
  change: (text: string) => void
  onKeyDown?: (event: KeyboardEvent) => void
}

export function Visual(props: VisualProps) {
  let root!: HTMLDivElement
  const appendable = props.owner || props.name === 'description' || props.name === 'summary' || props.name === 'comment'
  const hint = () => t(props.owner ? 'ownerNewRule' : 'blockHint')
  onSettled(() => {
    const locked = () => !!root.closest('fieldset:disabled, [inert]')
    const record = props.name === 'record'
    const blocks = extensions(undefined, record)
    const editor: Editor = new Editor({
      element: root,
      extensions: props.owner ? [...blocks, recipients] : blocks,
      injectCSS: false,
      editorProps: {
        attributes: { name: props.name, 'aria-label': props.label, role: 'textbox', 'aria-multiline': 'true' },
        editable: () => !locked(),
        handleDOMEvents: {
          // Leave native link clicks and text selection inside read-only blocks to the browser.
          mousedown: (_, event) => record && !!(event.target as Element).closest('[data-source-block]'),
          beforeinput: (view, event) => !!props.owner && protectDecisionEdge(view.state.selection, event),
          paste: (_, event): boolean => !locked() && paste(editor, event),
          drop: (_, event) => {
            event.preventDefault()
            return true
          },
        },
        handleKeyDown: (view, event) => {
          if (props.owner && protectDecisionEdge(view.state.selection, event)) return true
          const { doc } = editor.state
          const plain = doc.childCount === 1 && (doc.firstChild?.type.name === 'paragraph' || doc.firstChild?.type.name === 'heading')
          if (plain || event.key !== 'Enter' || event.ctrlKey || event.metaKey) props.onKeyDown?.(event)
          return event.defaultPrevented
        },
      },
    })
    const audience = props.owner ? recipientEditor(editor, props.initialRecipients, props.groupCosts) : undefined
    const serialize = loadDocument(editor, props.value, {
      prepare: audience?.load,
      generatedToc: props.generatedToc,
      decisions: props.owner ? decisionDocument(editor.schema, props.value, props.initialRecipients?.flat()) : undefined,
    })
    if (props.owner === 'temporary') ownerRules(editor)
    props.ready?.(editor)
    let pending: typeof editor.state.doc | undefined
    editor.on('update', ({ editor }) => {
      const doc = editor.state.doc
      if (locked()) return
      const value = serialize(pending?.eq(doc) ? doc.copy(doc.content.cut(0, doc.content.size - 2)) : doc)
      if (audience && props.owner === 'permanent') props.recipientsChanged?.(audience.read(doc))
      props.change(value)
    })
    const cleanup = commands(editor, root, props.owner ? 'owner' : 'document')
    const focus = props.focus
    if ((props.name === 'comment' && props.value) || focus) {
      let pos = editor.state.doc.content.size - 1
      if (focus && focus !== true) {
        const node = findCaret(editor.view.dom, focus)
        pos = node ? editor.view.posAtDOM(node, focus.offset) : (editor.view.posAtCoords(focus)?.pos ?? pos)
      }
      editor.commands.setTextSelection(pos)
      editor.view.focus()
    }
    const append = document.createElement('button')
    append.dataset.append = ''
    append.className = styles.append || ''
    append.textContent = hint()
    function syncAppend() {
      const last = editor.state.doc.lastChild
      append.hidden = last?.type.name === 'paragraph' && !last.content.size
    }
    if (appendable) {
      append.onclick = () => {
        if (locked()) return
        const { doc, tr, schema } = editor.state
        tr.insert(doc.content.size, schema.node('paragraph')).setMeta('addToHistory', false)
        pending = tr.doc
        editor.view.dispatch(tr.setSelection(TextSelection.atEnd(tr.doc)).scrollIntoView())
        editor.view.focus()
      }
      root.append(append)
      editor.on('update', syncAppend)
      syncAppend()
    }
    return () => {
      append.remove()
      cleanup()
      editor.destroy()
    }
  })
  return (
    <div
      ref={element => {
        root = element
      }}
      class={styles.canvas}
      data-appendable={appendable || undefined}
      data-owner={props.owner}
      style={{ '--empty-hint': JSON.stringify(props.placeholder || hint()), '--insert-hint': JSON.stringify(hint()) }}
    />
  )
}
