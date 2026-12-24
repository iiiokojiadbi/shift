// Match one path component. Only * has special meaning here. Keep the last
// literal for the suffix so repeated text cannot force an early match.
function component(pattern: string, name: string) {
  if (!pattern.includes('*')) return pattern === name
  const parts = pattern.split('*')
  const first = parts.shift()!
  const last = parts.pop()!
  if (!name.startsWith(first) || !name.endsWith(last)) return false
  let at = first.length
  for (const part of parts) {
    const found = name.indexOf(part, at)
    if (found < 0) return false
    at = found + part.length
  }
  return at <= name.length - last.length
}

// A whole ** component can consume zero or more directories. Only the last
// such component needs to advance on a mismatch. No recursive backtracking.
function matches(pattern: string, path: string) {
  const rule = pattern.split('/')
  const parts = path.split('/')
  let i = 0
  let j = 0
  let glob = -1
  let retry = 0
  while (j < parts.length) {
    if (rule[i] === '**') {
      glob = i++
      retry = j
    } else if (i < rule.length && component(rule[i]!, parts[j]!)) {
      i++
      j++
    } else if (glob >= 0) {
      i = glob + 1
      j = ++retry
    } else return false
  }
  while (rule[i] === '**') i++
  return i === rule.length
}

// Literal paths cover the named entry and its descendants. A pattern such
// as docs/* only excludes files at that level, so keep walking subfolders.
export function omitted(rules: readonly string[], path: string, directory = false) {
  return rules.some(rule => {
    if (!rule.includes('*')) return path === rule || path.startsWith(rule + '/')
    if (directory && rule !== '**' && !rule.endsWith('/**')) return false
    return matches(rule, path)
  })
}
