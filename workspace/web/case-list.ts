import { criteria } from '../criteria.mjs'
import { decisionItems } from './markdown'

export type ListField = 'criteria' | 'decision'
export interface ListItem {
  id: number
  text: string
  done: boolean
  removed?: boolean
}

export function caseList(field: ListField, source: string) {
  const checks = field === 'criteria' ? criteria(source) : []
  const initial: ListItem[] =
    field === 'criteria'
      ? checks.map(({ text, done }, id) => ({ id, text, done }))
      : decisionItems(source).map((text, id) => ({ id, text, done: false }))
  const lines = source.split('\n')

  function serialize(items: ListItem[]) {
    const rows = items.filter(item => !item.removed && item.text.trim())
    if (
      rows.length === initial.length &&
      rows.every(({ id, text, done }, index) => id === index && text === initial[id]?.text && done === initial[id]?.done)
    )
      return source
    if (field === 'decision') return rows.map(item => `- ${item.text.replaceAll('\n', '\n  ')}`).join('\n')

    const rendered = rows.map(({ id, text, done }) => {
      const old = checks[id]
      if (old && done === old.done && text === old.text) return lines[old.index]
      return (old?.prefix ?? '- ') + (done ? '[x] ' : '[ ] ') + text
    })
    // Keep the spacing of a checklist imported through the CLI when editing in place.
    if (rows.length === checks.length) {
      const result = lines.slice()
      checks.forEach(({ index }, i) => {
        result[index] = rendered[i] ?? ''
      })
      return result.join('\n')
    }
    return rendered.join('\n')
  }
  return { initial, serialize }
}
