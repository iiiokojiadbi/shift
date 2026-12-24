// The private bindings are independent of map rendering and short addresses.
// Only a selected, visible claim can trigger a source check.
import { excludedDoc, projectFileAccess, workerAccess } from '../documents/access'
import { isInside, normalize } from '../paths'
import { archiveCall, hasArchive } from '../project/archive'
import type { Project } from '../project/load'
import { keepRecordsOut } from '../project/privacy'
import { recordLabel } from './names'
import { isMechanism, mechanismSources } from './validation'

type Target = { path: string; section?: string; lines?: string; symbol?: string; pointer?: string; focus?: boolean }
type Binding = { path: string; section?: string; sources: Target[]; reason: string }
export type SourceEntry = Omit<Binding, 'reason'> & { id: string; revision: string }
export type SourceReport = Omit<Binding, 'sources'> & {
  id: string
  at: string
  state: 'match' | 'review' | 'unverified'
  owner: { state: string; currentLines?: string }
  sources: (Target & { state: string; currentLines?: string; point?: string })[]
  excerpt?: { point: string; snippet: string; explanation: string }
}

function claimAccess(p: Project) {
  const allowed = workerAccess(p)
  return (path: string) =>
    typeof path === 'string' && isInside(path) && normalize(path) === path && allowed(path, path !== p.settings.files.glossary)
}

export function sourceAccess(p: Project) {
  const access = projectFileAccess(p)
  const checked = new Map<string, Promise<boolean>>()
  return async (targets: Target[]) => {
    for (const target of targets) {
      const path = target?.path
      if (
        typeof path !== 'string' ||
        !isInside(path) ||
        normalize(path) !== path ||
        /[\\:\p{Cc}]/u.test(path) ||
        excludedDoc(p.settings, path) ||
        /(^|\/)\.(?:git|shift)(\/|$)/i.test(path)
      )
        return false
      if (!checked.has(path)) checked.set(path, access(path, 'source'))
      if (!(await checked.get(path))) return false
    }
    return true
  }
}

async function recordKey(p: Project, path: string) {
  const name = p.working?.key(path)
  return name && (await p.working?.all())?.[name] ? name : undefined
}

async function index(p: Project): Promise<SourceEntry[]> {
  if (!p.store.nativeRecords || p.problem || !p.settings.enabled) return []
  if (p.working) {
    await p.working.all()
    return p.working.sources
  }
  if (!(await hasArchive(p))) return []
  return archiveCall(p, { action: 'source-index' })
}

export async function hasSourceProof(p: Project, path: string) {
  return (await index(p)).some(entry => entry.path === path && !entry.section)
}

function navigationOwner(p: Project, path: string, section?: string) {
  return !path.startsWith('case:') && path !== p.settings.files.glossary && (!!section || isMechanism(path))
}

export async function sourceReports(
  p: Project,
  path?: string | ReadonlySet<string>,
  cli = false,
  expectedText?: string,
  navigation?: { point?: string },
): Promise<SourceReport[]> {
  const entries = await index(p)
  if (!entries.length) return []
  const visible = claimAccess(p)
  const allowed = sourceAccess(p)
  const paths = typeof path === 'string' ? new Set([path]) : path
  const selected = []
  for (const entry of entries) {
    if (navigation && (!navigationOwner(p, entry.path, entry.section) || !entry.sources.some(s => s.focus))) continue
    if (paths?.size && !paths.has(entry.path) && !(cli && entry.sources.some(s => paths.has(s.path)))) continue
    if (entry.path.startsWith('case:') ? !cli || !!navigation : !(await visible(entry.path))) continue
    if (!(await allowed(entry.sources))) continue
    selected.push({ id: entry.id, revision: entry.revision, internal: await recordKey(p, entry.path) })
  }
  return selected.length
    ? archiveCall(p, { action: 'source-report', selected, expectedText, point: navigation?.point, settings: p.settingsText })
    : []
}

