import '@ui-sdk/core/web.css'
import { createSignal } from 'solid-js'
import { NAMES, shiftLabel } from '../../core/src/layout'
import { agentName } from '../../core/src/records/names'
import { configure, t } from './i18n'
import './tokens.css'
import './layout.css'
import { defaults, languages } from '../options'
import { renderBackup } from './backup'
import { boardRows, renderBoard } from './board'
import { renderCodeMap } from './components/code'
import { mountConnection } from './components/controls'
import { renderInstructions } from './components/instructions'
import { languageSwitch } from './components/navigation'
import { reader } from './components/reader'
import { startDraft } from './draft'
import { mountEditor } from './editor'
import { renderHome } from './home'
import { renderIdeas } from './ideas'
import { renderJournal } from './journal'
import { projectSettings } from './project-settings'
import { recordLabel } from './record-labels'
import { mapLinks, renderContext, renderRecords, renderShift } from './records'
import { shiftCleanup } from './shift-cleanup'
import { renderSizes, sizeReport } from './sizes'
import {
  $,
  api,
  button,
  checkHealth,
  Disconnected,
  el,
  icon,
  localize,
  projectWrites,
  request,
  run,
  scheduleHealth,
  tool,
  translateLabels,
} from './ui'
import { viewLifecycle } from './view-lifecycle'

const content = $('content'),
  nav = $('nav'),
  overlay = $('overlay')
const opened = new Map(JSON.parse(sessionStorage.getItem('open-projects') || '[]'))
const expandedGroups = new Map()
const narrow = matchMedia('(max-width: 800px)')
let known = [],
  selected,
  page,
  filters = {}
const mapPath = 'map?view=index'
const recordTabs = new Map([
  [NAMES.map, ['board', 'projectMap']],
  [NAMES.glossary, ['book', 'projectGlossary']],
  [NAMES.board, ['tasks', 'projectBoard']],
])
const boardPath = 'cases?view=board'
const boards = ['cases', 'list', 'archive']
const initialId = new URLSearchParams(location.search).get('project')
const endpoint = section => `project/${selected}/${section}`
let preferences, currentSettings
const [missingView, setMissingView] = createSignal(false)
// A running 0.50 server reads newly installed assets from disk but lacks both settings routes.
async function loadSettings(path) {
  try {
    return await api(path)
  } catch (error) {
    if (error.status !== 404) throw error
    if (path !== 'settings') {
      try {
        await api('settings')
      } catch (globalError) {
        if (globalError.status === 404) return defaults
        throw globalError
      }
      throw error
    }
    return defaults
  }
}
function changeLanguage(value) {
  localStorage.setItem(preferenceKey('language'), value)
  appearance()
  translateLabels()
  if (!selected) titleBar()
}

function appearance() {
  const settings = currentSettings ?? defaults
  const saved = localStorage.getItem(preferenceKey('language'))
  const language = languages.includes(saved) ? saved : settings.ui.language
  preferences = configure({ ...settings, ui: { ...settings.ui, language } })
  $('notice').textContent = currentSettings === defaults ? t('legacyServer') : ''
  translateLabels($('projects'))
  nav.setAttribute('aria-label', t('sections'))
  $('open-projects').setAttribute('aria-label', t('tabs'))
  // Adopt the first saved per-view choice when upgrading. Configured defaults
  // stay local to their view until the user clicks the theme button.
  const key = preferenceKey('theme')
  const legacy = localStorage.getItem(key)
  if (!localStorage.getItem('shift:theme') && legacy) localStorage.setItem('shift:theme', legacy)
  sessionStorage.setItem(key, preferences.theme)
  theme()
  settingsButton.title = t('projectSettings')
  settingsButton.setAttribute('aria-label', settingsButton.title)
  updateMenu()
}

