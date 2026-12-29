import { render } from '@solidjs/web'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { date, locale, t } from './i18n'
import { recordLabel } from './record-labels'
import { icon, run } from './ui'
import styles from './journal.module.css'

interface Entry {
  id: string
  at: string
  session: string
  host: string
  role: string
  path: string
  glossaryPath?: string
  heading?: string
}

interface Filters {
  query: string
  session: string
}

const shortSession = (value: string) => (value.length > 18 ? '…' + value.slice(-8) : value)
const identity = (row: Entry) => JSON.stringify([row.host, row.role, row.session])
const target = (row: Entry) => recordLabel(row.path, row.glossaryPath)

function sessions(entries: Entry[]) {
  const groups = new Map<string, { row: Entry; count: number }>()
  for (const row of entries) {
    const key = identity(row)
    const group = groups.get(key)
    if (group) group.count++
    else groups.set(key, { row, count: 1 })
  }
  return groups
}

export function renderJournal(
  root: HTMLElement,
  initial: Entry[],
  state: Filters,
  open: (id: string) => Promise<void>,
  cancel: () => void,
) {
  function available(rows: Entry[]) {
    if (state.session && !rows.some(row => identity(row) === state.session)) state.session = ''
    return state.session
  }
  const [entries, setEntries] = createSignal(initial)
  const [active, setSession] = createSignal(available(initial))
  function update(rows: Entry[]) {
    setSession(available(rows))
    setEntries(rows)
  }
  const dispose = render(() => {
    const [query, setQuery] = createSignal(state.query)
    const groups = createMemo(() => sessions(entries()))
    // Keep option nodes and the selected value when a poll adds another read.
    const keys = createMemo(() => Array.from(groups().keys()))
    function choose(key: string) {
      cancel()
      state.session = key
      setSession(key)
      window.scrollTo(0, 0)
    }
    const filtered = createMemo(() => {
      const filter = query().toLowerCase().trim()
      const selected = active()
      return entries().filter(row => {
        if (selected && identity(row) !== selected) return false
        return (
          !filter ||
          [row.host, row.role, row.session, row.heading, row.path, target(row)].some(value => value?.toLowerCase().includes(filter))
        )
      })
    })
    const days = createMemo(() => {
      const byDay = new Map<string, Entry[]>()
      for (const row of filtered()) {
        const day = new Date(row.at).toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' })
        const list = byDay.get(day)
        if (list) list.push(row)
        else byDay.set(day, [row])
      }
      return Array.from(byDay)
    })
    return (
      <div class={styles.journal}>
        <section class={styles.events}>
          <div class={styles.heading}>
            <h2>
              {t('journalReads')} <span>{filtered().length}</span>
            </h2>
            <label class={styles.search}>
              {icon('search')}
              <input
                type="search"
                aria-label={t('journalSearch')}
                placeholder={t('journalSearch')}
                value={query()}
                onInput={e => {
                  cancel()
                  state.query = e.currentTarget.value
                  setQuery(state.query)
                }}
              />
            </label>
          </div>
          <Show when={groups().size}>
            <select class={styles.pick} aria-label={t('journalSessions')} value={active()} onChange={e => choose(e.currentTarget.value)}>
              <option value="">{t('journalAll')}</option>
              <For each={keys()}>
                {key => {
                  const { row } = groups().get(key)!
                  return (
                    <option value={key} selected={active() === key}>
                      {row.host} / {row.role} · {row.session}
                    </option>
                  )
                }}
              </For>
            </select>
          </Show>
          <For each={days()} fallback={<p>{t(entries().length ? 'homeEmpty' : 'noEvents')}</p>}>
            {([day, rows]) => (
              <div class={styles.day}>
                <h3>{day}</h3>
                <For each={rows}>
                  {row => (
                    <button class={'entry context ' + styles.event} onClick={() => run(() => open(row.id))}>
                      <time title={date(row.at)} datetime={row.at}>
                        {new Date(row.at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}
                      </time>
                      <span class={styles.record}>
                        <strong>{target(row)}</strong>
                        {row.heading && <span>{row.heading}</span>}
                        <small title={row.session}>
                          {row.host} / {row.role} · {shortSession(row.session)}
                        </small>
                      </span>
                      {icon('right')}
                    </button>
                  )}
                </For>
              </div>
            )}
          </For>
        </section>
        <Show when={entries().length}>
          <section class={styles.sessions}>
            <h3>
              {t('journalSessions')} <span>{groups().size}</span>
            </h3>
            <button aria-pressed={active() ? 'false' : 'true'} onClick={() => choose('')}>
              <strong>{t('journalAll')}</strong>
              <span>{entries().length}</span>
            </button>
            <For each={keys()}>
              {key => {
                const { row } = groups().get(key)!
                return (
                  <button aria-pressed={active() === key ? 'true' : 'false'} onClick={() => choose(key)}>
                    <strong>
                      {row.host} / {row.role}
                    </strong>
                    <span>{groups().get(key)?.count}</span>
                    <small title={row.session}>{row.session}</small>
                  </button>
                )
              }}
            </For>
          </section>
        </Show>
      </div>
    )
  }, root)
  return { dispose, update }
}
