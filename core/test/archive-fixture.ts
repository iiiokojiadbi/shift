// A small stand-in for the archive process protocol. The runtime tests exercise
// transactions, retention, retries and the on-disk format.
type Entry = { id: string; about: string; state: string; files: Record<string, string> }
export type ArchiveFixture = {
  links?: unknown[]
  working?: Record<string, { revision: string; text: string }>
  entries: Entry[]
  waiting: Record<string, string>
}
export const emptyArchive = (): ArchiveFixture => ({ entries: [], waiting: {} })

export function archiveFixture(state: ArchiveFixture, stdin: string): string {
  const query = JSON.parse(stdin)
  const entry = state.entries.find(item => item.id === query.id)
  switch (query.action) {
    case 'map-entries':
      return '[]'
    case 'links-list':
      return JSON.stringify(state.links ?? [])
    case 'working-list':
      if (query.key === 'migration')
        return JSON.stringify({ format: 'SQLite', records: state.working ?? {}, waiting: Object.keys(state.waiting).length, pending: 0 })
      if (query.key === 'upgrade') return 'false'
      if (query.key === 'with-links') return JSON.stringify({ records: state.working ?? {}, links: state.links ?? [] })
      return JSON.stringify(state.working ?? {})
    case 'working-write': {
      state.working ??= {}
      for (const [key, change] of Object.entries(query.changes as Record<string, { revision: string; text: string }>)) {
        if ((state.working[key]?.revision ?? '') !== change.revision) throw new Error('Working record changed.')
        const next = (change.revision ? BigInt('0x' + change.revision.slice(2)) : 0n) + 1n
        state.working[key] = { revision: 'r-' + next.toString(16).padStart(16, '0'), text: change.text }
      }
      return JSON.stringify(state.working)
    }
    case 'native-current':
      return JSON.stringify(!!entry && entry.files.board === query.board && !state.waiting[query.delivery])
    case 'native-shift': {
      if (state.waiting[query.delivery]) return '""'
      const id = `s-${(state.entries.length + 1).toString(16).padStart(16, '0')}`
      state.entries.push({ id, about: query.about, state: 'complete', files: query.files })
      return JSON.stringify(id)
    }
    case 'begin': {
      const prior = state.entries.find(item => item.id === query.compare)
      if (
        prior &&
        Object.keys(prior.files).length === Object.keys(query.files).length &&
        Object.entries(query.files).every(([name, value]) => prior.files[name] === value)
      )
        return '""'
      const id = `s-${(state.entries.length + 1).toString(16).padStart(16, '0')}`
      state.entries.push({ id, about: query.about, state: 'pending', files: query.files })
      return JSON.stringify(id)
    }
    case 'finish':
      if (!entry) throw new Error('Unknown saved shift')
      if (Object.keys(query.files ?? {}).length) throw new Error('snapshot files are fixed at acceptance')
      entry.state = query.state
      entry.about = query.about
      if (query.session && query.state === 'complete') {
        if (query.wait) state.waiting[query.session] = entry.id
        else delete state.waiting[query.session]
      }
      return JSON.stringify(entry.id)
    case 'page': {
      const older = state.entries.filter(entry => !query.before || entry.id < query.before)
      return JSON.stringify({
        total: older.length,
        entries: older.slice(-query.limit).map(({ id, about, state }) => ({ id, about, state })),
      })
    }
    case 'list': {
      const preceding = state.entries.filter(
        entry => (!query.before || entry.id < query.before) && (!query.completedOnly || entry.state === 'complete'),
      )
      return JSON.stringify(
        preceding.map(({ id, about, state, files }, index) => ({
          id,
          about,
          state,
          ...(index >= preceding.length - (query.letters ?? 0) ? { files: { letter: files['letter'] } } : {}),
        })),
      )
    }
    case 'read':
      if (!entry) throw new Error('Unknown saved shift')
      return JSON.stringify({
        ...entry,
        ...(query.key === 'delivery' && { initial: 'fixture' }),
        files: query.file ? { [query.file]: entry.files[query.file] } : entry.files,
      })
    case 'waiting':
      return JSON.stringify(state.waiting[query.session] ?? '')
    case 'received': {
      const id = state.waiting[query.session] ?? ''
      if (id === query.id) delete state.waiting[query.session]
      return JSON.stringify(id)
    }
    default:
      throw new Error(`Unexpected archive operation: ${query.action}`)
  }
}
