import { mapBounds } from '../../core/src/docs'
import { GLOSSARY_LABELS } from '../../core/src/glossary'
import { GLOSSARY, NAMES, recordName } from '../../core/src/layout'
import { fenced, frontmatter } from '../../core/src/markdown'
import { t } from './i18n'
import { button, date, el } from './ui.js'

export function mapLinks(text) {
  const lines = text.split('\n'),
    { start, end } = mapBounds(lines)
  let path,
    knowledge = false
  return lines.map((line, i) => {
    if (i <= start || i >= end) return { line }
    if (line.trimEnd() === '## Knowledge') knowledge = true
    if (line.trimEnd() === '## Documents') knowledge = false
    const always = line.startsWith('* ')
    const file = /^[-*] `([^`]+)`/.exec(line)
    if (file) path = file[1]
    else if (line.trim() && !line.startsWith(' ')) path = null
    const section = path && /^ {2}- (.+?)\\?$/.exec(line.trimEnd())?.[1]
    return file || section ? { line, path, section, knowledge, ...(always ? { always } : {}) } : { line }
  })
}

export function renderMap(content, text, open, reader) {
  const mapTargets = []
  const presentation = mapLinks(text)
    .map(({ line, path, section }) => {
      if (!path) {
        const hint = /^ +↳ ([^/]+?\.md) → (.+?)\r?$/.exec(line)
        if (!hint) return line
        const target = mapTargets.push(() => open.document(`.shift/knowledge/${hint[1]}`, hint[2])) - 1
        return line.replace(hint[0].trim(), label => `  [${label.replaceAll(/[\\[\]]/g, '\\$&')}](#mapped-${target})`)
      }
      const label = section || path
      const target = mapTargets.push(() => open.document(path, section)) - 1
      const link = `[${label.replaceAll(/[\\[\]]/g, '\\$&')}](#mapped-${target})`
      return line.replace(section || `\`${path}\``, () => link)
    })
    .join('\n')
  return reader(content, { text, presentation, mapTargets, follow: open.reference })
}

function displayPath(path) {
  return path?.replace(/^\.shift\//, '')
}

const glossaryField = new RegExp(`^(${GLOSSARY_LABELS.join('|')}):`)

function recordPresentation(path, text, glossaryPaths = [NAMES.glossary]) {
  if (!glossaryPaths.includes(path)) return
  const lines = text.split(/\r?\n/)
  const numbered = /^(?:d-[a-f\d-]+\r?\n)?\d+ \| /.test(text)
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
    if (text) return renderMap(content, text, open, reader)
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
    dispose() {
      for (const cleanup of cleanups) cleanup()
    },
  }
}

function unwrap(text) {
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
  let path,
    start,
    depth = 0
  for (const [i, line] of lines.entries()) {
    const opening = /^<file path="([^"]+)">$/.exec(line)
    if (opening) {
      if (depth === 0) {
        path = opening[1]
        start = i + 1
      }
      depth++
    } else if (line === '</file>' && depth) {
      depth--
      if (!depth) files.push({ path, text: lines.slice(start, i).join('\n') })
    } else if (!depth && line.trim()) return []
  }
  return depth ? [] : files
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
  return views.dispose
}
export function renderShift(content, snap, open, reader, discard, shiftCleanup) {
  const views = snapshotReaders(content, reader)
  content.append(shiftSummary(snap, true))
  content.append(el('p', () => (snap.receipt ? `${t('delivered')} · ${snap.receipt.session} · ${date(snap.receipt.at)}` : t('unknown'))))
  let dispose
  if (snap.cleanup && discard) {
    const root = el('div', '')
    content.append(root)
    dispose = shiftCleanup(root, snap.id, discard)
  }
  for (const [name, text] of Object.entries(snap.files)) {
    content.append(el('h3', displayPath(recordName(name))))
    if (name.endsWith('.md')) views.append(name, text, name === NAMES.letter ? { openCase: open, caseIds: snap.caseIds } : {})
    else content.append(el('pre', text))
  }
  return () => {
    dispose?.()
    views.dispose()
  }
}
