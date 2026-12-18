import type { Editor } from '@tiptap/core'
import { createEffect, createSignal, flush, Show } from 'solid-js'
import { type MarginNote, noteOffsets } from '../../navigation'
import type { SourceBlock } from '../composer/document'
import { t } from '../i18n'
import { icon, localize } from '../ui'
import styles from './annotations.module.css'

export interface Canvas {
  editor: Editor
  blocks: SourceBlock[]
}

export interface Notes {
  description: string
  fileReview: boolean
  count: number
  rows: MarginNote[]
  first: number
  after?: number
  text: string
  sourceEditor: boolean
}

interface PanelProps {
  notes: Notes
  opener: () => HTMLButtonElement
  canvas?: Canvas
  field: () => HTMLTextAreaElement | undefined
  dirty: boolean
  narrow: boolean
  visible: boolean
  toggle: (show: boolean) => void
}

// Keep a single Tab stop in each list. Arrow keys browse without selecting
// a passage or moving the other list.
function tabStop(button: HTMLButtonElement) {
  const previous = button.parentElement?.querySelector<HTMLButtonElement>('button[tabindex="0"]')
  if (previous && previous !== button) previous.tabIndex = -1
  button.tabIndex = 0
}
function browse(event: KeyboardEvent) {
  const button = event.target
  if (!(button instanceof HTMLButtonElement) || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
  const group = button.parentElement!
  let next: Element | null
  switch (event.key) {
    case 'ArrowDown':
      next = button.nextElementSibling
      while (next && !(next instanceof HTMLButtonElement)) next = next.nextElementSibling
      break
    case 'ArrowUp':
      next = button.previousElementSibling
      while (next && !(next instanceof HTMLButtonElement)) next = next.previousElementSibling
      break
    case 'Home':
      next = group.querySelector('button')
      break
    case 'End':
      next = group.querySelector('button:last-of-type')
      break
    default:
      return
  }
  event.preventDefault()
  if (next instanceof HTMLButtonElement) {
    next.focus({ preventScroll: true })
    next.scrollIntoView({ block: 'nearest' })
  }
}

function reviewReason(reason: string) {
  switch (reason) {
    case 'missing':
      return t('noteMissing')
    case 'ambiguous':
      return t('noteAmbiguous')
    case 'context or dependencies changed':
      return t('noteContext')
    default:
      return t('noteChanged')
  }
}
function lines(first: number, after: number) {
  return t('noteLines', { range: first + 1 === after ? String(after) : `${first + 1}–${after}` })
}

// The document and the sticky list scroll independently. Never draw a
// connection to a clipped card or across the mobile sheet.
function connector(root: HTMLElement, list: HTMLElement) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const path = document.createElementNS(svg.namespaceURI!, 'path')
  svg.setAttribute('aria-hidden', 'true')
  svg.append(path)
  root.append(svg)
  return (marker?: HTMLElement, card?: HTMLElement) => {
    path.removeAttribute('d')
    if (!marker || !card || !marker.isConnected) return
    const from = marker.getBoundingClientRect()
    const to = card.getBoundingClientRect()
    const clip = list.getBoundingClientRect()
    const x = from.right,
      y = from.top + from.height / 2
    const end = to.left,
      mid = (end + x) / 2,
      h = to.top + to.height / 2
    if (end <= x || y < 48 || y > innerHeight || h < clip.top || h > clip.bottom) return
    path.setAttribute('d', `M${x} ${y} C${mid} ${y} ${mid} ${h} ${end} ${h}`)
  }
}

