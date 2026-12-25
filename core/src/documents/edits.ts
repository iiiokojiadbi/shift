import type { Receipt } from '../context/delivery'
import { KNOWLEDGE } from '../layout'
import { shadowHeading, shadowHeadings, type ShadowHints, shadowMode, textFingerprint } from '../markdown'
import { dirname } from '../paths'
import { archiveCall } from '../project/archive'
import type { Project } from '../project/load'
import { keepRecordsOut } from '../project/privacy'
import { docRoots } from '../project/settings'
import { excludedDoc, isDoc, SHADOW_PATH_ERROR, workerAccess } from './access'
import { addAddresses, type AddressNotices, addressSource, type AddressWatch, hasAddresses, observeAddressSource } from './addresses'
import { withToc } from './checks'
import { reviewWatch, shadowPrint } from './shadow'

type DocumentVersion = { text: string; revision: string; hints?: ShadowHints }
export const DOCUMENT_CONFLICT = 'Revision conflict: reread the whole document, review the changes and reapply only the edits still needed.'

// Only mapped project documents use this port. Never treat an internal record,
// a role-filtered file or a generated map as an ordinary Markdown document.
export function documentPath(project: Project, path: string) {
  const { settings, problem } = project
  const { docs, files } = settings
  if (
    problem ||
    !project.started ||
    !settings.enabled ||
    !isDoc(path, docRoots(docs), docs.maxDepth, !!docs.shadow.length) ||
    excludedDoc(settings, path) ||
    [files.shift, files.owner, files.glossary].includes(path) ||
    /[\\:\0]/.test(path) ||
    path.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git') ||
    dirname(path).toLowerCase() === KNOWLEDGE ||
    project.working?.key(path)
  )
    throw Error(docs.shadow.length ? SHADOW_PATH_ERROR : 'Use an existing editable Markdown document from the project map.')
  return path
}

export async function documentVersion(
  project: Project,
  path: string,
  change?: DocumentVersion,
  navigation = false,
): Promise<DocumentVersion> {
  const file = documentPath(project, path)
  if (project.settings.docs.shadow.length && !(await workerAccess(project)(path))) throw Error(SHADOW_PATH_ERROR)
  const kept = await keepRecordsOut(project, true)
  if ('deny' in kept) throw Error(kept.deny)
  const observe = !change && hasAddresses(project)
  const row = await archiveCall<(DocumentVersion & { stamp?: string }) | null>(
    project,
    change
      ? {
          action: 'document-write',
          file,
          revision: change.revision,
          text: !project.settings.docs.shadow.length && project.settings.docs.toc ? (withToc(change.text) ?? change.text) : change.text,
        }
      : { action: 'document-read', file, navigation: navigation || observe, shadow: !!project.settings.docs.shadow.length },
  )
  if (!row) throw Error(DOCUMENT_CONFLICT)
  if (observe) await observeAddressSource(project, file, row.text, row.hints, row.stamp)
  if (row.text === null)
    throw Error(project.settings.docs.shadow.length ? SHADOW_PATH_ERROR : 'Document removed. Read the current map before editing.')
  return { text: row.text, revision: row.revision, ...(row.hints ? { hints: row.hints } : {}) }
}

type Bounds = { first: number; after: number }
type Position = Partial<Bounds> & { title: string; virtual?: boolean; location: string; state: string; candidate?: Bounds }
type Inspection = {
  stamp: string
  text: string
  revision: string
  hints: ShadowHints
  positions: Position[]
  prepared?: { revision: string; descriptionOnly?: boolean; ranges?: Bounds[]; definition?: Bounds & { text?: string } } | { error: string }
  previous?: ShadowHints[]
  previousDescription?: string
}

export async function currentHints(project: Project, file: string, text: string) {
  const row = await archiveCall<Inspection>(project, { action: 'shadow-inspect', details: false, explain: false, file })
  return row.text === text ? row.hints : undefined
}

