import { type Editor, Extension } from '@tiptap/core'
import type { Node as Block } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { DecisionTotals } from '../../../core/src/records/decision-budget'
import { type Recipient, sharedRecipient } from '../../decisions'
import { t } from '../i18n'
import { localize } from '../ui'
import styles from './visual.module.css'

type Selection = Recipient | 'mixed'
const choices: Recipient[] = ['main', 'all', 'worker']

// The heading owns its group's recipient. The document owns any ungrouped rules.
// Both live in the editor state so undo and redo also restore assignments.
export const recipients = Extension.create({
  name: 'recipients',
  addGlobalAttributes() {
    const internal = { default: null, rendered: false, keepOnSplit: false }
    return [
      { types: ['listItem'], attributes: { originalRecipient: internal } },
      { types: ['heading', 'doc'], attributes: { recipient: internal } },
      { types: ['heading'], attributes: { originalGroup: internal } },
    ]
  },
})

export function recipientEditor(editor: Editor, initial?: readonly Recipient[][], costs?: readonly (DecisionTotals | undefined)[]) {
  let group = 0
  function load(node: Block): Block {
    if (node.type.name !== 'heading' || node.attrs.level !== 2) return node
    const recipient = sharedRecipient(initial?.[++group] ?? [])
    return node.type.create({ ...node.attrs, recipient }, node.content, node.marks)
  }
  const ungrouped = (doc: Block): Selection => doc.attrs.recipient ?? sharedRecipient(initial?.[0] ?? [])
  function read(doc: Block) {
    const result: (Recipient | null)[] = []
    let current = ungrouped(doc)
    doc.descendants((node, _pos, parent) => {
      if (node.type.name === 'heading' && node.attrs.level === 2) current = node.attrs.recipient ?? 'all'
      if (node.type.name === 'sourceBlock') {
        for (const _ of String(node.attrs.source).matchAll(/^- /gm))
          result.push(current === 'mixed' ? (parent?.attrs.originalRecipient ?? null) : current)
      }
      if (node.type.name === 'paragraph' && node.textContent.trim())
        result.push(current === 'mixed' ? (parent?.attrs.originalRecipient ?? null) : current)
    })
    return result
  }
  editor.registerPlugin(
    new Plugin({
      props: {
        decorations({ doc }) {
          const widgets: Decoration[] = []
          let named = false
          let first = true
          let current = ungrouped(doc)
          doc.descendants((node, pos, parent) => {
            if (current === 'mixed' && node.type.name === 'paragraph' && parent?.attrs.originalRecipient)
              widgets.push(Decoration.node(pos, pos + node.nodeSize, { 'data-rule-role': parent.attrs.originalRecipient }))
            const heading = node.type.name === 'heading' && node.attrs.level === 2
            if (heading) {
              named = true
              current = node.attrs.recipient ?? 'all'
              if (!node.textContent.trim()) return
            } else if (named || !first || node.type.name !== 'paragraph' || !node.textContent.trim()) return
            first = false
            const slot = heading ? node.attrs.originalGroup : -1
            const cost = slot == null ? undefined : costs?.[slot + 1]
            const show = cost && (cost.main || cost.worker)
            if (!initial && !show) return
            widgets.push(
              Decoration.node(pos, pos + node.nodeSize, { class: styles.groupLabel || '', ...(show ? { 'data-has-cost': '' } : {}) }),
            )
            if (cost && show) {
              widgets.push(
                Decoration.widget(
                  pos + node.nodeSize - 1,
                  () => {
                    const label = document.createElement('span')
                    label.className = styles.cost || ''
                    label.dataset.groupCost =
                      cost.main && cost.worker && cost.main !== cost.worker
                        ? `${cost.main} / ${cost.worker}`
                        : String(cost.main || cost.worker)
                    localize(label, () => {
                      label.title = t('decisionGroupCost', cost)
                      label.setAttribute('aria-label', label.title)
                    })
                    return label
                  },
                  { key: `cost-${slot}`, side: 1, stopEvent: () => true, ignoreSelection: true },
                ),
              )
            }
            if (!initial) return
            const selected = current
            widgets.push(
              Decoration.widget(
                pos + node.nodeSize - 1,
                () =>
                  picker(selected, recipient => {
                    if (!editor.isEditable) return
                    const { tr } = editor.state
                    if (heading) tr.setNodeAttribute(pos, 'recipient', recipient)
                    else tr.setDocAttribute('recipient', recipient)
                    editor.view.dispatch(tr)
                    editor.view.focus()
                  }),
                { key: `recipient-${heading}-${pos}-${current}`, side: 1, stopEvent: () => true, ignoreSelection: true },
              ),
            )
          })
          return DecorationSet.create(doc, widgets)
        },
      },
    }),
  )
  return { load, read }
}

function picker(current: Selection, change: (value: Recipient) => void) {
  const root = document.createElement('span')
  root.className = styles.recipient || ''
  const trigger = document.createElement('button')
  trigger.textContent = current
  trigger.setAttribute('aria-haspopup', 'listbox')
  trigger.setAttribute('aria-expanded', 'false')
  const panel = document.createElement('span')
  panel.popover = 'auto'
  panel.setAttribute('role', 'listbox')
  localize(root, () => {
    trigger.title = t('recipient')
    trigger.setAttribute('aria-label', `${trigger.title} · ${current}`)
    panel.setAttribute('aria-label', trigger.title)
  })
  const buttons = choices.map(choice => {
    const option = document.createElement('button')
    option.textContent = choice
    option.setAttribute('role', 'option')
    option.setAttribute('aria-selected', String(current === choice))
    option.onclick = () => {
      panel.hidePopover()
      if (choice === current) trigger.focus()
      else change(choice)
    }
    panel.append(option)
    return option
  })
  const index = current === 'mixed' ? 1 : choices.indexOf(current)
  function open() {
    const selected = buttons[index]
    if (!selected) return
    panel.showPopover()
    const box = trigger.getBoundingClientRect()
    panel.style.left = `${box.left - panel.clientLeft - selected.offsetLeft}px`
    panel.style.top = `${Math.max(4, Math.min(innerHeight - panel.offsetHeight - 4, box.top - panel.clientTop - selected.offsetTop))}px`
    selected.focus({ preventScroll: true })
  }
  function close() {
    if (panel.matches(':popover-open')) panel.hidePopover()
  }
  panel.onbeforetoggle = event => {
    const visible = event.newState === 'open'
    trigger.setAttribute('aria-expanded', String(visible))
    if (visible) {
      window.addEventListener('scroll', close, true)
      window.addEventListener('resize', close)
    } else {
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }
  trigger.onclick = open
  root.onkeydown = e => {
    if (e.key === 'Escape') {
      close()
      trigger.focus()
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      if (!panel.matches(':popover-open')) open()
      else {
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
        buttons[(at + (e.key === 'ArrowUp' ? 2 : 1)) % 3]?.focus({ preventScroll: true })
      }
    } else if (e.key === 'Tab') return close()
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  root.append(trigger, panel)
  return root
}
