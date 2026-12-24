import type { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { onSettled } from 'solid-js'
import type { OwnerTotals } from '../../../core/src/records/owner-budget'
import type { Duration, Recipient } from '../../decisions'
import { t } from '../i18n'
import { decisionDocument } from './decision-document'
import { extensions, loadDocument, type SourceBlock } from './document'
import { mountEditor } from './editor'
import { type EditFocus, findCaret } from './inline'
import { ownerRules, protectDecisionEdge } from './owner'
import { recipientEditor, recipients } from './recipient'
import styles from './visual.module.css'

export interface VisualProps {
  placeholder?: string
  owner?: Duration
  generatedToc?: boolean
  initialRecipients?: readonly Recipient[][]
  groupCosts?: readonly (OwnerTotals | undefined)[]
  recipientsChanged?: (value: (Recipient | null)[]) => void
  ready?: (editor: Editor, blocks: SourceBlock[]) => void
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
    const record = props.name === 'record'
    const blocks = extensions(undefined, record)
    const { editor, locked, connect } = mountEditor(root, {
      name: props.name,
      label: props.label,
      mode: props.owner ? 'owner' : 'document',
      record,
      extensions: props.owner ? [...blocks, recipients] : blocks,
      // Keep links and text selection native inside protected blocks.
      mouseDown: (view, event) => {
        if (!record) return false
        if ((event.target as Element).closest('[data-source-block]')) return true
        // Restore the caret before the first keystroke. Native selection in a locked block can delay it.
        const active = view.dom.ownerDocument.activeElement
        if (event.button === 0 && active?.closest('[data-source-block]') && view.dom.contains(active)) view.focus()
        return false
      },
      beforeInput: (view, event) => !!props.owner && protectDecisionEdge(view.state.selection, event),
      keyDown: (view, event) => {
        if (props.owner && protectDecisionEdge(view.state.selection, event)) return true
        const { doc } = view.state
        const plain = doc.childCount === 1 && (doc.firstChild?.type.name === 'paragraph' || doc.firstChild?.type.name === 'heading')
        if (plain || event.key !== 'Enter' || event.ctrlKey || event.metaKey) props.onKeyDown?.(event)
        return event.defaultPrevented
      },
    })
    const audience = props.owner ? recipientEditor(editor, props.initialRecipients, props.groupCosts) : undefined
    const { serialize, parts } = loadDocument(editor, props.value, {
      record,
      prepare: audience?.load,
      generatedToc: props.generatedToc,
      decisions: props.owner ? decisionDocument(editor.schema, props.value, props.initialRecipients?.flat()) : undefined,
    })
    if (props.owner === 'temporary') ownerRules(editor)
    props.ready?.(editor, parts)
    let pending: typeof editor.state.doc | undefined
    editor.on('update', ({ editor }) => {
      const doc = editor.state.doc
      if (locked()) return
      const value = serialize(pending?.eq(doc) ? doc.copy(doc.content.cut(0, doc.content.size - 2)) : doc)
      if (audience && props.owner === 'permanent') props.recipientsChanged?.(audience.read(doc))
      props.change(value)
    })
    const cleanup = connect()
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
