import { criteria } from '../criteria.mjs'
import { statusField } from './board.js'
import { button, date, el, heading, tool } from './ui.js'

// Compare against the displayed values. HTML controls normalize line endings on assignment.
export function changedFields(controls, initial) {
  const changes = {}
  for (const [key, control] of Object.entries(controls)) {
    if (control.value !== initial[key]) changes[key] = control.value
  }
  return changes
}

export function editor(row, { save, comment, close, openShift, projects }) {
  const dialog = el('section', '', 'dialog')
  dialog.setAttribute('role', 'dialog')
  const error = el('p')
  error.id = 'modal-error'
  error.setAttribute('role', 'alert')
  const columns = el('div', '', 'columns'),
    left = el('div'),
    right = el('div')
  const actions = heading(row ? `${row.id} — ${row.title}` : 'Новое дело')
  dialog.setAttribute('aria-label', row?.id || 'Новое дело')
  columns.append(left, right)
  dialog.append(actions, error, columns)
  const initial = {},
    controls = {}
  let busy = false,
    noteInput
  dialog.classList.toggle('editing', !row)
  dialog.setAttribute('aria-modal', 'true')
  function group(container, label) {
    const box = el('section', '', 'panel')
    if (label) box.append(el('h3', label))
    container.append(box)
    return box
  }
  function field(container, key, label, lines = 0) {
    const box = group(container)
    const title = el('label', label),
      input = el(lines ? 'textarea' : 'input')
    input.value = row?.[key] || ''
    if (lines) input.rows = lines
    controls[key] = input
    title.append(input)
    if (lines && container === left) {
      box.append(el('h3', label, 'preview'))
      if (key !== 'criteria' || !criteria(input.value).length) box.append(el('div', input.value, 'readout'))
    }
    box.append(title)
    return box
  }
  async function persist(changes) {
    if (busy) return
    busy = true
    try {
      await save(row, changes, dialog)
    } finally {
      busy = false
    }
  }
  const commit = button(
    row ? 'Сохранить' : 'Создать',
    () => {
      if (!controls.title.value.trim()) {
        controls.title.focus()
        throw Error('Укажите название дела.')
      }
      const changes = changedFields(controls, initial)
      if (row && !Object.keys(changes).length) return close()
      return persist(changes)
    },
    'check',
    'primary',
  )
  actions.append(tool('К проектам с черновиком', projects, 'projects'))
  if (row) {
    const archive = button(row.archived ? 'На доску' : 'В архив', () => persist({ archived: !row.archived }), 'archive', 'outline')
    const change = button(
      'Изменить',
      () => {
        dialog.classList.add('editing')
        change.remove()
        archive.remove()
        controls.description.focus()
      },
      'edit',
      'outline',
    )
    actions.append(archive, change)
    dialog.addEventListener('input', e => {
      if (e.target !== noteInput) archive.disabled = true
    })
  } else actions.append(button('Отмена', close, 'close', 'outline'))
  actions.append(commit, tool('Закрыть', close, 'close'))
  if (row) {
    if (row.createdAt || row.updatedAt) {
      const dates = group(right)
      if (row.createdAt) dates.append(el('div', `Создано · ${date(row.createdAt)}`))
      if (row.updatedAt) dates.append(el('div', `Обновлено · ${date(row.updatedAt)}`))
      dates.classList.add('dates')
    }
    field(right, 'title', 'Название')
  } else field(left, 'title', 'Название')
  const status = group(right, 'Статус')
  controls.status = statusField(row?.status ?? 'To Do', () => {})
  status.append(controls.status)
  field(right, 'source', 'Источник', 2)
  const link = field(right, 'shiftId', 'Связанный сдвиг')
  if (row?.shiftId) link.append(button('Открыть сдвиг', () => openShift(row.shiftId), 'history', 'link'))
  field(left, 'description', 'Описание', row ? 5 : 8)
  const checks = field(left, 'criteria', 'Критерии приемки', 3)
  const list = el('div', '', 'checklist')
  checks.append(list)
  function refresh() {
    list.replaceChildren()
    for (const item of criteria(controls.criteria.value)) {
      const label = el('label', item.text),
        check = el('input')
      check.setAttribute('type', 'checkbox')
      check.checked = item.done
      check.onchange = () => {
        const lines = controls.criteria.value.split('\n')
        lines[item.index] = item.prefix + (check.checked ? '[x] ' : '[ ] ') + item.text
        controls.criteria.value = lines.join('\n')
      }
      label.prepend(check)
      list.append(label)
    }
  }
  refresh()
  controls.criteria.placeholder = 'По одному критерию на строку'
  field(left, 'decision', 'Решения по делу', 3)
  const summary = field(left, 'summary', 'Итог', 3)
  const copy = button(
    'Скопировать итог',
    async () => {
      await navigator.clipboard.writeText(controls.summary.value)
      copy.textContent = 'Скопировано'
    },
    'copy',
    'link',
  )
  controls.summary.oninput = () => {
    copy.disabled = !controls.summary.value
    copy.textContent = 'Скопировать итог'
  }
  copy.disabled = !controls.summary.value
  summary.append(copy)
  if (row) {
    const notes = group(left, 'Комментарии')
    const feed = el('div')
    function append(c) {
      feed.append(el('small', date(c.at)), el('p', c.text))
    }
    for (const note of row.comments) append(note)
    const input = el('textarea')
    noteInput = input
    input.placeholder = 'Новый комментарий'
    input.setAttribute('aria-label', input.placeholder)
    notes.append(
      feed,
      input,
      button(
        'Добавить комментарий',
        async () => {
          const text = input.value
          if (!text.trim()) throw Error('Введите комментарий.')
          const fresh = await comment(row.id, text)
          if (fresh.revision === row.revision + 1) row.revision = fresh.revision
          append(fresh.comments.at(-1))
          if (text === input.value) input.value = ''
        },
        'plus',
        'outline',
      ),
    )
  }
  if (row) for (const [key, control] of Object.entries(controls)) initial[key] = control.value
  return dialog
}
