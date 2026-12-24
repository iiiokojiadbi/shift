import { GLOSSARY, NAMES } from '../../core/src/layout'
import { fenced, frontmatter } from '../../core/src/markdown'
import { basename } from '../../core/src/paths'
import { GLOSSARY_LABELS } from '../../core/src/records/glossary'
import { mapLinks } from '../navigation'
import { t } from './i18n'
import { button, date, el } from './ui.js'

export { mapLinks }

export function renderMap(content, text, open, reader, labels, related) {
  const mapTargets = []
  const rows = mapLinks(text, labels, related)
  // Either half of a related topic can contain an arrow. Match the complete
  // label to a unique visible destination, including its short address.
  const topics = new Map()
  const ambiguous = new Set()
  const titles = new Map()
  let name
  for (const row of rows) {
    if (!row.knowledge || !row.path) continue
    if (!row.section) {
      name = row.label || basename(row.path)
      titles.clear()
      continue
    }
    // A title ambiguous in this snapshot cannot become a safe selector
    // merely because one of the topics disappeared before the click.
    const previous = titles.get(row.section)
    if (previous) {
      ambiguous.add(previous)
      ambiguous.add(row)
    } else titles.set(row.section, row)
    const key = `↳ ${name} → ${row.section}`
    topics.set(key, topics.has(key) ? null : row)
  }
  const presentation = rows
    .map((row, i) => {
      const { line } = row
      const edge = related?.[i]
      const hint = edge && line.trim()
      const destination = hint ? topics.get(hint) : row
      if (!destination?.path || (edge && (edge.path !== destination.path || edge.section !== destination.section))) return line
      if (ambiguous.has(destination) && !/[a-z]/.test(destination.address ?? '')) return line
      const { path, section } = destination
      const label = hint || row.label || path
      const target = mapTargets.push({ label, open: () => open.document(path, section, destination) }) - 1
      const link = `[${target}](#mapped-${target})`
      return line.replace(section ? label : `\`${label}\``, () => link)
    })
    .join('\n')
  return reader(content, { text, presentation, mapTargets, follow: open.reference })
}

function displayPath(path) {
  return path?.replace(/^\.shift\//, '')
}

const glossaryField = new RegExp(`^(${GLOSSARY_LABELS.join('|')}):`)

function recordPresentation(path, text, glossaryPaths = [NAMES.glossary]) {
  if (path !== 'glossary' && !glossaryPaths.includes(path)) return
  const lines = text.split(/\r?\n/)
  let first = /^(?:[dr]-[a-f\d-]+|File-backed record: .+)$/.test(lines[0]) ? 1 : 0
  if (/^--- \[1\/\d+\] .+ ---$/.test(lines[first])) first++
  const numbered = /^\d+ \| /.test(lines[first])
  const numbers = lines.map(line => (numbered && /^\d+ \| /.exec(line)?.[0]) || '')
  const body = lines.map((line, i) => line.slice(numbers[i].length))
  const protectedLines = fenced(body)
  return body
    .map((line, i) => {
      if (protectedLines.has(i)) {
        if (!numbers[i]) return lines[i]
        // A numbered fence is literal source. Keep the whole example together, including its line numbers.
        const start = protectedLines.has(i - 1) ? '' : '\n~~~\n'
        const end = protectedLines.has(i + 1) ? '' : '\n~~~\n'
        return `${start}${lines[i]}${end}`
      }
      if (numbered && !numbers[i] && /^--- \[\d+\/\d+\] .+ ---$/.test(line)) return `\n${line}`
      const field = glossaryField.exec(line.trimStart())
      if (field) return `\n${numbers[i]}**${field[0]}** ${line.trimStart().slice(field[0].length).trimStart()}`
      return numbers[i] ? `\n${lines[i]}` : line
    })
    .join('\n')
}

function shiftSummary(row, detail = false) {
  const meta = frontmatter(row.about)
  const description = meta.get('description') || (meta.size ? '' : row.about)
  const at = meta.get('at')
  const tokens = meta.get('tokens')
  const summary = document.createDocumentFragment()
  summary.append(el('strong', description || row.id))
  const info = () =>
    [
      !detail && description && row.id,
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
    if (text) return renderMap(content, text, open, reader, data.labels, data.related)
    content.append(el('pre', () => t('noMap')))
  } else if ([NAMES.board, NAMES.glossary].includes(key)) {
    if (data == null) content.append(el('p', () => t('recordUnavailable'), 'empty'))
    else if (!data.trim()) content.append(el('p', () => t('emptyRecord'), 'empty'))
    else return reader(content, { text: data, presentation: recordPresentation(key, data), follow: open.reference })
  } else if (key === 'contexts' || key === 'journal') {
    if (!data.length) content.append(el('p', () => t(key === 'journal' ? 'noEvents' : 'noContext'), 'empty'))
    for (const item of data) {
      const b = button('', () => open.context(item.id, key), null, 'entry context')
      const main = el('div')
      main.append(
        el('strong', () => [item.kind === 'read' ? t('read') : t('context'), item.host, item.role].join(' · ')),
        el('small', [item.session, displayPath(item.path), item.heading].filter(Boolean).join(' · ')),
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
  const paths = snapshot.glossaryPath ? [snapshot.glossaryPath] : [GLOSSARY, glossaryPath]
  const views = snapshotReaders(content, reader, paths)
  content.append(
    el('p', [snapshot.host, snapshot.role, snapshot.session].join(' · ')),
    el('small', () => `${snapshot.source} · ${date(snapshot.at)}`),
  )
  if (snapshot.kind === 'read') {
    content.append(el('h3', [displayPath(snapshot.path), snapshot.heading].filter(Boolean).join(' · ')))
    views.append(snapshot.path, snapshot.text)
  } else {
    appendPrepared(content, snapshot, views)
  }
  return views.dispose
}
function appendPrepared(content, snapshot, views) {
  for (const name of ['doctrine', 'files', 'map']) {
    const text = snapshot[name]
    if (!text) continue
    const { block, counts } = name === 'files' ? sessionParts(text) : { block: text }
    const files = name === 'files' ? contextFiles(block) : []
    if (files.length) {
      if (counts) content.append(el('p', counts))
      for (const file of files) {
        content.append(el('h3', displayPath(file.path)))
        views.append(file.path, file.text)
      }
    } else {
      content.append(el('h3', () => t(name)))
      views.append(name, text, { presentation: unwrap(text) })
    }
  }
}

export function renderShift(content, snap, open, reader, discard, shiftCleanup) {
  const { start } = snap
  const views = snapshotReaders(content, reader, [start?.glossaryPath ?? GLOSSARY])
  content.append(shiftSummary(snap, true))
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
    dispose = shiftCleanup(root, snap.id, discard)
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
      // Keep the board, earlier letters and current letter out of Markdown HTML blocks.
      const presentation = start.continuation
        .replace(/^<shift note="(Cases · [^"\n]+)"\/>$/gm, '$1')
        .replace(/^<(?:file path|shift-record name|previous_letter shift|letter shift)="([^"\n]+)">$/gm, '\n**$1**\n')
        .replace(/^<(?:shift id="s-[a-f0-9]{16}"|shifts|\/(?:file|shift-record|shift|shifts|previous_letter|letter))>$/gm, '')
      views.append(NAMES.letter, start.continuation, { presentation, openCase: open, caseIds: snap.caseIds })
    } else content.append(el('p', () => t('missingContinuation')))
  }
  return () => {
    dispose?.()
    views.dispose()
  }
}
