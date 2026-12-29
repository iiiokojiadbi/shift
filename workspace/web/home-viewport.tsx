import type { JSX } from '@solidjs/web'
import { Toolbar, ToolbarButton } from '@ui-sdk/solid/toolbar'
import { createSignal, onSettled } from 'solid-js'
import { type Home, labels, type Section, sections } from './home-sections'
import { t } from './i18n'
import { icon } from './ui'
import styles from './home.module.css'

export function createViewport(position: Home['position'], history: Promise<unknown>) {
  let restore = true
  function resetSearch(overview: boolean) {
    restore = false
    if (overview) viewport.scrollTop = 0
  }
  const [hand, setHand] = createSignal(false)
  const [zoom, setZoom] = createSignal(100)
  let viewport!: HTMLDivElement
  let drag: { id: number; x: number; y: number } | undefined
  const compact = matchMedia('(max-width: 800px), (max-height: 660px)')

  const [middle, setMiddle] = createSignal<Section>(position.center ?? 'shifts')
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

  function Viewport(props: { overview: boolean; children: JSX.Element; panels: JSX.Element }) {
    return (
      <div class={styles.stage}>
        <button
          hidden={!props.overview}
          class={styles.prev}
          aria-label={t('homePrevious')}
          title={neighbor(-1)}
          disabled={atStart()}
          onClick={() => moveBy(-1)}
        >
          {icon('left')}
        </button>
        <button
          hidden={!props.overview}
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
          data-row-scroll=""
          inert={!props.overview}
          ref={node => {
            viewport = node
          }}
          data-hand={hand() ? '' : undefined}
          onPointerDown={start}
          onPointerMove={move}
          onLostPointerCapture={stop}
        >
          <div class={styles.space}>
            <div class={styles.scene}>{props.children}</div>
          </div>
        </div>
        {props.panels}
        <Toolbar aria-label={t('homeTools')} class={styles.tools} hidden={!props.overview}>
          <ToolbarButton
            title={t('homeSelect')}
            aria-label={t('homeSelect')}
            aria-pressed={hand() ? 'false' : 'true'}
            onClick={() => setHand(false)}
          >
            {icon('pointer')}
          </ToolbarButton>
          <ToolbarButton
            title={t('homePan')}
            aria-label={t('homePan')}
            aria-pressed={hand() ? 'true' : 'false'}
            onClick={() => setHand(true)}
          >
            {icon('hand')}
          </ToolbarButton>
          <ToolbarButton title={t('homeOut')} aria-label={t('homeOut')} disabled={zoom() <= 60} onClick={() => scale(zoom() - 20)}>
            {icon('minus')}
          </ToolbarButton>
          <ToolbarButton title={t('homeReset')} aria-label={t('homeReset')} onClick={() => scale(100)}>
            {zoom()}%
          </ToolbarButton>
          <ToolbarButton title={t('homeIn')} aria-label={t('homeIn')} disabled={zoom() >= 180} onClick={() => scale(zoom() + 20)}>
            {icon('plus')}
          </ToolbarButton>
          <ToolbarButton title={t('homeCenter')} aria-label={t('homeCenter')} onClick={center}>
            {icon('center')}
          </ToolbarButton>
        </Toolbar>
      </div>
    )
  }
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
      const saved = position.scroll
      if (compact.matches) setHand(false)
      scale(compact.matches ? 100 : zoom())
      viewport.scrollTop = (saved * zoom()) / 100
      edges()
    }
    align(middle())
    edges()
    const { scroll } = position
    viewport.scrollTop = scroll
    // The timeline loads separately. A short map can clamp the restored offset
    // until those rows exist. Never take over a new search or scroll.
    const clamped = viewport.scrollTop
    if (clamped < scroll) {
      void history.then(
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
      position.scroll = (viewport.scrollTop * 100) / zoom()
      if (previousLeft === viewport.scrollLeft) return
      previousLeft = viewport.scrollLeft
      edges()
      const nearest = columns().reduce((a, b) => (Math.abs(offset(a)) < Math.abs(offset(b)) ? a : b))
      position.center = nearest.dataset.column as Section
      setMiddle(position.center)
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

  return { Viewport, zoom, resetSearch }
}
