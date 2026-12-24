import { type HeadingMode, headings, sectionRange } from '../markdown'
import { fields } from '../tools/input'

type Args = Record<string, unknown>
type Range = { start: number; end: number }
export type Replacement = (text: string, shadow?: HeadingMode) => string

export function span(lines: unknown) {
  const match = typeof lines === 'string' && /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(lines)
  if (!match) throw Error('Expected lines like "7" or "7-12".')
  const start = Number(match[1])
  const end = Number(match[2] ?? match[1])
  if (end < start || !Number.isSafeInteger(end)) throw Error('Invalid lines.')
  return { start, end }
}

function parseEdits(edits: unknown): Replacement {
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
        return { ...span(edit.lines), replacement: edit.replacement }
      })
      .sort((a, b) => a.start - b.start)
    if (ranges.some((range, i) => i && range.start <= ranges[i - 1]!.end)) throw Error('Batch ranges overlap.')
    return text => {
      const rows = recordLines(text)
      const changes = ranges.map(range => lineChange(rows, range, range.replacement))
      for (const { start, end, value } of changes.reverse()) rows.splice(start, end - start, value)
      return rows.join('')
    }
  }
  const names = new Set<string>()
  const sections = edits.map(edit => {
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
    return { section: edit.section, append: edit.append !== undefined, body: (edit.append ?? edit.replacement) as string }
  })
  return (text, shadow = false) => editSections(text, sections, shadow)
}

function requireSelection(item: Args) {
  if (item.lines !== undefined || item.find !== undefined || item.edits !== undefined) return
  if (item.revision === 'new') throw Error('To create a record, use revision="new", lines="all" and replacement with the complete text.')
  throw Error('Choose lines, edits or a unique find for a named record. Use lines="all" to replace the whole text.')
}

// Check request structure before looking at revisions. Applying the returned
// change depends only on the selected source, never on the store or caller.
export function parseReplacement(item: Args): Replacement {
  const { edits, lines, replacement, find, section } = item
  if (edits !== undefined) {
    if ([lines, replacement, find, section].some(value => value !== undefined))
      throw Error('Use edits without lines, find, section or replacement at the top level.')
    return parseEdits(edits)
  }
  requireSelection(item)
  if (typeof replacement !== 'string') throw Error('Supply a replacement.')
  if (lines !== undefined) {
    if (find !== undefined || section !== undefined) throw Error('Use lines without find or section.')
    if (lines === 'all') return () => replacement
    const range = span(lines)
    return text => replaceRange(text, range, replacement)
  } else if (
    item.path !== undefined ||
    typeof find !== 'string' ||
    !find ||
    (section !== undefined && (typeof section !== 'string' || !section.trim()))
  )
    throw Error('Supply lines or a named record with an exact find string.')
  return text => replacePassage(text, find, replacement, section)
}

// Keep each terminator with its line. A trailing newline adds no selectable row.
export function recordLines(text: string) {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? []
}

export function replaceLines(text: string, lines: string, replacement: string) {
  return parseReplacement({ lines, replacement })(text)
}

function replaceRange(text: string, range: Range, replacement: string) {
  const rows = recordLines(text)
  const { start, end, value } = lineChange(rows, range, replacement)
  return rows.slice(0, start).join('') + value + rows.slice(end).join('')
}

function lineChange(rows: string[], { start: first, end: last }: Range, replacement: string) {
  if (last > rows.length) throw new Error(`Invalid lines for this record (${rows.length} lines). Read with numbered=true and retry.`)
  const end = rows[last - 1] ?? ''
  const start = rows[first - 1] ?? ''
  const sample = start.endsWith('\n') ? start : rows[first - 2]
  const eol = sample?.endsWith('\r\n') ? '\r\n' : '\n'
  const body = replacement.replace(/\r?\n/g, eol)
  const suffix = body && !body.endsWith('\n') && end.endsWith('\n') ? eol : ''
  return { start: first - 1, end: last, value: body + suffix }
}

export function replacePassage(text: string, find: string, replacement: string, section?: string) {
  let start = 0,
    end = text.length
  if (section !== undefined) {
    const { first, after } = sectionRange(text, section)
    const lines = text.split('\n')
    const offset = (index: number) => lines.slice(0, index).reduce((sum, line) => sum + line.length + 1, 0)
    start = Math.min(text.length, offset(first + 1))
    if (after !== undefined) end = offset(after)
  }
  const body = text.slice(start, end)
  const at = body.indexOf(find)
  if (!find || at < 0 || body.indexOf(find, at + 1) >= 0)
    throw new Error('Expected one exact match. Read the record and include more context.')
  return text.slice(0, start + at) + replacement + text.slice(start + at + find.length)
}

// Locate all bodies in the same source. Leave headings, summaries and boundary whitespace in place.
export function editBatch(text: string, edits: unknown, shadow: HeadingMode = false) {
  return parseEdits(edits)(text, shadow)
}

function editSections(text: string, edits: { section: string; append: boolean; body: string }[], shadow: HeadingMode) {
  const rows = recordLines(text)
  if (shadow === 'txt' || shadow === 'mdx') throw Error('Use line ranges to edit plain text or MDX.')
  const outline = headings(text, shadow)
  const changes = edits
    .map(({ section, append, body }) => {
      const { first, after = rows.length } = sectionRange(text, section, shadow)
      if (outline.some(h => h.line > first + 1 && h.line <= after)) throw Error('Choose a nested section or use lines to edit a parent.')
      const before = rows.slice(0, first + 1).join('')
      if (before.lastIndexOf('<!--') > before.lastIndexOf('-->') || /<!--|-->/.test(body))
        throw Error('Use lines for changes involving comments.')
      let start = first + 1
      while (start < after && !rows[start]?.trim()) start++
      if (start < after && rows[start]?.trim().startsWith('<!-- shift:summary')) {
        if (!rows[start]?.trim().endsWith('-->')) throw Error('Use lines to edit a multiline summary.')
        start++
        while (start < after && !rows[start]?.trim()) start++
      }
      let end = after
      while (end > start && !rows[end - 1]?.trim()) end--
      if (rows.slice(start, end).some(row => /<!--|-->/.test(row))) throw Error('Use lines to preserve embedded comments.')
      if (append) start = end
      const last = rows[end - 1] ?? ''
      const eol = (rows[first]?.endsWith('\n') ? rows[first] : rows[first - 1])?.endsWith('\r\n') ? '\r\n' : '\n'
      const prefix = start === end && !last.endsWith('\n') ? eol : ''
      const suffix = last.endsWith('\n') && !body.endsWith('\n') ? eol : ''
      const value = body ? prefix + body.replace(/\r?\n/g, eol) + suffix : ''
      return { first, start, end, value }
    })
    .sort((a, b) => b.first - a.first)
  if (new Set(changes.map(c => c.first)).size !== changes.length) throw Error('Edit each section only once.')
  for (const { start, end, value } of changes) rows.splice(start, end - start, value)
  const next = rows.join('')
  const updated = headings(next, shadow)
  if (outline.length !== updated.length || outline.some((h, i) => h.title !== updated[i]?.title || h.level !== updated[i]?.level))
    throw Error('Section edits must preserve headings. Use lines for structural changes.')
  return next
}
