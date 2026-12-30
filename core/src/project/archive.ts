import { BOARD, DIR, isSaved, LETTER, NAMES, NEXT_SAVED, savedShiftId, shiftLabel } from '../layout'
import { agentName, recordFile } from '../records/names'
import { missedLetter, unfinishedShift } from '../texts/prompts'
import type { Work } from '../types'
import type { Project } from './load'
import { historyWindow } from './settings'

export { isSaved } from '../layout'
export const ARCHIVE_DB = `${DIR}/history.db`
export const hasArchive = (p: Project) => p.store.exists(`${p.root}/${ARCHIVE_DB}`)

export type WindowTotals = {
  touched: number
  created: number
  edited: number
  confirmed: number
  files: number
  partial?: boolean
}
export type WindowActivity = WindowTotals & {
  notes: { id: string; created?: number; edited?: number; confirmed?: number }[]
  paths: { path: string; updated: boolean }[]
}

export type SavedEntry = {
  stats?: WindowTotals
  activity?: WindowActivity
  initial?: string
  receipt?: { session: string; at: string }
  completion?: number
  newer?: boolean
  cleanup?: string
  id: string
  about: string
  state: string
  files: Record<string, string>
}
// A crashed process can print the same words as a rejected edit. Trust the
// rejection only when both the exit status and the structured reply agree.
export function archiveFailure(status: number | null, stdout: string, stderr: string) {
  if (status === 3) {
    try {
      const reply = JSON.parse(stdout)
      if (['ANNOTATION_REJECTED', 'ANNOTATION_CONFLICT', 'HINT_CONFLICT'].includes(reply?.rejected) && typeof reply.message === 'string')
        return Object.assign(Error(reply.message), { code: reply.rejected })
    } catch {
      // An incomplete reply cannot establish the outcome.
    }
  }
  return Error(stderr.trim() || 'Storage process failed (exit ' + status + ').')
}

export async function archiveCall<T>(p: Project, request: Record<string, unknown>): Promise<T> {
  if (!p.store.archive) throw new Error('This adapter has no bundled history runtime.')
  if (p.skills && /^(?:annotation|source)-(?:preview|report|save)$/.test(String(request.action)))
    request = { ...request, skills: p.skills.skills }
  return JSON.parse(await p.store.archive(p.root, JSON.stringify(request)))
}
export async function savedEntries(p: Project, options: { key?: 'sizes' | 'activity'; letters?: number } = {}): Promise<SavedEntry[]> {
  return (await listHistory(p, options)).entries
}

type Earlier = { entries: SavedEntry[]; letterChanged?: boolean }

async function listHistory(p: Project, options: Record<string, unknown>): Promise<Earlier> {
  if (!(await hasArchive(p))) return { entries: [] }
  const result = await archiveCall<Earlier>(p, { action: 'list', ...options })
  if (!Array.isArray(result?.entries)) throw Error('Reload the matching archive runtime before reading history.')
  return result
}

export async function savedBefore(
  p: Project,
  current: string | undefined,
  session: string | undefined,
  preview: boolean,
  letters: number,
): Promise<Earlier> {
  const before = current === NEXT_SAVED ? undefined : current
  return listHistory(p, {
    before,
    letters,
    completedOnly: true,
    // The private letter can span several delivery queues on the same branch.
    letterSession: before && p.working?.key(LETTER) === NAMES.letter ? p.working.session : undefined,
    ...(preview && current ? { id: before, upcoming: current === NEXT_SAVED, session, ...retention(p) } : {}),
  })
}
// Delivery may finish while an edited or newer settings file is unreadable.
export function retention(project: Project) {
  return project.problem ? { deferRotation: true } : { limit: historyWindow(project.settings), expireWait: true }
}

export async function readSaved(p: Project, id: string, file?: string, key?: 'delivery' | 'cleanup' | 'activity'): Promise<SavedEntry> {
  if (!isSaved(id)) throw new Error('Pass a saved shift ID from shift_history.')
  const entry = await archiveCall<SavedEntry & { places?: Record<string, string[]> }>(p, { action: 'read', id, key, file })
  if (p.store.nativeRecords) {
    const visible = p.working?.placeReader(p)
    for (const name of Object.keys(entry.files)) {
      if (name.startsWith('#') && (!entry.places?.[name] || !(await visible?.(entry.places[name]!)))) delete entry.files[name]
    }
  }
  delete entry.places
  return entry
}

export function savedFiles(work: Work, letter: string, settings: string | null) {
  const files: Record<string, string> = { [NAMES.board]: work.board, [NAMES.letter]: letter }
  for (const [name, text] of [
    [NAMES.decisions, work.decisions],
    [NAMES.glossary, work.glossary],
    [NAMES.map, work.map],
    [NAMES.settings, settings],
  ] as const) {
    if (text !== null) files[name] = text
  }
  for (const file of work.knowledge) files[agentName(`${NAMES.knowledge}/${file.name}`)] = file.text
  return files
}

