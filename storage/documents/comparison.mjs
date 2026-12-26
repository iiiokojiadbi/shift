// The locator samples only rare windows. Measuring a change needs both actual
// passages, in order, including repeated words. Nothing here is persisted.
export const tokenPattern = /[\p{L}\p{M}\p{N}_]+|[^\s]/gu
export const windowSize = 9

function shingles(words) {
  const set = new Set()
  for (let i = 0; i + windowSize <= words.length; i++) set.add(words.slice(i, i + windowSize).join(' '))
  return set
}

// Levenshtein distance on the differing middle. Bound the work even when a
// whole section was replaced. A missing count is not an estimate of zero.
function edits(a, b) {
  let first = 0
  let left = a.length
  let right = b.length
  while (first < left && first < right && a[first] === b[first]) first++
  while (left > first && right > first && a[left - 1] === b[right - 1]) {
    left--
    right--
  }
  const width = right - first
  if (!width || first === left) return width || left - first
  if ((left - first) * width > 1_000_000) return null
  if (width > left - first) return edits(b, a)
  const costs = new Uint32Array(width + 1)
  for (let j = 0; j <= width; j++) costs[j] = j
  for (let i = first; i < left; i++) {
    let diagonal = costs[0]++
    for (let j = 1; j <= width; j++) {
      const previous = costs[j]
      costs[j] = a[i] === b[first + j - 1] ? diagonal : 1 + Math.min(diagonal, previous, costs[j - 1])
      diagonal = previous
    }
  }
  return costs[width]
}

function measure(before, after) {
  const a = before.match(tokenPattern) ?? []
  const b = after.match(tokenPattern) ?? []
  const tokenEdits = edits(a, b)
  const length = Math.max(a.length, b.length)
  const result = {
    textChanged: before !== after,
    beforeTokens: a.length,
    afterTokens: b.length,
    tokenEdits,
    tokenChangePercent: tokenEdits === null || !length ? null : (100 * tokenEdits) / length,
  }
  if (Math.min(a.length, b.length) >= windowSize) {
    const prior = shingles(a)
    const current = shingles(b)
    let common = 0
    for (const key of prior) if (current.has(key)) common++
    const union = prior.size + current.size - common
    result.shingles = { width: windowSize, common, union, jaccard: common / union }
  }
  return result
}

export function comparePassages(before, { text, rows, dependencies }) {
  let oldRows
  let remaining = 1024 * 1024
  return (row, current) => {
    const prior = row?.anchor
    if (row && (!current || !prior)) return { unavailable: 'no single range' }
    let a = before
    let b = text
    if (row) {
      oldRows ??= before.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
      a = oldRows.slice(prior.first, prior.after).join('\n')
      b = rows.slice(current.first, current.after).join('\n')
    }
    const size = a.length + b.length
    if (size > remaining || Math.max(a.length, b.length) > 256 * 1024) return { unavailable: 'comparison limit' }
    remaining -= size
    const result = measure(a, b)
    if (row) {
      result.dependenciesChanged = prior.dependencies !== dependencies(current.first, current.after)
      result.candidateOnly = true
    }
    return result
  }
}
