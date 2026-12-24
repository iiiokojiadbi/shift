import { KINDS } from '../layout'
import { blocks, fenced, frontmatter, unfenced } from '../markdown'

// Only new, deliberately authored records pass through this check. Reading,
// imports and shift acceptance retain the archive's original contract.
export function checkNewKnowledge(name: string, text: string) {
  const kind = frontmatter(text).get('kind')
  if (kind === 'mechanism') return mechanismAdvice(name, text)
  if (kind !== 'runbook' && kind !== 'experience') return ''
  for (const { title, body } of blocks(text, 3)) {
    const problem = entryProblem(kind, body)
    if (problem) throw Error(`${name} under "### ${title}": ${problem}`)
  }
  return ''
}

function mechanismAdvice(name: string, text: string) {
  const topics = blocks(text, 2)
  const advice = []
  for (const { title, body } of topics) {
    if (title !== 'Entry points') continue
    for (const line of unfenced(body.replace(/<!--[\s\S]*?-->/g, '')).split('\n')) {
      const path = /^\s*[-*+]\s+(`[^`]+`)\s*[-–—:]?\s*$/.exec(line)?.[1]
      if (path) advice.push('Describe the role of ' + path + ' under ## Entry points.')
    }
  }
  if (!topics.some(row => !['Entry points', 'Verification'].includes(row.title) && row.body.replace(/<!--[\s\S]*?-->/g, '').trim()))
    advice.push('Explain how it works under ## Flow, including a condition that changes the outcome.')
  return advice.length ? name + ' saved. ' + advice.join(' ') : ''
}

// A span closes only on a backtick run of the same width. Handle comments
// in the same pass so a literal comment opener cannot hide the next field.
function fieldText(text: string) {
  const spans = /<!--[\s\S]*?-->|(?<![\\`])(`+)(?!`)(?:(?!\n[ \t]*\r?\n)[\s\S])*?(?<!`)\1(?!`)/g
  return text.replace(spans, part => (part.startsWith('`') ? 'code' : ''))
}

// Markdown counts fence indentation from the content of a list item.
// Remove the item's full prefix width from its continuations as well.
function fieldLines(body: string) {
  const indents: number[] = []
  return body
    .replaceAll('\0', ' ')
    .split('\n')
    .map(raw => {
      let line = raw.replace(/^(?: {0,3}>[ \t]?)+/, '')
      if (!line.trim()) return ''
      const leading = line.length - line.trimStart().length
      while (indents.length && indents.at(-1)! > leading) indents.pop()
      let width = indents.at(-1) ?? 0
      line = line.slice(width)
      for (;;) {
        const marker = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?: {1,4}(?=\S)|[ \t])/.exec(line)?.[0]
        if (!marker) return line
        width += marker.length
        indents.push(width)
        line = line.slice(marker.length)
      }
    })
}

// Keep the position of a nonempty command, but never treat example labels
// inside it as fields. A value can continue onto the following lines.
function entryProblem(kind: 'runbook' | 'experience', body: string) {
  const lines = fieldLines(body)
  const inside = fenced(lines, true)
  const prose = fieldText(
    lines
      .map((line, i) => {
        if (inside.has(i)) return /^ {0,3}(`{3,}|~{3,})/.test(line) || !line.trim() ? '' : '\0'
        if (/^(?: {4}|\t)/.test(line) && line.trim()) return '\0'
        return line
      })
      .join('\n'),
  )
  const steps = '**Steps.**'
  const labels: readonly string[] = kind === 'runbook' ? [steps, ...KINDS.runbook] : KINDS.experience
  const fields = [...prose.matchAll(/(?<!\\)\*\*\w+\.\*\*/g)].filter(hit => labels.includes(hit[0]))
  for (const label of labels) {
    const at = fields.findIndex(hit => hit[0] === label)
    if (at < 0) {
      if (label === steps && prose.includes('\0')) continue
      return label === steps ? 'Provide **Steps.** or a nonempty command block.' : 'Provide ' + label + ' outside code examples.'
    }
    const from = fields[at]!.index + label.length
    if (!prose.slice(from, fields[at + 1]?.index).trim()) return 'Add a value after ' + label + '.'
  }
  if (kind === 'runbook' && fields[0]?.[0] === KINDS.runbook[0] && !prose.slice(0, fields[0].index).includes('\0'))
    return 'Put **Shows.** after the steps or command block.'
  return null
}
