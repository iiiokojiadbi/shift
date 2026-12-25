import type { Receipt } from '../context/delivery'
import { type HintEdit, shadowRecords } from '../documents/edits'
import type { Project } from '../project/load'
import { fields } from '../tools/input'
import { recordPath } from './names'
import { parseReplacement, type Replacement, span } from './replacement'

type Args = Record<string, unknown>
export type PreparedRecord = string | (() => Promise<string>)
export class RevisionConflict extends Error {}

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
  const { sections, details, allowLarge, full } = raw
  if (full !== undefined && (typeof full !== 'boolean' || !prepare || (full && sections !== undefined)))
    throw Error('Use full=true with prepare and a path, without sections.')
  if (raw.section !== undefined) throw singleSectionError(raw.section, prepare)
  if (allowLarge !== undefined && (typeof allowLarge !== 'boolean' || !prepare || sections === undefined))
    throw Error('Use allowLarge only with prepare and named sections.')
  if (details !== undefined && typeof details !== 'boolean') throw Error('Use a boolean for details.')
  if (sections !== undefined && (!Array.isArray(sections) || sections.some(name => typeof name !== 'string' || !name.trim())))
    throw Error('Use section titles in sections.')
  if (prepare && sections?.length === 0) throw Error('Choose sections, omit them for the description, or use full=true for the whole file.')
  const descriptionOnly = prepare && sections === undefined && !full
  if (descriptionOnly && details) throw Error('Use inspect with details=true for earlier hints or prepare with full=true for the source.')
  return { sections, details, prepare, allowLarge, descriptionOnly }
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
          ? ['path', 'sections', 'allowLarge', 'full']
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
    // Validate every selection before any target can open a document cache.
    return { label, replace: { args: { ...item, action }, apply: parseReplacement(item) } }
  })
}

// Check structure and access before publishing the first change. Revisions
// still have to match at each save, including after a sibling succeeded.
export async function recordBatch(
  project: Project,
  raw: Args,
  receipt: Receipt | undefined,
  prepare: (args: Args, apply: Replacement) => Promise<PreparedRecord>,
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
        if (!replace) throw Error('Expected a replacement.')
        const save = await prepare(replace.args, replace.apply)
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
