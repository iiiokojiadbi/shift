import { renderBoard } from './board'
import { editor } from './editor'
import { mapLinks, renderContext, renderRecords, renderShift } from './records'
import { $, api, button, el, heading, icon, request, run, tool } from './ui'

const content = $('content'),
  nav = $('nav'),
  overlay = $('overlay')
const opened = new Map(JSON.parse(sessionStorage.getItem('open-projects') || '[]'))
const drafts = new Map(),
  folded = new Set()
const narrow = matchMedia('(max-width: 800px)')
let known = [],
  selected,
  page,
  generation = 0,
  live,
  refreshing = false,
  filters = {},
  query = ''
const boardPath = 'cases?view=board'
const boards = ['cases', 'list', 'archive']
let searchTimer
const initialId = new URLSearchParams(location.search).get('project')
const endpoint = section => `project/${selected}/${section}`
const search = el('input')
search.setAttribute('type', 'search')
search.setAttribute('aria-label', 'Поиск по проекту')
search.placeholder = 'Поиск (Ctrl+K)…'
$('search').append(icon('search'), search)
$('foot').append(button('Проекты', overview, 'projects'), el('small', 'Shift'))
const toggle = tool(
  'Свернуть меню',
  () => {
    document.body.classList.toggle(narrow.matches ? 'expanded' : 'collapsed')
    updateMenu()
  },
  'left',
)
function updateMenu() {
  const closed = narrow.matches ? !document.body.classList.contains('expanded') : document.body.classList.contains('collapsed')
  toggle.setAttribute('aria-expanded', String(!closed))
  toggle.title = closed ? 'Открыть меню' : 'Свернуть меню'
  toggle.setAttribute('aria-label', toggle.title)
  toggle.replaceChildren(icon(narrow.matches ? 'menu' : closed ? 'right' : 'left'))
}
narrow.onchange = updateMenu
$('collapse').append(toggle)
updateMenu()
function theme(dark) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  $('theme').replaceChildren(
    tool(
      dark ? 'Светлая тема' : 'Темная тема',
      () => {
        localStorage.setItem('theme', dark ? 'light' : 'dark')
        theme(!dark)
      },
      dark ? 'sun' : 'moon',
    ),
  )
}
theme(localStorage.getItem('theme') === 'dark')
function clearSearch() {
  clearTimeout(searchTimer)
  query = ''
  search.value = ''
  $('results')?.remove()
}
function dismissMenu() {
  clearSearch()
  document.body.classList.remove('expanded')
  updateMenu()
}
function frame() {
  const project = known.find(p => p.id === selected)
  const title = project?.name || 'Проекты'
  $('project-name').textContent = title
  document.title = `${title} · Shift`
  history.replaceState(null, '', project ? `/?project=${project.id}` : '/')
  const strip = $('open-projects')
  strip.replaceChildren()
  for (const id of opened.keys()) {
    const item = known.find(p => p.id === id)
    if (item && item !== project) {
      const tab = button(item.name, () => activate(id), 'folder')
      tab.title = item.root
      strip.append(tab)
    }
  }
  if (!project) {
    nav.replaceChildren(el('h3', 'Проекты'))
    for (const item of known) nav.append(button(item.name, () => activate(item.id), 'folder'))
    return
  }
  const active = nav.querySelectorAll('[data-page]')
  for (const tab of active) tab.setAttribute('aria-current', String(tab.dataset.page === page))
}
let docs = [],
  rules = [],
  cases = []
