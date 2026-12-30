// The private bindings are independent of map rendering and short addresses.
// Only a selected, visible claim can trigger a source check.
import { readScope, sourceAccess, workerAccess } from '../documents/access'
import { GLOSSARY, KNOWLEDGE } from '../layout'
import { shadowBoundaries, shadowHeading, shadowMode, textFingerprint } from '../markdown'
import { isInside, normalize } from '../paths'
import { archiveCall, hasArchive } from '../project/archive'
import type { Project } from '../project/load'
import { keepRecordsOut } from '../project/privacy'
import { evidenceWarning, type SourceIssue, sourceIssues, sourceRecovery } from '../texts/suggestions'
import { recordLabel } from './names'
import { expansion, overlaps, samePlace } from './places'
import { recordLines } from './replacement'
import { storedRevision } from './revisions'

export type Target = {
  path: string
  section?: string
  lines?: string
  symbol?: string
  pointer?: string
  focus?: boolean
  note?: string
  routeOnly?: boolean
}
export type Binding = { path: string; section?: string; sources: Target[]; reason: string }
export type SourceEntry = Binding & { id: string; revision: string }
export type SourceReport = Omit<Binding, 'sources'> & {
  id: string
  revision?: string
  provenance?: { branch?: string | null; commit?: string | null; dirty?: boolean | null }
  at: string
  state: 'match' | 'review' | 'unverified' | 'route'
  owner: { state: string; currentLines?: string }
  sources: (Target & { state: string; currentLines?: string; point?: string })[]
  excerpt?: { point: string; snippet: string; explanation: string }
}

export function claimAccess(p: Project) {
  const allowed = workerAccess(p)
  return (path: string) => typeof path === 'string' && isInside(path) && normalize(path) === path && allowed(path, path !== GLOSSARY)
}

async function recordKey(p: Project, path: string) {
  const name = p.working?.key(path)
  return name && (await p.working?.headers())?.[name] ? name : undefined
}

export async function sourceIndex(p: Project): Promise<SourceEntry[]> {
  if (!p.store.nativeRecords || p.problem || !p.settings.enabled) return []
  if (p.working) return p.working.sources()
  if (!(await hasArchive(p))) return []
  return archiveCall(p, { action: 'source-index' })
}

function navigationOwner(path: string, section?: string) {
  return !path.startsWith('case:') && path !== GLOSSARY && (!!section || path.startsWith(KNOWLEDGE + '/'))
}

export async function sourceReports(
  p: Project,
  path?: string | ReadonlySet<string>,
  cli = false,
  expectedText?: string | ReadonlyMap<string, string>,
  selection?:
    | { point?: string }
    | { claimSection: string; open?: number }
    | { review: true; source?: string; checkRead?: (path: string) => Promise<void> },
): Promise<SourceReport[]> {
  p = readScope(p)
  const review = selection && 'review' in selection ? selection : undefined
  const navigation = selection && !('claimSection' in selection) && !('review' in selection) ? selection : undefined
  const entries = await sourceIndex(p)
  if (!entries.length) return []
  const visible = claimAccess(p)
  const allowed = sourceAccess(p)
  const paths = typeof path === 'string' ? new Set([path]) : path
  const selected = []
  const expected = new Map<string, string>()
  const checked = new Set<string>()
  for (const entry of entries) {
    if (review?.source && !entry.sources.some(s => s.path === review.source)) continue
    if (selection && 'claimSection' in selection && (entry.path !== path || (entry.section ?? '') !== selection.claimSection)) continue
    if (navigation && (!navigationOwner(entry.path, entry.section) || !entry.sources.some(s => s.focus))) continue
    if (paths?.size && !paths.has(entry.path) && !(cli && entry.sources.some(s => paths.has(s.path)))) continue
    if (entry.path.startsWith('case:') ? !cli || !!navigation : !(await visible(entry.path))) continue
    if (!(await allowed(entry.sources))) continue
    if (review?.checkRead) {
      for (const file of [entry.path, ...entry.sources.map(s => s.path)]) {
        if (checked.has(file)) continue
        await review.checkRead(file)
        checked.add(file)
      }
    }
    const text = typeof expectedText === 'string' ? expectedText : expectedText?.get(entry.path)
    if (text !== undefined) expected.set(entry.path, text)
    selected.push({ id: entry.id, revision: entry.revision, internal: await recordKey(p, entry.path) })
  }
  return selected.length
    ? archiveCall(p, {
        action: 'source-report',
        selected,
        expected: [...expected],
        point: navigation?.point,
        open: selection && 'open' in selection ? selection.open : undefined,
        settings: p.settingsText,
      })
    : []
}