function preferenceKey(name) {
  return `${name}:${selected || 'overview'}`
}
const toggle = tool(
  t('collapse'),
  () => {
    document.body.classList.toggle(narrow.matches ? 'expanded' : 'collapsed')
    updateMenu()
    if (narrow.matches && document.body.classList.contains('expanded')) catalog.focus()
  },
  'left',
)
function updateMenu() {
  clearPreview()
  const closed = narrow.matches ? !document.body.classList.contains('expanded') : document.body.classList.contains('collapsed')
  nav.toggleAttribute('data-compact', !narrow.matches && closed)
  toggle.setAttribute('aria-expanded', String(!closed))
  toggle.title = closed ? t('expand') : t('collapse')
  toggle.setAttribute('aria-label', toggle.title)
  const symbol = narrow.matches ? (closed ? 'menu' : 'close') : closed ? 'right' : 'left'
  if (toggle.dataset.icon !== symbol) {
    toggle.dataset.icon = symbol
    toggle.replaceChildren(icon(symbol))
  }
}
narrow.onchange = updateMenu
const themeButton = tool(
  '',
  () => {
    const dark = document.documentElement.dataset.theme !== 'dark'
    localStorage.setItem('shift:theme', dark ? 'dark' : 'light')
    theme()
  },
  'moon',
)
window.addEventListener('storage', event => {
  if (event.key === 'shift:theme') theme()
})
function theme() {
  const next = localStorage.getItem('shift:theme') || preferences?.theme || document.documentElement.dataset.theme || 'light'
  const dark = next === 'dark'
  document.documentElement.dataset.theme = next
  themeButton.replaceChildren(icon(dark ? 'sun' : 'moon'))
  themeButton.title = dark ? t('light') : t('dark')
  themeButton.setAttribute('aria-label', themeButton.title)
}