function group(label, symbol, count, children) {
  const box = el('div', '', 'tree')
  const head = button(
    `${label} (${count})`,
    () => {
      if (folded.has(label)) folded.delete(label)
      else folded.add(label)
      sidebar()
    },
    symbol,
    'tree-head',
  )
  head.prepend(icon(folded.has(label) ? 'right' : 'down'))
  head.setAttribute('aria-expanded', String(!folded.has(label)))
  box.append(head)
  if (!folded.has(label)) box.append(...children)
  return box
}
function sidebar() {
  if (!selected) return
  const tasks = el('h3', `Дела (${cases.length})`)
  tasks.prepend(icon('tasks'))
  nav.replaceChildren(tasks)
  function tab(key, title, symbol) {
    const b = button(title, () => show(key), symbol)
    b.dataset.page = key
    b.setAttribute('aria-current', String(page === key))
    return b
  }
  nav.append(tab('cases', 'Канбан-доска', 'board'), tab('list', 'Все дела', 'list'), tab('archive', 'Архив', 'archive'))
  const history = el('div', '', 'tree')
  history.append(tab('history', 'Сдвиги', 'history'), tab('contexts', 'Контекст сессий', 'chat'))
  nav.append(history)
  const folders = new Map()
  for (const { path } of docs) {
    const at = path.lastIndexOf('/'),
      dir = path.slice(0, at + 1)
    if (!folders.has(dir)) folders.set(dir, [])
    const b = button(path.slice(at + 1), () => open.document(path), 'file')
    b.title = path
    folders.get(dir).push(b)
  }
  const links = [tab('map', 'Карта проекта', 'board')]
  for (const [folder, items] of folders) {
    if (!folder) {
      links.push(...items)
      continue
    }
    const tree = el('details'),
      title = el('summary', folder.slice(0, -1))
    title.prepend(icon('folder'))
    tree.open = folded.has(folder)
    tree.ontoggle = () => (tree.open ? folded.add(folder) : folded.delete(folder))
    tree.append(title, ...items)
    links.push(tree)
  }
  nav.append(group('Документация', 'folder', docs.length, links))
  nav.append(
    group('Решения', 'shield', rules.length, [
      tab('decisions', 'Правила владельца', 'file'),
      ...rules.map(rule => button(rule, () => show('decisions', rule), 'check')),
    ]),
  )
}
function results() {
  clearTimeout(searchTimer)
  $('results')?.remove()
  if (!query) return
  const list = el('div')
  list.id = 'results'
  const add = (label, action, symbol) => {
    const item = button(label, action, symbol)
    item.title = label
    list.append(item)
  }
  const casesFound = el('div')
  list.append(casesFound)
  for (const { path } of docs) if (path.toLowerCase().includes(query)) add(path, () => open.document(path), 'file')
  for (const rule of rules) if (rule.toLowerCase().includes(query)) add(rule, () => show('decisions', rule), 'shield')
  for (const p of known) if (p.name.toLowerCase().includes(query)) add(p.name, () => activate(p.id), 'folder')
  $('sidebar').append(list)
  async function findCases() {
    const matches = selected ? await api(endpoint(`${boardPath}&q=${encodeURIComponent(query)}`)) : []
    if (!list.isConnected) return
    for (const row of matches) casesFound.append(button(`${row.id} · ${row.title}`, () => edit(row.id), 'tasks'))
    if (!matches.length && list.childElementCount === 1) list.append(el('p', 'Ничего не найдено', 'empty'))
  }
  searchTimer = setTimeout(() => run(findCases), 150)
}
search.oninput = () => {
  query = search.value.trim().toLowerCase()
  results()
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (query) clearSearch()
    else if (overlay.firstChild) close()
    else dismissMenu()
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !overlay.firstChild) {
    e.preventDefault()
    document.body.classList.remove('collapsed')
    if (narrow.matches) document.body.classList.add('expanded')
    updateMenu()
    search.focus()
  }
})
function begin() {
  dismissMenu()
  live = null
  $('error').textContent = ''
  content.replaceChildren()
  window.scrollTo(0, 0)
  return ++generation
}
function setDialog(node) {
  $('sidebar').inert = !!node
  $('shell').inert = !!node
  if (node) overlay.replaceChildren(node)
  else overlay.replaceChildren()
}
function keepDraft() {
  if (selected && overlay.firstChild) drafts.set(selected, overlay.firstChild)
  setDialog(null)
}
function close() {
  setDialog(null)
  if (live) run(refreshVisible)
}
async function overview() {
  keepDraft()
  selected = null
  docs = []
  rules = []
  cases = []
  const token = begin()
  known = await api('projects')
  if (token !== generation) return
  frame()
  content.append(heading('Проекты'))
  for (const item of known) {
    const b = button('', () => activate(item.id), 'folder', 'entry project')
    const label = el('div')
    label.append(el('strong', item.name), el('small', item.root))
    b.append(label, icon('right'))
    content.append(b)
  }
  if (!known.length) content.append(el('p', 'Откройте sft web в проекте с включенным Shift.'))
}
async function activate(id) {
  if (id === selected) {
    dismissMenu()
    return
  }
  keepDraft()
  selected = id
  filters = {}
  docs = []
  rules = []
  cases = []
  const key = opened.get(id) || 'cases'
  sidebar()
  const draft = drafts.get(id)
  if (draft) {
    setDialog(draft)
    drafts.delete(id)
  }
  for (const section of ['map', 'decisions', 'cases']) {
    if (section === key || (section === 'cases' && key === 'list')) continue
    api(endpoint(section === 'cases' ? boardPath : section))
      .then(data => {
        if (id === selected) index(section, data)
      })
      .catch(() => {})
  }
  await show(key)
}
function index(key, data) {
  if (key === 'map') docs = mapLinks(data).filter(item => item.path && !item.section)
  else if (key === 'decisions') rules = Array.from(data.matchAll(/^## (.+)$/gm), m => m[1])
  else if (['cases', 'list'].includes(key)) cases = data
  else return
  sidebar()
  results()
}
async function show(key, rule) {
  page = key
  opened.set(selected, key)
  sessionStorage.setItem('open-projects', JSON.stringify([...opened]))
  const token = begin()
  frame()
  const section = key === 'archive' ? `${boardPath}&archive=true` : boards.includes(key) ? boardPath : key
  const { data, etag } = await request(endpoint(section))
  if (token !== generation) return
  render(key, section, data, etag)
  if (rule) {
    const body = content.querySelector('pre'),
      at = data.indexOf(`## ${rule}`)
    if (at < 0) return
    const mark = el('mark', `## ${rule}`)
    body.replaceChildren(data.slice(0, at), mark, data.slice(at + rule.length + 3))
    mark.scrollIntoView({ block: 'center' })
  }
}
function render(key, section, data, etag) {
  index(key, data)
  if (key === 'contexts') live = { section, signature: JSON.stringify(data) }
  if (boards.includes(key)) {
    live = { section, etag }
    const id = selected
    renderBoard(content, key, data, filters, edit, async (row, status) => {
      const token = generation
      await api(`project/${id}/cases`, { action: 'update', input: { id: row.id, revision: row.revision, status } })
      if (token === generation) await show(key)
    })
  } else renderRecords(content, key, data, open)
}
async function detail(key, path, render) {
  const token = begin()
  page = key
  frame()
  const data = await api(endpoint(path))
  if (token !== generation) return
  content.append(button('Назад', () => show(key), 'left', 'back'))
  render(data)
}
const open = {
  document(path, section) {
    const query = new URLSearchParams({ id: path })
    if (section) query.set('heading', section)
    return detail('map', `document?${query}`, data => content.append(heading(section || path), el('pre', data)))
  },
  shift: id => detail('history', `history?id=${encodeURIComponent(id)}`, data => renderShift(content, data, edit)),
  context: id => detail('contexts', `contexts?id=${encodeURIComponent(id)}`, data => renderContext(content, data)),
}
async function edit(id) {
  dismissMenu()
  const token = generation
  const row = id ? await api(endpoint(`cases?id=${encodeURIComponent(id)}`)) : null
  if (token !== generation || overlay.firstChild) return
  const project = selected,
    path = endpoint('cases')
  const dialog = editor(row, {
    close,
    projects: overview,
    openShift: id => {
      close()
      return open.shift(id)
    },
    comment: (id, text) => api(path, { action: 'comment', input: { id, text } }),
    async save(current, changes, node) {
      await api(path, {
        action: current ? 'update' : 'create',
        input: { ...changes, ...(current ? { id: current.id, revision: current.revision } : {}) },
      })
      if (drafts.get(project) === node) drafts.delete(project)
      if (selected !== project || overlay.firstChild !== node) return
      setDialog(null)
      if (boards.includes(page)) await show(page)
      if (!['cases', 'list'].includes(page)) {
        const active = await api(`${path}?view=board`)
        if (project === selected) index('cases', active)
      }
    },
  })
  setDialog(dialog)
  dialog.querySelector(row ? '.outline' : 'input')?.focus({ preventScroll: true })
}
async function refreshVisible() {
  if (document.visibilityState !== 'visible' || !live || refreshing || overlay.firstChild || document.querySelector('.drop')) return
  const view = live,
    token = generation
  refreshing = true
  try {
    const result = await request(endpoint(view.section), undefined, view.etag)
    if (!result || token !== generation || overlay.firstChild || document.querySelector('.drop')) return
    if (view.signature && JSON.stringify(result.data) === view.signature) return
    content.replaceChildren()
    render(page, view.section, result.data, result.etag)
  } finally {
    refreshing = false
  }
}
document.addEventListener('visibilitychange', () => refreshVisible().catch(() => {}))
setInterval(() => refreshVisible().catch(() => {}), 15000)
setInterval(() => {
  if (document.visibilityState === 'visible') api('health').catch(() => {})
}, 60000)
run(async () => {
  known = await api('projects')
  if (known.some(p => p.id === initialId)) await activate(initialId)
  else await overview()
})
