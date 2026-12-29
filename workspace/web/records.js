import { DECISIONS, GLOSSARY, NAMES, shiftLabel } from '../../core/src/layout'
import { fenced } from '../../core/src/markdown'
import { GLOSSARY_LABELS } from '../../core/src/records/glossary'
import { shiftMetadata } from '../../core/src/shift/about'
import { mapLinks } from '../navigation'
import { t } from './i18n'
import { recordLabel } from './record-labels'
import { button, date, el } from './ui.js'

export { mapLinks }

export function renderMap(content, text, open, reader, labels, targets) {
  const mapTargets = []
  const rows = mapLinks(text, labels, targets)
  const presentation = rows
    .map(row => {
      const { line, path, section } = row
      if (!path) return line
      const label = row.label || path
      const display = row.label || recordLabel(path)
      const target = mapTargets.push({ label: display, open: () => open.document(path, section, row) }) - 1
      const link = `[${target}](#mapped-${target})`
      return line.replace(row.knowledge || (section && !line.startsWith('- From ')) ? label : '`' + label + '`', () => link)
    })
    .join('\n')
  return reader(content, { text, presentation, mapTargets, follow: open.reference })
}

function displayPath(path, glossaryPath) {
  return path && recordLabel(path, glossaryPath)
}

const glossaryField = new RegExp(`^(${GLOSSARY_LABELS.join('|')}):`)

function recordPresentation(path, text, glossaryPaths = [NAMES.glossary]) {
  if (path !== 'glossary' && !glossaryPaths.includes(path)) return
  const lines = text.split(/\r?\n/)
  let first = /^(?:[dr]-[a-f\d-]+|File-backed record: .+)$/.test(lines[0]) ? 1 : 0
  if (/^--- \[1\/\d+\] .+ ---$/.test(lines[first])) first++
  if (/^\d+ \| /.test(lines[first])) return numberedGlossary(lines)
  const protectedLines = fenced(lines)
  return lines
    .map((line, i) => {
      if (protectedLines.has(i)) return line
      const field = glossaryField.exec(line.trimStart())
      return field ? `\n**${field[0]}** ${line.trimStart().slice(field[0].length).trimStart()}` : line
    })
    .join('\n')
}

// Numbered reads are literal source. Keep whitespace and punctuation in text
// nodes so a selection includes the original prefixes, fences and batch headers.
function numberedGlossary(lines) {
  const prefixes = lines.map(line => /^\d+ \| /.exec(line)?.[0] ?? '')
  const body = lines.map((line, i) => line.slice(prefixes[i].length))
  const protectedLines = fenced(body)
  const source = el('div')
  source.dataset.numbered = ''
  source.style.setProperty('--gutter', prefixes.reduce((width, prefix) => Math.max(width, prefix.length), 0) + 'ch')
  for (const [i, line] of body.entries()) {
    if (i) source.append('\n')
    if (!prefixes[i]) {
      source.append(line)
      continue
    }
    const number = el('span', prefixes[i])
    number.dataset.number = ''
    source.append(number)
    if (protectedLines.has(i)) source.append(el('samp', line))
    else {
      const heading = /^#{1,6} +/.exec(line)
      const value = line.trimStart()
      const field = glossaryField.exec(value)
      if (heading) source.append(el('span', heading[0]), el('b', line.slice(heading[0].length)))
      else if (field) source.append(line.slice(0, line.length - value.length), el('strong', field[0]), value.slice(field[0].length))
      else source.append(line)
    }
  }
  return source
}

function shiftSummary(row, detail = false) {
  const meta = shiftMetadata(row.about)
  const description = meta.get('description') || (row.about.startsWith('---') ? '' : row.about)
  const at = meta.get('at')
  const tokens = meta.get('tokens')
  const summary = document.createDocumentFragment()
  summary.append(el('strong', description || shiftLabel(row.id)))
  const info = () =>
    [
      !detail && description && shiftLabel(row.id),
      meta.get('after') === 'native' && t('nativeShift'),
      at && Number.isFinite(Date.parse(at)) && date(at),
      tokens && tokens !== 'unknown' && t('shiftTokens', { tokens }),
      detail && meta.get('session'),
      row.state && row.state !== 'complete' && (meta.get('result') || row.state),
    ]
      .filter(Boolean)
      .join(' · ')
  if (info()) summary.append(el('small', info))
  return summary
}

