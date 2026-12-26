// A broken line ending can turn the whole document into a heading. Keep
// lookup keys intact and bound only the label shown in automatic notices.
export function noticeHeading(title: string) {
  const limit = 120
  if (title.length <= limit) return title
  // Inspect one extra code point even if every character takes two UTF-16 units.
  const prefix = Array.from(title.slice(0, (limit + 1) * 2))
  return prefix.length <= limit ? title : prefix.slice(0, limit - 1).join('') + '…'
}

export function reviewList(total: number, targets: string[]) {
  return `Hints to review (${total}): ${targets.join('; ')}${targets.length < total ? `; +${total - targets.length} more` : ''}.`
}

export type SourceIssue = {
  label: string
  kind: 'route' | 'review' | 'unverified'
  source?: string
}

export function sourceIssues(issues: SourceIssue[], role: 'main' | 'worker' | 'context' | 'read') {
  const groups = new Map<string, SourceIssue[]>()
  for (const issue of issues) {
    const key = JSON.stringify([issue.kind, issue.source ?? null])
    const group = groups.get(key)
    if (group) group.push(issue)
    else groups.set(key, [issue])
  }
  const lines: string[] = []
  for (const group of groups.values()) {
    const { kind, source } = group[0]!
    if (source && group.length >= 3) {
      const problem = kind === 'route' ? 'Code routes unavailable' : 'Sources need review'
      const details = role === 'context' ? source : `shift_read(sources="review", path=${JSON.stringify(source)})`
      lines.push(`${problem} for ${group.length} claims. See ${details}.`)
      continue
    }
    if (role === 'read') {
      const labels = group.map(issue => issue.label).join(', ')
      lines.push(kind === 'unverified' ? `Unverified claims: ${labels}. Check the evidence before use.` : `Recheck sources for ${labels}.`)
      continue
    }
    const message =
      kind === 'route'
        ? 'code route unavailable.'
        : kind === 'review'
          ? 'sources need review.'
          : 'unverified. Check the evidence before relying on this claim.'
    for (const issue of group) lines.push(issue.label + ' — ' + message)
  }
  if (lines.length && (role === 'worker' || role === 'context')) lines.push('Report these checks to main.')
  return lines
}

export function sourceRecovery(rows: { label: string; matched: boolean; restored: boolean; first: boolean }[]) {
  if (rows.length === 1) {
    const { label, matched, restored, first } = rows[0]!
    if (!matched) return label + ' — code routes available again.'
    return label + (first ? ' — sources now match' : ' — sources match again') + (restored ? ' and code routes are available again.' : '.')
  }
  const claims = (count: number) => count + (count === 1 ? ' claim.' : ' claims.')
  const matches = rows.filter(row => row.matched).length
  const routes = rows.filter(row => row.restored).length
  const phrase = rows.some(row => row.first) ? 'Sources now match for ' : 'Sources match again for '
  return [matches && phrase + claims(matches), routes && 'Code routes are available again for ' + claims(routes)].filter(Boolean).join(' ')
}

export function annotationRecovery(ids: string[]) {
  if (ids.length === 1) return ids[0] + ' — annotation sources match again.'
  return ids.length ? `Sources match again for ${ids.length} annotations.` : ''
}

export function documentAdvice(groups: { added: string[]; edited: string[]; review: string[] }, targets: string, first: boolean) {
  const paths = (files: string[]) => files.slice(0, 7).join(', ') + (files.length > 7 ? ` (+${files.length - 7} more)` : '')
  return [
    first && 'The next agent will get the project, but not necessarily this conversation. Help them avoid repeating your investigation.',
    groups.added.length && `New: ${paths(groups.added)}. When should someone open these docs? Give each file a concise description.`,
    groups.edited.length && `Edited: ${paths(groups.edited)}. Does each description still help choose the right file?`,
    targets,
    (targets || groups.review.length) && 'Compare the flagged hints with the current text before relying on them. Fix stale advice.',
  ]
    .filter(Boolean)
    .join('\n')
}
