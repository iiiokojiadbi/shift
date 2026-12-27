import { sourceAccess } from '../documents/access'
import { DIR, GLOSSARY, KNOWLEDGE } from '../layout'
import { sectionRange, textFingerprint } from '../markdown'
import { stripDotPrefix } from '../paths'
import type { Project } from '../project/load'
import { field, fields } from '../tools/input'
import { knowledgeFile, recordLabel, recordPath } from './names'
import { agentRevision } from './revisions'
import {
  claimAccess,
  lostRoutes,
  pointKey,
  saveSources,
  type SourceEntry,
  sourceIndex,
  type SourceReport,
  sourceReports,
  STARTING_POINTS,
  type Target,
} from './sources'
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
function stamp(row: { revision?: string }) {
  if (!row.revision) throw Error('Selection changed. Reopen sources="map".')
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

const PAGE_SIZE = 20
const PAGE_CHARACTERS = 3200

type Place = SourceReport['sources'][number]

function display(target: Place, verified: boolean) {
  return target.lines && target.currentLines && (target.state === 'route' || verified) ? { ...target, lines: target.currentLines } : target
}

function brief(text: string, limit: number) {
  if (text.length <= limit) return text
  return text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…'
}

// Leave room for section-specific points only after showing the author's
// choices for the entire explanation. An unavailable route has no live ID.
export function startRoutes(row?: SourceReport) {
  if (!row?.revision) return
  const keys = new Set<string>()
  const links: string[] = []
  const scope = stamp(row)
  for (const [i, point] of row.sources.entries()) {
    if (!point.focus || (point.routeOnly ? point.state !== 'route' : row.state !== 'match')) continue
    const key = pointKey(point)
    if (keys.has(key)) continue
    const target = display(point, row.state === 'match')
    const label = brief(address(target), 240)
    links.push((point.routeOnly ? 'Route: ' : '') + label + ' → ' + sourceCall(row.path, '', scope + '.' + (i + 1)))
    keys.add(key)
    if (keys.size === STARTING_POINTS) break
  }
  if (row.state !== 'match') links.push('Review sources → ' + sourceCall(row.path))
  else if (!links.length) links.push('Code map (no selected starting point) → ' + sourceCall(row.path))
  return { keys, text: '\n\n[Shadow Code] ' + links.join('\n') }
}

// The same name may occur in the notes of several other functions.
function searchPlaces(sources: Place[], verified: boolean, term: string) {
  const places = sources.map((s, i) => {
    const place = display(s, verified)
    const path = place.path.toLowerCase()
    const selector = (place.symbol ?? place.pointer ?? place.section ?? (place.lines && 'L' + place.lines) ?? '').toLowerCase()
    const names = [path, path.split('/').at(-1)!, selector]
    const text = address(place).toLowerCase()
    const priority = !['match', 'moved', 'route'].includes(s.state) ? 0 : s.focus ? 1 : 2
    return { i, names, text, priority }
  })
  const phrases = places.filter(p => p.text.includes(term))
  const partial = !phrases.length && /\s/.test(term)
  const tokens = partial ? term.split(/\s+/) : []
  const words = [...new Set(tokens)]
  const pairs = tokens.slice(1).flatMap((word, i) => (word === tokens[i] ? [] : [tokens[i] + ' ' + word]))
  const candidates = (partial ? places : phrases)
    .map(({ i, names, text, priority }) => {
      const hits = partial ? words.filter(word => text.includes(word)).length : 1
      const exact = partial ? words.filter(word => names.includes(word)).length : Number(!!term && names.includes(term))
      const near = partial ? pairs.some(pair => text.includes(pair)) : names.some(name => name.includes(term))
      return { i, hits, exact, near: Number(near), priority }
    })
    .filter(c => c.hits)
    .sort((a, b) => b.hits - a.hits || b.exact - a.exact || b.near - a.near || a.priority - b.priority)
  return { candidates, partial }
}

async function readSourceReview(p: Project, raw: Record<string, unknown>, key: string, checkRead?: (path: string) => Promise<void>) {
  fields(raw, ['sources', 'path'])
  const source = raw.path === undefined ? undefined : stripDotPrefix(field(raw, 'path'))
  if (source !== undefined && (!source || !(await sourceAccess(p)([{ path: source }])))) throw Error('Choose a visible project source.')
  const reports = await sourceReports(p, undefined, false, undefined, { review: true, source, checkRead })
  const rows = reports.flatMap(row => {
    const missing = lostRoutes(row).length
    if (row.state === 'match' && !missing) return []
    const issues = [row.state !== 'match' && row.state, missing && 'code route unavailable'].filter(Boolean)
    return [`[${issues.join(', ')}] ${sourceCall(row.path, row.section)}`]
  })
  const cursor = 'review.' + textFingerprint(JSON.stringify([source, rows])).toString(36) + '.'
  const start = key === 'review' ? 0 : Number(key.split('.')[2])
  if (key !== 'review' && (!rows[start] || key !== cursor + start)) throw Error('Pending checks changed. Reopen sources="review".')
  if (!rows.length) return 'No matching source bindings need attention.'
  const page = [`${rows.length} pending source ${rows.length === 1 ? 'check' : 'checks'}`]
  let end = start
  let remaining = PAGE_CHARACTERS
  while (end < rows.length && end - start < PAGE_SIZE) {
    const line = rows[end]!
    if (end > start && line.length > remaining) break
    page.push(line)
    remaining -= line.length + 1
    end++
  }
  if (end < rows.length) page.push(`Next: shift_read(sources="${cursor}${end}"${source ? ', path=' + JSON.stringify(source) : ''})`)
  return page.join('\n')
}

export async function readSourceMap(p: Project, raw: Record<string, unknown>, checkRead?: (path: string) => Promise<void>) {
  fields(raw, ['name', 'path', 'section', 'sources', 'query'])
  const key = field(raw, 'sources')
  if (key === 'review' || key.startsWith('review.')) return readSourceReview(p, raw, key, checkRead)
  const { path, section } = claim(raw)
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
  const detail = (i: number, limit = Infinity) => {
    const s = sources[i]!
    const located = (s.state === 'route' || state === 'match') && s.currentLines
    const loc = located && !s.lines ? ' L' + s.currentLines : ''
    const place = s.lines ? [s.path, located ? 'L' + located : 'was L' + s.lines, s.note].filter(Boolean).join(' · ') : address(s)
    const lead = prefix + '.' + (i + 1) + (s.focus ? ' * ' : ' ')
    const suffix = loc + ' [' + (s.routeOnly && s.state !== 'route' ? 'route ' : '') + s.state + ']'
    return lead + brief(place, limit - lead.length - suffix.length) + suffix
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
  const { candidates, partial } = searchPlaces(sources, state === 'match', query.toLowerCase())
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
  else if (partial) lines.push('No phrase match. Showing places by number of distinct search words found.')
  if (!start && !query && !sources.some(s => s.focus)) lines.push('No selected starting point.')
  let end = start
  let remaining = PAGE_CHARACTERS
  while (end < candidates.length && end - start < PAGE_SIZE) {
    const line = detail(candidates[end]!.i, PAGE_CHARACTERS)
    if (end > start && line.length > remaining) break
    lines.push(line)
    remaining -= line.length + 1
    end++
  }
  if (end < candidates.length) lines.push('Next: ' + sourceCall(path, section, cursor + end, query))
  if (candidates.length) lines.push('Open: ' + sourceCall(path, section, prefix + '.' + (candidates[start]!.i + 1)))
  if (!start && ((!query && end < candidates.length) || !candidates.length)) {
    const shown = new Set(candidates.slice(0, end).map(c => sources[c.i]!.path))
    const names = [...new Set(sources.filter(s => !shown.has(s.path)).map(s => s.path.split('/').at(-1)!))]
    lines.push('Search with sources="map", query="…" by path, selector or note.')
    if (names.length && (!candidates.length || !sources.some(s => s.focus)))
      lines.push((end ? 'More files: ' : 'Files: ') + brief(names.join(' '), 1000))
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
    const matches = sources.filter(s => s.path === file)
    const target = matches.find(s => !(s.lines || s.symbol || s.pointer || s.section)) ?? matches.find(s => s.focus) ?? matches[0]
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
    const result = await extract(p, path, revision)
    if (result.revision) result.revision = agentRevision(result.revision)
    return JSON.stringify({ ...result, path: recordLabel(path) })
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