export function renderRecords(content, key, data, open, reader) {
  if (key === 'map') {
    const text = data.map ?? data
    if (text) return renderMap(content, text, open, reader, data.labels, data.targets)
    content.append(el('pre', () => t('noMap')))
  } else if ([NAMES.board, NAMES.glossary].includes(key)) {
    if (data == null) content.append(el('p', () => t('recordUnavailable'), 'empty'))
    else if (!data.trim()) content.append(el('p', () => t('emptyRecord'), 'empty'))
    else return reader(content, { text: data, presentation: recordPresentation(key, data), follow: open.reference })
  } else if (key === 'contexts' || key === 'journal') {
    if (!data.length) content.append(el('p', () => t(key === 'journal' ? 'noEvents' : 'noContext'), 'empty'))
    for (const item of data) {
      const b = button('', () => open.context(item.id, key), null, 'entry context')
      const label = displayPath(item.path, item.glossaryPath)
      const main = el('div')
      main.append(
        el('strong', () => [item.kind === 'read' ? t('read') : t('context'), item.host, item.role].join(' · ')),
        el('small', [item.session, label, item.heading].filter(Boolean).join(' · ')),
      )
      b.append(
        main,
        el('small', () => date(item.at)),
      )
      content.append(b)
    }
  } else if (key === 'history') {
    if (!data.length) content.append(el('p', () => t('noHistory'), 'empty'))
    for (const row of data.toReversed()) {
      const b = button('', () => open.shift(row.id), null, 'entry shift')
      b.append(shiftSummary(row))
      content.append(b)
    }
  }
}
function snapshotReaders(content, reader, glossaryPaths) {
  const cleanups = []
  return {
    append(path, text, props = {}) {
      if (text) cleanups.push(reader(content, { text, presentation: recordPresentation(path, text, glossaryPaths), ...props }))
      else content.append(el('pre', ''))
    },
    dispose: () => {
      for (const cleanup of cleanups) cleanup()
    },
  }
}

export function unwrap(text) {
  return text.replace(/^<shift note="[^"\n]+">\r?\n([\s\S]*)\r?\n<\/shift>\s*$/, '$1')
}

// A main session can carry one line of task totals after the file envelope.
export function sessionParts(text) {
  const match = /^(<shift note="[^"\n]+">[\s\S]*<\/shift>)\r?\n\r?\n<shift note="(Cases · [^"\n]+)"\/>$/.exec(text)
  return match ? { block: match[1], counts: match[2] } : { block: text }
}

// Main sessions wrap the file sequence in a shift note. Workers send it directly.
// Only split complete envelopes. A document can itself quote a file block.
export function contextFiles(text) {
  const files = []
  const lines = unwrap(text).trim().split(/\r?\n/)
  let path, start
  const tags = []
  for (const [i, line] of lines.entries()) {
    const opening = /^<(file path|shift-record name)="([^"]+)">$/.exec(line)
    if (opening) {
      if (!tags.length) {
        path = opening[2]
        start = i + 1
      }
      tags.push(opening[1] === 'file path' ? '</file>' : '</shift-record>')
    } else if (tags.length && line === tags.at(-1)) {
      tags.pop()
      if (!tags.length) files.push({ path, text: lines.slice(start, i).join('\n') })
    } else if (!tags.length && line.trim()) return []
  }
  return tags.length ? [] : files
}