// Reuse only visible declarations. A lost line anchor cannot safely be
// reconstructed from its former number, even if that number still exists.
export async function existingBinding(p: Project, path: string, section = '', expectedText?: string): Promise<Binding> {
  const [row] = await sourceReports(p, path, path.startsWith('case:'), expectedText, { claimSection: section })
  if (
    !row ||
    row.sources.some(target => !target.routeOnly && target.lines && (!target.currentLines || !['match', 'moved'].includes(target.state)))
  )
    throw Error('Check the current source selections with sft sources and preview them again with sft source --from FILE.')
  const sources = row.sources.map(({ path, lines, currentLines, symbol, pointer, section, focus, note, routeOnly }) => ({
    path,
    ...(lines && { lines: routeOnly ? lines : currentLines }),
    ...(symbol && { symbol }),
    ...(pointer && { pointer }),
    ...(section && { section }),
    ...(focus && { focus }),
    ...(routeOnly && { routeOnly }),
    ...(note && { note }),
  }))
  return { path, section, reason: row.reason, sources }
}

export async function saveSources(p: Project, binding: Binding, revision?: string, change?: { recheck: true } | { label: number }) {
  if (!p.store.nativeRecords || p.problem || !p.settings.enabled) throw Error('Select a configured Shift project.')
  const { path, section, sources } = binding
  const visible = claimAccess(p)
  const allowed = sourceAccess(p)
  if (
    Object.keys(binding).some(k => !['path', 'section', 'reason', 'sources'].includes(k)) ||
    !Array.isArray(sources) ||
    !(await allowed(sources)) ||
    (!/^case:[A-Z][A-Z0-9]*-[1-9]\d*$/.test(path) && !(await visible(path)))
  )
    throw Error('Choose a visible record and project sources.')
  const entries = await sourceIndex(p)
  const internal = await recordKey(p, path)
  if (path.startsWith(KNOWLEDGE + '/') && !internal) throw Error('Choose a visible annotation.')
  const previous = entries.find(item => item.path === path && (item.section ?? '') === (section ?? ''))
  if (previous && !(await allowed(previous.sources))) throw Error('Choose a visible record and project sources.')
  if (sources.some(s => s.focus) && !navigationOwner(path, section))
    throw Error('Choose an annotation or document section for code navigation.')
  const ownerRevision = internal ? (await p.working?.headers())?.[internal]?.revision : undefined
  // Both binding and rechecking certify the current claim. Only a label
  // edit is scoped by a place ID and always keeps the previous evidence.
  if (internal?.startsWith('#') && !(change && 'label' in change) && !revision?.startsWith('s-')) {
    if (!ownerRevision || !revision || storedRevision(revision) !== ownerRevision)
      throw Error('Reread the annotation and its places. Pass the current r- revision to preview the source check.')
    revision = undefined
  }
  if (revision !== undefined) {
    if (!/^s-[0-9a-f]{64}$/.test(revision)) throw Error('Use the revision from a source preview.')
    const kept = await keepRecordsOut(p)
    if ('deny' in kept) throw Error(kept.deny)
  }
  const { lostEvidence, ...result } = await archiveCall<{
    revision?: string
    removed?: boolean
    navigationOnly?: boolean
    advice?: string
    lostEvidence?: string[]
  }>(p, {
    action: revision ? 'source-save' : 'source-preview',
    binding,
    previous: previous?.revision,
    ...change,
    revision,
    origin: p.actor ? 'Main' : 'CLI',
    session: p.working?.session,
    channel: p.activityChannel,
    ownerRevision,
    settings: p.settingsText,
    internal,
  })
  if (revision === undefined && !result.navigationOnly && sources.length > Math.max(5, previous?.sources.length ?? 0)) {
    const added = sources.filter(s => !previous?.sources.some(old => samePlace(old, s)))
    let count = 0
    for (const entry of entries) {
      if (entry.id === previous?.id || !added.some(s => entry.sources.some(t => overlaps(s, t)))) continue
      if ((await visible(entry.path)) && (await allowed(entry.sources))) count++
    }
    const nested = added.find(s => sources.some(t => t !== s && !samePlace(s, t) && overlaps(s, t)))
    result.advice =
      expansion(previous?.sources.length ?? 0, sources.length) +
      (nested ? ' Overlap within this claim: ' + nested.path + '.' : '') +
      (count ? ' Other visible claims sharing these places: ' + count + '.' : '')
  }
  if (lostEvidence) result.advice = [evidenceWarning(lostEvidence), result.advice].filter(Boolean).join(' ')
  return result
}

