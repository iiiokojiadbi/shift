import './board.css'
import { render } from '@solidjs/web'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { visibleCards } from '../visibility.mjs'
import { Action, Choice, Segments } from './components/controls'
import { WindowedList } from './components/windowed-list'
import { type configure, date, locale, t } from './i18n'
import { icon, run } from './ui.js'

export interface Card {
  id: string
  revision: number
  title: string
  cases?: { done: number; total: number }
  done: number
  total: number
  status: string
  updatedAt?: string
  commentCount: number
  kind?: string
  parent?: string
}
type Filters = Partial<Record<'status' | 'criteria' | 'order' | 'state', string>>
export interface BoardProps {
  page: 'cases' | 'list' | 'archive'
  data: Card[]
  preferences: ReturnType<typeof configure>
  filters: Filters
  remember: (next: Filters) => void
  open: (id: string | null) => Promise<void>
  move: (row: Card, status: string) => Promise<void>
}

function reference(row: Card) {
  const relation = row.kind === 'epic' ? t('epic') : row.parent
  return relation ? `${row.id} · ${relation}` : row.id
}

// Only group visible pairs. A filtered or archived epic must never hide its cases.
function outline(rows: Card[], group: boolean) {
  const children = new Map<string, Card[]>()
  if (group) {
    for (const row of rows) if (row.kind === 'epic') children.set(row.id, [])
  }
  const roots: Card[] = []
  for (const row of rows) {
    const siblings = row.parent && children.get(row.parent)
    if (siblings) siblings.push(row)
    else roots.push(row)
  }
  return { roots, children }
}

