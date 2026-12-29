import type { JSX } from '@solidjs/web'
import { Toolbar, ToolbarButton } from '@ui-sdk/solid/toolbar'
import { createSignal, onSettled } from 'solid-js'
import { type Home, labels, type Section, sections } from './home-sections'
import { t } from './i18n'
import { icon } from './ui'
import styles from './home.module.css'

const dragThreshold = 4
const holdDelay = 220
const initialCenter = { section: 'shifts', fraction: 0.5 } as const

export function createViewport(position: Home['position'], history: Promise<unknown>) {
  let restore = true
  function resetSearch(overview: boolean) {
    restore = false
    if (overview) viewport.scrollTop = 0
  }
  const [hand, setHand] = createSignal(false)
  const [zoom, setZoom] = createSignal(100)
  let viewport!: HTMLDivElement
  let press: { id: number; x: number; y: number; timer?: number } | undefined
  let suppressClick = false
  const compact = matchMedia('(max-width: 800px), (max-height: 660px)')

  const [previous, setPrevious] = createSignal<Section>()
  const [next, setNext] = createSignal<Section>()
  const columns = () => Array.from(viewport.querySelectorAll<HTMLElement>('[data-column]'))
  function align({ section, fraction } = position.center ?? initialCenter, smooth = false) {
    const node = columns()[sections.indexOf(section)]
    if (!node) return
    const rect = node.getBoundingClientRect()
    const middle = viewport.getBoundingClientRect().left + viewport.clientWidth / 2
    if (!smooth) position.center = { section, fraction }
    viewport.scrollTo({
      left: viewport.scrollLeft + rect.left + rect.width * fraction - middle,
      behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant',
    })
  }
  function label(key?: Section) {
    return key ? t(labels[key]) : undefined
  }
  function moveTo(section?: Section) {
    if (section) align({ section, fraction: 0.5 }, true)
  }
  function center() {
    restore = false
    align(initialCenter)
    viewport.scrollTop = 0
  }
  function scale(value: number) {
    const scroll = viewport.scrollTop / zoom()
    setZoom(value)
    viewport.style.setProperty('--zoom', String(value / 100))
    align()
    viewport.scrollTop = scroll * value
  }
  function start(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0 || press) return
    suppressClick = false
    if (event.pointerType === 'touch') return
    press = { id: event.pointerId, x: event.clientX, y: event.clientY }
    // Leave short clicks with the button. Once captured, release goes to the canvas.
    if (!hand() && (event.target as Element).closest('button')) {
      viewport.dataset.holding = ''
      press.timer = window.setTimeout(grab, holdDelay)
    } else grab()
  }
  function grab() {
    if (!press) return
    if (!viewport.isConnected || viewport.inert) return stop()
    viewport.setPointerCapture(press.id)
    if (!viewport.hasPointerCapture(press.id)) return stop()
    restore = false
    window.clearTimeout(press.timer)
    press.timer = undefined
    press.x += viewport.scrollLeft
    press.y += viewport.scrollTop
    delete viewport.dataset.holding
    viewport.dataset.moving = ''
  }
  function move(event: PointerEvent) {
    if (press?.id !== event.pointerId) return
    if (!(event.buttons & 1)) return stop()
    if (press.timer !== undefined) {
      // Measure from pointerdown so slow drags count and the first movement is preserved.
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < dragThreshold) return
      grab()
      if (!press) return
    }
    viewport.scrollLeft = press.x - event.clientX
    viewport.scrollTop = press.y - event.clientY
  }
  function stop(event?: Event) {
    if (!press || (event instanceof PointerEvent && press.id !== event.pointerId)) return
    suppressClick = press.timer === undefined || event?.type !== 'pointerup'
    window.clearTimeout(press.timer)
    if (viewport.hasPointerCapture(press.id)) viewport.releasePointerCapture(press.id)
    press = undefined
    delete viewport.dataset.holding
    delete viewport.dataset.moving
  }
  // After a blur or lost capture, release can still click the original button.
  function guardClick(event: MouseEvent) {
    if (!suppressClick || !event.detail) return
    suppressClick = false
    event.preventDefault()
    event.stopPropagation()
  }

  function Viewport(props: { overview: boolean; children: JSX.Element; panels: JSX.Element }) {
    return (
      <div class={styles.stage}>
        <button
          hidden={!props.overview}
          class={styles.prev}
          aria-label={t('homePrevious')}
          title={label(previous())}
          disabled={!previous()}
          onClick={() => moveTo(previous())}
        >
          {icon('left')}
        </button>
        <button
          hidden={!props.overview}
          class={styles.next}
          aria-label={t('homeNext')}
          title={label(next())}
          disabled={!next()}
          onClick={() => moveTo(next())}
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
          onPointerUp={stop}
          onPointerCancel={stop}
          onPointerLeave={stop}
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
    function measureColumns() {
      const bounds = viewport.getBoundingClientRect()
      const middle = bounds.left + viewport.clientWidth / 2
      const items = columns().map(node => {
        const rect = node.getBoundingClientRect()
        return { section: node.dataset.column as Section, rect, distance: rect.left + rect.width / 2 - middle }
      })
      const firstVisible = items[0]!.rect.left >= bounds.left - 1 || viewport.scrollLeft <= 1
      const lastVisible =
        items.at(-1)!.rect.right <= bounds.right + 1 || viewport.scrollWidth - viewport.scrollLeft <= viewport.clientWidth + 1
      // Between columns either neighbor may be the closest, including a clipped edge.
      setPrevious(firstVisible ? undefined : items.findLast(item => item.distance < -1)?.section)
      setNext(lastVisible ? undefined : items.find(item => item.distance > 1)?.section)
      const { section, rect } = items.reduce((a, b) => (Math.abs(a.distance) < Math.abs(b.distance) ? a : b))
      if (rect.width) position.center = { section, fraction: (middle - rect.left) / rect.width }
    }
    function resize() {
      const saved = position.scroll
      if (compact.matches) setHand(false)
      scale(compact.matches ? 100 : zoom())
      viewport.scrollTop = (saved * zoom()) / 100
      measureColumns()
    }
    align()
    measureColumns()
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
    let previousLeft = viewport.scrollLeft
    const remember = () => {
      position.scroll = (viewport.scrollTop * 100) / zoom()
      if (previousLeft === viewport.scrollLeft) return
      previousLeft = viewport.scrollLeft
      measureColumns()
    }
    viewport.addEventListener('scroll', remember)
    viewport.addEventListener('click', guardClick, true)
    const observer = new ResizeObserver(measureColumns)
    observer.observe(viewport.firstElementChild!)
    window.addEventListener('resize', resize)
    window.addEventListener('blur', stop)
    return () => {
      stop()
      window.removeEventListener('blur', stop)
      viewport.removeEventListener('click', guardClick, true)
      viewport.removeEventListener('scroll', remember)
      observer.disconnect()
      window.removeEventListener('resize', resize)
    }
  })

  return { Viewport, zoom, resetSearch }
}