export async function historyAction(p: Project, raw: Record<string, unknown>): Promise<string> {
  if (raw.action === 'search') {
    const text = typeof raw.query === 'string' ? raw.query.trim() : ''
    if (!text) throw new Error('Pass nonempty search text.')
    const limit = raw.count ?? 10
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('count must be between 1 and 50.')
    const visible: string[] = []
    if (!(await hasArchive(p))) return 'No matches.'
    if (p.working) {
      const allowed = p.working.placeReader()
      const scopes = await archiveCall<{ id: string; name: string; paths: string[] }[]>(p, { action: 'history-places' })
      for (const row of scopes) if (await allowed(row.paths)) visible.push(row.id + '/' + row.name)
    }
    const shifts = await archiveCall<string[]>(p, { action: 'search', query: text, limit, visible })
    return (
      shifts.map(hit => hit.replace(/^(.+?) · (.+)$/, (_, id, file) => `shift · ${shiftLabel(id)} · ${agentName(file)}`)).join('\n') ||
      'No matches.'
    )
  }
  const id = savedShiftId(raw.id)
  if (!id) throw new Error('Pass a saved shift ID from shift_history.')
  const label = shiftLabel(id)
  if (raw.action === 'take') {
    const session = p.deliveryKey ?? p.actor
    if (!session) throw Error('A main chat is required to recover a letter.')
    const board = await p.store.read(`${p.root}/${BOARD}`)
    if (board === null) throw Error('Missing current board. Check the project before recovery.')
    const letter = await archiveCall<string>(p, { action: 'take', session, id, compare: p.actor })
    if (!letter) throw Error('This shift is no longer available for one-time recovery here. Check the current board and shift_history.')
    return [
      'Current board:',
      board,
      `<letter shift="${label}">`,
      letter,
      '</letter>',
      "This letter is from another chat. Check Next against the current board, actual results and the user's latest request. Skip completed steps.",
    ].join('\n')
  }
  if (raw.action === 'delete') {
    await archiveCall(p, { action: 'delete', id })
    return `Deleted saved shift ${label}.`
  }
  if (raw.action === 'read') {
    if (raw.file !== undefined) throw Error('Use name to select a saved record.')
    const file = raw.name === undefined ? NAMES.letter : agentName(recordFile(raw.name, true))
    const entry = await readSaved(p, id, file)
    const content = file === NAMES.about ? entry.about : entry.files[file]
    if (typeof content !== 'string') throw new Error(`No record ${agentName(file)} in ${label}.`)
    return content
  }
  const entry = await readSaved(p, id)
  if (raw.action === 'export') {
    const records = Object.fromEntries(Object.entries(entry.files).map(([key, value]) => [agentName(key), value]))
    return JSON.stringify({ id, records: { ...records, about: entry.about } }, null, 2)
  }
  if (raw.action === 'compare') {
    const other = await readSaved(p, savedShiftId(raw.other) ?? '')
    const delta: string[] = []
    const before: Record<string, string> = { ...entry.files, [NAMES.about]: entry.about },
      after: Record<string, string> = { ...other.files, [NAMES.about]: other.about }
    for (const file of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
      if (before[file] === after[file]) continue
      const a = before[file]?.split('\n') ?? [],
        b = after[file]?.split('\n') ?? []
      let start = 0,
        end = 0
      while (start < a.length && start < b.length && a[start] === b[start]) start++
      while (end < a.length - start && end < b.length - start && a[a.length - end - 1] === b[b.length - end - 1]) end++
      delta.push(
        `--- ${label} · ${agentName(file)}\n+++ ${shiftLabel(other.id)} · ${agentName(file)}\n@@ -${start + Number(a.length > start + end)},${a.length - start - end} +${start + Number(b.length > start + end)},${b.length - start - end} @@`,
        ...a.slice(start, a.length - end).map(s => `-${s}`),
        ...b.slice(start, b.length - end).map(s => `+${s}`),
      )
    }
    return delta.join('\n') || 'Identical records.'
  }
  throw new Error('Choose list, read, take, search, compare, export or delete.')
}

export async function missedShift(project: Project) {
  const session = project.deliveryKey ?? project.actor
  if (!session || !project.store.archive || !(await hasArchive(project))) return ''
  const notice = await archiveCall<string | { id: string; state: 'pending' | 'unsettled' }>(project, {
    action: 'waiting',
    key: 'missed',
    session,
    compare: project.actor,
  })
  if (typeof notice === 'string') return isSaved(notice) ? missedLetter(notice) : ''
  return isSaved(notice.id) ? unfinishedShift(notice.id, notice.state) : ''
}

export const noticeId = (id: string) => `notice:${id}`
export const isNotice = (key: string) => key.startsWith('notice:') && isSaved(key.slice(7))
export type Delivery = {
  id: string
  resolved?: boolean
  saved?: SavedEntry
  removed?: boolean
  notice?: { id: string; reason: 'expired' | 'discarded' }
}

export async function deliveryStatus(
  project: Project | undefined,
  cached?: string,
  actor = project?.actor,
  selection: 'cache' | 'resume' | '' = '',
): Promise<Delivery> {
  if (!project?.store.archive || !actor || !(await hasArchive(project))) return { id: '' }
  const status = await archiveCall<Delivery>(project, {
    action: 'waiting',
    session: project.deliveryKey ?? actor,
    id: cached && isNotice(cached) ? cached.slice(7) : cached,
    file: NAMES.letter,
    compare: selection,
  })
  if (typeof status?.id !== 'string') throw Error('Reload the matching archive runtime before checking delivery.')
  return status
}
