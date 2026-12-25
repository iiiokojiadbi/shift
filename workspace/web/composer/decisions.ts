import type { Editor } from '@tiptap/core'
import { Plugin, type Selection, TextSelection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { DecisionError } from '../../decisions'
import { t } from '../i18n'
import { el } from '../ui'
import styles from './visual.module.css'

// Backspace can lift a list item or turn an empty heading into a paragraph.
// Delete can join the next rule to the current group title. Neither is a text edit.
export function protectDecisionEdge(selection: Selection, event: KeyboardEvent | InputEvent) {
  if (event.isComposing || !selection.empty) return false
  const action = 'key' in event ? event.key : event.inputType
  const backward = action === 'Backspace' || /^delete.*Backward$/.test(action)
  if (!backward && action !== 'Delete' && !/^delete.*Forward$/.test(action)) return false
  const { $from: pos } = selection
  if (!pos.parent.isTextblock || pos.parentOffset !== (backward ? 0 : pos.parent.content.size)) return false
  const group = pos.parent.type.name === 'heading'
  const rule = pos.depth > 1 && pos.node(-1).type.name === 'listItem'
  if (!group && !rule) return false
  event.preventDefault()
  return true
}

// Empty headings can disappear during Markdown serialization. Check the editor
// before saving so a blank title cannot silently move rules into another group.
export function checkDecisionBlocks(editor: Editor) {
  let problem = ''
  editor.state.doc.descendants((node, pos) => {
    if (problem) return false
    const heading = node.type.name === 'heading'
    if (!heading && node.type.name !== 'listItem') return
    const text = heading ? node : node.firstChild
    if (!text || (text.textContent.trim() && text.firstChild?.type.name !== 'hardBreak')) return false
    problem = t(heading ? 'decisionBlankGroup' : 'decisionBlankRule')
    editor.commands.focus(pos + (heading ? 1 : 2))
    return false
  })
  return problem
}

// Keep conditions in the same undo history as the rule. The localized label is a decoration.
export function decisionRules(editor: Editor) {
  function prompt(end: number) {
    const button = el('button', () => t('decisionCondition'), styles.condition)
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
                Decoration.widget(start, () => el('span', () => `${t('decisionUntil')} `, styles.until), { side: -1, key: 'until' }),
              )
            }
          })
          return DecorationSet.create(doc, widgets)
        },
      },
    }),
  )
}

export function decisionError(error: Error, value: string) {
  const message = error.message
  if (error instanceof DecisionError) {
    if (error.problem === 'mixed') return t('decisionMixed')
    if (error.problem === 'legacy') return t('decisionLegacy')
    return t(error.problem === 'condition' ? 'decisionMissingDuration' : 'decisionInvalidRule', { rule: error.rule.slice(0, 90) })
  }
  if (message.startsWith('A date in ')) return t('decisionDate')
  const match = / line (\d+): (write a decision|follow the decision)/.exec(message)
  if (match) {
    const duration = match[2] === 'follow the decision'
    const lines = value.split('\n')
    const rule = lines[Number(match[1]) - (duration ? 2 : 1)]?.trim().replace(/^- /, '') ?? ''
    return t(duration ? 'decisionMissingDuration' : 'decisionInvalidRule', { rule: rule.slice(0, 90) })
  }
  if (message.includes('write a decision or') || message === 'Expected nonempty Markdown') return t('decisionEmpty')
  return message
}
