import { createMemo, createSignal } from 'solid-js'
import { shiftLabel } from '../../core/src/layout'
import { shiftMetadata } from '../../core/src/shift/about'
import { decisionPage } from '../decisions'
import type { BoardProps, Card } from './board'
import type { ListMeasurements } from './components/windowed-list'
import { t } from './i18n'
import { api, run } from './ui'

export const sections = ['cases', 'files', 'shifts', 'notes', 'ideas', 'decisions'] as const
export type Section = (typeof sections)[number]
export type ReadableSection = Exclude<Section, 'cases'>
export const labels = {
  files: 'homeFiles',
  shifts: 'history',
  notes: 'annotations',
  cases: 'tasks',
  ideas: 'ideas',
  decisions: 'decisions',
} as const

interface Row {
  line: string
  path: string
  label?: string
}
interface Snapshot {
  about: string
  id: string
  state: string
}
interface Idea {
  id: number
  text: string
  points: string[]
}
export interface Home {
  root: string
  unavailable: boolean
  position: {
    query: string
    scroll: number
    center?: { section: Section; fraction: number }
    section?: Section
    item?: string
    sizes?: Partial<Record<Section, ListMeasurements>>
  }
  resume: boolean
  documents: Row[]
  notes: Row[]
  cases: () => Card[] | null | undefined
  loadCases: () => Promise<void>
  board: Omit<BoardProps, 'data' | 'page'>
  cancel: () => void
  history: Promise<Snapshot[]>
  open: (path: string) => Promise<void>
  shift: (id: string) => Promise<void>
  show: (page: string) => Promise<void>
  edit: (id: string | null) => Promise<void>
  follow: (href: string) => Promise<void>
  document: (path: string, section?: string, options?: { anchor?: string }) => Promise<void>
}
export interface Item {
  key: string
  title: string
  label?: string
  description?: string
  status?: string
  review?: boolean
  at?: string
  text?: string
  page?: string
}

export function mapRows(rows: Row[]): Item[] {
  return rows.map(({ path, line, label }) => {
    if (!label) return { key: path, title: path, description: line.slice(path.length + 4).replace(/^ — /, '') }
    const caption = line.slice(label.length + 3)
    const [title, ...detail] = caption.replace(/^· review /, '').split(' — ')
    return { key: path, label, title: title || label, description: detail.join(' — '), review: caption.startsWith('· review ') }
  })
}

export function shifts(rows: Snapshot[]): Item[] {
  return rows.toReversed().map(row => {
    const meta = shiftMetadata(row.about)
    const title = meta.get('description') || (row.about.startsWith('---') ? '' : row.about)
    const status = row.state && row.state !== 'complete' ? meta.get('result') || row.state : undefined
    return { key: row.id, label: shiftLabel(row.id), title, status, at: meta.get('at') }
  })
}

function decisions(source: string): Item[] {
  const rows: Item[] = []
  for (const duration of ['permanent', 'temporary'] as const) {
    // The existing owner projection retains task references, recipients and expiry conditions.
    const page = decisionPage(source, duration, true)
    if (page === null) return [{ key: 'all', title: t('decisions'), text: source, page: 'decisions' }]
    if (!page) continue
    for (const text of page.split(/\n+(?=## )/)) {
      const scope = () => t(duration === 'permanent' ? 'decisionPermanent' : 'decisionTemporary')
      const heading = /^## (.+)/.exec(text)?.[1]
      rows.push({
        key: duration + rows.length,
        get title() {
          return heading || scope()
        },
        get description() {
          return heading ? scope() : undefined
        },
        text,
        page: duration === 'permanent' ? 'decisions' : 'temporary',
      })
    }
  }
  return rows
}

export function caseItem(row: Card, preferences: BoardProps['preferences']): Item {
  return {
    key: row.id,
    title: row.title,
    label: row.id,
    get description() {
      return preferences.names[row.status] ?? row.status
    },
  }
}

async function loadSection(home: Home, section: ReadableSection): Promise<Item[]> {
  switch (section) {
    case 'files':
    case 'notes':
      if (home.unavailable) throw Error(t('homeNoIndex'))
      return mapRows(section === 'files' ? home.documents : home.notes)
    case 'shifts':
      return shifts(await home.history)
    case 'ideas': {
      const ideas: Idea[] = await api(home.root + 'ideas')
      return ideas.toReversed().map(row => ({
        key: String(row.id),
        title: row.text,
        description: row.points[0],
        text: row.points.map(point => '- ' + point).join('\n'),
      }))
    }
    case 'decisions':
      return decisions(await api(home.root + 'decisions'))
  }
}

export function matches(item: Item, query: string) {
  return !query || [item.title, item.label, item.description, item.text, item.status].some(value => value?.toLowerCase().includes(query))
}

export interface Preview {
  text: string
  caseIds?: string[]
  path?: string
}
export async function readItem(home: Home, section: ReadableSection, item: Item): Promise<Preview> {
  const id = encodeURIComponent(item.key)
  switch (section) {
    case 'files':
    case 'notes':
      return { path: item.key, text: await api(home.root + 'document?id=' + id) }
    case 'shifts': {
      const saved = await api(home.root + 'history?id=' + id + '&view=letter')
      return { text: saved.letter ?? '', caseIds: saved.caseIds }
    }
    default:
      return { text: item.text ?? '' }
  }
}

export function openItem(home: Home, section: ReadableSection, item: Item) {
  switch (section) {
    case 'files':
    case 'notes':
      return home.open(item.key)
    case 'shifts':
      return home.shift(item.key)
    case 'ideas':
      return home.follow('#idea/' + item.key)
    case 'decisions':
      return home.show(item.page || 'decisions')
  }
}

function source(home: Home, section: Section) {
  if (section === 'cases') {
    const cards = new WeakMap<Card, Item>()
    const read = createMemo(() => {
      const rows = home.cases()
      if (!rows) return rows
      return rows.toReversed().map(row => {
        if (!cards.has(row)) cards.set(row, caseItem(row, home.board.preferences))
        return cards.get(row)!
      })
    })
    return { read, retry: home.loadCases }
  }
  const [rows, setRows] = createSignal<Item[] | null>()
  const load = async () => {
    setRows(undefined)
    setRows(await loadSection(home, section).catch(() => null))
  }
  void load()
  function retry() {
    if (section === 'files' || section === 'notes') return run(() => home.show('home'))
    if (section === 'shifts') home.history = api(home.root + 'history')
    void load()
  }
  return { read: rows, retry }
}

export const fullViews = {
  files: ['map', 'projectMap'],
  notes: ['code', 'codeMap'],
  cases: ['cases', 'cases'],
  shifts: ['history', 'history'],
  ideas: ['ideas', 'ideas'],
  decisions: ['decisions', 'decisions'],
} as const

export type Sources = Record<Section, ReturnType<typeof source>>

// The overview and the selection list share one filter, including rows
// outside both scrolling windows.
export function sectionSources(home: Home, query: () => string): Sources {
  return Object.fromEntries(
    sections.map(section => {
      const data = source(home, section)
      const read = createMemo(() => {
        const rows = data.read()
        const text = query()
        return rows && text ? rows.filter(row => matches(row, text)) : rows
      })
      return [section, { read, retry: data.retry }]
    }),
  ) as Sources
}
