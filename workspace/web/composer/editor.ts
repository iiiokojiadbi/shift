import { Editor, type Extensions } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { commands, type EditorMode } from './commands'
import { paste } from './document'
import './controls.css'

interface Field {
  name: string
  label: string
  mode: EditorMode
  record?: boolean
  extensions: Extensions
  mouseDown: (view: EditorView, event: MouseEvent) => boolean
  beforeInput: (view: EditorView, event: InputEvent) => boolean
  keyDown: (view: EditorView, event: KeyboardEvent) => boolean
  multiline?: (event: ClipboardEvent, text?: string) => boolean
}

// All canvases own one editor and one command menu. Install commands only
// after loading the field so the initial transaction cannot open a menu.
export function mountEditor(root: HTMLElement, field: Field) {
  const locked = () => !!root.closest('fieldset:disabled, [inert]')
  function block(event: Event) {
    event.preventDefault()
    return true
  }
  const editor: Editor = new Editor({
    element: root,
    extensions: field.extensions,
    injectCSS: false,
    enableInputRules: field.mode !== 'list',
    editorProps: {
      attributes: { name: field.name, role: 'textbox', 'aria-label': field.label, 'aria-multiline': 'true' },
      editable: () => !locked(),
      handleDOMEvents: {
        mousedown: (view, event) => (locked() ? block(event) : field.mouseDown(view, event)),
        beforeinput: (view, event) => (locked() ? block(event) : field.beforeInput(view, event)),
        paste: (_, event): boolean =>
          locked()
            ? block(event)
            : field.multiline?.(event, event.clipboardData?.getData('text/plain')) || paste(editor, event, field.mode === 'list'),
        drop: (_, event) => block(event),
      },
      handleKeyDown: (view, event) => !locked() && field.keyDown(view, event),
    },
  })
  let cleanup: (() => void) | undefined
  function dispose() {
    if (!cleanup) return
    cleanup()
    cleanup = undefined
    editor.destroy()
  }
  function connect() {
    if (!cleanup && !editor.isDestroyed) {
      // A menu or a drag can outlive the moment the form became locked.
      editor.registerPlugin(new Plugin({ filterTransaction: tr => !tr.docChanged || !locked() }))
      cleanup = commands(editor, root, { mode: field.mode, record: !!field.record, locked })
    }
    return dispose
  }
  return { editor, locked, connect }
}
