import { t } from '../i18n'
export interface Option {
  label: string
  glyph?: string
  command?: string
  active?: boolean
  run: () => void
}

export function popup(root: HTMLElement) {
  const panel = document.createElement('div')
  panel.popover = 'manual'
  panel.className = 'md-popup'
  root.append(panel)
  let options: Option[] = []
  let selected = 0
  let anchor = { left: 0, top: 0, bottom: 0 }
  let above = false
  const visible = () => panel.matches(':popover-open')
  const hide = () => {
    if (visible()) panel.hidePopover()
  }
  function position() {
    if (!visible()) panel.showPopover()
    const { width, height } = panel.getBoundingClientRect()
    const up = above || anchor.bottom + height + 8 > innerHeight
    const y = up && anchor.top > height + 8 ? anchor.top - height - 5 : anchor.bottom + 5
    panel.style.left = `${Math.max(6, Math.min(innerWidth - width - 6, anchor.left))}px`
    panel.style.top = `${Math.max(6, Math.min(innerHeight - height - 6, y))}px`
  }
  function choose(i: number) {
    const item = options[i]
    if (!item) return
    hide()
    item.run()
  }
  function highlight(i: number) {
    selected = i
    const buttons = panel.querySelectorAll('button')
    buttons.forEach((button, n) => {
      button.toggleAttribute('data-current', n === selected)
    })
    buttons[selected]?.scrollIntoView({ block: 'nearest' })
  }
  function keydown(e: KeyboardEvent) {
    if (!visible() || e.isComposing || (above && e.key !== 'Escape')) return false
    if (e.key === 'Escape') {
      const returnFocus = panel.contains(document.activeElement)
      hide()
      if (returnFocus) root.querySelector<HTMLElement>('[contenteditable=true]')?.focus({ preventScroll: true })
    } else if (e.key === 'Enter' && options.length) choose(selected)
    else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && options.length)
      highlight((selected + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
    else return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }
  function show(at: typeof anchor, items: Option[], mode: 'search' | 'slash' | 'tools' | 'menu', query = '', empty = t('noTarget')) {
    anchor = at
    above = mode === 'tools'
    panel.classList.toggle('md-tools', above)
    const list = document.createElement('div')
    panel.replaceChildren(list)
    function filter(value: string) {
      const input = value.toLowerCase().replace(/^\//, '')
      options = items.filter(o =>
        mode === 'slash' ? o.command?.startsWith(input) : o.label.toLowerCase().includes(input) || o.command?.includes(input),
      )
      selected = 0
      list.replaceChildren()
      list.scrollTop = 0
      if (!options.length) list.textContent = empty
      for (const [index, item] of options.entries()) {
        const button = document.createElement('button')
        button.setAttribute('aria-label', item.label)
        button.onmousedown = e => e.preventDefault()
        button.onclick = () => choose(index)
        if (item.glyph) {
          const mark = document.createElement('span')
          mark.textContent = item.glyph
          button.append(mark)
        }
        if (item.command) {
          const shortcut = document.createElement('code')
          shortcut.textContent = `/${item.command}`
          button.append(shortcut)
        }
        if (above) button.title = item.label
        else button.append(document.createTextNode(item.label))
        button.toggleAttribute('data-active', !!item.active)
        list.append(button)
      }
      if (!above) list.firstElementChild?.setAttribute('data-current', '')
      position()
    }
    filter(query)
    if (mode === 'search') {
      const input = document.createElement('input')
      input.placeholder = t('findBlock')
      input.setAttribute('aria-label', input.placeholder)
      panel.prepend(input)
      input.oninput = () => filter(input.value)
      input.onkeydown = keydown
      position()
      input.focus({ preventScroll: true })
    }
  }
  function outside(e: Event) {
    if (visible() && !panel.contains(e.target as Node)) hide()
  }
  document.addEventListener('pointerdown', outside, true)
  document.addEventListener('scroll', outside, true)
  window.addEventListener('resize', hide)
  function url(at: typeof anchor, insert: (value: string) => void) {
    anchor = at
    options = []
    panel.classList.remove('md-tools')
    const input = document.createElement('input')
    input.placeholder = 'https://'
    input.setAttribute('aria-label', t('link'))
    input.onkeydown = e => {
      if (e.key !== 'Enter') return
      e.preventDefault()
      const value = input.value.trim()
      if (!/^https?:\/\/\S+$/i.test(value) || !URL.canParse(value)) return input.setAttribute('aria-invalid', 'true')
      hide()
      insert(value)
    }
    panel.replaceChildren(input)
    position()
    input.focus({ preventScroll: true })
  }
  return {
    show,
    hide,
    visible,
    keydown,
    panel,
    url,
    destroy() {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('scroll', outside, true)
      window.removeEventListener('resize', hide)
      panel.remove()
    },
  }
}
