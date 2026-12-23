import type { Receipt } from './delivery'
import { type HintEdit, shadowRecords } from './documents'
import type { Project } from './project'
import { recordPath } from './record-names'

type Args = Record<string, unknown>
export type PreparedRecord = string | (() => Promise<string>)
export class RevisionConflict extends Error {}

function fields(input: unknown, allowed: string[]): asserts input is Args {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !allowed.includes(k)))
    throw Error('Expected an object with only ' + allowed.join(', ') + '.')
}

function span(lines: unknown) {
  const match = typeof lines === 'string' && /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(lines)
  if (!match) throw Error('Expected lines like "7" or "7-12".')
  const start = Number(match[1])
  const end = Number(match[2] ?? match[1])
  if (end < start || !Number.isSafeInteger(end)) throw Error('Invalid lines.')
  return { start, end }
}

export function validateEdits(edits: unknown): asserts edits is Args[] {
  if (!Array.isArray(edits) || !edits.length) throw Error('Supply a nonempty edits array.')
  if (edits.some(edit => edit?.find !== undefined))
    throw Error('Use find and replacement on a named record outside edits. For several matches use disjoint line ranges in edits.')
  if (edits.some(edit => edit?.lines !== undefined)) {
    if (edits.some(edit => edit?.section !== undefined || edit?.append !== undefined))
      throw Error('Do not mix line and section edits. Use lines and replacement for every range, or edit only leaf sections.')
    const ranges = edits
      .map(edit => {
        fields(edit, ['lines', 'replacement'])
        if (typeof edit.replacement !== 'string') throw Error('Use a replacement for every line range.')
        return span(edit.lines)
      })
      .sort((a, b) => a.start - b.start)
    if (ranges.some((range, i) => i && range.start <= ranges[i - 1]!.end)) throw Error('Batch ranges overlap.')
    return
  }
  const names = new Set<string>()
  for (const edit of edits) {
    fields(edit, ['section', 'replacement', 'append'])
    if (
      typeof edit.section !== 'string' ||
      !edit.section.trim() ||
      (edit.replacement === undefined) === (edit.append === undefined) ||
      typeof (edit.append === undefined ? edit.replacement : edit.append) !== 'string'
    )
      throw Error('Each edit needs a section and either replacement or append.')
    if (names.has(edit.section)) throw Error('Edit each section only once.')
    names.add(edit.section)
  }
}

export function requireSelection(item: Args) {
  if (item.lines !== undefined || item.find !== undefined || item.edits !== undefined) return
  if (item.revision === 'new') throw Error('To create a record, use revision="new", lines="all" and replacement with the complete text.')
  throw Error('Choose lines, edits or a unique find for a named record. Use lines="all" to replace the whole text.')
}

function validateReplacement(item: Args) {
  const { edits, lines, replacement, find, section } = item
  if (edits !== undefined) {
    if ([lines, replacement, find, section].some(value => value !== undefined)) throw Error('Use edits alone.')
    validateEdits(edits)
    return
  }
  requireSelection(item)
  if (typeof replacement !== 'string') throw Error('Supply a replacement.')
  if (lines !== undefined) {
    if (find !== undefined || section !== undefined) throw Error('Use lines without find or section.')
    if (lines !== 'all') span(lines)
  } else if (
    item.path !== undefined ||
    typeof find !== 'string' ||
    !find ||
    (section !== undefined && (typeof section !== 'string' || !section.trim()))
  )
    throw Error('Supply lines or a named record with an exact find string.')
}

function annotation(input: unknown): HintEdit {
  fields(input, ['section', 'lines', 'replacement'])
  const { section, lines, replacement } = input
  if (
    typeof replacement !== 'string' ||
    /[\r\n\0]|<!--\s*\/?shift:docs/.test(replacement) ||
    (section !== undefined && (typeof section !== 'string' || !section.trim() || /[\r\n\0]/.test(section))) ||
    (lines !== undefined &&
      (!section || typeof lines !== 'string' || !/^(?:remove|[1-9]\d*(?:-[1-9]\d*)?)$/.test(lines) || (lines === 'remove' && replacement)))
  )
    throw Error('Each hint needs a one-line replacement and optional section and lines.')
  if (lines && lines !== 'remove') span(lines)
  return { section, lines, replacement }
}

function singleSectionError(section: unknown, prepare: boolean) {
  const title = typeof section === 'string' && section.trim() ? section : 'Tests'
  return Error(
    `Use sections, not section, with ${prepare ? 'prepare' : 'inspect'}. For one heading pass sections: [${JSON.stringify(title)}].`,
  )
}