export async function saveSources(p: Project, binding: Binding, revision?: string) {
  if (!p.store.nativeRecords || p.problem || !p.settings.enabled) throw Error('Select a configured Shift project.')
  const { path, section, sources } = binding
  if (
    Object.keys(binding).some(k => !['path', 'section', 'reason', 'sources'].includes(k)) ||
    !Array.isArray(sources) ||
    !(await sourceAccess(p)(sources)) ||
    (!/^case:[A-Z][A-Z0-9]*-[1-9]\d*$/.test(path) && !(await claimAccess(p)(path)))
  )
    throw Error('Choose a visible record and project sources.')
  if (sources.some(s => s.focus) && !navigationOwner(p, path, section))
    throw Error('Choose a mechanism or a section of knowledge or documentation for code navigation.')
  let mechanism
  if (sources.length && isMechanism(path) && !section) {
    mechanism = await p.store.read(p.root + '/' + path)
    if (!mechanism || mechanismSources(mechanism).some(file => !sources.some(target => target.path === file)))
      throw Error('Cover every mechanism entry point before confirming.')
  }
  if (revision !== undefined) {
    if (!/^s-[0-9a-f]{64}$/.test(revision)) throw Error('Use the revision from a source preview.')
    const kept = await keepRecordsOut(p, 'history')
    if ('deny' in kept) throw Error(kept.deny)
  }
  return archiveCall<{ revision?: string; removed?: boolean }>(p, {
    action: revision ? 'source-save' : 'source-preview',
    binding,
    revision,
    mechanism,
    settings: p.settingsText,
    internal: await recordKey(p, path),
  })
}

export function sourceLabel(row: SourceReport) {
  return row.path + (row.section ? ' → ' + row.section : '')
}

function agentSourceLabel(p: Project, row: SourceReport) {
  return recordLabel(row.path, p.settings.files) + (row.section ? ' → ' + row.section : '')
}

export type ReadRange = { first: number; after?: number }

export function codePoints(rows: SourceReport[], ranges?: ReadRange[], paths?: ReadonlySet<string>) {
  return rows.flatMap(row => {
    const bounds = row.owner.currentLines?.split('-')
    const first = Number(bounds?.[0]) - 1
    const after = Number(bounds?.at(-1))
    if (ranges && row.section && !ranges.some(range => first >= range.first && after <= (range.after ?? Infinity))) return []
    const seen = new Set<string>()
    return row.sources.flatMap(source => {
      if (!source.focus || !source.point || (paths?.size && !paths.has(row.path) && !paths.has(source.path))) return []
      const selection = source.symbol ?? source.pointer ?? source.section
      const key = JSON.stringify([source.path, source.symbol, source.pointer, source.section, source.lines])
      if (seen.has(key)) return []
      seen.add(key)
      const lines = row.state === 'match' ? source.currentLines : undefined
      return [
        {
          path: row.path,
          section: row.section,
          first: row.section && Number.isFinite(first) ? first : undefined,
          after: row.section && Number.isFinite(after) ? after : undefined,
          file: source.path,
          selection,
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

export async function codeMap(p: Project, paths: string[] = [], point?: string, expectedText?: string) {
  const filter = new Set(paths)
  const rows = await sourceReports(p, filter, expectedText === undefined, expectedText, { point })
  return codePoints(rows, undefined, filter)
}

export async function sourceNotice(p: Project, path: string, expectedText?: string, range?: ReadRange | ReadRange[]) {
  try {
    if (isMechanism(path) && !(await index(p)).some(entry => entry.path === path && (entry.section || entry.sources.some(s => s.focus))))
      return ''
    const rows = await sourceReports(p, path, false, expectedText)
    const review = rows.filter(row => row.state !== 'match' && (row.section || !isMechanism(row.path)))
    const notice = review.length ? '[Recheck sources for ' + review.map(row => agentSourceLabel(p, row)).join(', ') + '.]\n\n' : ''
    if (path === p.settings.files.glossary) return notice
    const links = codePoints(rows, range && !Array.isArray(range) ? [range] : range).map(
      ({ file, selection, lines, section }) =>
        (section ? section + ' → ' : '') + file + (lines ? ' L' + lines : ' (recheck)') + (selection ? ' ' + selection : ''),
    )
    return notice + (links.length ? '[Shadow Code]\n' + links.join('\n') + '\n\n' : '')
  } catch {
    return '[Source check unavailable.]\n\n'
  }
}

// A recipient stores only identities and review bits. Never acknowledge a
// transition for another reader or infer recovery from a missing binding.
export type SourceWatch = Record<string, boolean>
export async function observeSources(p: Project, previous: SourceWatch | undefined, lines: string[]) {
  try {
    const next: SourceWatch = {}
    for (const row of await sourceReports(p)) {
      const pending = row.state !== 'match'
      next[row.id] = pending
      if (previous && pending !== (previous[row.id] ?? false))
        lines.push(agentSourceLabel(p, row) + (pending ? ' — sources need review.' : ' — sources match again.'))
    }
    return next
  } catch {
    return previous ?? {}
  }
}
