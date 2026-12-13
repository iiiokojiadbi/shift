// Keep the insertion marker outside the editable DOM and its undo history.
export function dropLine(root: HTMLElement) {
  const line = document.createElement('div')
  line.className = 'md-drop-line'
  line.setAttribute('aria-hidden', 'true')
  return {
    show(target: Element, after: boolean) {
      const box = target.getBoundingClientRect()
      line.style.top = `${(after ? box.bottom : box.top) - root.getBoundingClientRect().top}px`
      if (!line.parentNode) root.append(line)
    },
    clear() {
      line.remove()
    },
  }
}
