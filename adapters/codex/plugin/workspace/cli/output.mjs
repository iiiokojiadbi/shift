export function output(result, json) {
  if (json || (typeof result === 'object' && !Array.isArray(result))) return JSON.stringify(result, null, json ? 0 : 2)
  if (!Array.isArray(result)) return result
  if (!result.length) return
  return result
    .map(item =>
      [
        item.id,
        item.status,
        item.kind === 'epic' ? 'epic' : item.parent,
        item.title ?? item.name ?? item.about ?? item.text,
        item.points && `(${item.points.length} points, rev ${item.revision})`,
        item.root,
        item.host,
        item.role,
        item.session,
        item.path ?? (item.host ? item.source : undefined),
        item.heading,
        item.at,
      ]
        .filter(Boolean)
        .join('  '),
    )
    .join('\n')
}

// A write only needs to return enough information for the next edit.
export function receipt(result) {
  const saved = ({ id, revision }) => (revision === undefined ? { id, deleted: true } : { id, revision })
  return JSON.stringify(Array.isArray(result) ? result.map(saved) : saved(result))
}
