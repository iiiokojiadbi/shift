import { criteria } from './criteria.mjs'
// Both clients filter the same summaries, including the hidden criteria of converted epics.
export function visibleCards(rows, filters, language) {
  return rows
    .filter(row => {
      if (filters.state === 'open' && row.status === 'Done') return false
      if (filters.status && row.status !== filters.status) return false
      if (!filters.criteria) return true
      if (row.total !== undefined) return filters.criteria === 'todo' ? row.done < row.total : !!row.total === (filters.criteria === 'any')
      const items = row.kind === 'epic' ? [] : criteria(row.criteria)
      return filters.criteria === 'todo' ? items.some(item => !item.done) : !!items.length === (filters.criteria === 'any')
    })
    .sort((a, b) =>
      filters.order === 'title'
        ? a.title.localeCompare(b.title, language)
        : filters.order === 'recent'
          ? (b.updatedAt || '').localeCompare(a.updatedAt || '')
          : Number(a.id.split('-').at(-1)) - Number(b.id.split('-').at(-1)),
    )
}
