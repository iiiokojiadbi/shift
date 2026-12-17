// The private bindings are independent of map rendering and short addresses.
// Only a selected, visible claim can trigger a source check.
import { excludedDoc, projectFileAccess, workerAccess } from './docs'
import { isInside, normalize } from './paths'
import { keepRecordsOut } from './privacy'
import type { Project } from './project'
import { isMechanism, mechanismSources } from './records'
import { archiveCall, hasArchive } from './saved'

type Target = { path: string; section?: string; lines?: string; symbol?: string; pointer?: string }
type Binding = { path: string; section?: string; sources: Target[]; reason: string }
export type SourceEntry = Omit<Binding, 'reason'> & { id: string; revision: string }
export type SourceReport = Omit<Binding, 'sources'> & {
  id: string
  at: string
  state: 'match' | 'review' | 'unverified'
  owner: { state: string }
  sources: (Target & { state: string; currentLines?: string })[]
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

export async function sourceReports(
  p: Project,
  path?: string | ReadonlySet<string>,
  cli = false,
  expectedText?: string,
): Promise<SourceReport[]> {
  const entries = await index(p)
  if (!entries.length) return []
  const visible = claimAccess(p)
  const allowed = sourceAccess(p)
  const paths = typeof path === 'string' ? new Set([path]) : path
  const selected = []
  for (const entry of entries) {
    if (paths?.size && !paths.has(entry.path) && !(cli && entry.sources.some(s => paths.has(s.path)))) continue
    if (entry.path.startsWith('case:') ? !cli : !(await visible(entry.path))) continue
    if (!(await allowed(entry.sources))) continue
    selected.push({ id: entry.id, revision: entry.revision, internal: await recordKey(p, entry.path) })
  }
  return selected.length ? archiveCall(p, { action: 'source-report', selected, expectedText, settings: p.settingsText }) : []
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

export async function sourceNotice(p: Project, path: string, expectedText?: string) {
  try {
    if (isMechanism(path) && !(await index(p)).some(entry => entry.path === path && entry.section)) return ''
    const rows = (await sourceReports(p, path, false, expectedText)).filter(
      row => row.state !== 'match' && (row.section || !isMechanism(row.path)),
    )
    return rows.length ? '[Recheck sources for ' + rows.map(sourceLabel).join(', ') + '.]\n\n' : ''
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
        lines.push(sourceLabel(row) + (pending ? ' — sources need review.' : ' — sources match again.'))
    }
    return next
  } catch {
    return previous ?? {}
  }
}
