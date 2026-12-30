import { createEffect, createMemo, createSignal, flush, onSettled, Show } from 'solid-js'
import { Board } from './board'
import { article } from './components/reader'
import { WindowedList } from './components/windowed-list'
import { SectionLabel, ShiftTime } from './home-art'
import {
  caseItem,
  type Home,
  type Item,
  matches,
  openItem,
  type Preview,
  type ReadableSection,
  readItem,
  type Scope,
  type Section,
  sections,
  type Sources,
} from './home-sections'
import { t } from './i18n'
import { Origin, Review, Scopes, Skill, Totals } from './retro'
import { icon, run } from './ui'
import { canvasReturn } from './view-header'
import styles from './home.module.css'

function Overview(props: { back: () => void }) {
  return canvasReturn(props.back, true)
}

function ReadItem(props: {
  reload: () => void
  active: boolean
  back: () => void
  home: Home
  section: ReadableSection
  item: Item
  list: () => void
}) {
  const { item, section, home } = props
  const [result, setResult] = createSignal<Preview | null>()
  function load() {
    setResult(undefined)
    void readItem(home, section, item).then(setResult, () => setResult(null))
  }
  // While swiping, show the adjacent list and its local caption. Only a
  // settled selection may issue a document or letter request.
  createEffect(
    () => props.active,
    active => {
      if (active) load()
    },
  )
  return (
    <div class={styles.reading} data-preview={item.key}>
      <div class={styles.caption}>
        <Overview back={props.back} />
        <strong>{section === 'shifts' ? t('homeLetter') + ' ' + item.label : (item.label ?? item.title)}</strong>
        <button class={styles.toList} onClick={props.list} title={t('homeList')} aria-label={t('homeList')}>
          {icon('list')}
        </button>
        <Show when={!item.skill}>
          <button onClick={() => run(() => openItem(home, section, item))} title={t('homeFull')} aria-label={t('homeFull')}>
            {icon('openFile')}
          </button>
        </Show>
      </div>
      <Show keyed when={result()}>
        {data => (section === 'shifts' ? <Review stats={data.activity} /> : data.skill && <Origin row={data.skill} />)}
      </Show>
      {section === 'ideas' && <h2>{item.title}</h2>}
      <Show when={result() === undefined}>
        <p>{props.active ? t('loadingLinks') : item.description || item.title}</p>
      </Show>
      <Show when={result() === null}>
        <p role="alert">
          {t(section === 'shifts' ? 'missedShift' : 'homePreviewFailed')}{' '}
          <button onClick={item.skill ? props.reload : load}>{t('homeRetry')}</button>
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
    <div class="canvas-board" data-row-scroll="">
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
  active: boolean
  back: () => void
  home: Home
  section: ReadableSection
  initial?: string
  query: string
  rows?: Item[] | null
  scope: Scope | undefined
  retry: () => void
}) {
  const { home, section } = props
  const [key, setKey] = createSignal(props.initial)
  const [list, showList] = createSignal(false)
  const filtered = () => props.rows ?? []
  const current = () => filtered().find(row => row.key === key()) ?? filtered()[0]
  return (
    <div class={styles.split} data-list={list() ? '' : undefined}>
      <Show when={!filtered().length}>
        <div class={styles.blank}>
          <Overview back={props.back} />
          {props.scope && <Scopes scope={props.scope} />}
          <Show when={!props.scope?.failed()}>
            <p>
              {t(
                props.rows === undefined
                  ? 'loadingLinks'
                  : props.rows === null
                    ? 'homeUnavailable'
                    : props.query
                      ? 'homeEmpty'
                      : props.scope?.only()
                        ? 'homeNoSkills'
                        : 'empty',
              )}
            </p>
            {props.rows === null && <button onClick={props.retry}>{t('homeRetry')}</button>}
          </Show>
        </div>
      </Show>
      <Show keyed when={current()}>
        {item => (
          <ReadItem
            reload={props.retry}
            active={props.active}
            back={props.back}
            home={home}
            section={section}
            item={item}
            list={() => showList(true)}
          />
        )}
      </Show>
      <Show when={filtered().length}>
        <Show when={list()}>
          <div class={styles.listBack}>
            <Overview back={props.back} />
          </div>
        </Show>
        <div class={styles.choices} data-list-items={section} data-row-scroll="">
          {props.scope && <Scopes scope={props.scope} />}
          <WindowedList each={filtered()} key={row => row.key} estimate={section === 'shifts' ? 162 : 104} initial={props.initial}>
            {row => (
              <button
                aria-current={current() === row ? 'true' : 'false'}
                onClick={() => {
                  home.cancel()
                  setKey(row.key)
                  home.position.item = row.key
                  showList(false)
                }}
              >
                <strong>
                  {row.label && <b>{row.label}</b>}
                  {row.title}
                  {row.skill && row.review && <span class={styles.review}>{t('sizeReview')}</span>}
                </strong>
                {row.skill && <Skill row={row.skill} />}
                {row.description && <small>{row.description}</small>}
                {row.at && (
                  <small>
                    <ShiftTime at={row.at} />
                  </small>
                )}
                {section === 'shifts' && <Totals stats={row.stats} />}
              </button>
            )}
          </WindowedList>
        </div>
      </Show>
    </div>
  )
}

