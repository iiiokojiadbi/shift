import { shiftLabel } from '../layout'
import { resultHeader } from '../texts/tools'
import type { HistoryEntry } from '../types'
import { readAbout } from './about'

export function renderHistory(entries: HistoryEntry[], total: number): string {
  if (entries.length === 0) return 'No shifts in this project yet.'

  const blocks = entries.map((entry, i) => {
    const about = entry.about === null ? null : readAbout(entry.about)
    const id = shiftLabel(entry.name)
    const label = about ? `${id} · ${about.after ?? '?'} · ${about.result ?? '?'}` : id
    const header = entries.length > 1 ? resultHeader(label, i, entries.length) : `### ${label}`
    return `${header}\n\n${about ? (about.description ?? '') : 'No shift description.'}`
  })
  const head = `Saved shifts, oldest first: ${entries.length} of ${total}.`
  const older = entries.length < total ? [`For earlier shifts, call shift_history with before="${shiftLabel(entries[0]!.name)}".`] : []
  return [head, ...blocks, ...older].join('\n\n')
}
