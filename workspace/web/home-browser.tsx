import { createMemo, createSignal, flush, For, onSettled, Show } from 'solid-js'
import { Board } from './board'
import { article } from './components/reader'
import { Bulb, Change, Checklist, Folder, Pencil, Seal } from './home-art'
import {
  caseItem,
  type Home,
  type Item,
  labels,
  matches,
  openItem,
  type Preview,
  type ReadableSection,
  readItem,
  type Section,
  sections,
} from './home-sections'
import { locale, t } from './i18n'
import { icon, run } from './ui'
import styles from './home.module.css'

export const drawings = { files: Folder, shifts: Change, notes: Pencil, cases: Checklist, ideas: Bulb, decisions: Seal }

function Overview(props: { back: () => void }) {
  return (
    <button class="back canvas-return" onClick={props.back}>
      {icon('left')}
      {t('homeOverview')}
    </button>
  )
}

function ReadItem(props: { back: () => void; home: Home; section: ReadableSection; item: Item; list: () => void }) {
  const { item, section, home } = props
  const [result, setResult] = createSignal<Preview | null>()
  function load() {
    setResult(undefined)
    void readItem(home, section, item).then(setResult, () => setResult(null))
  }
  onSettled(load)
  return (
    <div class={styles.reading} data-preview={item.key}>
      <div class={styles.caption}>
        <Overview back={props.back} />
        <strong>{section === 'shifts' ? t('homeLetter') + ' ' + item.label : (item.label ?? item.title)}</strong>
        <button class={styles.toList} onClick={props.list} title={t('homeList')} aria-label={t('homeList')}>
          {icon('list')}
        </button>
        <button onClick={() => run(() => openItem(home, section, item))} title={t('homeFull')} aria-label={t('homeFull')}>
          {icon('openFile')}
        </button>
      </div>
      {section === 'ideas' && <h2>{item.title}</h2>}
      <Show when={result() === undefined}>
        <p>{t('loadingLinks')}</p>
      </Show>
      <Show when={result() === null}>
        <p role="alert">
          {t(section === 'shifts' ? 'missedShift' : 'homePreviewFailed')} <button onClick={load}>{t('homeRetry')}</button>
        </p>
      </Show>
      <Show keyed when={result()}>
        {data => {
          if (!data.text?.trim() && section === 'ideas') return null
          if (!data.text?.trim()) return <p>{t(section === 'shifts' ? 'missingNativeLetter' : 'emptyRecord')}</p>
          if (data.path && !data.path.endsWith('.md')) return <pre>{data.text}</pre>
          return article({
            ...data,
            follow: home.follow,
            openDocument: (file, anchor) => home.document(file, undefined, { anchor }),
            openCase: data.caseIds ? home.edit : undefined,
          })
        }}
      </Show>
    </div>
  )
}

function CaseBoard(props: { back: () => void; home: Home; query: string }) {
  const { home } = props
  const [filters, setFilters] = createSignal(home.board.filters)
  const items = createMemo(() => {
    const rows = home.cases() ?? []
    return props.query ? rows.filter(row => matches(caseItem(row, home.board.preferences), props.query)) : rows
  })
  return (
    <div class={styles.kanban}>
      <Overview back={props.back} />
      <Show when={home.cases() == null}>
        <div class={styles.blank}>
          <p>{t(home.cases() === null ? 'homeUnavailable' : 'loadingLinks')}</p>
          {home.cases() === null && <button onClick={home.loadCases}>{t('homeRetry')}</button>}
        </div>
      </Show>
      <Show when={home.cases() != null}>
        <Board
          {...home.board}
          page="cases"
          data={items()}
          filters={filters()}
          remember={next => {
            home.cancel()
            home.board.remember(next)
            setFilters(next)
          }}
        />
      </Show>
    </div>
  )
}

