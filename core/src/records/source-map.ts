import { sourceAccess } from '../documents/access'
import { DIR, GLOSSARY, KNOWLEDGE } from '../layout'
import { sectionRange, textFingerprint } from '../markdown'
import { stripDotPrefix } from '../paths'
import type { Project } from '../project/load'
import { field, fields } from '../tools/input'
import { knowledgeFile, recordLabel, recordPath } from './names'
import { claimAccess, saveSources, type SourceEntry, sourceIndex, type SourceReport, sourceReports, type Target } from './sources'
import { checkKnowledge, isMechanism, mechanismSources } from './validation'

function claim(raw: Record<string, unknown>) {
  if ((raw.path === undefined) === (raw.name === undefined)) throw Error('Choose one knowledge name, glossary or document path.')
  const name = raw.name === undefined ? undefined : field(raw, 'name')
  if (name !== undefined && name !== 'glossary' && !knowledgeFile(name)) throw Error('Choose a knowledge name or glossary.')
  const path = name !== undefined ? recordPath(name) : stripDotPrefix(field(raw, 'path'))
  if (name === undefined && (path.startsWith(DIR + '/') || path.startsWith('case:'))) throw Error('Choose a knowledge name or glossary.')
  if (raw.section !== undefined && !field(raw, 'section').trim()) throw Error('Choose an exact section.')
  return { path, section: raw.section === undefined ? '' : field(raw, 'section') }
}

// The short address is scoped to one visible claim. The archive fences the
// complete revision again before using a selector or publishing a change.
function stamp(row: SourceEntry) {
  return row.revision.replaceAll('-', '').slice(0, 12)
}
function indexOf(row: SourceEntry, ref: string) {
  const i = Number(ref.split('.')[1]) - 1
  if (!row.sources[i] || ref !== stamp(row) + '.' + (i + 1)) throw Error('Selection changed. Reopen sources="map".')
  return i
}
async function visible(p: Project, path: string, section: string) {
  if (!(await claimAccess(p)(path))) return
  const row = (await sourceIndex(p)).find(entry => entry.path === path && (entry.section ?? '') === section)
  if (row && (await sourceAccess(p)(row.sources))) return row
}

function address(target: Target) {
  return [target.path, target.symbol ?? target.pointer ?? target.section ?? (target.lines && 'L' + target.lines), target.note]
    .filter(Boolean)
    .join(' · ')
}
function byName(path: string, section: string) {
  const key =
    path.startsWith(KNOWLEDGE + '/') || path === GLOSSARY ? 'name=' + JSON.stringify(recordLabel(path)) : 'path=' + JSON.stringify(path)
  return section ? key + ', section=' + JSON.stringify(section) : key
}
export function sourceCall(path: string, section = '', value = 'map', query = '') {
  return 'shift_read(' + byName(path, section) + ', sources="' + value + '"' + (query ? ', query=' + JSON.stringify(query) : '') + ')'
}

export function startRoute(row?: SourceReport) {
  if (!row?.revision) return ''
  const i = row.sources.findIndex(s => s.focus && (!s.routeOnly || s.state === 'route'))
  const point = row.sources[i]
  const label =
    point && (row.state === 'match' || point.routeOnly)
      ? (point.routeOnly ? 'Route: ' : '') + address(point.lines ? { ...point, lines: point.currentLines } : point)
      : row.state === 'match'
        ? 'Code map (no selected starting point)'
        : 'Review sources'
  const key = point && (row.state === 'match' || point.routeOnly) ? row.revision.replaceAll('-', '').slice(0, 12) + '.' + (i + 1) : 'map'
  return '\n\n[Shadow Code] ' + label + ' → ' + sourceCall(row.path, '', key)
}