export type HintEdit = { section?: string; lines?: string; replacement: string }
type NavigationChange = {
  revision: string
  selection?: string[] | null
  pin?: boolean
  hints: HintEdit[]
}

type InspectOptions = { sections?: string[]; details?: boolean; prepare?: boolean; allowLarge?: boolean; descriptionOnly?: boolean }
type ShadowTarget = { label: string; inspect?: InspectOptions; change?: NavigationChange }
type Saved = { revision: string; previous: string; stamp: string; hints: ShadowHints }

function navigationRequest(file: string, { text, revision, hints }: Inspection, change: NavigationChange) {
  const prepared = change.revision.startsWith('h-')
  if (!prepared && change.revision !== revision) throw Error(DOCUMENT_CONFLICT)
  if (!prepared && (change.pin || change.hints.some(h => h.replacement.trim() || (h.lines && h.lines !== 'remove'))))
    throw Error(
      'Use shift_record(action="prepare", path) for a description. Add sections for specific passages or full=true for the whole file.',
    )
  const mode = shadowMode(file)
  const outline = shadowHeadings(text, mode)
  const edits = change.hints.map(({ section, lines, replacement }) => {
    if (section !== undefined && !section.trim()) throw Error('Name a section.')
    // A removed or renamed heading no longer resolves, but its exact pending hint can still be cleared.
    const pending = hints.reviews?.find(row => row.title === section)
    const clear = !replacement.trim() && pending && !pending.virtual
    const title = section === undefined ? '' : lines || clear ? section : shadowHeading(text, section, mode, outline).address
    if (pending && !lines && !clear && (pending.virtual || title !== section))
      throw Error('Use the current full heading path or specify the current lines for a virtual section.')
    return { section: title, lines, text: replacement }
  })
  const selection = change.selection?.map(name =>
    hints.sections.some(row => row.first !== undefined && row.title === name) ? name : shadowHeading(text, name, mode, outline).address,
  )
  const request = {
    action: change.selection !== undefined ? 'shadow-select' : change.pin ? 'shadow-pin' : 'shadow-annotate',
    selection: selection ? [...new Set(selection)] : null,
    file,
    revision: change.revision,
    ...(change.pin ? edits[0] : change.selection === undefined ? { hints: edits } : {}),
  }

  return { request, focus: selection ?? edits.map(edit => edit.section).filter(Boolean) }
}

export async function shadowRecord(
  project: Project,
  label: string,
  change?: NavigationChange,
  receipt?: Receipt,
  inspect: InspectOptions = {},
) {
  const [result] = await shadowRecords(project, [{ label, change, inspect }], receipt)
  if (result instanceof Error) throw result
  return result!
}

type Failure = { error: string; oversized?: boolean }
type IndexedTarget = ShadowTarget & { index: number }
type InspectionGroup = { group: IndexedTarget[]; rows: (Inspection | Failure)[] }

// Keep a split imposed by the transport for the matching writes as well.
// Only reads may be retried. A lost write response can follow a commit.
async function* inspections(project: Project, group: IndexedTarget[]): AsyncGenerator<InspectionGroup> {
  const target = ({ label: file, inspect, change }: IndexedTarget) => ({
    file,
    explain: !change,
    prepare: inspect?.prepare,
    descriptionOnly: inspect?.descriptionOnly,
    allowLarge: inspect?.allowLarge,
    sections: inspect?.sections,
    details: inspect?.details === true,
  })
  if (group.length === 1) {
    const row = await archiveCall<Inspection | Failure>(project, { action: 'shadow-inspect', ...target(group[0]!) }).catch(error => ({
      error: String(error),
    }))
    yield { group, rows: [row] }
    return
  }
  let rows: InspectionGroup['rows']
  try {
    rows = await archiveCall(project, { action: 'shadow-inspect', targets: group.map(target) })
  } catch {
    const mid = Math.floor(group.length / 2)
    yield* inspections(project, group.slice(0, mid))
    yield* inspections(project, group.slice(mid))
    return
  }
  yield { group, rows }
}

