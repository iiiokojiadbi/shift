const keys = ['title', 'description', 'criteria', 'summary', 'source', 'decision', 'status', 'kind', 'parent'] as const
export type FieldName = (typeof keys)[number]
export type Values = Record<FieldName, string>
export interface Case extends Values {
  sources?: string[]
  id: string
  revision: number
  archived: boolean
  createdAt?: string
  updatedAt?: string
  comments: { text: string; at: string; editedAt?: string }[]
}

// Compare display values so an unrelated edit never writes back normalized line endings.
export function startDraft(row: Case | null, status: string) {
  const initial = Object.fromEntries(
    keys.map(key => [
      key,
      key === 'description' || key === 'summary'
        ? (row?.[key] ?? '')
        : (row?.[key] ?? (key === 'status' ? status : key === 'kind' ? 'case' : '')).replace(/\r\n?/g, '\n'),
    ]),
  ) as Values
  return { row, initial, values: { ...initial } }
}
export type Draft = ReturnType<typeof startDraft>
export function changedFields(draft: Draft) {
  return Object.fromEntries(keys.filter(key => !draft.row || draft.values[key] !== draft.initial[key]).map(key => [key, draft.values[key]]))
}