export async function readSourceMap(p: Project, raw: Record<string, unknown>, checkRead?: (path: string) => Promise<void>) {
  fields(raw, ['name', 'path', 'section', 'sources', 'query'])
  const { path, section } = claim(raw)
  const key = field(raw, 'sources')
  const query = raw.query === undefined ? '' : field(raw, 'query').trim()
  const row = await visible(p, path, section)
  if (!row) return 'No visible source binding for this claim. Check the exact section or the explanation itself.'
  await checkRead?.(path)
  const list = key === 'map' || key.startsWith('more.')
  if (query && !list) throw Error('Search with sources="map" and query.')
  const prefix = stamp(row)
  const open = list ? undefined : indexOf(row, key)
  if (checkRead) for (const file of new Set(row.sources.map(s => s.path))) await checkRead(file)
  const [report] = await sourceReports(p, path, false, undefined, { claimSection: section, open })
  if (!report || report.revision !== row.revision) throw Error('Selection changed. Reopen sources="map".')
  const { sources, state } = report
  const status = state + ' · ' + report.reason
  const display = (s: (typeof sources)[number]) =>
    s.lines && s.currentLines && (s.state === 'route' || state === 'match') ? { ...s, lines: s.currentLines } : s
  const detail = (i: number) => {
    const s = sources[i]!
    const located = (s.state === 'route' || state === 'match') && s.currentLines
    const loc = located && !s.lines ? ' L' + s.currentLines : ''
    const place = s.lines ? [s.path, located ? 'L' + located : 'was L' + s.lines, s.note].filter(Boolean).join(' · ') : address(s)
    return (
      prefix +
      '.' +
      (i + 1) +
      ' ' +
      (s.focus ? '* ' : '') +
      place +
      loc +
      ' [' +
      (s.routeOnly && s.state !== 'route' ? 'route ' : '') +
      s.state +
      ']'
    )
  }
  if (open !== undefined) {
    const snippet = report.excerpt?.snippet
    return [
      status,
      detail(open),
      'Other places: ' + sourceCall(path, section),
      snippet === undefined
        ? 'No verified excerpt. Check the project source.'
        : snippet.length > 2400
          ? snippet.slice(0, 2400).replace(/[\uD800-\uDBFF]$/, '') + '\n[excerpt truncated]'
          : snippet,
    ].join('\n')
  }
  const candidates = sources
    .map((s, i) => ({ i, priority: !['match', 'moved', 'route'].includes(s.state) ? 0 : s.focus ? 1 : 2 }))
    .filter(({ i }) => address(display(sources[i]!)).toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => a.priority - b.priority)
  const cursor = 'more.' + prefix + '-' + textFingerprint(JSON.stringify([query, candidates])).toString(36) + '.'
  const start = key === 'map' ? 0 : Number(key.split('.')[2])
  if (key !== 'map' && (!candidates[start] || key !== cursor + start)) throw Error('Selection changed. Reopen sources="map".')
  const lines = [
    status +
      ' · ' +
      candidates.length +
      (query ? (candidates.length === 1 ? ' hit' : ' hits') : candidates.length === 1 ? ' place' : ' places'),
  ]
  if (!candidates.length) lines.push('No matches. ' + sourceCall(path, section))
  if (!start && !query && !sources.some(s => s.focus)) lines.push('No selected starting point.')
  for (const { i } of candidates.slice(start, start + 3)) lines.push(detail(i))
  if (candidates.length > start + 3) lines.push('Next: ' + sourceCall(path, section, cursor + (start + 3), query))
  if (candidates.length) lines.push('Open: ' + sourceCall(path, section, prefix + '.' + (candidates[start]!.i + 1)))
  if (!start && ((!query && candidates.length > 3) || !candidates.length)) {
    const names = [...new Set(sources.map(s => s.path.split('/').at(-1)!))]
    lines.push('Search with sources="map", query="…" by path, selector or note.')
    if (!candidates.length || !sources.some(s => s.focus))
      lines.push('Files: ' + names.slice(0, 80).join(' ') + (names.length > 80 ? ' …' : ''))
  }
  return lines.join('\n')
}

async function extract(p: Project, path: string, revision?: string) {
  if (!isMechanism(path) || !(await claimAccess(p)(path))) throw Error('Choose a shared mechanism.')
  const current = (await p.working?.all())?.[recordLabel(path)]
  if (!current) throw Error('Read the mechanism before extracting its list.')
  const files = mechanismSources(current.text)
  if (!files.length) throw Error('No inline entry points.')
  const { first, after } = sectionRange(current.text, 'Entry points')
  const lines = current.text.split('\n')
  const notes = new Map<string, string>()
  for (const line of lines.slice(first + 1, after)) {
    if (!line.trim()) continue
    const parts = /^\s*[-+*]\s+`([^`]+)`(?:\s+[-–—:]?\s*(.*))?$/.exec(line.trimEnd())
    if (!parts || notes.has(parts[1]!)) throw Error('Review the inline list before extraction. Use one bullet per file.')
    notes.set(parts[1]!, parts[2] ?? '')
  }
  lines.splice(first, (after ?? lines.length) - first)
  const text = lines.join('\n')
  const problem = checkKnowledge({ name: path.slice(KNOWLEDGE.length + 1), text })
  if (problem) throw Error(problem)
  const old = await visible(p, path, '')
  const sources: Target[] = (old?.sources ?? files.map(path => ({ path }))).map(s => ({ ...s }))
  for (const [file, note] of notes) {
    const target = sources.find(s => s.path === file && s.focus) ?? sources.find(s => s.path === file)
    if (!target || (note && target.note && target.note !== note))
      throw Error('Review missing or conflicting source notes before extraction.')
    if (note) target.note = note
  }
  return saveSources(p, { path, reason: old?.reason ?? 'Whole-file entry points from the mechanism verification.', sources }, revision, {
    extract: { revision: current.revision, text, count: files.length },
  })
}

export async function editSources(p: Project, raw: Record<string, unknown>) {
  const { path, section } = claim(raw)
  const revision = raw.revision === undefined ? undefined : field(raw, 'revision')
  const base = ['action', 'name', 'path', 'revision']
  if (raw.action === 'extract') {
    fields(raw, base)
    return JSON.stringify({ ...(await extract(p, path, revision)), path: recordLabel(path) })
  }
  let result
  if (raw.action === 'label') {
    fields(raw, [...base, 'section', 'source', 'replacement', 'focus'])
    const row = await visible(p, path, section)
    if (!row) throw Error('No visible source binding for this claim.')
    const i = indexOf(row, field(raw, 'source'))
    const sources = row.sources.map(s => ({ ...s }))
    const target = sources[i]!
    if (raw.replacement !== undefined) {
      const note = field(raw, 'replacement').trim()
      if (note) target.note = note
      else delete target.note
    }
    if (raw.focus !== undefined) {
      if (typeof raw.focus !== 'boolean') throw Error('Use a boolean for focus.')
      target.focus = raw.focus
    }
    result = await saveSources(p, { path, section, sources, reason: row.reason }, revision, { label: i })
  } else {
    fields(raw, [...base, 'section', 'sources', 'reason'])
    if (raw.action !== 'bind' || !Array.isArray(raw.sources)) throw Error('Use bind with a complete sources array.')
    const sources = raw.sources.map(target => {
      fields(target, ['path', 'section', 'symbol', 'lines', 'pointer', 'focus', 'routeOnly', 'note'])
      return { ...target, path: stripDotPrefix(field(target, 'path')) } as Target
    })
    const reason = sources.length ? field(raw, 'reason') : ''
    result = await saveSources(p, { path, section, sources, reason }, revision)
  }
  return JSON.stringify({ ...result, path: recordLabel(path) })
}