function dismissMenu() {
  if (projectMenu.matches(':popover-open')) projectMenu.hidePopover()
  document.body.classList.remove('expanded')
  updateMenu()
}
async function openSettings() {
  dismissMenu()
  const path = endpoint('cases')
  const result = await views.overlay(() => api(`${path}?view=prefix`))
  if (!result) return
  const { prefix } = result
  if (!prefix) throw Error(t('oldServer'))
  projectSettings(overlay, path, prefix)
}
const settingsButton = tool('', openSettings, 'settings')
settingsButton.id = 'project-settings'
const reports = ['sizes', 'journal']
const reportTools = el('nav')
reportTools.id = 'report-tools'
localize(reportTools, () => reportTools.setAttribute('aria-label', t('reports')))
// These controls survive navigation. A superseded request must never disable
// a shortcut on the new page. The view lifecycle accepts only the last choice.
function reportLink(key, label, symbol) {
  const link = el('button')
  link.onclick = () => run(() => show(key))
  link.append(
    icon(symbol),
    el('span', () => t(label)),
  )
  localize(link, () => {
    link.title = t(label)
    link.setAttribute('aria-label', link.title)
  })
  return link
}
for (const key of reports) {
  const link = reportLink(key, key, key)
  link.dataset.report = key
  reportTools.append(link)
}
const returnHome = reportLink('home', 'backToCanvas', 'left')
returnHome.id = 'back-to-canvas'
content.before(returnHome)
$('theme').before(reportTools)
// Reports opened from Home share a compact header, including their drill-down views.
function reportHeader(key, fromHome = document.body.matches('.on-home, .on-report')) {
  const active = reports.includes(key) && fromHome
  document.body.classList.toggle('on-report', active)
  titleBar()
  for (const link of reportTools.children) {
    if (active && link.dataset.report === key) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
}
const catalog = button(() => t('projects'), overview, 'projects')
const projectMenu = el('nav')
projectMenu.id = 'project-menu'
projectMenu.popover = 'auto'
document.body.append(projectMenu)
projectMenu.addEventListener('beforetoggle', event => {
  if (event.newState !== 'open') return
  projectMenu.setAttribute('aria-label', t('sections'))
  const projects = button(() => t('projects'), overview, 'projects')
  projects.autofocus = true
  projectMenu.replaceChildren(projects)
  function group(items) {
    const group = el('div')
    for (const [key, label, symbol] of items) {
      const link = button(
        () => t(label),
        () => show(key),
        symbol,
      )
      link.dataset.destination = key
      group.append(link)
    }
    projectMenu.append(group)
  }
  group([
    ['cases', 'cases', 'board'],
    ['list', 'list', 'list'],
    ['archive', 'archive', 'archive'],
  ])
  group([
    ['contexts', 'contexts', 'chat'],
    ['backup', 'backup', 'archive'],
    ['code', 'codeMap', 'code'],
  ])
  group([
    ['instructions', 'instructions', 'instructions'],
    ['builtins', 'decisionBuiltIn', 'lock'],
    ...records.map(({ name }) => {
      const [symbol, label] = recordTabs.get(name)
      return [name === NAMES.map ? 'map' : name, label, symbol]
    }),
  ])
})
function titleBar() {
  // A user can reopen the picker while navigation is still waiting for data.
  if (projectMenu.matches(':popover-open')) projectMenu.hidePopover()
  const title = known.find(p => p.id === selected)?.name || t('projects')
  const heading = $('project-name')
  if (selected && document.body.matches('.on-home, .on-report')) {
    const picker = el('button')
    picker.popoverTargetElement = projectMenu
    picker.append(icon('layers'), el('span', title), icon('down'))
    localize(picker, () => picker.setAttribute('aria-label', t('sections') + ' — ' + title))
    heading.replaceChildren(picker)
  } else heading.textContent = title
  heading.title = title
  document.title = `${title} · Shift`
}
function frame(settings) {
  currentSettings = settings
  setMissingView(false)
  appearance()
  translateLabels($('shell'))
  titleBar()
  document.body.classList.toggle('catalog', !selected)
  history.replaceState(null, '', selected ? `/?project=${selected}` : '/')
  const strip = $('open-projects')
  strip.replaceChildren()
  for (const id of opened.keys()) {
    const item = known.find(p => p.id === id)
    if (item && item.id !== selected) {
      const tab = button(item.name, () => activate(id), 'folder')
      tab.title = item.root
      strip.append(tab)
    }
  }
  if (!selected) {
    nav.replaceChildren()
    return
  }
  sidebar()
}
function markPage(path) {
  const file = path && Array.from(nav.querySelectorAll('[data-document]')).find(tab => tab.dataset.document === path)
  for (const tab of nav.querySelectorAll('[data-page], [data-document]')) {
    tab.setAttribute('aria-current', String(file ? tab === file : tab.dataset.page === page))
  }
}
let glossaryPath,
  records = [],
  knowledge = [],
  always = [],
  docs = [],
  caseCount = 0
function clearPreview() {
  const current = nav.querySelector('.preview')
  if (!current) return
  current.classList.remove('preview', 'above')
  current.style.removeProperty('--folder-top')
  current.style.removeProperty('--folder-left')
  current.style.removeProperty('--folder-width')
}
function previewGroup(target) {
  if (narrow.matches || !document.body.classList.contains('collapsed')) return
  const group = target.closest('.nav-group')
  if (group?.classList.contains('preview')) return
  const anchor = group?.firstElementChild.getBoundingClientRect()
  clearPreview()
  if (!group) return
  // A folder reached through a folded parent must stay under the pointer when its parent closes.
  if (group.parentElement.matches('[aria-expanded="false"] + .nav-items')) {
    group.style.setProperty('--folder-top', `${anchor.top}px`)
    group.style.setProperty('--folder-left', `${anchor.left}px`)
    group.style.setProperty('--folder-width', `${anchor.width}px`)
  }
  group.classList.add('preview')
  const list = group.querySelector(':scope > [aria-expanded="false"] + .nav-items')
  if (list && anchor.bottom + list.offsetHeight + 8 > innerHeight && anchor.top > innerHeight / 2) group.classList.add('above')
}
nav.addEventListener('pointerover', event => previewGroup(event.target))
nav.addEventListener('pointerleave', () => {
  if (!nav.querySelector(':focus-visible')) clearPreview()
})
nav.addEventListener('focusin', event => {
  if (event.target.matches(':focus-visible')) previewGroup(event.target)
})
nav.addEventListener('focusout', event => {
  if (!nav.contains(event.relatedTarget)) clearPreview()
})
nav.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return
  // Return focus to the visible trigger before a temporary list disappears.
  const folded = event.target.closest('[aria-expanded="false"] + .nav-items')
  const parent = folded?.parentElement.closest('[aria-expanded="false"] + .nav-items')
  if (folded) (parent || folded).previousElementSibling.focus()
})
function group(key, caption, symbol, children) {
  const folder = typeof caption === 'string'
  const category = key === 'annotations'
  const box = el('div', '', 'nav-group')
  let expanded = expandedGroups.get(key) ?? !(folder || category)
  const head = button(caption, toggleGroup, symbol, folder ? 'folder' : 'tree-head')
  function toggleGroup() {
    expanded = !expanded
    expandedGroups.set(key, expanded)
    head.setAttribute('aria-expanded', String(expanded))
  }
  if (folder) head.title = caption
  if (category) head.classList.add('category')
  head.append(icon('right'))
  head.setAttribute('aria-expanded', String(expanded))
  const items = el('div', '', 'nav-items')
  items.append(...children)
  box.append(head, items)
  if (folder) return box
  const section = el('div', '', 'tree')
  section.append(box)
  return section
}
function sidebar() {
  if (!selected) return
  function tab(key, title, symbol) {
    const b = button(recordTabs.has(title) ? agentName(title) : () => t(title), () => show(key), symbol)
    b.dataset.page = key
    b.setAttribute('aria-current', String(page === key))
    return b
  }
  let topics = $('project-topics')
  if (!topics) {
    const tasks = el('h3', () => `${t('tasks')} (${caseCount})`)
    tasks.prepend(icon('tasks'))
    const cases = el('div', '', 'nav-group')
    cases.append(tasks, tab('cases', 'cases', 'board'), tab('list', 'list', 'list'), tab('archive', 'archive', 'archive'))
    const ideas = el('div', '', 'tree')
    ideas.append(tab('ideas', 'ideas', 'ideas'))
    const history = el('div', '', 'tree')
    history.append(
      tab('history', 'history', 'history'),
      tab('contexts', 'contexts', 'chat'),
      tab('sizes', 'sizes', 'sizes'),
      tab('journal', 'journal', 'journal'),
      tab('backup', 'backup', 'archive'),
    )
    topics = el('div')
    topics.id = 'project-topics'
    nav.replaceChildren(tab('home', 'home', 'home'), cases, ideas, history, topics)
  } else {
    translateLabels(nav)
    markPage()
  }
  function file(path, label) {
    const row = button(label, () => open.document(path), 'file')
    row.dataset.document = path
    row.title = recordLabel(path)
    return row
  }
  const folders = new Map()
  for (const { path } of docs) {
    const at = path.lastIndexOf('/'),
      dir = path.slice(0, at + 1)
    if (!folders.has(dir)) folders.set(dir, [])
    folders.get(dir).push(file(path, path.slice(at + 1)))
  }
  const links = []
  for (const [folder, items] of folders) {
    if (!folder) {
      links.push(...items)
      continue
    }
    links.push(group(folder, folder.slice(0, -1), 'folder', items))
  }
  const entries = records.map(({ name }) => {
    const [symbol, label] = recordTabs.get(name)
    const item = tab(name === NAMES.map ? 'map' : name, name, symbol)
    item.dataset.record = name
    localize(item, () => {
      item.title = t(label)
    })
    return item
  })
  const groups = [group('shift', () => 'Shift', 'layers', [tab('instructions', 'instructions', 'instructions'), ...entries])]
  if (always.length)
    groups.push(
      group(
        'always',
        () => t('alwaysFiles') + ' (' + always.length + ')',
        'folder',
        always.map(({ path }) => file(path, recordLabel(path))),
      ),
    )
  if (links.length) groups.push(group('documentation', () => `${t('documentation')} (${docs.length})`, 'folder', links))
  if (knowledge.length) {
    const buttons = knowledge.map(({ path }) => file(path, recordLabel(path)))
    groups.push(group('annotations', () => `${t('annotations')} (${knowledge.length})`, 'folder', buttons))
  }
  topics.replaceChildren(
    ...groups,
    tab('code', 'codeMap', 'code'),
    group('decisions', () => t('decisions'), 'shield', [
      tab('builtins', 'decisionBuiltIn', 'lock'),
      tab('decisions', 'decisionPermanent', 'check'),
      tab('temporary', 'decisionTemporary', 'history'),
    ]),
  )
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !currentDraft && !e.defaultPrevented && !projectMenu.matches(':popover-open')) {
    if (document.body.classList.contains('expanded')) toggle.focus()
    dismissMenu()
  }
})
let dispose
const views = viewLifecycle({
  editor: () => content.querySelector('[data-decision-editor]'),
  editing: () => !!currentDraft,
  hidden: () => document.visibilityState !== 'visible',
  dragging: () => !!document.querySelector('.drop'),
  fetchView: (section, options) => request(endpoint(section), undefined, options),
  publish(view, { data, etag }) {
    if (view.board || view.home) {
      const model = view.board ?? view.home
      model.update(data)
      view.etag = etag
      index(view.home ? 'cases' : page, model.data())
    } else if (view.signature === JSON.stringify(visibleRecords(page, data))) {
      view.etag = etag
    } else if (view.journal) {
      const reads = visibleRecords(page, data)
      view.journal.update(reads)
      view.signature = JSON.stringify(reads)
      view.etag = etag
    } else {
      clearContent()
      render(page, view.section, data, etag)
    }
  },
})
const { watch, refresh: refreshVisible } = views
function clearContent() {
  dispose?.()
  dispose = undefined
  views.guard(undefined)
  content.classList.remove('reading')
  delete content.dataset.reportView
  content.replaceChildren()
}
function loadView(start) {
  dismissMenu()
  $('error').textContent = ''
  return views.load(start)
}