function agentSourceLabel(row: SourceReport) {
  return recordLabel(row.path) + (row.section ? ' → ' + row.section : '')
}

export type ReadRange = { first: number; after?: number }

export const STARTING_POINTS = 3

// Match by the resolved location across whole records, child topics and batches.
export function pointKey(source: SourceReport['sources'][number]) {
  const range = source.lines && (source.currentLines ?? 'unresolved:' + source.lines)
  return JSON.stringify([source.path, source.symbol, source.pointer, source.section, range])
}

function selectedPoints(rows: SourceReport[], ranges?: ReadRange[], paths?: ReadonlySet<string>) {
  return rows.flatMap(row => {
    const bounds = row.owner.currentLines?.split('-')
    const first = Number(bounds?.[0]) - 1
    const after = Number(bounds?.at(-1))
    if (ranges && row.section && !ranges.some(range => first >= range.first && after <= (range.after ?? Infinity))) return []
    const seen = new Set<string>()
    return row.sources.flatMap(source => {
      if (!source.focus || !source.point || (paths?.size && !paths.has(row.path) && !paths.has(source.path))) return []
      const selection = source.symbol ?? source.pointer ?? source.section
      const key = pointKey(source)
      if (seen.has(key)) return []
      seen.add(key)
      const lines = row.state === 'match' && !source.routeOnly ? source.currentLines : undefined
      return [
        {
          key,
          path: row.path,
          section: row.section,
          first: row.section && Number.isFinite(first) ? first : undefined,
          after: row.section && Number.isFinite(after) ? after : undefined,
          file: source.path,
          selection,
          ...(source.note && { note: source.note }),
          ...(source.routeOnly && {
            routeOnly: true,
            routeState: source.state,
            routeLines: source.state === 'route' ? source.currentLines : undefined,
            previousLines: source.state !== 'route' ? source.lines : undefined,
          }),
          lines,
          moved: !!lines && source.state === 'moved',
          point: lines ? source.point : undefined,
          state: row.state,
          ...(source.point === row.excerpt?.point && { excerpt: row.excerpt }),
        },
      ]
    })
  })
}

export function codePoints(rows: SourceReport[], ranges?: ReadRange[], paths?: ReadonlySet<string>) {
  return selectedPoints(rows, ranges, paths).map(({ key: _key, ...point }) => point)
}

export async function codeMap(p: Project, paths: string[] = [], point?: string, expectedText?: string) {
  const filter = new Set(paths)
  const rows = await sourceReports(p, filter, expectedText === undefined, expectedText, { point })
  return codePoints(rows, undefined, filter)
}

type StartingPoint = {
  key: string
  line: string
  priority: 'direct' | 'nested' | 'fallback'
  located: boolean
  section?: string
  record: string
}
export type SourceNotice = {
  warnings: SourceIssue[]
  routes?: { claim: string; label: string }[]
  points: StartingPoint[]
  offered?: number
  bookmark?: string
  unavailable?: boolean
}

// A route on the whole note does not verify its text. When the reader
// selects independently bound sections, show their own checks instead.
function independentlyBound(text: string, ranges: ReadRange[], rows: SourceReport[]) {
  const lines = recordLines(text)
  const bounds = new Set(
    rows.filter(row => row.section && row.owner.currentLines && row.sources.some(s => !s.routeOnly)).map(row => row.owner.currentLines),
  )
  return (
    ranges.length > 0 &&
    ranges.every(({ first, after }) => {
      // Heading anchors exclude blank separators and trailing whitespace-only lines.
      let last = after ?? lines.length
      while (last > first + 1 && !lines[last - 1]!.trim()) last--
      return bounds.has(first + 1 === last ? String(last) : first + 1 + '-' + last)
    })
  )
}

