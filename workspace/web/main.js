import '@ui-sdk/core/web.css'
import { createSignal, flush } from 'solid-js'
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
import { languageSwitch, projectSwitch } from './components/navigation'
import { reader } from './components/reader'
import { startDraft } from './draft'
import { mountEditor } from './editor'
import { renderHome } from './home'
import { labels as sectionLabels } from './home-sections'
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
  overlay = $('overlay')
const opened = new Map(JSON.parse(sessionStorage.getItem('open-projects') || '[]'))
let page,
  filters = {}
const mapPath = 'map?view=index'
const recordTabs = new Map([
  [NAMES.map, ['board', 'projectMap']],
  [NAMES.glossary, ['book', 'projectGlossary']],
  [NAMES.board, ['tasks', 'projectBoard']],
])
const boardPath = 'cases?view=board'
const [known, setKnown] = createSignal([])
const [selected, setSelected] = createSignal(null)
const initialId = new URLSearchParams(location.search).get('project')
const endpoint = section => `project/${selected()}/${section}`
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
  revealMode()
}

function appearance() {
  const settings = currentSettings ?? defaults
  const saved = localStorage.getItem(preferenceKey('language'))
  const language = languages.includes(saved) ? saved : settings.ui.language
  preferences = configure({ ...settings, ui: { ...settings.ui, language } })
  $('notice').textContent = currentSettings === defaults ? t('legacyServer') : ''
  // Adopt the first saved per-view choice when upgrading. Configured defaults
  // stay local to their view until the user clicks the theme button.
  const key = preferenceKey('theme')
  const legacy = localStorage.getItem(key)
  if (!localStorage.getItem('shift:theme') && legacy) localStorage.setItem('shift:theme', legacy)
  sessionStorage.setItem(key, preferences.theme)
  theme()
  settingsButton.title = t('projectSettings')
  settingsButton.setAttribute('aria-label', settingsButton.title)
}

function preferenceKey(name) {
  return `${name}:${selected() || 'overview'}`
}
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

