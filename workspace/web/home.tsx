import { render } from '@solidjs/web'
import { createMemo, createSignal, For, onSettled, Show } from 'solid-js'
import { browser, drawings } from './home-browser'
import { caseItem, type Home, type Item, labels, loadSection, matches, type Section, sections } from './home-sections'
import { locale, t } from './i18n'
import { api, icon, run } from './ui'
import styles from './home.module.css'

type Choose = (section: Section, key?: string) => void

function source(home: Home, section: Section) {
  if (section === 'cases') {
    const read = createMemo(() => {
      const rows = home.cases()
      return rows ? rows.toReversed().map(row => caseItem(row, home.board.preferences)) : rows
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

function Column(props: { section: Section; home: Home; source: ReturnType<typeof source>; select: Choose; query: string }) {
  const { section, home, source } = props
  const Drawing = drawings[section]
  const title = () => t(labels[section])
  const filtered = createMemo(() => source.read()?.filter(item => matches(item, props.query)) ?? [])
  const page = { files: 'map', shifts: 'history', cases: null, ideas: 'ideas', decisions: 'decisions', notes: null } as const
  const target = page[section]
  const action = () => t(section === 'files' ? 'projectMap' : labels[section])
  const empty = () =>
    t(
      props.query
        ? 'homeEmpty'
        : section === 'shifts'
          ? 'homeNoShifts'
          : section === 'files'
            ? 'homeNoFiles'
            : section === 'notes'
              ? 'homeNoNotes'
              : 'empty',
    )
  return (
    <section class={styles.index} data-column={section} aria-label={title()}>
      <div class={styles.heading}>
        <h2>
          <button onClick={() => props.select(section)}>
            <Drawing />
            <span>{title()}</span>
          </button>
        </h2>
        <span>{filtered().length}</span>
        {target && (
          <button title={action()} aria-label={action()} onClick={() => run(() => home.show(target))}>
            {icon('openFile')}
          </button>
        )}
      </div>
      <Show when={!filtered().length}>
        <p>{source.read() === undefined ? t('loadingLinks') : source.read() === null ? t('homeUnavailable') : empty()}</p>
      </Show>
      <For each={filtered()}>
        {row => (
          <button
            class={section === 'shifts' ? styles.message : styles.row}
            onClick={() => (section === 'cases' ? run(() => home.edit(row.key)) : props.select(section, row.key))}
          >
            {section === 'shifts' ? (
              <span class={styles.messageBody}>
                <span>
                  <strong>{row.label}</strong>
                  {row.at && Number.isFinite(Date.parse(row.at)) && (
                    <time datetime={row.at}>
                      {new Date(row.at).toLocaleString(locale(), {
                        day: 'numeric',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                        hourCycle: 'h23',
                      })}
                    </time>
                  )}
                </span>
                {row.title}
                {row.status && <small class={styles.status}>{row.status}</small>}
              </span>
            ) : (
              <>
                {row.label ? <b>{row.label}</b> : icon(section === 'files' ? 'file' : section === 'ideas' ? 'ideas' : 'shield')}
                <span>
                  <strong>{row.title}</strong>
                  {row.review && <span class={styles.review}>{t('sizeReview')}</span>}
                  {row.description && <small>{row.description}</small>}
                </span>
              </>
            )}
          </button>
        )}
      </For>
    </section>
  )
}

export function renderHome(content: HTMLElement, home: Home) {
  return render(() => {
    const [query, changeQuery] = createSignal(home.position.query)
    let restore = true
    function setQuery(value: string) {
      home.cancel()
      restore = false
      home.position.query = value
      if (tabs.overview()) viewport.scrollTop = 0
      changeQuery(value)
    }
    const search = () => query().trim().toLowerCase()
    const sources = Object.fromEntries(sections.map(key => [key, source(home, key)])) as Record<Section, ReturnType<typeof source>>
    const tabs = browser(home, search, sources)
    const [hand, setHand] = createSignal(false)
    const [zoom, setZoom] = createSignal(100)
    let viewport!: HTMLDivElement
    let field!: HTMLInputElement
    let drag: { id: number; x: number; y: number } | undefined
    const compact = matchMedia('(max-width: 800px), (max-height: 660px)')

    const [middle, setMiddle] = createSignal<Section>(home.position.center ?? 'shifts')
    const [atStart, setStart] = createSignal(false)
    const [atEnd, setEnd] = createSignal(false)
    const columns = () => Array.from(viewport.querySelectorAll<HTMLElement>('[data-column]'))
    function offset(node: HTMLElement) {
      const rect = node.getBoundingClientRect()
      return rect.left + rect.width / 2 - viewport.getBoundingClientRect().left - viewport.clientWidth / 2
    }
    function align(section: Section, smooth = false) {
      const node = columns()[sections.indexOf(section)]
      if (!node) return
      if (!smooth) setMiddle(section)
      viewport.scrollTo({
        left: viewport.scrollLeft + offset(node),
        behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant',
      })
    }
    function neighbor(delta: number) {
      const key = sections[sections.indexOf(middle()) + delta]
      return key ? t(labels[key]) : undefined
    }
    function moveBy(delta: number) {
      const key = sections[sections.indexOf(middle()) + delta]
      if (key) align(key, true)
    }
    function center() {
      restore = false
      align('shifts')
      viewport.scrollTop = 0
    }
    function scale(value: number) {
      const scroll = viewport.scrollTop / zoom()
      setZoom(value)
      viewport.style.setProperty('--zoom', String(value / 100))
      align(middle())
      viewport.scrollTop = scroll * value
    }
    function start(event: PointerEvent) {
      if (
        compact.matches ||
        event.pointerType === 'touch' ||
        event.button !== 0 ||
        drag ||
        (!hand() && (event.target as Element).closest('button'))
      )
        return
      restore = false
      drag = { id: event.pointerId, x: event.clientX + viewport.scrollLeft, y: event.clientY + viewport.scrollTop }
      viewport.setPointerCapture(event.pointerId)
      viewport.dataset.moving = ''
    }
    function move(event: PointerEvent) {
      if (drag?.id !== event.pointerId) return
      viewport.scrollLeft = drag.x - event.clientX
      viewport.scrollTop = drag.y - event.clientY
    }
    function stop() {
      drag = undefined
      delete viewport.dataset.moving
    }
    const view = (
      <div
        class={styles.canvas}
        data-canvas=""
        data-mode={tabs.overview() ? 'overview' : 'section'}
        onKeyDown={event => {
          if (event.key === 'Escape' && !tabs.overview() && !event.defaultPrevented && !document.body.classList.contains('expanded')) {
            event.preventDefault()
            tabs.back()
          }
        }}
      >
        <div class={styles.backdrop} onClick={home.dismissMenu} />
        <div class={styles.controlBar}>
          <button hidden={tabs.overview()} class="back" onClick={tabs.back}>
            {icon('left')}
            {t('homeOverview')}
          </button>
          <div class={styles.find}>
            {icon('search')}
            <input
              ref={node => {
                field = node
              }}
              type="search"
              placeholder={t('homeSearch')}
              aria-label={t('homeSearch')}
              value={query()}
              onInput={event => setQuery(event.currentTarget.value)}
            />
            <Show when={query()}>
              <button
                aria-label={t('homeClear')}
                onClick={() => {
                  setQuery('')
                  field.focus()
                }}
              >
                {icon('close')}
              </button>
            </Show>
          </div>
          <div class={styles.tools} hidden={!tabs.overview()}>
            <button
              title={t('homeSelect')}
              aria-label={t('homeSelect')}
              aria-pressed={hand() ? 'false' : 'true'}
              onClick={() => setHand(false)}
            >
              {icon('pointer')}
            </button>
            <button title={t('homePan')} aria-label={t('homePan')} aria-pressed={hand() ? 'true' : 'false'} onClick={() => setHand(true)}>
              {icon('hand')}
            </button>
            <button title={t('homeOut')} aria-label={t('homeOut')} disabled={zoom() <= 60} onClick={() => scale(zoom() - 20)}>
              {icon('minus')}
            </button>
            <button title={t('homeReset')} aria-label={t('homeReset')} onClick={() => scale(100)}>
              {zoom()}%
            </button>
            <button title={t('homeIn')} aria-label={t('homeIn')} disabled={zoom() >= 180} onClick={() => scale(zoom() + 20)}>
              {icon('plus')}
            </button>
            <button
              title={t('homeCenter')}
              aria-label={t('homeCenter')}
              onClick={() => {
                restore = false
                center()
              }}
            >
              {icon('center')}
            </button>
          </div>
        </div>
        {tabs.bar()}
        <Show when={home.unavailable}>
          <button class={styles.retry} onClick={() => run(() => home.show('home'))}>
            {t('homeNoIndex')} {t('homeRetry')}
          </button>
        </Show>
        <div class={styles.stage}>
          <button
            hidden={!tabs.overview()}
            class={styles.prev}
            aria-label={t('homePrevious')}
            title={neighbor(-1)}
            disabled={atStart()}
            onClick={() => moveBy(-1)}
          >
            {icon('left')}
          </button>
          <button
            hidden={!tabs.overview()}
            class={styles.next}
            aria-label={t('homeNext')}
            title={neighbor(1)}
            disabled={atEnd()}
            onClick={() => moveBy(1)}
          >
            {icon('right')}
          </button>
          <div
            class={styles.viewport}
            inert={!tabs.overview()}
            ref={node => {
              viewport = node
            }}
            data-hand={hand() ? '' : undefined}
            onPointerDown={start}
            onPointerMove={move}
            onLostPointerCapture={stop}
          >
            <div class={styles.space}>
              <div class={styles.scene}>
                {sections.map(section => (
                  <Column section={section} select={tabs.select} home={home} source={sources[section]} query={search()} />
                ))}
              </div>
            </div>
          </div>
          {tabs.panels()}
        </div>
      </div>
    )
    onSettled(() => {
      function edges() {
        const items = columns()
        const bounds = viewport.getBoundingClientRect()
        setStart(items[0]!.getBoundingClientRect().left >= bounds.left - 1 || viewport.scrollLeft <= 1)
        setEnd(
          items.at(-1)!.getBoundingClientRect().right <= bounds.right + 1 ||
            viewport.scrollWidth - viewport.scrollLeft <= viewport.clientWidth + 1,
        )
      }
      function resize() {
        const saved = home.position.scroll
        if (compact.matches) setHand(false)
        scale(compact.matches ? 100 : zoom())
        viewport.scrollTop = (saved * zoom()) / 100
        edges()
      }
      align(middle())
      edges()
      const { scroll } = home.position
      viewport.scrollTop = scroll
      // The timeline loads separately. A short map can clamp the restored offset
      // until those rows exist. Never take over a new search or scroll.
      const clamped = viewport.scrollTop
      if (clamped < scroll) {
        void home.history.then(
          () => {
            requestAnimationFrame(() => {
              if (restore && viewport.isConnected && viewport.scrollTop === clamped) viewport.scrollTop = scroll
            })
          },
          () => {},
        )
      }
      let previousLeft = -1
      const remember = () => {
        home.position.scroll = (viewport.scrollTop * 100) / zoom()
        if (previousLeft === viewport.scrollLeft) return
        previousLeft = viewport.scrollLeft
        edges()
        const nearest = columns().reduce((a, b) => (Math.abs(offset(a)) < Math.abs(offset(b)) ? a : b))
        home.position.center = nearest.dataset.column as Section
        setMiddle(home.position.center)
      }
      viewport.addEventListener('scroll', remember)
      const observer = new ResizeObserver(edges)
      observer.observe(viewport.firstElementChild!)
      window.addEventListener('resize', resize)
      return () => {
        viewport.removeEventListener('scroll', remember)
        observer.disconnect()
        window.removeEventListener('resize', resize)
      }
    })
    return view
  }, content)
}
