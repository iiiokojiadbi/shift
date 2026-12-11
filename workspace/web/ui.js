export const $ = id => document.getElementById(id)
export function el(tag, text, cls) {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  if (cls) node.className = cls
  return node
}
const paths = {
  board: 'M3 4h18v16H3z M9 4v16 M15 4v16',
  list: 'M9 5h12 M9 12h12 M9 19h12 M3 5h1 M3 12h1 M3 19h1',
  tasks: 'M8 5H5v16h14V5h-3 M9 3h6v4H9z M9 13l2 2 4-4',
  archive: 'M3 4h18v4H3z M5 8v12h14V8 M10 12h4',
  folder: 'M3 6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v10H3z',
  file: 'M6 3h8l5 5v13H6z M14 3v6h5 M9 13h7 M9 17h5',
  check: 'M4 12l5 5L20 6',
  shield: 'M12 2l8 4v6q0 6-8 10-8-4-8-10V6z M9 12l2 2 4-4',
  history: 'M3 4v6h6 M3 10a9 9 0 1 1 2 8 M12 7v6l4 2',
  chat: 'M4 4h16v13H9l-5 4z M8 9h8 M8 13h5',
  projects: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  left: 'M15 6l-6 6 6 6',
  right: 'M9 6l6 6-6 6',
  down: 'M6 9l6 6 6-6',
  menu: 'M3 6h18 M3 12h18 M3 18h18',
  moon: 'M21 13a9 9 0 1 1-10-10 8 8 0 0 0 10 10z',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0 M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l1 1 M18 18l1 1 M5 19l1-1 M18 6l1-1',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6',
  plus: 'M5 12h14 M12 5v14',
  close: 'M6 6l12 12 M18 6L6 18',
  edit: 'M14 5l5 5 M4 20l5-1L21 7l-5-5L4 14z',
  copy: 'M9 9h12v12H9z M15 6V3H3v12h3',
}
export function icon(key) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg'),
    path = document.createElementNS(ns, 'path')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  path.setAttribute('d', paths[key])
  svg.append(path)
  return svg
}
export async function run(action) {
  const alert = $('modal-error') || $('error')
  alert.textContent = ''
  try {
    await action()
  } catch (error) {
    alert.textContent = error.message.startsWith('Revision conflict')
      ? 'Дело уже изменено. Скопируйте свои правки и откройте карточку заново.'
      : error.message
    alert.scrollIntoView({ block: 'nearest' })
  }
}
export function button(text, action, symbol, cls) {
  const b = el('button', text, cls)
  if (symbol) b.prepend(icon(symbol))
  b.onclick = async () => {
    if (b.disabled) return
    b.disabled = true
    try {
      await run(action)
    } finally {
      b.disabled = false
    }
  }
  return b
}
export function tool(label, action, symbol) {
  const b = button('', action, symbol, 'tool')
  b.title = label
  b.setAttribute('aria-label', label)
  return b
}
export function select(label, options, value, change) {
  const node = el('select')
  node.setAttribute('aria-label', label)
  for (const [key, name] of Object.entries(options)) node.append(new Option(name, key))
  node.value = value
  node.onchange = () => change(node.value)
  return node
}
export async function api(path, data) {
  return (await request(path, data)).data
}
export async function request(path, data, etag) {
  const res = await fetch(`/api/${path}`, {
    method: data ? 'POST' : 'GET',
    headers: data ? { 'Content-Type': 'application/json' } : etag ? { 'If-None-Match': etag } : undefined,
    body: data ? JSON.stringify(data) : undefined,
  })
  if (res.status === 304) return null
  const result = await res.json()
  if (!res.ok) throw Error(result.error)
  return { data: result, etag: res.headers.get('ETag') }
}
export const date = value => new Date(value).toLocaleString('ru', { dateStyle: 'short', timeStyle: 'short' })
export function heading(title, ...actions) {
  const head = el('div', '', 'heading')
  head.append(el('h2', title), ...actions)
  return head
}
