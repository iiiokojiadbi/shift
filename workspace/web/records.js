import { mapBounds } from '../../core/src/docs'
import { button, date, el, heading } from './ui.js'

export function mapLinks(text) {
  const lines = text.split('\n'),
    { start, end } = mapBounds(lines)
  let path
  return lines.map((line, i) => {
    if (i <= start || i >= end) return { line }
    const file = /^- `([^`]+)`/.exec(line)
    if (file) path = file[1]
    else if (line.trim() && !line.startsWith(' ')) path = null
    const section = path && /^ {2}- (.+?)\\?$/.exec(line)?.[1]
    return file || section ? { line, path, section } : { line }
  })
}

export function renderMap(text, open) {
  const body = el('pre')
  for (const { line, path, section } of mapLinks(text)) {
    if (!path) {
      body.append(`${line}\n`)
      continue
    }
    const label = section || path
    const at = line.indexOf(label)
    body.append(
      line.slice(0, at),
      button(label, () => open(path, section)),
      `${line.slice(at + label.length)}\n`,
    )
  }
  return body
}

export function renderRecords(content, key, data, open) {
  if (key === 'decisions') {
    content.append(heading('Решения владельца'), el('pre', data || 'Правила пока не записаны.'))
  } else if (key === 'map') {
    content.append(heading('Документация'), renderMap(data || 'Карта пока не составлена.', open.document))
  } else if (key === 'contexts') {
    content.append(heading('Контекст сессий'))
    if (!data.length) content.append(el('p', 'В этом проекте пока нет сохраненного контекста сессий.', 'empty'))
    for (const item of data) {
      const b = button('', () => open.context(item.id), null, 'entry context')
      const main = el('div')
      main.append(
        el('strong', [item.kind === 'read' ? 'Чтение' : 'Контекст', item.host, item.role].join(' · ')),
        el('small', [item.session, item.path, item.heading].filter(Boolean).join(' · ')),
      )
      b.append(main, el('small', date(item.at)))
      content.append(b)
    }
  } else if (key === 'history') {
    content.append(heading('Сдвиги'))
    if (!data.length) content.append(el('p', 'Сохраненных сдвигов пока нет.', 'empty'))
    for (const row of data) {
      const b = button('', () => open.shift(row.id), null, 'entry shift')
      b.append(el('strong', row.id), el('span', row.about))
      content.append(b)
    }
  }
}
export function renderContext(content, snapshot) {
  if (!snapshot) throw Error('Снимок больше не хранится.')
  content.append(
    heading(snapshot.kind === 'read' ? 'Чтение через shift_read' : 'Контекст сессии'),
    el('p', [snapshot.host, snapshot.role, snapshot.session].join(' · ')),
    el('small', `${snapshot.source} · ${date(snapshot.at)}`),
  )
  if (snapshot.kind === 'read') {
    content.append(el('h3', [snapshot.path, snapshot.heading].filter(Boolean).join(' · ')), el('pre', snapshot.text))
    return
  }
  for (const [name, label] of Object.entries({ doctrine: 'Инструкция', files: 'Записи', map: 'Карта' }))
    if (snapshot[name]) content.append(el('h3', label), el('pre', snapshot[name]))
}
export function renderShift(content, snap, open) {
  content.append(
    heading(snap.id),
    el('pre', snap.about),
    el(
      'p',
      snap.receipt
        ? `Адаптер подтвердил получение письма · ${snap.receipt.session} · ${snap.receipt.at}`
        : 'Подтверждение доставки письма отсутствует.',
    ),
  )
  for (const [name, text] of Object.entries(snap.files)) {
    const body = el('pre', text)
    if (name === 'letter.md') {
      body.replaceChildren()
      for (const part of text.split(/(\bCASE-[1-9]\d*\b)/g)) {
        body.append(/^CASE-[1-9]\d*$/.test(part) ? button(part, () => open(part)) : part)
      }
    }
    content.append(el('h3', name), body)
  }
}