export function inspectOptions(raw: Args, prepare = raw.action === 'prepare') {
  const { sections, details, allowLarge } = raw
  if (raw.section !== undefined) throw singleSectionError(raw.section, prepare)
  if (allowLarge !== undefined && (typeof allowLarge !== 'boolean' || !prepare || sections === undefined))
    throw Error('Use allowLarge only with prepare and named sections.')
  if (details !== undefined && typeof details !== 'boolean') throw Error('Use a boolean for details.')
  if (sections !== undefined && (!Array.isArray(sections) || sections.some(name => typeof name !== 'string' || !name.trim())))
    throw Error('Use section titles in sections.')
  if (prepare && sections?.length === 0) throw Error('Choose sections or omit sections to prepare the whole file.')
  return { sections, details, prepare, allowLarge }
}

function targets(project: Project, raw: Args) {
  fields(raw, ['action', 'targets'])
  const { action, targets } = raw
  const reading = action === 'inspect' || action === 'prepare'
  if (!reading && action !== 'annotate' && action !== 'replace') throw Error('Use targets with inspect, prepare, annotate or replace.')
  if (!Array.isArray(targets) || !targets.length) throw Error('Supply a nonempty targets array.')
  const seen = new Set<string>()
  return targets.map((item: unknown) => {
    if (reading && item && typeof item === 'object' && 'section' in item) throw singleSectionError(item.section, action === 'prepare')
    fields(
      item,
      action === 'inspect'
        ? ['path', 'sections']
        : action === 'prepare'
          ? ['path', 'sections', 'allowLarge']
          : action === 'annotate'
            ? ['path', 'revision', 'hints']
            : ['name', 'path', 'revision', 'lines', 'find', 'section', 'replacement', 'edits'],
    )
    const { name, path, revision, hints } = item
    const label = name ?? path
    if ((name === undefined) === (path === undefined) || typeof label !== 'string' || !label.trim())
      throw Error('Each target needs one name or path.')
    const key = name === undefined ? label : recordPath(label, project.settings.files)
    if (seen.has(key)) throw Error('Use one target per record or file.')
    seen.add(key)
    if (reading) return { label, inspect: inspectOptions(item, action === 'prepare') }
    if (typeof revision !== 'string' || !revision.trim()) throw Error('Each write needs a revision.')
    if (action === 'annotate') {
      if (!Array.isArray(hints) || !hints.length) throw Error('Supply a nonempty hints array.')
      const edits = hints.map(annotation)
      if (new Set(edits.map(row => row.section)).size !== edits.length) throw Error('Edit each hint only once.')
      return { label, change: { revision, hints: edits } }
    }
    validateReplacement(item)
    return { label, replace: { ...item, action } }
  })
}

// Check structure and access before publishing the first change. Revisions
// still have to match at each save, including after a sibling succeeded.
export async function recordBatch(
  project: Project,
  raw: Args,
  receipt: Receipt | undefined,
  prepare: (args: Args) => Promise<PreparedRecord>,
  failureHint: string,
) {
  const batch = targets(project, raw)
  const results: (string | Error)[] = []
  if (raw.action !== 'replace') {
    results.push(...(await shadowRecords(project, batch, receipt)))
    if (raw.action === 'inspect' || raw.action === 'prepare')
      return JSON.stringify(
        results.map((row, i) => (row instanceof Error ? { path: batch[i]!.label, error: String(row) + failureHint } : JSON.parse(row))),
      )
  } else {
    const saves: (() => Promise<string>)[] = []
    for (const { replace } of batch) {
      try {
        const save = await prepare(replace!)
        if (typeof save !== 'function') throw Error('Expected a replacement.')
        saves.push(save)
      } catch (error) {
        if (!(error instanceof RevisionConflict)) throw error
        saves.push(async () => {
          throw error
        })
      }
    }
    for (const save of saves) results.push(await save().catch(error => (error instanceof Error ? error : Error(String(error)))))
  }
  const failed = results.filter(row => row instanceof Error).length
  const lines = results.map((row, i) => (row instanceof Error ? `ERROR [${i + 1}] ${batch[i]!.label}: ${String(row)}` : row))
  if (failed && failureHint) lines.push(failureHint.trim())
  return [`${results.length - failed} updated, ${failed} failed`, ...lines].join('\n')
}