type NavigationWrite = ReturnType<typeof navigationRequest> & { index: number; row: Inspection }

async function saveNavigation(project: Project, writes: NavigationWrite[]): Promise<(Saved | Failure)[]> {
  // The reply includes retained hints plus the new edits. Leave headroom
  // for UTF-8 expansion and generated anchor metadata in the 64 MiB pipe.
  const updates: (Saved | Failure)[] = []
  let batch: NavigationWrite[] = []
  let size = 0
  async function flush() {
    const request = batch.length === 1 ? batch[0]!.request : { action: 'shadow-annotate', targets: batch.map(w => w.request) }
    try {
      const saved = await archiveCall<Saved | (Saved | Failure)[]>(project, request)
      updates.push(...(Array.isArray(saved) ? saved : [saved]))
    } catch (error) {
      const message = batch.length === 1 ? String(error) : 'Cannot verify the save. Inspect before retrying. ' + String(error)
      for (const _ of batch) updates.push({ error: message })
    }
    batch = []
    size = 0
  }
  for (const write of writes) {
    const estimate = JSON.stringify(write.row.hints).length + JSON.stringify(write.request).length
    if (batch.length && size + estimate > 8 * 1024 * 1024) await flush()
    batch.push(write)
    size += estimate
  }
  await flush()
  return updates
}

export async function shadowRecords(project: Project, targets: ShadowTarget[], receipt?: Receipt) {
  const results: (string | Error)[] = []
  const visible: IndexedTarget[] = []
  const allowed = workerAccess(project)
  for (const [index, target] of targets.entries()) {
    try {
      const file = documentPath(project, target.label)
      if (!project.settings.docs.shadow.length || !(await allowed(file))) throw Error(SHADOW_PATH_ERROR)
      visible.push({ ...target, index })
    } catch (error) {
      if (target.change) throw error
      results[index] = error as Error
    }
  }
  if (targets[0]?.change) {
    const kept = await keepRecordsOut(project, 'history')
    if ('deny' in kept) throw Error(kept.deny)
  }
  // Bound the number of complete sources retained for receipts and address reconciliation.
  const size = 32
  for (let start = 0; start < visible.length; start += size) {
    for await (const { group, rows } of inspections(project, visible.slice(start, start + size))) {
      const notices: AddressNotices = []
      const writes: NavigationWrite[] = []
      const lines: string[] = []
      for (const [i, { label: path, index, change, inspect }] of group.entries()) {
        const row = rows[i]!
        if ('error' in row) {
          results[index] = Error(row.error)
          // A size refusal is not evidence that the document disappeared.
          if (!row.oversized) notices.push({ index: -1, path, source: null, before: {} })
          continue
        }
        try {
          if (change) {
            writes.push({ index, row, ...navigationRequest(path, row, change) })
            continue
          }
          results[index] = inspectionReport(path, row, inspect)
        } catch (error) {
          results[index] = error as Error
        }
        notices.push({ index: -1, path, source: { ...addressSource(path, row.text, row.hints), stamp: row.stamp }, before: {} })
      }
      if (!writes.length) {
        await addAddresses(project, lines, notices)
        continue
      }
      const updates = await saveNavigation(project, writes)
      const receipts = []
      for (const [i, write] of writes.entries()) {
        const {
          index,
          row,
          request: { file: path },
          focus,
        } = write
        const update = updates[i]!
        if ('error' in update) {
          results[index] = Error(update.error)
          notices.push({ index: -1, path, source: { ...addressSource(path, row.text, row.hints), stamp: row.stamp }, before: {} })
          continue
        }
        lines[index] = path + ' ' + update.revision
        const source = { ...addressSource(path, row.text, update.hints), stamp: update.stamp }
        const before = { ...shadowPrint(source.shape), ...reviewWatch(row.hints) }
        const after: AddressWatch = {}
        notices.push({ index, direct: true, path, source, before, after, focus })
        receipts.push({ index, path, text: row.text, update, after })
      }
      await addAddresses(project, lines, notices)
      for (const { index, path, text, update, after } of receipts) {
        results[index] = lines[index]!
        await receipt?.(project, path, text, text, undefined, {
          ...after,
          previous: textFingerprint(update.previous),
          next: textFingerprint(update.stamp.split('#')[1]!),
          hints: update.hints,
        }).catch(() => {})
      }
    }
  }
  return results
}