function resetView() {
  watch(null)
  clearContent()
  window.scrollTo(0, 0)
}
let currentDraft, disposeEditor
async function followReference(href) {
  const [kind, raw, heading] = href.split('/')
  const key = decodeURIComponent(raw)
  if (kind === '#case') return edit(key)
  if (currentDraft) close()
  if (kind === '#doc') return open.document(key, heading && decodeURIComponent(heading))
  if (kind === '#shift') return open.shift(key)
  if (!(await show('ideas'))) return
  const item = document.querySelector(`[data-idea="${CSS.escape(key)}"]`)
  if (!item) throw Error(t('noTarget'))
  item.focus({ preventScroll: true })
  item.scrollIntoView({ block: 'center' })
}
function setDialog(draft, links, candidates) {
  disposeEditor?.()
  disposeEditor = undefined
  currentDraft = draft
  watch()
  if (!draft) return
  const project = selected,
    path = endpoint('cases'),
    row = draft.row
  disposeEditor = mountEditor(overlay, {
    draft,
    back: views.active?.home ? (homePositions.get(project).section === 'cases' ? 'cases' : 'back') : undefined,
    preferences,
    close,
    links,
    candidates,
    openCase: edit,
    openReference: followReference,
    comment: (action, input) => api(path, { action, input: { ...input, id: row.id, revision: row.revision } }),
    async save(changes) {
      await api(path, {
        action: row ? 'update' : 'create',
        input: { ...changes, ...(row ? { id: row.id, revision: row.revision } : {}) },
      })
      if (selected !== project || currentDraft !== draft) return
      setDialog(null)
      const view = views.active
      if (view?.board || view?.home) await refreshVisible(true)
      if (view === views.active && selected === project && view?.section !== boardPath) {
        // The dialog has already closed. A later save can finish before this read.
        const pending = api(`${path}?view=board`)
        latestCaseRead = pending
        const active = await pending
        if (project === selected && latestCaseRead === pending) index('cases', active)
      }
    },
  })
}
function close() {
  setDialog(null)
  if (views.active) void run(refreshVisible)
}
async function overview(projects) {
  const result = await loadView(() => Promise.all([projects ?? api('projects'), loadSettings('settings')]))
  if (!result) return
  const [items, settings] = result
  setDialog(null)
  resetView()
  selected = undefined
  reportHeader()
  sizeReports.clear()
  docs = []
  always = []
  knowledge = []
  caseCount = 0
  known = items
  frame(settings)
  for (const item of known) {
    const b = button('', () => activate(item.id), 'folder', 'entry project')
    const label = el('div')
    label.append(el('strong', item.name), el('small', item.root))
    b.append(label, icon('right'))
    content.append(b)
  }
  if (!known.length) content.append(el('p', () => t('noProjects'), 'empty'))
}
const homePositions = new Map()
let latestCaseRead
let sizeRole = 'main'
let journalFilters = { query: '', session: '' }
const sizeReports = new Map()
function sectionPath(key) {
  if (key === 'map' || key === 'home') return mapPath
  if (recordTabs.has(key)) return `records?id=${encodeURIComponent(key)}`
  if (key === 'temporary') return 'decisions'
  if (key === 'journal') return 'contexts'
  return key === 'archive' ? `${boardPath}&archive=true` : boards.includes(key) ? boardPath : key
}
function remember(key) {
  page = key
  opened.set(selected, document.body.classList.contains('on-report') ? 'home/' + key : key)
  sessionStorage.setItem('open-projects', JSON.stringify([...opened]))
}
async function activate(id) {
  if (id === selected) {
    dismissMenu()
    return
  }
  const entry = opened.get(id)
  const report = reports.find(key => entry === 'home/' + key)
  const saved = report ?? entry
  const key =
    saved &&
    (recordTabs.has(saved) ||
      boards.includes(saved) ||
      [
        'home',
        'builtins',
        'contexts',
        'decisions',
        'temporary',
        'journal',
        'sizes',
        'instructions',
        'ideas',
        'settings',
        'history',
        'backup',
        'code',
        'usage',
      ].includes(saved))
      ? saved
      : 'home'
  const path = suffix => `project/${id}/${suffix}`
  // Do not change the active project or its handlers while the next view is loading.
  const section = sectionPath(key)
  const result = await loadView(() => {
    const pending = viewRequest(path(section), key)
    const forIndex = name => (name === section ? pending.then(result => result?.data) : api(path(name)).catch(() => null))
    return Promise.all([loadSettings(path('settings')), pending, forIndex(mapPath), forIndex(boardPath)])
  })
  if (!result) return
  const [settings, view, map, active] = result
  setDialog(null)
  const board = boards.includes(key) && views.active?.board
  if (!board) resetView()
  selected = id
  sizeRole = 'main'
  journalFilters = { query: '', session: '' }
  sizeReports.clear()
  filters = {}
  reportHeader(key, !!report)
  remember(key)
  readIndex(map)
  caseCount = active?.length ?? 0
  frame(settings)
  if (board) {
    window.scrollTo(0, 0)
    watch({ section, etag: view.etag, board })
    board.switchProject(key, view.data, preferences)
  } else render(key, section, view.data, view.etag, active)
}
function readIndex(data) {
  const map = data?.map
  records = data?.records?.filter(item => recordTabs.has(item.name)) ?? (map ? [{ name: NAMES.map }] : [])
  glossaryPath = data?.glossaryPath ?? records.find(item => item.name === NAMES.glossary)?.path
  const paths = new Set(records.map(item => item.path))
  const files = mapLinks(map || '', data?.labels).filter(item => item.path && !item.section && !paths.has(item.path))
  knowledge = files.filter(item => item.knowledge)
  always = files.filter(item => item.always)
  docs = files.filter(item => !item.knowledge && !item.always)
}
function index(key, data) {
  if (key === 'map' || key === 'home') readIndex(data)
  else if (['cases', 'list'].includes(key)) {
    latestCaseRead = undefined
    if (caseCount !== data.length) {
      caseCount = data.length
      translateLabels(nav)
    }
    return
  } else return
  sidebar()
}
async function recordRequest(path) {
  try {
    return await request(`${path}${path.includes('?') ? '&' : '?'}view=edit`)
  } catch (error) {
    // Readable linked documents can be outside the set of safe write destinations.
    if (error.status !== 400) throw error
    return request(path)
  }
}
async function viewRequest(path, key) {
  // The size view loads its own report once navigation has been accepted.
  if (key === 'sizes') return {}
  if (key === 'decisions' || key === 'temporary') return recordRequest(path)
  try {
    return await request(path)
  } catch (error) {
    // A failed index must not block access to the board and the other sections.
    if (key === 'home' && (error.status || error instanceof Disconnected)) return { data: null }
    if (
      (key === 'backup' || key === 'ideas' || key === 'instructions' || key === 'builtins' || recordTabs.has(key)) &&
      error.status === 404
    )
      return { data: null }
    throw error
  }
}
async function show(key) {
  const section = sectionPath(key)
  const result = await loadView(() => viewRequest(endpoint(section), key))
  if (!result) return
  const { data, etag } = result
  const resume = key === 'home' && document.body.classList.contains('on-report')
  reportHeader(key)
  remember(key)
  markPage()
  index(key, data)
  if (views.active?.board && boards.includes(key)) {
    window.scrollTo(0, 0)
    const { board } = views.active
    watch({ section, etag, board })
    board.setPage(key)
    board.update(data)
    return
  }
  resetView()
  render(key, section, data, etag, undefined, resume)
  return true
}
function visibleRecords(key, data) {
  if (key === 'journal') return data.filter(item => item.kind === 'read')
  if (key === 'contexts') return data.filter(item => item.kind !== 'read')
  return data
}
function boardOptions() {
  return {
    get filters() {
      return filters
    },
    remember: next => {
      filters = next
    },
    preferences,
    open: edit,
    move: async (row, status) => {
      const project = selected
      const saved = await api(endpoint('cases'), { action: 'update', input: { id: row.id, revision: row.revision, status } })
      if (project !== selected) return
      const view = views.active
      if (view?.section !== boardPath) return
      const model = view.board ?? view.home
      model.moved(saved)
      // The server counts archived children too. Refresh the aggregate after a move.
      if (row.parent) await refreshVisible(true)
    },
  }
}