// Warnings apply to overlapping passages, including a parent of the selected
// section. A starting point belongs only to a claim included in the answer.
export function sourceNotice(path: string, text: string, rows: SourceReport[], range?: ReadRange | ReadRange[]): SourceNotice {
  const warnings: SourceIssue[] = []
  const routes = []
  const points: StartingPoint[] = []
  try {
    const ranges = range && (Array.isArray(range) ? range : [range])
    let outline: ReturnType<typeof shadowBoundaries> | undefined
    for (const row of rows) {
      if ((row.state === 'match' || row.state === 'route') && !lostRoutes(row).length) continue
      if (row.section && ranges) {
        const bounds = row.owner.currentLines?.split('-')
        let first = Number(bounds?.[0]) - 1
        let after = Number(bounds?.at(-1))
        if (!bounds) {
          // An edited passage can still have an exact address. Use it only
          // to scope the warning, never to restore a verified starting point.
          const mode = shadowMode(path)
          outline ??= shadowBoundaries(text, mode)
          try {
            const heading = shadowHeading(text, row.section, mode, outline)
            if (heading.address !== row.section) throw Error('Heading path changed.')
            first = heading.line - 1
            const next = outline.find(h => h.line > heading.line && h.level <= heading.level)
            after = next ? next.line - 1 : Infinity
          } catch {
            warnings.push({
              label: recordLabel(path) + ' (section not located)',
              kind: row.state === 'unverified' ? 'unverified' : 'review',
            })
            continue
          }
        }
        if (!ranges.some(r => first < (r.after ?? Infinity) && r.first < after)) continue
      }
      for (const s of lostRoutes(row)) {
        const selector = s.lines ? 'was L' + s.lines : (s.symbol ?? s.section ?? s.pointer)
        routes.push({ claim: row.id, label: s.path + (selector ? ' (' + selector + ')' : '') })
      }
      if (
        row.state === 'unverified' &&
        !row.section &&
        path.startsWith(KNOWLEDGE + '/') &&
        row.sources.every(s => s.routeOnly) &&
        ranges &&
        independentlyBound(text, ranges, rows)
      )
        continue
      if (row.state === 'review' || row.state === 'unverified') warnings.push(claimIssue(row, row.state))
    }
    if (path !== GLOSSARY && (ranges || path.startsWith(KNOWLEDGE + '/'))) {
      for (const { key, file, selection, lines, section, first, note, routeOnly, routeLines } of selectedPoints(rows, ranges)) {
        const line =
          (section ? section + ' → ' : '') +
          file +
          (routeOnly ? (routeLines ? ' L' + routeLines + ' (route)' : ' (route unavailable)') : lines ? ' L' + lines : ' (recheck)') +
          (selection ? ' ' + selection : '') +
          (note ? ' — ' + note : '')
        points.push({
          key,
          line,
          section,
          record: recordLabel(path),
          located: !!lines,
          priority: (ranges ? ranges.some(r => r.first === first) : !section) ? 'direct' : 'nested',
        })
      }
    }
  } catch {
    return { warnings: [], points: [], unavailable: true }
  }
  return { warnings, routes, points }
}

// Allocate one budget after all successful reads are known. Repeated IDs
// and overlapping selections must not crowd out a later direct selection.
export function renderSources(rows: (SourceNotice | undefined)[]) {
  const winners = new Map<string, { index: number; point: StartingPoint }>()
  const warnings = new Set<string>()
  const unavailableRoutes = new Set<string>()
  const lines = rows.map(() => [] as string[])
  const omitted = rows.map(() => [] as string[])
  for (const priority of ['direct', 'nested', 'fallback']) {
    for (const [i, row] of rows.entries()) {
      if (!row) continue
      for (const item of row.points) {
        if (item.priority !== priority) continue
        const prior = winners.get(item.key)?.point
        // Preserve the first slot, but place a verified link with the
        // owner that supports it. A nested hit cannot replace a direct one.
        if (!prior || (prior.priority === priority && item.located && !prior.located)) winners.set(item.key, { index: i, point: item })
      }
    }
  }
  // Only a single annotation can already have points after its explanation.
  let count = rows.reduce((total, row) => total + (row?.offered ?? 0), 0)
  for (const { index, point } of winners.values()) {
    if (++count <= STARTING_POINTS) lines[index]!.push(point.line)
    else omitted[index]!.push(point.section || point.record)
  }
  return rows.map((row, i) => {
    if (!row) return ''
    const pending = row.warnings.filter(issue => {
      const key = JSON.stringify(issue)
      if (warnings.has(key)) return false
      warnings.add(key)
      return true
    })
    if (row.unavailable) return '[Source check unavailable.]\n\n'
    const notice = sourceIssues(pending, 'read')
      .map(line => '[' + line + ']\n\n')
      .join('')
    const links = lines[i]!
    const rest = omitted[i]!
    if (row.bookmark && links.length < row.points.length) links.push('All places → ' + row.bookmark)
    else if (rest.length) links.push(rest.length + ' more. Read ' + rest[0] + ' separately.')
    const missing = new Set<string>()
    for (const { claim, label } of row.routes ?? []) {
      const key = claim + ':' + label
      if (!unavailableRoutes.has(key)) missing.add(label)
      unavailableRoutes.add(key)
    }
    const routes = missing.size ? '[Code route unavailable: ' + [...missing].join(', ') + '.]\n\n' : ''
    return notice + routes + (links.length ? '[Shadow Code]\n' + links.join('\n') + '\n\n' : '')
  })
}

