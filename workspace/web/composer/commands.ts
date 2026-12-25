import type { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { t } from '../i18n'
import { blockCommands, gutter } from './blocks'
import { popup } from './popup'
import { referenceOptions } from './references'

export type EditorMode = 'document' | 'decisions' | 'list'

export function commands(
  editor: Editor,
  root: HTMLElement,
  { mode, record, locked }: { mode: EditorMode; record: boolean; locked: () => boolean },
) {
  const menu = popup(root)
  const listItem = mode === 'list'
  const options = (index: number, range?: { from: number; to: number }) => {
    const blocks = blockCommands(editor, index, range)
    if (mode === 'decisions')
      return blocks
        .filter(item => item.command === 'h2' || item.command === 'bullet')
        .map(item => ({ ...item, label: t(item.command === 'h2' ? 'decisionGroup' : 'decisionRule') }))
    return [...blocks, ...referenceOptions(editor, menu, index, range)]
  }
  const dispose = listItem
    ? undefined
    : gutter(editor, root, menu, { decisions: mode === 'decisions', record, locked }, (index, at) =>
        menu.show(at, options(index), 'search'),
      )
  function suggest() {
    const { selection } = editor.state
    const { $from } = selection
    if (!selection.empty) return
    if (!$from.parent.isTextblock || $from.parent.type.spec.code || editor.isActive('code')) return menu.hide()
    const query = /(?:^|\s)\/([^\s/]*)$/.exec($from.parent.textBetween(0, $from.parentOffset))?.[1]
    if (query === undefined) return menu.hide()
    const range = { from: selection.from - query.length - 1, to: selection.from }
    const at = editor.view.coordsAtPos(range.from)
    const items = options($from.index(0), range)
    const command = query.toLowerCase() === 'ideas' ? 'idea' : query.toLowerCase()
    if (!items.some(item => item.command?.startsWith(command))) return menu.hide()
    menu.show(at, items, 'slash', command)
  }
  function selection() {
    const s = editor.state.selection
    if (!editor.isFocused || s.empty || !(s instanceof TextSelection) || s.$from.parent.type.spec.code) return menu.hide()
    const at = editor.view.coordsAtPos(s.from)
    const toggle = (mark: string) => {
      editor.view.focus()
      editor.commands.toggleMark(mark)
    }
    const href = editor.getAttributes('link').href
    menu.show(
      at,
      [
        { label: t('bold'), glyph: 'B', active: editor.isActive('bold'), run: () => toggle('bold') },
        { label: t('italic'), glyph: 'I', active: editor.isActive('italic'), run: () => toggle('italic') },
        { label: t('strike'), glyph: 'S', active: editor.isActive('strike'), run: () => toggle('strike') },
        { label: t('inlineCode'), glyph: '<>', active: editor.isActive('code'), run: () => toggle('code') },
        {
          label: t(href ? 'removeLink' : 'link'),
          glyph: '↗',
          active: !!href,
          run: () => {
            if (href) editor.chain().focus().unsetLink().run()
            else menu.url(at, value => editor.chain().focus().setLink({ href: value }).run())
          },
        },
      ],
      'tools',
    )
  }
  editor.on('selectionUpdate', selection)
  function mouseup() {
    requestAnimationFrame(() => {
      if (!editor.isDestroyed && !locked() && !editor.state.selection.empty) selection()
    })
  }
  editor.view.dom.addEventListener('mouseup', mouseup)
  if (!listItem) editor.on('update', suggest)
  function keydown(e: KeyboardEvent) {
    if (!menu.visible()) return
    if (e.key === 'Escape' || !menu.panel.contains(e.target as Node)) menu.keydown(e)
  }
  root.addEventListener('keydown', keydown, true)
  return () => {
    dispose?.()
    editor.off('selectionUpdate', selection)
    editor.off('update', suggest)
    editor.view.dom.removeEventListener('mouseup', mouseup)
    root.removeEventListener('keydown', keydown, true)
    menu.destroy()
  }
}