function render(key, section, data, etag, activeCases, resume = false) {
  if (key === 'home') {
    const collapsed = document.body.classList.contains('collapsed')
    document.body.classList.remove('collapsed')
    document.body.classList.add('on-home')
    updateMenu()
    titleBar()
    if (!homePositions.has(selected)) homePositions.set(selected, { query: '', scroll: 0 })
    const root = endpoint('')
    const rows = boardRows(activeCases ?? [])
    const [ready, setReady] = createSignal(activeCases ? 'ready' : 'loading')
    const view = {
      section: boardPath,
      home: {
        ...rows,
        update(data) {
          rows.update(data)
          setReady('ready')
        },
      },
    }
    watch(view)
    async function loadCases() {
      setReady('loading')
      try {
        await refreshVisible(true)
      } catch {
        if (views.active === view) setReady('failed')
      }
    }
    if (!activeCases) void loadCases()
    const home = renderHome(content, {
      root,
      resume,
      board: boardOptions(),
      cases: () => (ready() === 'ready' ? rows.data() : ready() === 'failed' ? null : undefined),
      loadCases,
      cancel: views.cancel,
      edit,
      follow: followReference,
      document: open.document,
      unavailable: data === null,
      position: homePositions.get(selected),
      documents: [...always, ...docs],
      notes: knowledge,
      history: api(endpoint('history')),
      open: path => open.document(path, undefined, { back: 'home' }),
      shift: id => open.shift(id, 'home'),
      show,
    })
    latestCaseRead = undefined
    dispose = () => {
      home()
      document.body.classList.remove('on-home')
      titleBar()
      document.body.classList.toggle('collapsed', collapsed)
      updateMenu()
    }
    return
  }
  if (!boards.includes(key)) content.classList.add('reading')
  const report = document.body.classList.contains('on-report')
  if (report) content.dataset.reportView = key
  if (section === 'contexts') {
    data = visibleRecords(key, data)
    const signature = JSON.stringify(data)
    if (report && key === 'journal') {
      const journal = renderJournal(content, data, journalFilters, id => open.context(id, key), views.cancel)
      watch({ section, etag, signature, journal })
      dispose = journal.dispose
      return
    }
    watch({ section, etag, signature })
  }
  if (boards.includes(key)) {
    const board = renderBoard(content, { ...boardOptions(), page: key, data })
    watch({ section, etag, board })
    dispose = board.dispose
  } else if (key === 'backup') {
    if (!data) content.append(el('p', () => t('oldServer')))
    else
      renderBackup(content, data, id =>
        detail(
          'backup',
          `backup?id=${id}`,
          text => {
            content.append(el('pre', text))
          },
          id.slice(0, 12),
        ),
      )
  } else if (key === 'sizes') {
    const role = sizeRole
    const path = endpoint(`sizes?id=${role}`)
    if (!sizeReports.has(role))
      sizeReports.set(
        role,
        sizeReport(role, projectWrites(selected), () => api(path)),
      )
    dispose = renderSizes(content, sizeReports.get(role), {
      glossaryPath,
      role: async role => {
        sizeRole = role
        await show('sizes')
      },
      open: row => {
        const { path, target } = row
        if (target === 'letter')
          return detail(
            'sizes',
            `history?id=${encodeURIComponent(path)}&view=letter`,
            data => reader(content, { text: data.letter, caseIds: data.caseIds, openCase: edit, follow: followReference }),
            `${shiftLabel(path)} · ${agentName(NAMES.letter)}`,
          )
        if (target === 'history')
          return detail(
            'sizes',
            `history?id=${encodeURIComponent(path)}`,
            data => renderShift(content, data, edit, reader),
            shiftLabel(path),
          )
        if (target === 'decisions')
          return detail('sizes', `decisions?view=${role}`, text => reader(content, { text, follow: sizeReference }), `decisions · ${role}`)
        if (target === 'document') return sizeDocument(path)
        const file = records.find(record => record.path === path)
        if (!file) throw Error(t('recordUnavailable'))
        const key = file.name === NAMES.map ? 'map' : file.name
        const map = key === 'map'
        return detail(
          'sizes',
          map ? `map?view=${role}` : sectionPath(key),
          text => renderRecords(content, key, text, { ...open, document: sizeDocument, reference: sizeReference }, reader),
          map ? `${agentName(file.name)} · ${role}` : agentName(file.name),
        )
      },
      canOpen: row => (row.target === 'record' ? records.some(record => record.path === row.path) : !!row.target),
    })
  } else if (key === 'instructions' || key === 'builtins') {
    if (data) dispose = renderInstructions(content, data)
    else content.append(el('p', () => t('oldServer')))
  } else if (key === 'code') {
    dispose = renderCodeMap(content, data, endpoint('code'), path => open.document(path, undefined, { back: 'code' }))
  } else if (key === 'ideas') {
    if (!data) {
      content.append(el('p', () => t('oldServer')))
      return
    }
    const path = endpoint('ideas')
    dispose = renderIdeas(content, {
      items: data,
      follow: followReference,
      guard: views.guard,
      write: async changes => {
        try {
          return await api(path, { action: 'save', input: changes })
        } catch (error) {
          if (error.message === 'Unknown operation') throw Error(t('oldServer'))
          if (error.status === 409) throw Error(t('ideaConflict'))
          throw error
        }
      },
    })
  } else if (section === 'decisions') {
    dispose = reader(content, { ...workingCopy(data, undefined, key), follow: followReference })
  } else dispose = renderRecords(content, key, data, open, reader)
}
async function detail(key, path, render, label) {
  const data = await views.load(async () => {
    try {
      if (path.startsWith('document?') && !path.includes('&view=worker')) return (await recordRequest(endpoint(path))).data
      return await api(endpoint(path))
    } catch (error) {
      if (path.startsWith('history?') && error.status === 400) throw Error(t('missedShift'))
      throw error
    }
  })
  if (data === undefined) return
  dismissMenu()
  reportHeader(key)
  resetView()
  page = key
  markPage()
  const bar = detailBar(key, label)
  dispose = render(data, bar)
}
function detailBar(key, label) {
  content.classList.add('reading')
  const bar = el('div', '', 'detail-nav')
  bar.append(
    button(
      () => t('back'),
      () => show(key),
      'left',
      'back',
    ),
  )
  if (label) {
    const path = el('small', label)
    path.title = label
    bar.append(path)
  }
  content.append(bar)
  return bar
}
function workingCopy(data, path, key) {
  if (typeof data === 'string') return { text: data }
  return {
    text: data.text,
    edit: {
      revision: data.revision,
      budget: data.budget,
      shadow: data.shadow,
      sourceFile: data.sourceFile,
      addressHeading: data.addressHeading,
      range: data.range,
      hints: data.hints,
      path: endpoint(path ? `document?id=${encodeURIComponent(path)}` : 'decisions'),
      decisions: path ? undefined : key === 'temporary' ? 'temporary' : 'permanent',
      guard: views.guard,
    },
  }
}
async function sizeReference(href) {
  if (sizeRole !== 'worker') return followReference(href)
  const [kind, raw, heading] = href.split('/')
  if (kind === '#doc') return sizeDocument(decodeURIComponent(raw), heading && decodeURIComponent(heading))
}
function sizeDocument(path, section, options) {
  return open.document(path, section, { ...options, back: 'sizes' })
}
function readDocument(data, path, section, anchor, bar) {
  if (page === 'map' || page === 'home') markPage(path)
  const navigate = page === 'sizes' ? sizeDocument : open.document
  return reader(content, {
    ...workingCopy(data, path),
    navigation: bar,
    path,
    section,
    anchor,
    follow: page === 'sizes' ? sizeReference : followReference,
    openDocument: (file, hash) => navigate(file, undefined, { anchor: hash }),
    code: data.code,
    codeEndpoint: endpoint('code'),
  })
}
const open = {
  reference: followReference,
  document: (path, section, { anchor, address, back = 'map' } = {}) => {
    const query = new URLSearchParams({ id: path })
    if (address) query.set('address', address)
    if (back === 'sizes' && sizeRole === 'worker') query.set('view', 'worker')
    if (section && !address) query.set('heading', section)
    return detail(back, `document?${query}`, (data, bar) => readDocument(data, path, section, anchor, bar), section || recordLabel(path))
  },
  shift: (id, back = 'history') => {
    const path = `history?id=${encodeURIComponent(id)}`
    const target = endpoint(path)
    return detail(
      back,
      path,
      data => {
        const current = views.current()
        return renderShift(
          content,
          data,
          edit,
          reader,
          async () => {
            await api(target, { action: 'discard', input: { revision: data.cleanup } })
            if (current()) await show('history')
          },
          shiftCleanup,
        )
      },
      shiftLabel(id),
    )
  },
  context: (id, key) => detail(key, `contexts?id=${encodeURIComponent(id)}`, data => renderContext(content, data, reader, glossaryPath)),
}
async function edit(id) {
  dismissMenu()
  const result = await views.overlay(() => api(endpoint(`cases?view=editor${id ? `&id=${encodeURIComponent(id)}` : ''}`)))
  if (result === undefined) return
  // A running server from before hierarchies returns the case or the list directly.
  const row = 'row' in result ? result.row : id ? result : null
  setDialog(startDraft(row, preferences.initial), result.links, result.candidates)
}
document.addEventListener('visibilitychange', () => {
  scheduleHealth(true)
  watch()
  void refreshVisible().catch(() => {})
})
async function initialView() {
  try {
    known = await api('projects')
    if (initialId && known.some(p => p.id === initialId)) await activate(initialId)
    else await overview(known)
  } catch (error) {
    // A parallel request or health reply cannot restore the missing first view.
    if (!currentSettings && error instanceof Disconnected) setMissingView(true)
    throw error
  }
}
mountConnection($('connection'), missingView, async () => {
  if (missingView()) return initialView()
  if (views.active && !currentDraft) return refreshVisible()
  await checkHealth()
})
scheduleHealth()
export const ready = run(initialView).finally(() => {
  // Wait for the first view's language before mounting shared controls. Keep navigation on errors.
  $('project-name').hidden = false
  if (!currentSettings) theme()
  $('collapse').append(toggle)
  $('theme').append(settingsButton, themeButton)
  $('projects').append(catalog)
  translateLabels($('projects'))
  languageSwitch($('language'), changeLanguage)
  updateMenu()
})