export function Annotations(props: PanelProps) {
  const { rows, description, fileReview, first, text } = props.notes
  const offset = noteOffsets(text, first, props.notes.after)
  const [current, setCurrent] = createSignal(-1)
  const [linked, setLinked] = createSignal<ReadonlySet<number>>()
  let paint: ((index: number) => void) | undefined
  function select(index: number) {
    setCurrent(index)
    paint?.(index)
  }
  const cards: HTMLButtonElement[] = []
  const buttons = new Map<number, HTMLButtonElement>()
  const targets = new Map<number, HTMLElement>()
  let list!: HTMLDivElement
  let panel!: HTMLDialogElement
  let origin: HTMLButtonElement | undefined
  let layoutMarkers: (() => void) | undefined
  createEffect(
    () => (props.visible ? (props.narrow ? 'sheet' : 'side') : 'closed'),
    view => {
      if (panel.open) panel.close()
      list.style.removeProperty('--before-notes')
      list.style.removeProperty('--after-notes')
      if (view === 'closed') {
        origin = undefined
        return
      }
      const fromToggle = document.activeElement === props.opener()
      if (view === 'sheet') panel.showModal()
      if (view === 'side') panel.open = true
      if (fromToggle) {
        const card = list.querySelector<HTMLButtonElement>('button[tabindex="0"]')
        card?.focus({ preventScroll: true })
        if (card) alignCard(cards.indexOf(card))
        if (view === 'sheet') uncoverMarker(current())
      }
    },
  )
  function toggle(show: boolean) {
    const reflow = !props.narrow && props.visible !== show
    props.toggle(show)
    if (reflow) {
      // The paper changes width. Resolve marker positions before scrolling
      // to one, without waiting for the next ResizeObserver notification.
      flush()
      layoutMarkers?.()
    }
  }
  function close(returnTo = origin) {
    if (panel.open) panel.close()
    toggle(false)
    const target = returnTo?.isConnected ? returnTo : props.opener()
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'nearest' })
  }
  let dragStart = 0
  function dragDistance(event: PointerEvent) {
    return Math.max(0, event.clientY - dragStart)
  }
  function uncoverMarker(i: number) {
    const box = buttons.get(i)?.getBoundingClientRect()
    if (!box) return
    const top = props.opener().getBoundingClientRect().bottom + 12
    const bottom = panel.getBoundingClientRect().top - 12
    if (box.bottom > bottom || box.top < top) window.scrollBy(0, box.top - (top + bottom - box.height) / 2)
  }
  // Reserve only the scroll range missing at the ends. Keep adjacent notes
  // in flow even when the first note is level with a marker low on the page.
  function positionCard(card: HTMLElement, top: number) {
    list.style.removeProperty('--before-notes')
    list.style.removeProperty('--after-notes')
    const limit = Math.round(innerHeight * 0.4)
    const scroll = list.scrollTop + card.getBoundingClientRect().top - top
    if (scroll < 0) list.style.setProperty('--before-notes', Math.min(limit, -scroll) + 'px')
    if (scroll > list.scrollHeight - list.clientHeight) {
      const missing = scroll + parseFloat(getComputedStyle(panel).maxHeight) - list.scrollHeight
      list.style.setProperty('--after-notes', Math.min(limit, missing) + 'px')
    }
    list.scrollTop = scroll
  }
  function alignCard(i: number, y?: number) {
    const card = cards[i]
    if (!card || !panel.open) return
    const box = card.getBoundingClientRect()
    const area = list.getBoundingClientRect()
    if (y !== undefined && !props.narrow) {
      positionCard(card, Math.max(area.top, Math.min(y - box.height / 2, innerHeight - box.height - 18)))
    } else if (box.top < area.top || box.bottom > area.bottom - parseFloat(getComputedStyle(list).paddingBottom)) {
      list.scrollTop += box.top - area.top
    }
  }
  function reveal(i: number, keyboard = false) {
    origin = buttons.get(i)
    const reopening = !props.visible && !props.narrow
    toggle(true)
    if (reopening) origin?.scrollIntoView({ block: 'nearest' })
    select(i)
    tabStop(cards[i]!)
    if (origin) tabStop(origin)
    requestAnimationFrame(() => {
      if (!panel.open || current() !== i) return
      const box = buttons.get(i)?.getBoundingClientRect()
      alignCard(i, box ? box.top + box.height / 2 : undefined)
      if (props.narrow) uncoverMarker(i)
      else paint?.(i)
      if (keyboard) cards[i]?.focus({ preventScroll: true })
    })
  }
  function jump(i: number) {
    if (props.dirty || (!props.notes.sourceEditor && !targets.has(i))) return
    const field = props.field()
    const span = offset(rows[i]!)
    if (!span) return
    const card = cards[i]!
    const top = card.getBoundingClientRect().top
    select(i)
    flush()
    const marker = buttons.get(i)
    if (marker) tabStop(marker)
    if (props.narrow) close(marker)
    else {
      // Collapsing a longer note above this one must not move the click target.
      positionCard(card, Math.min(top, innerHeight - card.offsetHeight - 18))
    }
    if (field) {
      field.focus({ preventScroll: true })
      field.setSelectionRange(span.start, span.end)
      field.scrollIntoView({ block: 'center' })
    } else targets.get(i)?.scrollIntoView({ block: 'center' })
  }
  // Margin controls live outside contenteditable, even for tables and protected blocks.
  // Resolve nodes again after undo, save or a new editor mount.
  createEffect(
    () => (props.dirty ? undefined : props.canvas),
    canvas => {
      if (!canvas || canvas.editor.isDestroyed) return
      const { editor, blocks } = canvas
      const root = editor.view.dom
      const parent = root.parentElement!
      const marks = document.createElement('div')
      marks.className = styles.marks!
      marks.onkeydown = browse
      parent.append(marks)
      const highlight = document.createElement('div')
      highlight.className = styles.highlight!
      marks.append(highlight)
      const ends = new Map<number, HTMLElement>()
      const line = connector(marks, list)
      let frame = 0
      let reading = false
      let points: { index: number; top: number }[] = []
      // Keep the notes near the visible text without moving a user's selection
      // or taking over the panel while they are browsing it.
      function followPage() {
        reading = true
        link()
      }
      function link() {
        if (frame) return
        frame = requestAnimationFrame(() => {
          frame = 0
          if (props.narrow || !panel.open) return
          const marker = buttons.get(current())
          const y = marker?.getBoundingClientRect().top
          if (reading && (y === undefined || y < 50 || y > innerHeight) && !list.matches(':hover, :focus-within')) {
            const top = parent.getBoundingClientRect().top
            const nearby = points.find(row => row.top + top >= 50)
            if (nearby && nearby.top + top < innerHeight) alignCard(nearby.index)
          }
          reading = false
          line(marker, cards[current()])
        })
      }
      const byBlock = new Map<HTMLElement, number>()
      const previews: { mark: HTMLElement; start: HTMLElement; end: HTMLElement }[] = []
      const offsets: number[] = []
      editor.state.doc.forEach((_, pos) => offsets.push(pos))
      // A review can have a possible location unrelated to its old heading.
      // Include it in the layout, but never in either direction of navigation.
      const ranges = rows.flatMap((row, i) => {
        const span = offset(row, row.review ? 'preview' : 'jump')
        return span ? [{ i, row, span }] : []
      })
      ranges.sort((a, b) => a.span.start - b.span.start)
      // Both lists follow the source. Overlapping notes can share their
      // first block, so advance only past blocks that ended before the note.
      let index = 0
      for (const { i, row, span } of ranges) {
        while (index < blocks.length && blocks[index]!.end <= span.start) index++
        if (index === blocks.length || blocks[index]!.start >= span.end) continue
        const pos = offsets[index]
        if (pos === undefined) continue
        const target = editor.view.nodeDOM(pos)
        if (!(target instanceof HTMLElement)) continue
        if (row.review) {
          const candidate = row.review.candidate!
          let last = index
          while (blocks[last + 1] && blocks[last + 1]!.start < span.end) last++
          const end = editor.view.nodeDOM(offsets[last]!)
          if (!(end instanceof HTMLElement)) continue
          const mark = document.createElement('span')
          mark.dataset.candidate = ''
          localize(mark, () => {
            mark.title = row.label + ' · ' + t('noteCandidate', { lines: lines(candidate.first, candidate.after) })
          })
          marks.append(mark)
          previews.push({ mark, start: target, end })
          continue
        }
        // The highlight covers entire blocks even for a range inside a list or fence.
        targets.set(i, target)
        for (let j = index; j < blocks.length && blocks[j]!.start < span.end; j++) {
          const block = editor.view.nodeDOM(offsets[j]!)
          if (!(block instanceof HTMLElement)) continue
          if (!byBlock.has(block)) byBlock.set(block, i)
          ends.set(i, block)
        }
        const marker = document.createElement('button')
        marker.setAttribute('type', 'button')
        marker.setAttribute('aria-pressed', 'false')
        marker.title = row.label
        localize(marker, () => {
          const name = [row.hint?.pin && t('notePin'), ...row.parents, row.label].filter(Boolean).join(' / ')
          marker.setAttribute('aria-label', t('openNote', { name }))
        })
        marker.append(icon(row.hint?.pin ? 'pin' : 'chat'))
        marker.tabIndex = buttons.size ? -1 : 0
        marker.onfocus = () => tabStop(marker)
        marker.onclick = event => reveal(i, event.detail === 0)
        marks.append(marker)
        buttons.set(i, marker)
      }
      const active = buttons.get(current())
      if (active) tabStop(active)
      setLinked(new Set(targets.keys()))
      let selected = -1
      paint = index => {
        if (selected !== index) {
          buttons.get(selected)?.setAttribute('aria-pressed', 'false')
          buttons.get(index)?.setAttribute('aria-pressed', 'true')
          selected = index
        }
        link()
        const start = targets.get(index)?.getBoundingClientRect()
        const end = ends.get(index)?.getBoundingClientRect()
        highlight.hidden = !start || !end
        if (start && end) {
          highlight.style.top = `${start.top - parent.getBoundingClientRect().top - 3}px`
          highlight.style.height = `${end.bottom - start.top + 6}px`
        }
      }
      function layout() {
        const top = parent.getBoundingClientRect().top
        points = Array.from(buttons.keys(), index => ({ index, top: targets.get(index)!.getBoundingClientRect().top - top }))
        const guides = previews.map(({ mark, start, end }) => ({
          mark,
          y: start.getBoundingClientRect().top - top,
          bottom: end.getBoundingClientRect().bottom - top,
        }))
        for (const { mark, y, bottom } of guides) {
          mark.style.top = `${y}px`
          mark.style.height = `${bottom - y}px`
        }
        let edge = 0
        for (const point of points) {
          const marker = buttons.get(point.index)!
          const y = Math.max(edge, point.top)
          marker.style.top = `${y}px`
          edge = y + 26
        }
        paint?.(current())
      }
      function follow(event: MouseEvent) {
        if (props.narrow || !props.visible || !editor.state.selection.empty) return
        let node = event.target as HTMLElement | null
        while (node && node !== root) {
          const entry = byBlock.get(node)
          if (entry !== undefined) {
            reveal(entry)
            break
          }
          node = node.parentElement
        }
      }
      const observer = new ResizeObserver(layout)
      observer.observe(root)
      root.addEventListener('click', follow)
      layoutMarkers = layout
      layout()
      observer.observe(list)
      list.addEventListener('scroll', link)
      window.addEventListener('scroll', followPage)
      return () => {
        list.removeEventListener('scroll', link)
        window.removeEventListener('scroll', followPage)
        root.removeEventListener('click', follow)
        cancelAnimationFrame(frame)
        observer.disconnect()
        marks.remove()
        targets.clear()
        buttons.clear()
        setLinked(undefined)
        layoutMarkers = undefined
        paint = undefined
      }
    },
  )
  return (
    <dialog
      ref={el => {
        panel = el
      }}
      onCancel={() => close()}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault()
          close()
        }
      }}
      onClick={event => {
        if (event.target === panel && props.narrow) close()
      }}
      data-shadow-hints=""
      class={styles.panel}
      aria-label={t('notes')}
    >
      <div
        class={styles.heading}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0 || event.target.closest('button')) return
          dragStart = event.clientY
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) panel.style.translate = `0 ${dragDistance(event)}px`
        }}
        onPointerUp={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId) && dragDistance(event) > 60) close()
        }}
        onLostPointerCapture={() => {
          panel.style.translate = ''
        }}
      >
        {icon('layers')} <strong>{t('notes')}</strong>
        <button type="button" aria-label={t('close')} onClick={() => close()}>
          {icon('close')}
        </button>
      </div>
      <Show when={props.dirty}>
        <p role="status" class={styles.paused}>
          {t('notesPaused')}
        </p>
      </Show>
      <div
        class={styles.list}
        onKeyDown={browse}
        ref={el => {
          list = el
        }}
      >
        {(description || fileReview) && (
          <div class={styles.description} data-review={fileReview || undefined}>
            <small>
              {icon('file')}
              {t('shadowDescription')}
            </small>
            {fileReview ? t('noteFileReview') : description}
          </div>
        )}
        {rows.flatMap((row, i) => {
          const { label, parents, hint, review, first, after, depth, headings } = row
          const range = review?.candidate
          const context = parents.join(' / ')
          const canJump = !!offset(row)
          // Keep all cards in one keyboard list, including across group headings.
          return [
            ...headings.map((heading, j) => (
              <div class={styles.group} style={{ '--depth': depth - headings.length + j }}>
                {heading}
              </div>
            )),
            <button
              type="button"
              class={styles.note}
              title={context || undefined}
              style={{ '--depth': depth }}
              data-review={!!review || undefined}
              data-pin={hint?.pin || undefined}
              ref={el => {
                cards[i] = el
              }}
              tabindex={i === 0 ? 0 : -1}
              onFocus={event => tabStop(event.currentTarget)}
              aria-disabled={!canJump || props.dirty || (!props.notes.sourceEditor && !linked()?.has(i)) ? 'true' : 'false'}
              aria-pressed={current() === i ? 'true' : 'false'}
              onClick={() => jump(i)}
            >
              {context && <span class={styles.context}>{context}</span>}
              <span class={styles.title}>
                {review ? icon('alert') : hint?.pin ? icon('pin') : hint?.first !== undefined ? icon('quote') : null}
                <strong>{label}</strong>
                {first !== undefined && after !== undefined && <small>{lines(first, after)}</small>}
              </span>
              {review ? (
                <span>
                  {reviewReason(review.reason)} {range && t('noteCandidate', { lines: lines(range.first, range.after) })}
                </span>
              ) : (
                <span>
                  {hint?.pin && <b>{t('notePin')} </b>}
                  {hint?.summary || (!hint?.pin && t('notePassage'))}
                </span>
              )}
            </button>,
          ]
        })}
      </div>
    </dialog>
  )
}
