import type { DecisionBudget } from '../core/src/records/decision-budget'
import { decisionScope, type Recipient } from '../core/src/records/validation'

export type { Recipient } from '../core/src/records/validation'
// Both pages edit one revision of decisions. Keep the title and the other page out of the editor.
export type Duration = 'permanent' | 'temporary'
interface Rule {
  text: string
  tasks: string
  until: string
  recipient: Recipient
}
interface Group {
  heading: string
  rules: Rule[]
}
const belongs = (rule: Rule, page: Duration) => !!rule.until === (page === 'temporary')

function grouped() {
  const groups: Group[] = []
  function add(heading: string) {
    const group: Group = { heading, rules: [] }
    groups.push(group)
    return group
  }
  return { groups, add }
}

function parse(source: string) {
  const { groups, add } = grouped()
  let group = add('')
  const lines = source
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
  const title = lines[0]?.startsWith('# ') ? (lines.shift() ?? '') : ''
  if (lines.at(-1) === 'none' && lines.slice(0, -1).every(line => line.startsWith('## '))) lines.pop()
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (line.startsWith('## ')) {
      group = add(line)
      continue
    }
    const match = decisionScope(lines[++i] ?? '')
    if (!line.startsWith('- ') || !match) return null
    group.rules.push({ text: line.slice(2), ...match })
  }
  return { title, groups }
}

function format(group: Group, write: (rule: Rule) => string) {
  return [group.heading, group.rules.map(write).join('\n')].filter(Boolean).join('\n\n')
}

export function groupCosts(source: string, page: Duration, budget?: DecisionBudget) {
  if (!budget) return []
  return (
    parse(source)?.groups.flatMap((group, i) => (i === 0 || group.rules.some(rule => belongs(rule, page)) ? [budget.groups[i]] : [])) ?? []
  )
}

export function sharedRecipient(rules: readonly Recipient[]) {
  const first = rules[0]
  return !first ? 'all' : rules.every(value => value === first) ? first : 'mixed'
}

export function permanentRecipients(source: string) {
  // The first slot represents rules before the first heading. Temporary-only groups
  // have no heading on the permanent page.
  return (
    parse(source)
      ?.groups.map(group => group.rules.filter(rule => !rule.until).map(rule => rule.recipient))
      .filter((rules, i) => i === 0 || rules.length) ?? []
  )
}

const hardBreak = ['  ', '  '].join('\n')
export function decisionPage(source: string, page: Duration, cli = false) {
  const record = parse(source)
  if (!record) return null
  return record.groups
    .map(group => {
      const rules = group.rules.filter(rule => belongs(rule, page))
      if (!rules.length) return ''
      return format(
        { ...group, rules },
        rule =>
          `- ${cli && rule.recipient !== 'all' ? `[${rule.recipient}] · ` : ''}${rule.tasks}${rule.text}${rule.until ? `${hardBreak}${cli ? 'Until ' : ''}${rule.until}` : ''}`,
      )
    })
    .filter(Boolean)
    .join('\n\n')
}

export class DecisionError extends Error {
  constructor(
    readonly problem: 'condition' | 'invalid' | 'legacy' | 'mixed',
    readonly rule = '',
  ) {
    super(
      problem === 'mixed'
        ? 'Choose a group recipient before adding to a mixed group.'
        : problem === 'legacy'
          ? 'Convert the existing decisions record before editing a category.'
          : problem === 'condition'
            ? `Supply an end condition for "${rule}".`
            : `Invalid decision "${rule}".`,
    )
  }
}