export function lostRoutes(row: SourceReport) {
  return row.sources.filter(s => s.routeOnly && s.state !== 'route')
}

// Preserve the order within each group. Filter and prioritize before a
// caller chooses the first few records or calculates a page cursor.
export function sourceQueue(rows: SourceReport[]) {
  const review: SourceReport[] = []
  const unverified: SourceReport[] = []
  for (const row of rows) {
    if (row.state === 'review' || lostRoutes(row).length) review.push(row)
    else if (row.state === 'unverified') unverified.push(row)
  }
  return { review, unverified }
}

// Multiple selectors in one file count once. Keep claims with several
// affected files or an edited explanation individually identifiable.
function claimIssue(row: SourceReport, kind: SourceIssue['kind']): SourceIssue {
  const label = agentSourceLabel(row)
  if (kind === 'unverified' || (kind === 'review' && !['match', 'moved'].includes(row.owner.state))) return { label, kind }
  const affected = kind === 'route' ? lostRoutes(row) : row.sources.filter(s => !s.routeOnly && !['match', 'moved'].includes(s.state))
  const paths = new Set(affected.map(s => s.path))
  return { label, kind, source: paths.size === 1 ? affected[0]!.path : undefined }
}

// A recipient stores only identities and check states. Never acknowledge a
// transition for another reader or infer recovery from a missing binding.
export type SourceWatch = Record<string, boolean | string>
export async function observeSources(
  p: Project,
  previous: SourceWatch | undefined,
  lines: string[],
  role: 'main' | 'worker' | 'context' = 'main',
) {
  try {
    const next: SourceWatch = {}
    const issues: SourceIssue[] = []
    const recovered = []
    const keyOf = ({ path, lines, section, symbol, pointer }: Target) =>
      textFingerprint(JSON.stringify([path, lines, section, symbol, pointer]))
    const reports = await sourceReports(p)
    const skills = await p.working?.skillRecords()
    for (const row of reports) {
      if (skills?.has(row.path)) continue
      const status = row.state
      const evidence = 'evidence:' + row.id
      const pending = row.sources.filter(s => !s.routeOnly && !['match', 'moved'].includes(s.state)).map(s => [keyOf(s), s.state])
      if (pending.length) next[evidence] = JSON.stringify(pending)
      next[row.id] = status
      const route = 'route:' + row.id
      // A queued warning owns its delivery bit. A later observation may
      // replace the set of missing routes without accepting that warning.
      const targets = route + ':targets'
      const key = keyOf
      const missing = lostRoutes(row)
      if (missing.length) {
        next[route] = true
        next[targets] = JSON.stringify(missing.map(key))
      }
      if (!previous) continue
      if (missing.length && !previous[route]) issues.push(claimIssue(row, 'route'))
      const prior = previous[row.id]
      // A saved pending bit does not tell us which problem the reader saw.
      const before = prior === true && status !== 'match' ? status : prior || 'match'
      if (
        (status === 'unverified' || status === 'review') &&
        (status !== before || (next[evidence] && before === 'review' && next[evidence] !== previous[evidence]))
      )
        issues.push(claimIssue(row, status))
      // Each claim can recover its evidence and its routes independently.
      const matched = status === 'match' && (before === 'review' || before === 'unverified')
      // Deleting a broken route while keeping a working sibling is not a recovery.
      const lost = previous[targets]
      let restored = false
      if (!missing.length && previous[route] === true) {
        // Only an exact selector can establish recovery, including when
        // the previous observation saved each fingerprint under its own key.
        const priorRoutes = typeof lost === 'string' ? new Set<number>(JSON.parse(lost)) : undefined
        restored = row.sources.some(s => s.routeOnly && (priorRoutes?.has(key(s)) ?? previous[route + ':' + key(s)] === true))
      }
      if (matched || restored) recovered.push({ label: agentSourceLabel(row), matched, restored, first: matched && before !== 'review' })
    }
    lines.push(...sourceIssues(issues, role))
    return { watch: next, recovery: sourceRecovery(recovered) }
  } catch {
    return { watch: previous ?? {}, recovery: '' }
  }
}