// The track owns horizontal movement. A panel only reads the current item,
// even when a tab click travels past several other panels.
export function browser(home: Home, query: () => string, sources: Sources) {
  const [active, setActive] = createSignal<Section | undefined>(home.resume ? home.position.section : undefined)
  const [initial, setInitial] = createSignal<string | undefined>(home.resume ? home.position.item : undefined)
  let track!: HTMLDivElement
  let tabs!: HTMLDivElement
  let returnTo: HTMLElement | undefined
  const [crossing, setCrossing] = createSignal<Section[]>([])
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
    setCrossing([])
    changeSection()
    requestAnimationFrame(() => returnTo?.focus({ preventScroll: true }))
  }
  function select(page: Section, key?: string) {
    if (active() === page) return back()
    home.cancel()
    const previous = active()
    if (!previous) returnTo = document.activeElement as HTMLElement
    setCrossing([])
    changeSection(page, key)
    flush()
    const index = sections.indexOf(page)
    // Move straight to the requested page. Scrolling through unmounted pages
    // would display an empty track and load unrelated records.
    track.scrollTo({ left: track.clientWidth * index, behavior: 'instant' })
    if (previous && !reduced.matches) {
      const direction = Math.sign(index - sections.indexOf(previous))
      track.children[index]?.firstElementChild?.animate([{ translate: direction * 48 + 'px 0' }, { translate: '0 0' }], {
        duration: 180,
        easing: 'ease-out',
      })
    }
    requestAnimationFrame(() => {
      if (active() === page) focusTab(page)
    })
  }
  function settle() {
    setCrossing([])
    const page = sections[Math.round(track.scrollLeft / track.clientWidth)]
    if (!page || !active() || active() === page) return
    home.cancel()
    changeSection(page)
    focusTab(page, tabs.contains(document.activeElement))
  }
  function swipe() {
    if (!active() || !track.clientWidth) return
    const offset = track.scrollLeft / track.clientWidth
    const left = Math.floor(offset)
    if (!('onscrollend' in document.documentElement) && Math.abs(offset - Math.round(offset)) * track.clientWidth < 1) {
      settle()
      return
    }
    const pages = sections.slice(Math.max(0, left), Math.ceil(offset) + 1)
    setCrossing(pages.filter(page => page !== active()))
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
    track.addEventListener('scrollend', settle)
    window.addEventListener('resize', resize)
    return () => {
      track.removeEventListener('scrollend', settle)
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
              <SectionLabel section={page} />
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
        onScroll={swipe}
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
            <Show when={active() === section || crossing().includes(section)}>
              {section === 'cases' ? (
                <CaseBoard back={back} home={home} query={query()} />
              ) : (
                <Panel
                  active={active() === section}
                  back={back}
                  home={home}
                  section={section}
                  initial={active() === section ? initial() : undefined}
                  query={query()}
                  rows={sources[section].read()}
                  scope={sources[section].scope}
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