export function Board(props: BoardProps) {
  const board = () => props.page === 'cases'
  const filters = () => props.filters
  const names = createMemo(() => props.preferences.names)
  const rows = createMemo(() => visibleCards(props.data, { ...filters(), status: board() ? '' : filters().status }, locale()) as Card[])
  const change = props.remember
  function filter(key: keyof Filters, label: Parameters<typeof t>[0], choices: () => Record<string, string>) {
    return (
      <Choice label={t(label)} options={choices()} value={filters()[key] || ''} change={value => change({ ...filters(), [key]: value })} />
    )
  }
  const open = (id: string | null) => run(() => props.open(id))
  const list = createMemo(() => outline(rows(), props.page === 'list'))
  function entry(row: Card, nested = false) {
    return (
      <button type="button" class={row.kind === 'epic' ? 'entry case-row epic' : 'entry case-row'} onClick={() => open(row.id)}>
        <small>{nested ? row.id : reference(row)}</small>
        <strong>{row.title}</strong>
        <span class="tag">{names()[row.status]}</span>
      </button>
    )
  }
  let dragging: Card | undefined
  const [moving, setMoving] = createSignal(new Set<Card>())
  async function move(row: Card, status: string) {
    if (moving().has(row) || !props.data.includes(row) || row.status === status) return
    setMoving(current => new Set(current).add(row))
    try {
      await props.move(row, status)
    } finally {
      setMoving(current => {
        const next = new Set(current)
        next.delete(row)
        return next
      })
    }
  }
  function column(status: string) {
    const items = createMemo(() => rows().filter(row => row.status === status))
    return (
      <fieldset
        aria-label={names()[status]}
        data-status={status}
        class={items().length ? 'column occupied' : 'column'}
        onDragOver={e => {
          if (!dragging || dragging.status === status) return
          e.preventDefault()
          e.currentTarget.classList.add('drop')
        }}
        onDragLeave={e => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) e.currentTarget.classList.remove('drop')
        }}
        onDrop={e => {
          e.preventDefault()
          e.currentTarget.classList.remove('drop')
          const row = dragging
          if (row) void run(() => move(row, status))
        }}
      >
        <h3>
          {names()[status]}
          <span class="count">{items().length}</span>
        </h3>
        <div class="cards" data-row-scroll="">
          <WindowedList each={items()} key={row => row.id} estimate={126} fallback={<p class="empty">{t('empty')}</p>}>
            {row => {
              const progress = row.cases ?? row
              return (
                <button
                  type="button"
                  class="card"
                  title={row.title}
                  draggable={moving().has(row) ? 'false' : 'true'}
                  disabled={moving().has(row)}
                  aria-busy={moving().has(row) ? 'true' : undefined}
                  onClick={() => open(row.id)}
                  onDragStart={e => {
                    if (!e.dataTransfer) return
                    dragging = row
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', row.id)
                  }}
                  onDragEnd={() => {
                    dragging = undefined
                    for (const el of document.querySelectorAll('.column.drop')) el.classList.remove('drop')
                  }}
                >
                  <span class="meta">
                    <span>
                      {reference(row)}
                      {moving().has(row) && ' ' + t('moving')}
                    </span>
                    {progress.total > 0 && (
                      <span class="progress">
                        {icon(progress.done === progress.total ? 'check' : 'tasks')}
                        {progress.done}/{progress.total}
                      </span>
                    )}
                  </span>
                  <strong>{row.title}</strong>
                  {row.cases && row.cases.total > 0 && (
                    <span class="criteria-track" aria-hidden="true">
                      <span style={{ width: `${(100 * row.cases.done) / row.cases.total}%` }} />
                    </span>
                  )}
                  {(row.updatedAt || row.commentCount > 0) && (
                    <span class="meta details">
                      {row.updatedAt && <span>{date(row.updatedAt)}</span>}
                      {row.commentCount > 0 && (
                        <span>
                          {icon('chat')}
                          {row.commentCount}
                        </span>
                      )}
                    </span>
                  )}
                </button>
              )
            }}
          </WindowedList>
        </div>
      </fieldset>
    )
  }
  return (
    <>
      <div class="filters">
        <Segments
          label={t('tasks')}
          options={{ all: t('list'), open: t('open') }}
          value={filters().state || 'all'}
          change={value => change({ ...filters(), state: value === 'open' ? 'open' : '' })}
        />
        {filter('criteria', 'criteria', () => ({
          '': t('allCriteria'),
          any: t('hasCriteria'),
          todo: t('unfinished'),
          none: t('noCriteria'),
        }))}
        {filter('order', 'sort', () => ({ '': t('number'), recent: t('recent'), title: t('alphabet') }))}
        {!board() && filter('status', 'status', () => ({ '': t('allStatuses'), ...names() }))}
        <div class="filter-actions">
          <Show when={rows().length < props.data.length}>
            <Action
              class="reset"
              label={t('reset', { shown: rows().length, total: props.data.length })}
              symbol="close"
              action={() => change({})}
            />
          </Show>
          <Show when={props.page !== 'archive'}>
            <Action class="new-case" primary label={t('newCase')} symbol="plus" action={() => props.open(null)} />
          </Show>
        </div>
      </div>
      {board() ? (
        <div class="board" data-row-group="">
          <For each={Object.keys(names())}>{column}</For>
        </div>
      ) : (
        <For each={list().roots} fallback={<p class="empty">{t(props.data.length ? 'noMatches' : 'noCases')}</p>}>
          {row => (
            <>
              {entry(row)}
              <Show when={list().children.get(row.id)?.length}>
                <fieldset class="case-children" aria-label={row.id}>
                  <For each={list().children.get(row.id)}>{child => entry(child, true)}</For>
                </fieldset>
              </Show>
            </>
          )}
        </For>
      )}
    </>
  )
}
// The board and the canvas index must keep the same card after a move or a late poll.
export function boardRows(initial: Card[]) {
  const [data, setData] = createSignal(initial)
  return {
    data,
    replace: setData,
    moved(saved: Pick<Card, 'id' | 'revision' | 'status' | 'updatedAt'>) {
      setData(rows =>
        rows.map(row =>
          row.id === saved.id && row.revision < saved.revision
            ? { ...row, status: saved.status, revision: saved.revision, updatedAt: saved.updatedAt }
            : row,
        ),
      )
    },
    update(next: Card[]) {
      // Keep identity for Solid's For. A poll started before a move may contain an older
      // revision of that card and still carry newer data for other cards.
      setData(rows => {
        const previous = new Map(rows.map(row => [row.id, row]))
        const merged = next.map(row => {
          const known = previous.get(row.id)
          if (!known || row.revision > known.revision) return row
          // Child edits change the totals without changing the epic revision.
          if (known.revision === row.revision && (known.cases?.done !== row.cases?.done || known.cases?.total !== row.cases?.total))
            return row
          return known
        })
        return rows.length === merged.length && rows.every((row, i) => row === merged[i]) ? rows : merged
      })
    },
  }
}

export function renderBoard(content: HTMLElement, props: BoardProps) {
  const model = boardRows(props.data)
  const [page, setPage] = createSignal(props.page)
  const [preferences, setPreferences] = createSignal(props.preferences)
  const [filters, setFilters] = createSignal(props.filters)
  const dispose = render(
    () => (
      <Board
        {...props}
        page={page()}
        data={model.data()}
        preferences={preferences()}
        filters={filters()}
        remember={next => {
          props.remember(next)
          setFilters(next)
        }}
      />
    ),
    content,
  )
  return {
    dispose,
    setPage,
    switchProject(key: BoardProps['page'], next: Card[], settings: BoardProps['preferences']) {
      // Case IDs and revision numbers are local to a project.
      setPage(key)
      model.replace(next)
      setPreferences(settings)
      setFilters({})
      for (const list of content.querySelectorAll('.cards')) list.scrollTop = 0
    },
    ...model,
  }
}
