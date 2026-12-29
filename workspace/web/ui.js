import { createSignal } from 'solid-js'
import { t } from './i18n'
export const $ = id => document.getElementById(id)
// The plain DOM views keep their nodes (including focus and scroll) across locale changes.
const labels = new WeakMap()
export function localize(node, update) {
  node.dataset.localized = ''
  labels.set(node, update)
  update()
}
export function translateLabels(root = document) {
  for (const node of root.querySelectorAll('[data-localized]')) labels.get(node)?.()
}
export function el(tag, text, cls) {
  const node = document.createElement(tag)
  if (typeof text === 'function') {
    const label = document.createTextNode('')
    node.append(label)
    localize(node, () => {
      label.data = text()
    })
  } else if (text) node.textContent = text
  if (cls) node.className = cls
  return node
}
const paths = {
  home: 'M3 10L12 3 21 10V21H15V14H9V21H3Z',
  search: 'M17 17L21 21M19 11a8 8 0 1 1-16 0 8 8 0 1 1 16 0',
  minus: 'M5 12h14',
  center: 'M8 4H4V8M16 4H20V8M8 20H4V16M16 20H20V16M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  hand: 'M7 12V6a1.5 1.5 0 0 1 3 0v4V4a1.5 1.5 0 0 1 3 0v6V5.5a1.5 1.5 0 0 1 3 0V11 8a1.5 1.5 0 0 1 3 0v7a7 7 0 0 1-12 5L2.5 13.5C2 12 4 11 5 12l2 2Z',
  pointer: 'M4 3 20 13 13 14 9 21Z',
  pin: 'M9 3h6M10 3v6l-4 4v2h12v-2l-4-4V3M12 15v6',
  heading: 'M10 4L6 20M18 4l-4 16M4 9h17M3 15h17',
  quote: 'M5 6h5v6c0 4-2 6-5 7M5 6v6h5M14 6h5v6c0 4-2 6-5 7M14 6v6h5',
  alert: 'M12 3L2 20h20L12 3zM12 9v4M12 16v.1',
  sizes: 'M4 20V10h3v10z M11 20V4h3v16z M18 20v-7h3v7z',
  openFile: 'M6 18L18 6 M7 6h11v11',
  lock: 'M6 10h12v10H6z M8 10V7a4 4 0 0 1 8 0v3 M12 14v2',
  ideas: 'M9 18h6 M10 21h4 M9 15C9 13 5.5 12 5.5 8.5a6.5 6.5 0 1 1 13 0C18.5 12 15 13 15 15z',
  layers: 'M12 3L2 8l10 5 10-5z M2 12l10 5 10-5 M2 16l10 5 10-5',
  book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  instructions: 'M5 3h14v18H5z M9 3v18 M12 8h4 M12 12h3',

  code: 'M8 6l-6 6 6 6 M16 6l6 6-6 6 M14 4l-4 16',
  undo: 'M9 5l-5 5 5 5 M4 10h10a6 6 0 0 1 0 12h-3',
  settings: 'M3 7h4m5 0h9M3 17h9m5 0h4 M7 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0 M12 17a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0',
  grip: 'M9 5h.5 M14.5 5h.5 M9 12h.5 M14.5 12h.5 M9 19h.5 M14.5 19h.5',
  trash: 'M3 6h18 M9 6V3h6v3 M5 6l1 15h12l1-15 M10 10v7 M14 10v7',
  reply: 'M9 4l-6 6 6 6 M3 10h10q8 0 8 10',
  board: 'M3 4h18v16H3z M9 4v16 M15 4v16',
  list: 'M9 5h12 M9 12h12 M9 19h12 M3 5h1 M3 12h1 M3 19h1',
  tasks: 'M8 5H5v16h14V5h-3 M9 3h6v4H9z M9 13l2 2 4-4',
  archive: 'M3 4h18v4H3z M5 8v12h14V8 M10 12h4',
  folder: 'M3 6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v10H3z',
  file: 'M6 3h8l5 5v13H6z M14 3v6h5 M9 13h7 M9 17h5',
  check: 'M4 12l5 5L20 6',
  shield: 'M12 2l8 4v6q0 6-8 10-8-4-8-10V6z M9 12l2 2 4-4',
  journal: 'M5 3h14v18H5z M8 8h8 M8 12h8 M8 16h5',
  history: 'M3 4v6h6 M3 10a9 9 0 1 1 2 8 M12 7v6l4 2',
  chat: 'M4 4h16v13H9l-5 4z M8 9h8 M8 13h5',
  projects: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  left: 'M15 6l-6 6 6 6',
  right: 'M9 6l6 6-6 6',
  down: 'M6 9l6 6 6-6',
  menu: 'M3 6h18 M3 12h18 M3 18h18',
  moon: 'M21 13a9 9 0 1 1-10-10 8 8 0 0 0 10 10z',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0 M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l1 1 M18 18l1 1 M5 19l1-1 M18 6l1-1',
  plus: 'M5 12h14 M12 5v14',
  close: 'M6 6l12 12 M18 6L6 18',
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
export class Disconnected extends Error {}

export async function run(action, clearError = true) {
  const alert = $('modal-error') || $('error')
  if (clearError) alert.textContent = ''
  try {
    await action()
  } catch (error) {
    // Failed reads already have a recovery action. Keep write failures visible separately.
    if (error instanceof Disconnected) return
    const target = alert.isConnected ? alert : $('error')
    target.textContent = error.message.startsWith('Revision conflict') ? t('conflict') : error.message
    target.scrollIntoView({ block: 'nearest' })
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
// A save can finish after the user has switched to a different project.
const writes = new Map()
export function projectWrites(id) {
  if (!writes.has(id)) {
    const [count, setCount] = createSignal(0)
    writes.set(id, { count, increment: () => setCount(value => value + 1) })
  }
  return writes.get(id).count
}
export async function api(path, data) {
  return (await request(path, data)).data
}
// Track the send time of requests the server answered, including a 304.
// A suspended tab can receive the reply minutes after the server went idle.
const healthInterval = 240000
const [disconnected, setDisconnected] = createSignal(false)
const [reconnected, setReconnected] = createSignal(false)
export { disconnected, reconnected }
let healthTimer,
  noticeTimer,
  nextHealth = Date.now() + healthInterval,
  sequence = 0,
  observed = 0

export function scheduleHealth(returning = false) {
  clearTimeout(healthTimer)
  if (document.visibilityState !== 'visible') return
  // Only a request started after this return can replace the check. An older
  // reply may have waited in a suspended tab after the server exited.
  if (returning) observed = sequence + 1
  const delay = returning ? 1000 : Math.max(1000, Math.min(healthInterval, nextHealth - Date.now()))
  healthTimer = setTimeout(() => void checkHealth().catch(() => {}), delay)
}
export function checkHealth() {
  return request('health', undefined, { signal: AbortSignal.timeout(15000) })
}
function connection(id, sent, lost) {
  // An older request can finish after a failed poll or a successful reconnect.
  if (id < observed) return
  observed = id
  if (lost !== disconnected()) {
    clearTimeout(noticeTimer)
    setDisconnected(lost)
    setReconnected(!lost)
    if (!lost) noticeTimer = setTimeout(() => setReconnected(false), 4000)
  }
  nextHealth = lost ? Date.now() + 15000 : sent + healthInterval
  scheduleHealth()
}
export async function request(path, data, { etag, signal } = {}) {
  const id = ++sequence
  const sent = Date.now()
  const body = data ? JSON.stringify(data) : undefined
  let res, result
  try {
    res = await fetch(`/api/${path}`, {
      signal,
      method: data ? 'POST' : 'GET',
      headers: data ? { 'Content-Type': 'application/json' } : etag ? { 'If-None-Match': etag } : undefined,
      body,
    })
    if (res.status !== 304) result = await res.json()
    if (path === 'health' && (!res.ok || result?.service !== 'shift')) throw Error(t('noConnection'))
  } catch (error) {
    if (error.name === 'AbortError') throw error
    connection(id, sent, true)
    if (data) throw Error(t('writeUnconfirmed'), { cause: error })
    throw new Disconnected(t('noConnection'), { cause: error })
  }
  connection(id, sent, false)
  if (res.status === 304) return null
  if (!res.ok) {
    const messages = new Map([
      ['Invalid shift ID', t('invalidShift')],
      ['Epic still has cases', t('hasChildren')],
      ['Invalid parent epic', t('invalidParent')],
    ])
    throw Object.assign(new Error(messages.get(result.error) || result.error), { status: res.status })
  }
  if (data && path.startsWith('project/')) writes.get(path.split('/')[1])?.increment()
  return { data: result, etag: res.headers.get('ETag') }
}
export { date } from './i18n'
