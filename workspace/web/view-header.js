import { NAMES } from '../../core/src/layout'
import { labels as sectionLabels } from './home-sections'
import { t } from './i18n'
import { $, el, icon, localize, run } from './ui'

export const reports = ['sizes', 'journal']
export const recordTabs = new Map([
  [NAMES.map, ['board', 'projectMap']],
  [NAMES.glossary, ['book', 'projectGlossary']],
  [NAMES.board, ['tasks', 'projectBoard']],
])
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
export const boards = caseModes.map(([name]) => name)
export const modesByPage = new Map()
for (const group of [caseModes, historyModes, ruleModes]) {
  for (const [name] of group) modesByPage.set(name, group)
}

// These controls survive navigation. A superseded request must never disable
// a shortcut on the new page. The view lifecycle accepts only the last choice.
function navigationButton(label, symbol, action) {
  const link = el('button')
  link.onclick = () => run(action)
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

export function canvasReturn(go, overview = false) {
  const link = navigationButton(overview ? 'homeOverview' : 'backToCanvas', 'left', go)
  link.classList.add('canvas-return')
  if (overview) link.classList.add('back')
  return link
}

export function workspaceHeader(content, show, records, section) {
  const viewLink = (key, label, symbol) => navigationButton(label, symbol, () => show(key))
  const reportTools = el('nav')
  reportTools.id = 'report-tools'
  localize(reportTools, () => reportTools.setAttribute('aria-label', t('reports')))
  for (const key of reports) {
    const link = viewLink(key, key, key)
    link.dataset.report = key
    reportTools.append(link)
  }
  const returnHome = canvasReturn(() => show('home'))
  returnHome.id = 'back-to-canvas'

  const modes = el('div')
  const viewTitle = el('h2', '', 'view-title')
  const actions = el('div')
  actions.hidden = true
  actions.id = 'view-actions'
  actions.append(returnHome, modes)
  new ResizeObserver(revealMode).observe(modes)
  content.before(viewTitle, actions)
  $('theme').before(reportTools)

  function viewModes(key) {
    if (recordTabs.has(key))
      return records().map(({ name }) => {
        const [symbol, label] = recordTabs.get(name)
        return [name, label, symbol]
      })
    return modesByPage.get(key) ?? []
  }
  function viewLabel(key) {
    if (key === 'home') return sectionLabels[section()]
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

  function detailBar(key, label) {
    content.classList.add('reading')
    const bar = el('div', '', 'detail-nav')
    const go = () => show(key)
    const link = key === 'home' ? canvasReturn(go) : navigationButton('back', 'left', go)
    link.classList.add('back')
    bar.append(link)
    if (label) {
      const path = el('small', label)
      path.title = label
      bar.append(path)
    }
    content.append(bar)
    return bar
  }

  return { viewHeader, detailBar, revealMode }
}