function inspectionReport(
  path: string,
  { text, revision, hints, positions, previous, previousDescription, prepared }: Inspection,
  options: InspectOptions = {},
) {
  const reviews = new Map(hints.reviews?.map(row => [row.title, row]))
  const byTitle = new Map(hints.sections.map(row => [row.title, row.summary]))
  const lines = (bounds: Bounds) => String(bounds.first + 1) + (bounds.after === bounds.first + 1 ? '' : '-' + bounds.after)
  const positionsByTitle = new Map(positions.map(row => [row.title, row]))
  function report(title: string) {
    const pos = positionsByTitle.get(title)
    if (!pos) return { title, summary: byTitle.get(title) ?? '' }
    const { first, after, candidate, ...rest } = pos
    return {
      ...rest,
      reason: reviews.get(title)?.reason,
      summary: byTitle.get(title) ?? '',
      ...(first !== undefined && after !== undefined ? { lines: lines({ first, after }) } : {}),
      ...(candidate ? { candidate: lines(candidate) } : {}),
    }
  }
  const headings = shadowHeadings(text, shadowMode(path))
  const focused = options.sections !== undefined
  const titles = new Set(!focused && options.details ? headings.map(h => h.address) : [])
  if (!focused) for (const row of positions) if (options.details || row.state === 'review') titles.add(row.title)
  const missing = []
  for (const name of options.sections ?? []) {
    if (positionsByTitle.get(name)?.virtual || reviews.has(name)) titles.add(name)
    else {
      try {
        titles.add(shadowHeading(text, name, shadowMode(path), headings).address)
      } catch {
        missing.push({ title: name, error: 'Missing or ambiguous section.' })
      }
    }
  }
  let source, definition
  if (options.prepare) {
    if (!prepared) throw Error('Update the archive runtime before preparing a hint.')
    if ('error' in prepared) throw Error(prepared.error)
    if (options.descriptionOnly) {
      if (!prepared.descriptionOnly) throw Error('Update the archive runtime before preparing just a description.')
      return JSON.stringify({
        path,
        revision: prepared.revision,
        descriptionOnly: true,
        description: hints.description,
        ...(reviews.has('') ? { descriptionState: 'review', previousDescription } : {}),
        counts: { headings: headings.length, review: reviews.size },
      })
    }
    if (prepared.definition) definition = { lines: lines(prepared.definition), text: prepared.definition.text }
    const rows = text.split('\n')
    if (!rows.at(-1)) rows.pop()
    const ranges = prepared.ranges ?? [{ first: 0, after: rows.length }]
    const numbered = []
    for (const { first, after } of ranges) for (let i = first; i < after; i++) numbered.push(`${i + 1} | ${rows[i]}`)
    source = numbered.join('\n')
  }
  return JSON.stringify({
    path,
    source,
    definition,
    revision: prepared && 'revision' in prepared ? prepared.revision : revision,
    ...(!focused ? { description: hints.description } : {}),
    ...(!focused && reviews.has('') ? { descriptionState: 'review', previousDescription } : {}),
    counts: {
      headings: headings.length,
      virtual: positions.filter(p => p.virtual).length,
      hints: hints.sections.filter(row => row.summary).length,
      pins: hints.sections.filter(row => row.pin).length,
      review: reviews.size,
    },
    ...(!focused && hints.selection ? { selective: hints.selection } : {}),
    sections: [...Array.from(titles, report), ...missing],
    ...(!focused && options.details && previous?.length ? { unverified: previous } : {}),
  })
}
