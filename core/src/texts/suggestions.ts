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

export function sourceRecovery(rows: { label: string; matched: boolean; restored: boolean }[]) {
  if (rows.length === 1) {
    const { label, matched, restored } = rows[0]!
    if (matched && restored) return label + ' — sources match again and code routes are available again.'
    return label + (matched ? ' — sources match again.' : ' — code routes available again.')
  }
  const claims = (count: number) => count + (count === 1 ? ' claim.' : ' claims.')
  const matches = rows.filter(row => row.matched).length
  const routes = rows.filter(row => row.restored).length
  return [matches && 'Sources match again for ' + claims(matches), routes && 'Code routes are available again for ' + claims(routes)]
    .filter(Boolean)
    .join(' ')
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