async function openSettings() {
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
function viewLink(key, label, symbol) {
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
  const link = viewLink(key, key, key)
  link.dataset.report = key
  reportTools.append(link)
}
const returnHome = viewLink('home', 'backToCanvas', 'left')
returnHome.id = 'back-to-canvas'
returnHome.className = 'canvas-return'
const modes = el('div')
const viewTitle = el('h2', '', 'view-title')
const actions = el('div')
actions.hidden = true
actions.id = 'view-actions'
actions.append(returnHome, modes)
new ResizeObserver(revealMode).observe(modes)
content.before(viewTitle, actions)
$('theme').before(reportTools)

let glossaryPath,
  records = [],
  knowledge = [],
  always = [],
  docs = []

// Only offer other views of the open material. The canvas owns section changes.
const caseModes = [
  ['cases', 'cases', 'board'],
  ['list', 'list', 'list'],
  ['archive', 'archive', 'archive'],
]
const historyModes = [
  ['history', 'history', 'history'],
  ['contexts', 'contexts', 'chat'],
  ['backup', 'backup', 'archive'],
]
const ruleModes = [
  ['decisions', 'decisionPermanent', 'check'],
  ['temporary', 'decisionTemporary', 'history'],
  ['builtins', 'decisionBuiltIn', 'lock'],
  ['instructions', 'instructions', 'instructions'],
]
const boards = caseModes.map(([name]) => name)
const modesByPage = new Map()
for (const group of [caseModes, historyModes, ruleModes]) {
  for (const [name] of group) modesByPage.set(name, group)
}
function viewModes(key) {
  if (recordTabs.has(key))
    return records.map(({ name }) => {
      const [symbol, label] = recordTabs.get(name)
      return [name, label, symbol]
    })
  return modesByPage.get(key) ?? []
}
function viewLabel(key) {
  if (key === 'home') return sectionLabels[homePositions.get(selected())?.section]
  if (key === 'code') return 'codeMap'
  return recordTabs.get(key)?.[1] ?? key
}
function viewHeader(key, detail = false) {
  const report = reports.includes(key)
  document.body.classList.toggle('on-report', report)
  for (const link of reportTools.children) {
    if (link.dataset.report === key) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  actions.hidden = !key || key === 'home'
  const group = detail ? [] : viewModes(key)
  viewTitle.replaceChildren()
  if (!report && !group.length && (detail || key !== 'home')) {
    const title = viewLabel(key)
    if (title) viewTitle.append(el('span', () => t(title)))
  }
  if (modes.children.length !== group.length || group.some(([name], index) => modes.children[index].dataset.page !== name)) {
    modes.replaceChildren(
      ...group.map(([name, label, symbol]) => {
        const link = viewLink(name, label, symbol)
        link.dataset.page = name
        if (recordTabs.has(name)) link.dataset.record = name
        return link
      }),
    )
  }
  for (const link of modes.children) link.setAttribute('aria-current', String(link.dataset.page === key))
  revealMode()
}
function revealMode() {
  const active = modes.querySelector('[aria-current=true]')
  if (active) modes.scrollLeft = active.offsetLeft - (modes.clientWidth - active.offsetWidth) / 2
}

function frame(settings) {
  currentSettings = settings
  setMissingView(false)
  appearance()
  translateLabels($('shell'))
  settingsButton.hidden = !selected()
  const project = known().find(item => item.id === selected())
  document.title = project ? project.name + ' · Shift' : 'Shift'
  if (project) {
    history.replaceState(null, '', '/?project=' + encodeURIComponent(project.id))
    localStorage.setItem('shift:last-project', project.id)
  }
}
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
  const project = selected(),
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
      if (selected() !== project || currentDraft !== draft) return
      setDialog(null)
      const view = views.active
      if (view?.board || view?.home) await refreshVisible(true)
    },
  })
}
function close() {
  setDialog(null)
  if (views.active) void run(refreshVisible)
}
const homePositions = new Map()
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
  opened.set(selected(), key)
  sessionStorage.setItem('open-projects', JSON.stringify([...opened]))
}
async function activate(id) {
  if (id === selected()) return
  const saved = opened.get(id)
  const key =
    recordTabs.has(saved) || modesByPage.has(saved) || reports.includes(saved) || ['ideas', 'code'].includes(saved) ? saved : 'home'
  const path = suffix => `project/${id}/${suffix}`
  // Do not change the active project or its handlers while the next view is loading.
  const section = sectionPath(key)
  const result = await loadView(() => {
    const pending = viewRequest(path(section), key, !selected())
    const map = section === mapPath ? pending.then(result => result.data) : api(path(mapPath)).catch(() => null)
    const rows = key === 'home' ? api(path(boardPath)).catch(() => null) : undefined
    return Promise.all([loadSettings(path('settings')), pending, map, rows])
  })
  if (!result) return
  const [settings, view, map, active] = result
  setDialog(null)
  const board = boards.includes(key) && views.active?.board
  if (!board) resetView()
  // The page cache and settings read the project ID synchronously.
  setSelected(id)
  flush()
  sizeRole = 'main'
  journalFilters = { query: '', session: '' }
  sizeReports.clear()
  filters = {}
  remember(key)
  readIndex(map)
  frame(settings)
  viewHeader(key)
  if (view.error) throw view.error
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
async function recordRequest(path) {
  try {
    return await request(`${path}${path.includes('?') ? '&' : '?'}view=edit`)
  } catch (error) {
    // Readable linked documents can be outside the set of safe write destinations.
    if (error.status !== 400) throw error
    return request(path)
  }
}
async function viewRequest(path, key, entering) {
  // The size view loads its own report once navigation has been accepted.
  if (key === 'sizes') return {}
  try {
    if (key === 'decisions' || key === 'temporary') return await recordRequest(path)
    return await request(path)
  } catch (error) {
    // A failed index must not block access to the board and the other sections.
    if (key === 'home' && (error.status || error instanceof Disconnected)) return { data: null }
    if (
      (key === 'backup' ||
        key === 'ideas' ||
        key === 'instructions' ||
        key === 'builtins' ||
        key === NAMES.glossary ||
        key === NAMES.board) &&
      error.status === 404
    )
      return { data: null }
    // A failed first view must not cut off its independently loaded siblings.
    if (entering && error.status && (modesByPage.has(key) || key === 'map')) return { error }
    throw error
  }
}
async function show(key) {
  const section = sectionPath(key)
  const result = await loadView(() => viewRequest(endpoint(section), key, !!views.active?.home))
  if (!result) return
  if (result.error) {
    resetView()
    viewHeader(key)
    throw result.error
  }
  const { data, etag } = result
  const resume = key === 'home' && document.body.classList.contains('on-report')
  if (key === 'map' || key === 'home') readIndex(data)
  viewHeader(key)
  remember(key)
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
      const project = selected()
      const saved = await api(endpoint('cases'), { action: 'update', input: { id: row.id, revision: row.revision, status } })
      if (project !== selected()) return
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
    document.body.classList.add('on-home')
    if (!homePositions.has(selected())) homePositions.set(selected(), { query: '', scroll: 0 })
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
      position: homePositions.get(selected()),
      documents: [...always, ...docs],
      notes: knowledge,
      history: api(endpoint('history')),
      open: path => open.document(path, undefined, { back: 'home' }),
      shift: id => open.shift(id, 'home'),
      show,
    })
    dispose = () => {
      home()
      document.body.classList.remove('on-home')
    }
    return
  }
  if (!boards.includes(key)) content.classList.add('reading')
  if (reports.includes(key)) content.dataset.reportView = key
  if (section === 'contexts') {
    data = visibleRecords(key, data)
    const signature = JSON.stringify(data)
    if (key === 'journal') {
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
        sizeReport(role, projectWrites(selected()), () => api(path)),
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
  viewHeader(key, true)
  resetView()
  page = key
  const bar = detailBar(key, label)
  dispose = render(data, bar)
}
function detailBar(key, label) {
  content.classList.add('reading')
  const bar = el('div', '', 'detail-nav')
  bar.append(
    button(
      () => t(key === 'home' ? 'backToCanvas' : 'back'),
      () => show(key),
      'left',
      key === 'home' ? 'back canvas-return' : 'back',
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
      data =>
        renderShift(
          content,
          data,
          edit,
          reader,
          async () => {
            const current = views.current()
            await api(target, { action: 'discard', input: { revision: data.cleanup } })
            if (current()) await show('history')
          },
          shiftCleanup,
        ),
      shiftLabel(id),
    )
  },
  context: (id, key) => detail(key, `contexts?id=${encodeURIComponent(id)}`, data => renderContext(content, data, reader, glossaryPath)),
}
async function edit(id) {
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
let projectRequest
async function loadProjects() {
  const pending = api('projects')
  projectRequest = pending
  const projects = await pending
  if (pending === projectRequest && JSON.stringify(projects) !== JSON.stringify(known())) setKnown(projects)
  return projects
}
async function initialView() {
  try {
    const result = await views.load(async () => {
      const projects = await loadProjects()
      const last = localStorage.getItem('shift:last-project')
      const target =
        initialId !== null ? projects.find(item => item.id === initialId) : (projects.find(item => item.id === last) ?? projects[0])
      return target ? { id: target.id } : { settings: await loadSettings('settings') }
    })
    if (!result) return
    if (result.id) {
      await activate(result.id)
      return
    }
    frame(result.settings)
    content.replaceChildren(el('p', () => t(initialId !== null ? 'missingProject' : 'noProjects'), 'empty'))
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
  projectSwitch(
    $('project-name'),
    known,
    selected,
    () => {
      // Reopening the selector supersedes a pending switch, even if the user
      // keeps the current value and the control emits no change.
      views.cancelPending()
      return loadProjects()
    },
    activate,
  )
  $('project-name').hidden = false
  settingsButton.hidden = !selected()
  if (!currentSettings) theme()
  $('theme').append(settingsButton, themeButton)
  languageSwitch($('language'), changeLanguage)
})