// The visual editor serializes a hard break between the rule and its end condition.
function editedGroups(value: string, page: Duration, recipients?: readonly (Recipient | null)[]) {
  let index = 0
  const { groups, add } = grouped()
  let group = add('')
  const lines = value.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ''
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('## ')) {
      group = add(line)
      continue
    }
    if (/^\s|^(?:#|>|\d+[.)] |\x60{3}|-{3}|-?$)/.test(raw)) throw new DecisionError('invalid', line)
    const body = line.replace(/^[-*+] /, '')
    // Tiptap escapes the brackets when it rewrites a list item.
    const link = /^\\?\[tasks ([\w.-]+(?:, [\w.-]+)*)\\?\] · /.exec(body)
    const tasks = link ? `[tasks ${link[1]}] · ` : ''
    const text = body.slice(link?.[0].length ?? 0)
    if (!text) throw new DecisionError('invalid', line)
    let until = ''
    if (raw.endsWith('  ') && lines[i + 1]?.trim()) {
      until = lines[++i]?.trim() ?? ''
      if (page === 'permanent' || /^[-*+] |^#{1,6}(?:\s|$)/.test(until)) throw new DecisionError('invalid', text)
    }
    if (page === 'temporary' && !until) throw new DecisionError('condition', text)
    const recipient = recipients ? recipients[index++] : 'all'
    if (!recipient) throw new DecisionError('mixed')
    group.rules.push({ text, tasks, until, recipient })
  }
  if (recipients && index !== recipients.length) throw new DecisionError('invalid')
  return groups
}

function writeRecord(source: string, title: string, groups: Group[]) {
  const body = groups
    .filter(group => group.rules.length)
    .map(group =>
      format(
        group,
        rule =>
          `- ${rule.text}\n  ${rule.tasks}${rule.until ? `Until ${rule.until}` : rule.recipient === 'all' ? 'Permanent' : `Permanent ${rule.recipient}`}`,
      ),
    )
    .join('\n\n')
  const text = [title, body || 'none'].filter(Boolean).join('\n\n') + (source.endsWith('\n') ? '\n' : '')
  return source.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text
}

export function saveDecisionPage(
  source: string,
  page: Duration,
  value: string,
  recipients?: readonly (Recipient | null)[],
  order?: readonly (number | null)[],
) {
  const record = parse(source)
  if (!record) throw new DecisionError('legacy')
  // Keep the other page's groups in place. Within mixed groups fill the existing
  // slots in order so a one-line edit leaves neighboring decisions untouched.
  if (page === 'permanent' && !recipients && record.groups.some(g => g.rules.some(r => r.recipient !== 'all'))) {
    if (value === decisionPage(source, page)) return source
    throw new DecisionError('mixed')
  }
  const edits = editedGroups(value, page, recipients)
  const ordered = [...edits]
  // Titles can repeat. Keep the hidden half of a mixed group with the exact
  // heading that moved. A renamed group still leaves the other page untouched.
  const origins = new Map<Group, Group>()
  if (order) {
    const visible = record.groups.filter(group => group.heading && group.rules.some(rule => belongs(rule, page)))
    for (const [index, slot] of order.entries()) {
      const previous = slot == null ? undefined : visible[slot]
      const edited = edits[index + 1]
      if (previous && edited && previous.heading === edited.heading && !origins.has(previous)) origins.set(previous, edited)
    }
  }
  const reserved = new Set(origins.values())
  const groups: Group[] = []
  for (const group of record.groups) {
    const match = origins.get(group)
    const index = match ? edits.indexOf(match) : edits.findIndex(item => item.heading === group.heading && !reserved.has(item))
    if (index < 0) {
      groups.push({ heading: group.heading, rules: group.rules.filter(rule => !belongs(rule, page)) })
      continue
    }
    const replacement = edits.splice(index, 1)[0]
    if (!replacement) continue
    const incoming = [...replacement.rules]
    const rules = group.rules.flatMap(rule => (belongs(rule, page) ? incoming.splice(0, 1) : [rule]))
    replacement.rules = rules.concat(incoming)
    const next = ordered.shift()
    if (next) groups.push(next)
  }
  return writeRecord(source, record.title, groups.concat(ordered))
}

export function addDecision(
  source: string,
  page: Duration,
  heading: string,
  text: string | undefined,
  until?: string,
  recipient?: Recipient,
) {
  if (recipient !== undefined && (page !== 'permanent' || !['main', 'worker', 'all'].includes(recipient)))
    throw Error('Use --recipient main, all or worker on permanent rules only.')
  const setting = text === undefined && recipient !== undefined
  if (!heading?.trim() || (!setting && !text?.trim()) || [heading, text, until].some(part => /[\r\n]/.test(part ?? '')))
    throw Error('Supply a single-line group, rule and condition.')
  if (page === 'permanent' && until !== undefined) throw Error('Only temporary rules accept --until.')
  if (page === 'temporary' && !until?.trim()) throw new DecisionError('condition', text)
  const record = parse(source)
  if (!record) throw new DecisionError('legacy')
  const name = `## ${heading.trim()}`
  const matches = record.groups.filter(item => item.heading === name)
  if (matches.length > 1) throw Error('Choose a unique group name.')
  let group = matches[0]
  if (setting && !group?.rules.some(rule => !rule.until)) throw Error('No permanent rules in this group.')
  if (!group) {
    group = { heading: name, rules: [] }
    record.groups.push(group)
  }
  const permanent = group.rules.filter(rule => !rule.until)
  const current = permanent.length ? sharedRecipient(permanent.map(rule => rule.recipient)) : undefined
  if (page === 'permanent' && !setting && current === 'mixed')
    throw Error('Mixed recipients. Choose a shared recipient explicitly with --group and --recipient before adding a permanent rule.')
  if (page === 'permanent' && text !== undefined && recipient && current && current !== recipient)
    throw Error('Change the group recipient with --group and --recipient before adding a rule.')
  const selected = recipient ?? (current === 'mixed' ? 'all' : current) ?? 'all'
  if (setting && recipient) for (const rule of permanent) rule.recipient = recipient
  if (text !== undefined)
    group.rules.push({ text: text.trim(), tasks: '', recipient: page === 'permanent' ? selected : 'all', until: until?.trim() || '' })
  return writeRecord(source, record.title, record.groups)
}
