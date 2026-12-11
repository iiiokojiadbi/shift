import { button, date, el, heading, icon, run, select } from './ui.js'

const names = { Hold: 'Отложено', 'To Do': 'К работе', 'In Progress': 'В работе', Done: 'Готово' }
const views = { cases: 'Канбан-доска', list: 'Все дела', archive: 'Архив' }
function card(row, open) {
  const b = button('', () => open(row.id), null, 'card')
  b.title = row.title
  const top = el('div', row.id, 'meta')
  if (row.total) {
    const n = row.done
    const progress = el('span', `${n}/${row.total}`, 'progress')
    progress.prepend(icon(n === row.total ? 'check' : 'tasks'))
    top.append(progress)
  }
  b.append(top, el('strong', row.title))
  const info = el('div', '', 'meta details')
  if (row.updatedAt) info.append(el('span', date(row.updatedAt)))
  if (row.commentCount) {
    const comments = el('span', String(row.commentCount))
    comments.prepend(icon('chat'))
    info.append(comments)
  }
  if (row.shiftId) info.append(icon('history'))
  if (info.childNodes.length) b.append(info)
  return b
}
export function renderBoard(content, page, data, filters, open, move) {
  const board = page === 'cases'
  const head = heading(views[page])
  if (page !== 'archive') head.append(button('Новое дело', () => open(null), 'plus', 'primary'))
  const tools = el('div', '', 'filters'),
    group = el('div', '', 'group')
  const body = el('div')
  function filter(key, label, choices) {
    return select(label, choices, filters[key] || '', v => {
      filters[key] = v
      draw()
    })
  }
  for (const [v, label] of [
    ['', 'Все дела'],
    ['open', 'Незавершенные'],
  ]) {
    const toggle = button(label, () => {
      filters.state = v
      draw()
    })
    toggle.dataset.state = v
    group.append(toggle)
  }
  tools.append(group)
  if (!board) tools.append(filter('status', 'Статус', { '': 'Все статусы', ...names }))
  tools.append(
    filter('criteria', 'Критерии', { '': 'Все критерии', any: 'С критериями', todo: 'Не все выполнены', none: 'Без критериев' }),
    filter('link', 'Связь со сдвигом', { '': 'Все связи', yes: 'Со сдвигом', no: 'Без сдвига' }),
    filter('order', 'Сортировка', { '': 'По номеру', recent: 'По обновлению', title: 'По названию' }),
  )
  content.append(head, tools, body)
  function draw() {
    for (const tab of group.children) tab.setAttribute('aria-pressed', String(tab.dataset.state === (filters.state || '')))
    const rows = data.filter(row => {
      if (filters.state && row.status === 'Done') return false
      if (!board && filters.status && row.status !== filters.status) return false
      if (filters.link && !!row.shiftId !== (filters.link === 'yes')) return false
      return !filters.criteria || (filters.criteria === 'todo' ? row.done < row.total : !!row.total === (filters.criteria === 'any'))
    })
    rows.sort((a, b) =>
      filters.order === 'title'
        ? a.title.localeCompare(b.title, 'ru')
        : filters.order === 'recent'
          ? (b.updatedAt || '').localeCompare(a.updatedAt || '')
          : a.id.localeCompare(b.id, 'en', { numeric: true }),
    )
    body.replaceChildren()
    if (rows.length < data.length) {
      body.append(
        button(
          `Сбросить фильтры (${rows.length} из ${data.length})`,
          () => {
            for (const k in filters) delete filters[k]
            for (const s of tools.querySelectorAll('select')) s.value = ''
            draw()
          },
          'close',
          'reset',
        ),
      )
    }
    if (!board) {
      for (const row of rows) {
        const b = button('', () => open(row.id), null, 'entry')
        b.append(el('small', row.id), el('strong', row.title), el('span', names[row.status], 'tag'))
        body.append(b)
      }
      if (!rows.length) body.append(el('p', data.length ? 'Нет подходящих дел' : 'Здесь пока нет дел', 'empty'))
      return
    }
    const grid = el('div', '', 'board')
    let dragging
    for (const [status, label] of Object.entries(names)) {
      const items = rows.filter(row => row.status === status)
      const column = el('section', '', 'column'),
        title = el('h3', label)
      column.dataset.status = status
      column.classList.toggle('occupied', !!items.length)
      title.append(el('span', String(items.length), 'count'))
      column.append(title)
      if (!items.length) column.append(el('p', 'Пусто', 'empty'))
      for (const row of items) {
        const b = card(row, open)
        b.draggable = true
        b.ondragstart = e => {
          dragging = row
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', row.id)
        }
        b.ondragend = () => {
          dragging = null
          for (const c of grid.children) c.classList.remove('drop')
        }
        column.append(b)
      }
      column.ondragover = e => {
        if (!dragging || dragging.status === status) return
        e.preventDefault()
        column.classList.add('drop')
      }
      column.ondragleave = e => {
        if (!column.contains(e.relatedTarget)) column.classList.remove('drop')
      }
      column.ondrop = e => {
        e.preventDefault()
        column.classList.remove('drop')
        const row = dragging
        if (row && row.status !== status) run(() => move(row, status))
      }
      grid.append(column)
    }
    body.append(grid)
  }
  draw()
}
export function statusField(value, change) {
  return select('Статус', names, value, change)
}