export function renderContext(content, snapshot, reader, glossaryPath) {
  if (!snapshot) throw Error(t('expired'))
  const paths = snapshot.glossaryPath ? [snapshot.glossaryPath] : [GLOSSARY, glossaryPath].filter(path => path !== DECISIONS)
  const views = snapshotReaders(content, reader, paths)
  content.append(
    el('p', [snapshot.host, snapshot.role, snapshot.session].join(' · ')),
    el('small', () => `${snapshot.source} · ${date(snapshot.at)}`),
  )
  if (snapshot.kind === 'read') {
    content.append(el('h3', [displayPath(snapshot.path, snapshot.glossaryPath), snapshot.heading].filter(Boolean).join(' · ')))
    views.append(snapshot.path, snapshot.text)
  } else {
    appendPrepared(content, snapshot, views)
  }
  return views.dispose
}
function appendPrepared(content, snapshot, views) {
  for (const name of ['doctrine', 'files']) {
    const text = snapshot[name]
    if (!text) continue
    const { block, counts } = name === 'files' ? sessionParts(text) : { block: text }
    const files = name === 'files' ? contextFiles(block) : []
    if (files.length) {
      if (counts) content.append(el('p', counts))
      for (const file of files) {
        content.append(el('h3', displayPath(file.path, snapshot.glossaryPath)))
        views.append(file.path, file.text)
      }
    } else {
      content.append(el('h3', () => t(name)))
      views.append(name, text, { presentation: unwrap(text) })
    }
  }
}

// The board and letters can quote the very same tags in Markdown examples.
function continuationText(text, glossaryPath) {
  const lines = text.split(/\r?\n/)
  const examples = fenced(lines)
  return lines
    .map((line, i) => {
      if (examples.has(i)) return line
      const counts = /^<shift note="(Cases · [^"]+)"\/>$/.exec(line)
      if (counts) return counts[1]
      const record = /^<(?:file path|shift-record name|previous_letter shift|letter shift)="([^"]+)">$/.exec(line)
      if (record) return `\n**${recordLabel(record[1], glossaryPath)}**\n`
      return /^<(?:shift id="s-[a-f0-9]{1,16}"|shifts|\/(?:file|shift-record|shift|shifts|previous_letter|letter))>$/.test(line) ? '' : line
    })
    .join('\n')
}

export function renderShift(content, snap, open, reader, discard, shiftCleanup) {
  const { start } = snap
  const views = snapshotReaders(content, reader, [start?.glossaryPath ?? GLOSSARY])
  content.append(shiftSummary(snap, true))
  if (shiftMetadata(snap.about).get('after') === 'native') {
    content.append(el('h2', () => t('nativeLetter')))
    if (snap.letter) views.append(NAMES.letter, snap.letter, { openCase: open, caseIds: snap.caseIds })
    else content.append(el('p', () => t('missingNativeLetter')))
    return views.dispose
  }
  content.append(
    el(
      'small',
      () => (snap.receipt ? `${t('delivered')} · ${snap.receipt.session} · ${date(snap.receipt.at)}` : t('unknown')),
      'shift-receipt',
    ),
  )
  let dispose
  if (snap.cleanup && discard) {
    const root = el('div', '')
    content.append(root)
    dispose = shiftCleanup(root, shiftLabel(snap.id), discard)
  }
  if (!start) content.append(el('p', () => t('noShiftStart')))
  else {
    const header = el('div', '', 'shift-prepared')
    const title = el('div')
    title.append(
      el('h2', () => t('shiftStart')),
      el('small', () => [start.host, start.session, date(start.at)].join(' · ')),
    )
    header.append(title)
    content.append(header)
    if (start.doctrine) appendPrepared(content, start, views)
    else content.append(el('p', () => t('missingBlock')))
    if (start.continuation) {
      const continuation = el('h3', () => t('shiftContinuation'), 'shift-continuation')
      continuation.tabIndex = -1
      content.append(continuation)
      if (start.doctrine) {
        header.append(
          button(
            () => t('jumpContinuation'),
            () => {
              continuation.focus({ preventScroll: true })
              continuation.scrollIntoView()
            },
          ),
        )
      }
      const presentation = continuationText(start.continuation, start.glossaryPath)
      views.append(NAMES.letter, start.continuation, { presentation, openCase: open, caseIds: snap.caseIds })
    } else content.append(el('p', () => t('missingContinuation')))
  }
  return () => {
    dispose?.()
    views.dispose()
  }
}
