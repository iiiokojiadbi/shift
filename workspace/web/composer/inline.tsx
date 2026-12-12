import type { JSX } from '@solidjs/web'

export type EditFocus = true | { left: number; top: number; text: string; offset: number; occurrence: number }

function caret(event: MouseEvent, root: HTMLElement): EditFocus {
  const left = event.clientX
  const top = event.clientY
  const hit = document.caretPositionFromPoint?.(left, top)
  const text = hit?.offsetNode.nodeValue ?? ''
  let occurrence = 0
  if (text && hit) {
    const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    while (nodes.nextNode() && nodes.currentNode !== hit.offsetNode) {
      if (nodes.currentNode.nodeValue === text) occurrence++
    }
  }
  return { left, top, text, offset: hit?.offset ?? 0, occurrence }
}

// The editor can reflow the text or open the full document from a section.
export function findCaret(root: HTMLElement, focus: Exclude<EditFocus, true>) {
  if (!focus.text) return
  const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let occurrence = 0
  while (nodes.nextNode()) {
    if (nodes.currentNode.nodeValue === focus.text && occurrence++ === focus.occurrence) return nodes.currentNode
  }
}

export function InlineText(props: {
  children: JSX.Element
  class?: string
  label: string
  disabled?: boolean
  edit: (focus: EditFocus) => void
}) {
  let start: { x: number; y: number } | undefined
  return (
    <section
      class={props.class}
      aria-keyshortcuts="Enter"
      aria-label={props.label}
      data-editable={!props.disabled || undefined}
      tabindex={props.disabled ? undefined : 0}
      onPointerDown={event => {
        start = { x: event.clientX, y: event.clientY }
      }}
      onClick={event => {
        if (props.disabled || event.defaultPrevented || (event.target as Element).closest('a[href], button, input')) return
        // The browser can keep the previous selection until after a new click.
        const dragged = start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 3
        start = undefined
        if (dragged && window.getSelection()?.isCollapsed === false) return
        props.edit(caret(event, event.currentTarget))
      }}
      onKeyDown={event => {
        if (!props.disabled && event.key === 'Enter' && event.target === event.currentTarget) {
          event.preventDefault()
          props.edit(true)
        }
      }}
    >
      {props.children}
    </section>
  )
}
