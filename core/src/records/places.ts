type Place = { path: string; section?: string; lines?: string; symbol?: string; pointer?: string }

export function canonicalLines(lines?: string) {
  if (typeof lines !== 'string') return lines
  const [first, last] = lines.split('-')
  return first === last ? first : lines
}

export function samePlace(a: Place, b: Place) {
  return (
    a.path === b.path &&
    a.section === b.section &&
    canonicalLines(a.lines) === canonicalLines(b.lines) &&
    a.symbol === b.symbol &&
    a.pointer === b.pointer
  )
}

function whole(s: Place) {
  return !s.section && !s.lines && !s.symbol && !s.pointer
}

export function overlaps(a: Place, b: Place) {
  if (a.path !== b.path) return false
  if (whole(a) || whole(b) || samePlace(a, b)) return true
  if (!a.lines || !b.lines) return false
  const [start, end = start] = a.lines.split('-').map(Number)
  const [first, last = first] = b.lines.split('-').map(Number)
  return start! <= last! && first! <= end!
}

export function expansion(before: number, after: number) {
  return before + ' → ' + after + ' places. Which change or useful route would you miss without the additions?'
}

export function relatedText(text: string) {
  return text.trim().toLowerCase().replace(/\s+/g, ' ')
}

export function annotationCaption(text: string) {
  const first = text
    .split(/\r?\n/)
    .map(v => v.trim().replace(/^#{1,6}\s+/, ''))
    .filter(Boolean)
  const summary = first[0] ? (text.trimStart().startsWith('#') ? first.slice(0, 2).join(' — ') : first[0]) : ''
  return summary.length > 240 ? summary.slice(0, 236).replace(/[\uD800-\uDBFF]$/, '') + '…' : summary
}
