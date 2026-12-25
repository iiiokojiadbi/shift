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

export function documentAdvice(groups: { added: string[]; edited: string[]; review: string[] }, targets: string, first: boolean) {
  const paths = (files: string[]) => files.slice(0, 7).join(', ') + (files.length > 7 ? ` (+${files.length - 7} more)` : '')
  return [
    first && 'The next agent will get the project, but not necessarily this conversation. Help them avoid repeating your investigation.',
    groups.added.length && `New: ${paths(groups.added)}. When should someone open these docs? Add a hint if the headings are not enough.`,
    groups.edited.length && `Edited: ${paths(groups.edited)}. Do the hints still help? Is there a new reason to open the document?`,
    targets,
    (targets || groups.review.length) && 'Compare the flagged hints with the current text before relying on them. Fix stale advice.',
  ]
    .filter(Boolean)
    .join('\n')
}