function Panel(props: {
  back: () => void
  home: Home
  section: ReadableSection
  initial?: string
  query: string
  rows?: Item[] | null
  retry: () => void
}) {
  const { home, section } = props
  const [key, setKey] = createSignal(props.initial)
  const [list, showList] = createSignal(false)
  const filtered = createMemo(() => props.rows?.filter(row => matches(row, props.query)) ?? [])
  const current = () => filtered().find(row => row.key === key()) ?? filtered()[0]
  return (
    <div class={styles.split} data-list={list() ? '' : undefined}>
      <Show when={!filtered().length}>
        <div class={styles.blank}>
          <Overview back={props.back} />
          <p>
            {t(props.rows === undefined ? 'loadingLinks' : props.rows === null ? 'homeUnavailable' : props.query ? 'homeEmpty' : 'empty')}
          </p>
          {props.rows === null && <button onClick={props.retry}>{t('homeRetry')}</button>}
        </div>
      </Show>
      <Show keyed when={current()}>
        {item => <ReadItem back={props.back} home={home} section={section} item={item} list={() => showList(true)} />}
      </Show>
      <Show when={filtered().length}>
        <Show when={list()}>
          <div class={styles.listBack}>
            <Overview back={props.back} />
          </div>
        </Show>
        <div class={styles.choices} data-list-items={section}>
          <For each={filtered()}>
            {row => (
              <button
                aria-current={current() === row ? 'true' : 'false'}
                onClick={() => {
                  home.cancel()
                  setKey(row.key)
                  home.position.item = row.key
                  showList(false)
                }}
                ref={button => {
                  if (row.key === props.initial)
                    requestAnimationFrame(() => {
                      if (button.isConnected && button.offsetParent) button.parentElement!.scrollTop = button.offsetTop - 12
                    })
                }}
              >
                <strong>
                  {row.label && <b>{row.label}</b>}
                  {row.title}
                </strong>
                {row.description && <small>{row.description}</small>}
                {row.at && Number.isFinite(Date.parse(row.at)) && (
                  <small>
                    {new Date(row.at).toLocaleString(locale(), {
                      day: 'numeric',
                      month: 'short',
                      hour: '2-digit',
                      minute: '2-digit',
                      hourCycle: 'h23',
                    })}
                  </small>
                )}
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  )
}

type Sources = Record<Section, { read: () => Item[] | null | undefined; retry: () => void }>

// The track owns horizontal movement. A panel only reads the current item,
// even when a tab click travels past several other panels.
export function browser(home: Home, query: () => string, sources: Sources) {
  const [active, setActive] = createSignal<Section | undefined>(home.resume ? home.position.section : undefined)
  const [initial, setInitial] = createSignal<string | undefined>(home.resume ? home.position.item : undefined)
  let track!: HTMLDivElement
  let tabs!: HTMLDivElement
  let returnTo: HTMLElement | undefined
  let timer: ReturnType<typeof setTimeout>
  const overview = () => !active()
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  function focusTab(page: Section, focus = true) {
    const tab = tabs.children[sections.indexOf(page)] as HTMLButtonElement
    if (focus) tab.focus({ preventScroll: true })
    tabs.scrollLeft = tab.offsetLeft - (tabs.clientWidth - tab.offsetWidth) / 2
  }
  function changeSection(page?: Section, key?: string) {
    home.position.section = page
    home.position.item = key
    setInitial(key)
    setActive(page)
  }
  if (!home.resume) changeSection()
  function back() {
    home.cancel()
    clearTimeout(timer)
    changeSection()
    requestAnimationFrame(() => returnTo?.focus({ preventScroll: true }))
  }
  function select(page: Section, key?: string) {
    if (active() === page) return back()
    home.cancel()
    const first = overview()
    if (first) returnTo = document.activeElement as HTMLElement
    clearTimeout(timer)
    changeSection(page, key)
    // Measure and snap only after the new panel is mounted and no longer inert.
    flush()
    track.scrollTo({ left: track.clientWidth * sections.indexOf(page), behavior: first || reduced.matches ? 'instant' : 'smooth' })
    requestAnimationFrame(() => {
      if (active() === page) focusTab(page)
    })
  }
  function settle() {
    clearTimeout(timer)
    timer = setTimeout(() => {
      const page = sections[Math.round(track.scrollLeft / track.clientWidth)]
      if (page && active() && active() !== page) {
        home.cancel()
        changeSection(page)
        focusTab(page, tabs.contains(document.activeElement))
      }
    }, 110)
  }
  function keys(event: KeyboardEvent) {
    const current = sections.indexOf(active()!)
    const next =
      event.key === 'ArrowRight'
        ? current + 1
        : event.key === 'ArrowLeft'
          ? current - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? sections.length - 1
              : -1
    if (!sections[next] || next === current) return
    event.preventDefault()
    select(sections[next])
  }
  onSettled(() => {
    function resize() {
      const page = active()
      if (page) track.scrollLeft = track.clientWidth * sections.indexOf(page)
    }
    const page = active()
    if (page) {
      resize()
      focusTab(page)
    }
    window.addEventListener('resize', resize)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('resize', resize)
    }
  })
  return {
    select,
    overview,
    back,
    bar: () => (
      <div
        class={styles.tabs}
        role="tablist"
        hidden={overview()}
        aria-label={t('sections')}
        ref={node => {
          tabs = node
        }}
        onKeyDown={keys}
      >
        {sections.map(page => {
          const current = () => active() === page
          const label = () => t(labels[page])
          const Drawing = drawings[page]
          return (
            <button
              id={'tab-' + page}
              role="tab"
              aria-controls={'pane-' + page}
              aria-selected={current() ? 'true' : 'false'}
              tabindex={current() ? 0 : -1}
              data-tab={page}
              onClick={() => select(page)}
            >
              <Drawing />
              <span>{label()}</span>
            </button>
          )
        })}
      </div>
    ),
    panels: () => (
      <div
        class={styles.track}
        ref={node => {
          track = node
        }}
        onScroll={settle}
        inert={overview()}
      >
        {sections.map(section => (
          <section
            id={'pane-' + section}
            role="tabpanel"
            aria-labelledby={'tab-' + section}
            inert={active() !== section}
            data-section={section}
          >
            <Show when={active() === section}>
              {section === 'cases' ? (
                <CaseBoard back={back} home={home} query={query()} />
              ) : (
                <Panel
                  back={back}
                  home={home}
                  section={section}
                  initial={initial()}
                  query={query()}
                  rows={sources[section].read()}
                  retry={sources[section].retry}
                />
              )}
            </Show>
          </section>
        ))}
      </div>
    ),
  }
}
