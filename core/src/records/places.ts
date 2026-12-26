type Place = { path: string; section?: string; lines?: string; symbol?: string; pointer?: string }

export function samePlace(a: Place, b: Place) {
  return a.path === b.path && a.section === b.section && a.lines === b.lines && a.symbol === b.symbol && a.pointer === b.pointer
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
