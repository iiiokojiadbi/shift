import { excludedDoc, isDoc } from '../documents/access'
import { addAddresses, type AddressNotices, addressSource, hasAddresses, knowledgePath } from '../documents/addresses'
import { withToc } from '../documents/checks'
import { withMap } from '../documents/map-format'
import { BOARD, BOARD_KEY, DIR, KNOWLEDGE, LEGACY_USER, LETTER, OWNER, SETTINGS } from '../layout'
import { textFingerprint } from '../markdown'
import { dirname, join } from '../paths'
import { type Project } from '../project/load'
import { readRecords } from '../project/store'
import { recordLabel } from '../records/names'
import { budgetNotice, ownerSnapshot, type OwnerTotals } from '../records/owner-budget'
import { observeSources } from '../records/sources'
import { checkLetter, checkWritten, ownerForSession } from '../records/validation'
import { sourceOf } from '../records/working'
import { contentCheck, describeChange, type OutlinePrint, outlinePrint } from './changes'

// What the mod last saw of the records: per file, by its path from the project's root, its stamp and a fingerprint of
// its text as `<stamp>#<outline>#<fingerprint>`. Older checkpoints omit the outline.
export type Seen = Record<string, string>

// Who changed the records since the mod last looked: the agent's own tool — a write, a shell command, a script — or
// someone else between its tools: the owner's hand, another session.
export type ChangedBy = 'agent' | 'other' | 'unknown'

// The records changed since the mod last looked, each checked by the checks of its file, so what the shift would refuse
// is told as it is written, not hundreds of K later. The agent's own change is told only when broken; someone else's
// is told always, so the agent reads it before writing over it. The first look only remembers. Generated map and toc changes have their own delivery slot.
export type ConfirmedEdit = (path: string, current: string | null, previous: string | undefined) => boolean

export function recordFingerprint(project: Project, path: string, text: string): string {
  let observed = text
  if (path === project.settings.files.shift) observed = withMap(text, '').trim()
  else if (
    project.settings.docs.toc &&
    !excludedDoc(project.settings, path) &&
    isDoc(path, project.settings.docs.dirs, project.settings.docs.maxDepth)
  )
    observed = withToc(text) ?? text
  return String(textFingerprint(observed))
}

export function recordPrint(project: Project, path: string, text: string, stamp: string, budget?: OwnerTotals) {
  const files = project.settings.files
  const body = path === files.owner ? ownerForSession(text, 'main') : path === files.shift ? withMap(text, '').trim() : text
  return `${stamp}#${JSON.stringify({ ...outlinePrint(body, knowledgePath(path) && hasAddresses(project)), decisionBudget: budget })}#${recordFingerprint(project, path, text)}`
}

// Legacy totals included the instructions. They can establish a previous low
// watermark for a change while disconnected, but must never be cached again.
function priorOutline(entry: string): (OutlinePrint & { decisionBudget?: OwnerTotals; budget?: OwnerTotals }) | undefined {
  const start = entry.indexOf('#')
  const end = entry.lastIndexOf('#')
  if (start >= 0 && start < end) return JSON.parse(entry.slice(start + 1, end))
  return undefined
}

