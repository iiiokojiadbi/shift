import { type JSX } from '@solidjs/web'
import {
  defaultRangeExtractor,
  elementScroll,
  observeElementOffset,
  observeElementRect,
  type VirtualItem,
  Virtualizer,
} from '@tanstack/virtual-core'
import { createEffect, createSignal, For, onSettled } from 'solid-js'
import styles from './windowed-list.module.css'

export interface ListMeasurements {
  items?: VirtualItem<string>[]
  zoom?: number
}

const windowLimit = 50

interface ListProps<T> {
  each: T[]
  key: (item: T) => string
  estimate: number
  memory?: ListMeasurements
  initial?: string
  zoom?: number
  fallback?: JSX.Element
  children: (item: T) => JSX.Element
}

// Keep native tab order and browser find on short lists. For long lists the
// query still runs on the whole collection, before choosing the visible rows.
export function WindowedList<T>(props: ListProps<T>) {
  const memory = props.memory ?? {}
  const long = props.each.length > windowLimit
  let dragged: T | undefined
  let root!: HTMLDivElement
  let focused: T | undefined
  let extendFocus: (() => void) | undefined
  let initial = props.initial
  const [frame, setFrame] = createSignal({
    height: long ? props.each.length * props.estimate : 0,
    items: long ? [] : props.each,
    indices: [] as number[],
    offsets: [] as number[],
  })
  const [geometry, setGeometry] = createSignal<{ viewport: HTMLElement; width: number; margin: number }>()
  onSettled(() => {
    const container = root.closest<HTMLElement>('[data-row-scroll]')!
    const outer = container.parentElement?.closest<HTMLElement>('[data-row-scroll]')
    // On a phone the board scrolls as a whole. A column can move when a
    // preceding column grows, even when the viewport itself does not resize.
    const group = container.closest('[data-row-group]')
    let end: { element: HTMLElement; top: number; rows: T[] } | undefined
    function rememberEnd(event: Event) {
      const element = event.currentTarget as HTMLElement
      const top = element.scrollTop
      end =
        frame().height && top > 0 && element.scrollHeight - element.clientHeight - top < 2 ? { element, top, rows: props.each } : undefined
    }
    const resize = () => {
      const width = root.clientWidth
      if (!width) return
      const viewport = outer && getComputedStyle(container).overflowY === 'visible' ? outer : container
      // Measuring the final rows can extend the list after the reader reached
      // its end. Follow only while the reader has not moved away.
      if (end?.element === viewport && end.rows === props.each && end.top <= viewport.scrollTop) {
        viewport.scrollTop = viewport.scrollHeight
        end.top = viewport.scrollTop
      }
      const margin = Math.round(root.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop)
      setGeometry(prev =>
        prev?.width === width && prev.viewport === viewport && Math.abs(prev.margin - margin) <= 1 ? prev : { viewport, width, margin },
      )
    }
    const observer = new ResizeObserver(resize)
    observer.observe(root)
    if (group) observer.observe(group)
    container.addEventListener('scroll', rememberEnd)
    outer?.addEventListener('scroll', rememberEnd)
    window.addEventListener('resize', resize)
    resize()
    return () => {
      observer.disconnect()
      container.removeEventListener('scroll', rememberEnd)
      outer?.removeEventListener('scroll', rememberEnd)
      window.removeEventListener('resize', resize)
    }
  })
  createEffect(
    () => ({ rows: props.each, layout: geometry(), zoom: (props.zoom ?? 100) / 100 }),
    ({ rows, layout, zoom }) => {
      if (rows.length <= windowLimit) {
        setFrame({ height: 0, items: rows, indices: [], offsets: [] })
        if (layout && initial !== undefined) {
          const index = rows.findIndex(row => props.key(row) === initial)
          if (index >= 0 && root.children[index]) layout.viewport.scrollTop = (root.children[index] as HTMLElement).offsetTop - 12
          initial = undefined
        }
        return
      }
      if (!layout) return
      const { viewport, margin } = layout
      const shared = root.parentElement !== viewport
      // If a live update takes a short column over the threshold, the
      // previous rows still have their actual positions in normal flow.
      const previous = frame()
      if (!previous.height && previous.items.length && root.clientWidth) {
        memory.zoom = zoom
        memory.items = previous.items.map((row, index) => {
          const node = root.children[index] as HTMLElement
          const size = node.getBoundingClientRect().height
          const start = node.offsetTop * zoom
          return { index, key: props.key(row), start, size, end: start + size, lane: 0 }
        })
      }
      // All columns read the same physical scroll offset. Only a list that
      // owns its scrollbar may correct it after measuring a row.
      const list = new Virtualizer<HTMLElement, HTMLDivElement, string>({
        count: rows.length,
        // The canvas saves the shared offset at 100%. Restore the matching
        // row measurements at the new scale, including after a full view.
        initialMeasurementsCache: memory.items?.map(item => ({ ...item, size: (item.size * zoom) / (memory.zoom ?? 1) })),
        getScrollElement: () => viewport,
        getItemKey: index => props.key(rows[index]!),
        estimateSize: () => props.estimate * zoom,
        measureElement: node => node.getBoundingClientRect().height || props.estimate * zoom,
        observeElementOffset,
        observeElementRect,
        scrollToFn: elementScroll,
        scrollMargin: margin,
        overscan: 5,
        rangeExtractor: range => {
          const result = defaultRangeExtractor(range)
          if (dragged !== undefined) {
            const card = rows.indexOf(dragged)
            if (card >= 0 && !result.includes(card)) result.push(card)
          }
          const index = focused === undefined ? -1 : rows.indexOf(focused)
          // Keep focus and the next Tab stop even when the mouse scrolls away.
          for (const n of index === -1 ? [] : [index - 1, index, index + 1]) {
            if (n < 0 || n >= rows.length) continue
            if (!result.includes(n)) result.push(n)
          }
          return result.sort((a, b) => a - b)
        },
        onChange: redraw,
      })
      if (shared) list.shouldAdjustScrollPositionOnItemSizeChange = () => false
      // Rapid keyboard input can reach the end of the rendered range before
      // the browser delivers its next scroll event.
      const extract = list.options.rangeExtractor
      extendFocus = () => {
        list.setOptions({ ...list.options, rangeExtractor: range => extract(range) })
        redraw()
      }
      // Moving a focused row with moveBefore can make the browser scroll
      // back to it. Preserve the reader's position for that DOM move only.
      let anchor: { row: Element; top: number; left: number } | undefined
      function redraw() {
        const visible = list.getVirtualItems()
        const row = focused !== undefined && document.activeElement?.closest('[data-index]')
        anchor = row && row.parentNode === root ? { row, top: viewport.scrollTop, left: viewport.scrollLeft } : undefined
        setFrame({
          height: list.getTotalSize() / zoom,
          items: visible.map(item => rows[item.index]!),
          indices: visible.map(item => item.index),
          offsets: visible.map(item => (item.start - margin) / zoom),
        })
      }
      const dispose = list._didMount()
      list._willUpdate()
      redraw()
      if (initial !== undefined) {
        const index = rows.findIndex(row => props.key(row) === initial)
        if (index >= 0) list.scrollToIndex(index, { align: 'start' })
        initial = undefined
      }
      const observe = () => {
        list.measureElement(null)
        for (const node of root.children) list.measureElement(node as HTMLDivElement)
      }
      const observer = new MutationObserver(changes => {
        const saved = anchor
        anchor = undefined
        if (
          saved &&
          saved.row.contains(document.activeElement) &&
          changes.some(change => Array.from(change.addedNodes).includes(saved.row))
        ) {
          viewport.scrollTop = saved.top
          viewport.scrollLeft = saved.left
        }
        observe()
      })
      observer.observe(root, { childList: true })
      const first = requestAnimationFrame(observe)
      return () => {
        extendFocus = undefined
        memory.items = list.takeSnapshot()
        memory.zoom = zoom
        cancelAnimationFrame(first)
        observer.disconnect()
        dispose()
      }
    },
  )
  return (
    <div
      ref={node => {
        root = node
      }}
      role="list"
      class={styles.list}
      data-windowed={frame().height ? '' : undefined}
      style={{ height: frame().height ? frame().height + 'px' : undefined }}
    >
      <For each={frame().items} fallback={props.fallback}>
        {(row, i) => (
          <div
            role="listitem"
            aria-setsize={props.each.length}
            aria-posinset={(frame().indices[i()] ?? i()) + 1}
            data-index={frame().indices[i()] ?? i()}
            data-last={(frame().indices[i()] ?? i()) === props.each.length - 1 ? '' : undefined}
            style={{ top: frame().height ? (frame().offsets[i()] ?? 0) + 'px' : undefined }}
            onDragStart={() => {
              dragged = row
            }}
            onDragEnd={() => {
              dragged = undefined
            }}
            onFocusIn={() => {
              focused = row
              const { indices } = frame()
              const index = indices[i()]
              if (index !== undefined && (indices[i() - 1] !== index - 1 || indices[i() + 1] !== index + 1)) extendFocus?.()
            }}
            onFocusOut={() => {
              focused = undefined
            }}
          >
            {props.children(row)}
          </div>
        )}
      </For>
    </div>
  )
}
