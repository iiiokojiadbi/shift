import type { Editor } from '@tiptap/core'
import { createEffect, createSignal, Show } from 'solid-js'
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
  canvas?: Canvas
  field: () => HTMLTextAreaElement | undefined
  dirty: boolean
  narrow: boolean
  visible: boolean
  toggle: (show: boolean) => void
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
  const cards: HTMLElement[] = []
  const buttons = new Map<number, HTMLButtonElement>()
  const targets = new Map<number, HTMLElement>()
  let list!: HTMLDivElement
  let panel!: HTMLDialogElement
  const roots = new Set(rows.map(row => row.parents[0]).filter(Boolean))
  createEffect(
    () => (props.visible ? (props.narrow ? 'sheet' : 'side') : 'closed'),
    view => {
      if (panel.open) panel.close()
      if (view === 'sheet') panel.showModal()
      if (view === 'side') panel.open = true
    },
  )
  function close() {
    if (panel.open) panel.close()
    props.toggle(false)
  }
  let dragStart = 0
  function dragDistance(event: PointerEvent) {
    return Math.max(0, event.clientY - dragStart)
  }
  function alignCard(i: number, y?: number) {
    const card = cards[i]
    if (!card || !panel.open) return
    const box = card.getBoundingClientRect()
    const area = list.getBoundingClientRect()
    if (y === undefined && box.top >= area.top && box.bottom <= area.bottom) return
    const top = Math.max(area.top + 8, Math.min((y ?? area.top) - box.height / 2, area.bottom - box.height - 8))
    list.scrollTop += box.top - top
  }
  function reveal(i: number) {
    props.toggle(true)
    select(i)
    requestAnimationFrame(() => {
      const box = buttons.get(i)?.getBoundingClientRect()
      alignCard(i, box ? box.top + box.height / 2 : undefined)
    })
  }
  function jump(i: number) {
    if (props.dirty) return
    const field = props.field()
    const span = offset(rows[i]!)
    if (!span) return
    select(i)
    if (props.narrow) close()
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
        localize(marker, () => marker.setAttribute('aria-label', t('openNote', { name: row.label })))
        marker.append(icon(row.hint?.pin ? 'pin' : 'chat'))
        marker.onclick = () => reveal(i)
        marks.append(marker)
        buttons.set(i, marker)
      }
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
        paint = undefined
      }
    },
  )
  return (
    <dialog
      ref={el => {
        panel = el
      }}
      onCancel={close}
      onClick={event => {
        if (event.target === panel && props.narrow) close()
      }}
      data-shadow-hints=""
      class={styles.panel}
      aria-label={t('shadowHints')}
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
        <button type="button" aria-label={t('close')} onClick={close}>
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
        {rows.map((row, i) => {
          const { label, parents, hint, review, first, after } = row
          const range = review?.candidate
          const context = parents.slice(roots.size === 1 ? 1 : 0)
          const canJump = !!offset(row)
          return (
            <button
              type="button"
              class={styles.note}
              data-review={!!review || undefined}
              data-pin={hint?.pin || undefined}
              ref={el => {
                cards[i] = el
              }}
              disabled={!canJump || props.dirty || (!props.notes.sourceEditor && !linked()?.has(i))}
              aria-pressed={current() === i ? 'true' : 'false'}
              onClick={() => jump(i)}
            >
              {context.length > 0 && <small>{context.join(' / ')}</small>}
              <span class={styles.title}>
                {icon(review ? 'alert' : hint?.pin ? 'pin' : hint?.first !== undefined ? 'quote' : 'heading')}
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
            </button>
          )
        })}
      </div>
    </dialog>
  )
}
