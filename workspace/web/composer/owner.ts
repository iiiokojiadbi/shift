import type { Editor } from '@tiptap/core'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { DecisionError } from '../../decisions'
import { t } from '../i18n'
import { el } from '../ui'
import styles from './visual.module.css'

// Keep conditions in the same undo history as the rule. The localized label is a decoration.
export function ownerRules(editor: Editor) {
  function prompt(end: number) {
    const button = el('button', () => t('ownerCondition'), styles.condition)
    button.onmousedown = (e: MouseEvent) => e.preventDefault()
    button.onclick = () => {
      if (!editor.isEditable) return
      const { tr, schema } = editor.state
      tr.insert(end, schema.node('hardBreak'))
      editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, end + 1)).scrollIntoView())
      editor.view.focus()
    }
    return button
  }
  editor.registerPlugin(
    new Plugin({
      props: {
        decorations({ doc }) {
          const widgets: Decoration[] = []
          doc.descendants((node, pos) => {
            if (node.type.name !== 'paragraph' || !node.textContent.trim()) return
            const offset = node.content.content.findIndex(child => child.type.name === 'hardBreak')
            if (offset === -1) {
              const end = pos + node.nodeSize - 1
              widgets.push(Decoration.widget(end + 1, () => prompt(end), { key: `condition-${end}`, side: -1, stopEvent: () => true }))
            } else {
              const start = doc.resolve(pos + 1).posAtIndex(offset + 1)
              widgets.push(
                Decoration.widget(start, () => el('span', () => `${t('ownerUntil')} `, styles.until), { side: -1, key: 'until' }),
              )
            }
          })
          return DecorationSet.create(doc, widgets)
        },
      },
    }),
  )
}

export function ownerError(error: Error, value: string) {
  const message = error.message
  if (error instanceof DecisionError) {
    if (error.problem === 'legacy') return t('ownerLegacy')
    return t(error.problem === 'condition' ? 'ownerMissingDuration' : 'ownerInvalidRule', { rule: error.rule.slice(0, 90) })
  }
  if (message.startsWith('A date in ')) return t('ownerDate')
  const limit = /is \d+ lines, the limit is (\d+)/.exec(message)
  if (limit) return t('ownerLimit', { count: Number(limit[1]) })
  const match = / line (\d+): (write a decision|follow the decision)/.exec(message)
  if (match) {
    const duration = match[2] === 'follow the decision'
    const lines = value.split('\n')
    const rule = lines[Number(match[1]) - (duration ? 2 : 1)]?.trim().replace(/^- /, '') ?? ''
    return t(duration ? 'ownerMissingDuration' : 'ownerInvalidRule', { rule: rule.slice(0, 90) })
  }
  if (message.includes('write a decision or') || message === 'Expected nonempty Markdown') return t('ownerEmpty')
  return message
}
