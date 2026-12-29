import { render } from '@solidjs/web'
import { createMemo, createSignal, For, onSettled, Show } from 'solid-js'
import { shiftLabel } from '../../core/src/layout'
import { shiftMetadata } from '../../core/src/shift/about'
import { Change, Folder, Pencil } from './home-art'
import { locale, t } from './i18n'
import { icon, run } from './ui'
import styles from './home.module.css'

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
interface Home {
  unavailable: boolean
  position: { query: string; scroll: number }
  documents: Row[]
  notes: Row[]
  history: Promise<Snapshot[]>
  open: (path: string) => Promise<void>
  shift: (id: string) => Promise<void>
  show: (page: 'map' | 'history' | 'home') => Promise<void>
  dismissMenu: () => void
}

function entry(row: Row) {
  const search = row.line.toLowerCase()
  if (!row.label) {
    const description = row.line.slice(row.path.length + 4).replace(/^ — /, '')
    return { ...row, title: row.path, description, search, review: false }
  }
  const caption = row.line.slice(row.label.length + 3)
  const review = caption.startsWith('· review ')
  const [title, ...detail] = caption.replace(/^· review /, '').split(' — ')
  return { ...row, title: title || row.label, description: detail.join(' — '), search, review }
}

function Index(props: { home: Home; note?: boolean; query: string }) {
  const rows = (props.note ? props.home.notes : props.home.documents).map(entry)
  const matches = createMemo(() => rows.filter(row => row.search.includes(props.query)))
  const title = () => t(props.note ? 'annotations' : 'homeFiles')
  return (
    <section class={styles.index} data-column={props.note ? 'notes' : 'files'} aria-label={title()}>
      <div class={styles.heading}>
        {props.note ? <Pencil /> : <Folder />}
        <h2>{title()}</h2>
        <span>{matches().length}</span>
        {!props.note && (
          <button title={t('projectMap')} aria-label={t('projectMap')} onClick={() => run(() => props.home.show('map'))}>
            {icon('openFile')}
          </button>
        )}
      </div>
      <Show when={!props.home.unavailable} fallback={<p>{t('homeNoIndex')}</p>}>
        <For each={matches()}>
          {row => (
            <button class={styles.row} onClick={() => run(() => props.home.open(row.path))}>
              {row.label ? <b>{row.label}</b> : icon('file')}
              <span>
                <strong>{row.title}</strong>
                {row.review && <span class={styles.review}>{t('sizeReview')}</span>}
                {row.description && <small>{row.description}</small>}
              </span>
            </button>
          )}
        </For>
        <Show when={!matches().length}>
          <p>{t(props.query ? 'homeEmpty' : props.note ? 'homeNoNotes' : 'homeNoFiles')}</p>
        </Show>
      </Show>
    </section>
  )
}

function summary(row: Snapshot) {
  const metadata = shiftMetadata(row.about)
  const label = shiftLabel(row.id)
  const at = metadata.get('at')
  const message = metadata.get('description') || (row.about.startsWith('---') ? '' : row.about)
  const status = row.state && row.state !== 'complete' ? metadata.get('result') || row.state : undefined
  return { id: row.id, label, message, at, status, search: (label + ' ' + message).toLowerCase() }
}

function Timeline(props: { home: Home; query: string }) {
  const [rows, setRows] = createSignal<ReturnType<typeof summary>[] | null>()
  void props.home.history.then(
    list => setRows(list.toReversed().map(summary)),
    () => setRows(null),
  )
  const matches = createMemo(() => rows()?.filter(row => row.search.includes(props.query)) ?? [])
  return (
    <section class={styles.timeline} data-column="shifts" aria-label={t('history')}>
      <div class={styles.heading}>
        <Change />
        <h2>
          <button onClick={() => run(() => props.home.show('history'))}>
            {t('history')}
            {icon('openFile')}
          </button>
        </h2>
      </div>
      <For each={matches()}>
        {row => (
          <button class={styles.message} onClick={() => run(() => props.home.shift(row.id))}>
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
            {row.message}
            {row.status && <small class={styles.status}>{row.status}</small>}
          </button>
        )}
      </For>
      <Show when={rows() !== undefined && !matches().length}>
        <p>{t(rows() === null ? 'homeNoHistory' : props.query ? 'homeEmpty' : 'homeNoShifts')}</p>
      </Show>
    </section>
  )
}

export function renderHome(content: HTMLElement, home: Home) {
  return render(() => {
    const [query, changeQuery] = createSignal(home.position.query)
    let restore = true
    function setQuery(value: string) {
      restore = false
      home.position.query = value
      center()
      changeQuery(value)
    }
    const search = () => query().trim().toLowerCase()
    const [hand, setHand] = createSignal(false)
    const [zoom, setZoom] = createSignal(100)
    let viewport!: HTMLDivElement
    let field!: HTMLInputElement
    let drag: { id: number; x: number; y: number } | undefined
    const compact = matchMedia('(max-width: 800px), (max-height: 660px)')
    function jump(column: string) {
      restore = false
      const section = viewport.querySelector<HTMLElement>('[data-column="' + column + '"]')
      if (!section) return
      section.tabIndex = -1
      section.focus({ preventScroll: true })
      viewport.scrollTop += section.getBoundingClientRect().top - viewport.getBoundingClientRect().top
    }
    function center() {
      if (compact.matches) {
        viewport.scrollTo(0, 0)
        return
      }
      viewport.scrollLeft = (viewport.scrollWidth - viewport.clientWidth) / 2
      viewport.scrollTop = 0
    }
    function scale(value: number) {
      const scroll = viewport.scrollTop / zoom()
      setZoom(value)
      viewport.style.setProperty('--zoom', String(value / 100))
      center()
      if (!compact.matches) viewport.scrollTop += scroll * value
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
      <div class={styles.canvas} data-canvas="">
        <div class={styles.backdrop} onClick={home.dismissMenu} />
        <div class={styles.controlBar}>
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
          <div class={styles.tools}>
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
        <div class={styles.jumps}>
          <button onClick={() => jump('files')}>{t('homeFiles')}</button>
          <button onClick={() => jump('shifts')}>{t('history')}</button>
          <button onClick={() => jump('notes')}>{t('annotations')}</button>
        </div>
        <Show when={home.unavailable}>
          <button class={styles.retry} onClick={() => run(() => home.show('home'))}>
            {t('homeNoIndex')} {t('homeRetry')}
          </button>
        </Show>
        <div
          class={styles.viewport}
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
              <Index home={home} query={search()} />
              <Timeline home={home} query={search()} />
              <Index note home={home} query={search()} />
            </div>
          </div>
        </div>
      </div>
    )
    onSettled(() => {
      function resize() {
        const saved = home.position.scroll
        if (compact.matches) setHand(false)
        scale(compact.matches ? 100 : zoom())
        viewport.scrollTop = (saved * zoom()) / 100
      }
      center()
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
      const remember = () => {
        home.position.scroll = (viewport.scrollTop * 100) / zoom()
      }
      viewport.addEventListener('scroll', remember)
      window.addEventListener('resize', resize)
      return () => {
        viewport.removeEventListener('scroll', remember)
        window.removeEventListener('resize', resize)
      }
    })
    return view
  }, content)
}