export async function changedRecords(
  project: Project,
  seen: Seen | null,
  by: ChangedBy,
  confirmed?: ConfirmedEdit,
): Promise<{ seen: Seen; body: string | null }> {
  if (!project.settings.enabled) return { seen: seen ?? {}, body: null }
  // A new stamp alone is not a change: a file rewritten with the same text, or edited and put back, says nothing.
  if (seen && Object.hasOwn(seen, `${DIR}/${BOARD_KEY}`) && !Object.hasOwn(seen, BOARD)) {
    seen = { ...seen, [BOARD]: seen[`${DIR}/${BOARD_KEY}`] ?? '' }
    delete seen[`${DIR}/${BOARD_KEY}`]
  }
  if (seen && project.settings.files.owner === OWNER && Object.hasOwn(seen, LEGACY_USER) && !Object.hasOwn(seen, OWNER)) {
    seen = { ...seen, [OWNER]: seen[LEGACY_USER] ?? '' }
    delete seen[LEGACY_USER]
  }
  const check = contentCheck(seen)
  const now: Seen = Object.create(null)
  const changed: string[] = []
  let warning = ''
  const addresses: AddressNotices = []
  const external = new Map<string, string>()
  const records = watchedFiles(project)
  for (const [path, stamp] of Object.entries(await recordStamps(project, records))) {
    const was = seen && Object.hasOwn(seen, path) ? (seen[path] ?? '') : ''
    const at = was.lastIndexOf('#')
    if (!check.due && at !== -1 && was.slice(0, was.indexOf('#')) === stamp) {
      now[path] = was
      continue
    }
    const text = await project.store.read(`${project.root}/${path}`)
    if (text === null) {
      if (was) now[path] = was
      continue
    }
    let budget: OwnerTotals | undefined
    if (path === project.settings.files.owner) {
      const previous = priorOutline(was)
      const same = was.slice(at + 1) === recordFingerprint(project, path, text)
      budget = same && previous?.decisionBudget ? previous.decisionBudget : await ownerSnapshot(project, text)
      if (seen && !same && budget)
        warning = budgetNotice(was ? (previous?.decisionBudget ?? previous?.budget) : { main: 0, worker: 0 }, budget)
    }
    const entry = recordPrint(project, path, text, stamp, budget)
    now[path] = entry
    const hash = entry.slice(entry.lastIndexOf('#') + 1)
    const generated = !was && path === project.settings.files.shift && withMap(text, '').trim() === withMap(null, '').trim()
    if (seen !== null && was.slice(at + 1) !== hash && !generated) {
      changed.push(path)
      if (by !== 'agent' && !confirmed?.(path, text, was ? was.slice(at + 1) : undefined)) {
        const old = priorOutline(was)
        const current = priorOutline(entry)
        if (!old || !current || old.hash !== current.hash) {
          const detail = old && current ? describeChange(old, current) : ''
          const status = was ? 'changed' : 'created'
          const source = await sourceOf(project, path, was.split('#')[0] ?? '', stamp)
          external.set(path, status + (source || (by === 'other' ? ' outside your tools' : '')) + (detail ? ` — ${detail}` : ''))
        }
      }
    }
  }
  const lines: string[] = []
  if (seen) {
    for (const path of Object.keys(seen))
      if (
        !(path in now) &&
        (records.has(path) || (dirname(path) === KNOWLEDGE && path.endsWith('.md'))) &&
        !(await project.store.exists(`${project.root}/${path}`))
      ) {
        if (knowledgePath(path)) addresses.push({ index: -1, path, source: null, before: {} })
        if (by === 'agent' || confirmed?.(path, null, seen[path]?.split('#').pop())) continue
        lines.push(`\`${recordLabel(path, project.settings.files)}\` was removed${by === 'other' ? ' outside your tools' : ''}.`)
      }
  }
  const sources = seen?.[':sources']
  if (check.due) {
    const state = await observeSources(project, seen ? JSON.parse(sources ?? '{}') : undefined, lines)
    if (Object.keys(state).length) now[':sources'] = JSON.stringify(state)
  } else if (sources) now[':sources'] = sources
  check.finish(now)
  if (changed.length === 0) await addAddresses(project, lines, addresses)
  if (changed.length === 0) return { seen: now, body: lines.join('\n') || null }

  const work = await readRecords(project)
  let broken = false
  for (const path of changed) {
    const problem = path === LETTER ? await letterProblem(project) : work === null ? null : checkWritten(path, work, project)
    broken ||= problem !== null
    if (knowledgePath(path) && hasAddresses(project)) {
      const text = await project.store.read(project.root + '/' + path)
      if (text !== null)
        addresses.push({
          index: external.has(path) ? lines.length : -1,
          path,
          source: addressSource(path, text),
          before: priorOutline(seen?.[path] ?? '') ?? {},
        })
    }
    if (external.has(path)) lines.push(`\`${recordLabel(path, project.settings.files)}\` ${external.get(path)}. Reread before editing.`)
    if (problem !== null) lines.push(`\`${recordLabel(path, project.settings.files)}\`: ${problem}`)
  }
  await addAddresses(project, lines, addresses)
  if (warning) lines.push(warning)
  if (broken) lines.push('The shift refuses until they are fixed; if you are still writing them, go on.')

  return { seen: now, body: lines.length === 0 ? null : lines.join('\n') }
}

function watchedFiles({ settings }: Project): Set<string> {
  return new Set([BOARD, LETTER, SETTINGS, settings.files.owner, settings.files.glossary, settings.files.shift, ...settings.files.always])
}

// Every file the record checks look at, by its path from the project's root, with its stamp: a listing per folder,
// no file read.
async function recordStamps(project: Project, own: Set<string>): Promise<Seen> {
  const { store, root } = project
  const stamped = async (dir: string, only?: (name: string) => boolean): Promise<Seen> =>
    Object.fromEntries(
      Object.entries(await store.stamps(join(root, dir)))
        .filter(([name]) => (only ? only(name) : name.endsWith('.md')))
        .map(([name, stamp]) => [join(dir, name), stamp]),
    )
  const parts = await Promise.all([
    ...[...new Set([...own].map(dirname))].map(dir => stamped(dir, name => own.has(join(dir, name)))),
    stamped(KNOWLEDGE),
  ])

  return Object.assign({}, ...parts)
}

async function letterProblem({ store, root }: Project): Promise<string | null> {
  const letter = await store.read(`${root}/${LETTER}`)

  return letter === null ? null : checkLetter(letter)
}
