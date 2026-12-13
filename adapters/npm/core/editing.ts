// Generated from core/src by scripts/sync-core.ts — edit the source, not this copy.
import type { Receipt } from './delivery'
import { DOCUMENT_CONFLICT, documentVersion } from './documents'
import { DIR, recordName, SHIFT_FILE, storageName } from './layout'
import { pendingMap } from './map-import'
import { sectionRange } from './markdown'
import { mechanismNotice, verifyMechanism } from './mechanisms'
import { keepRecordsOut } from './privacy'
import type { Project } from './project'
import { isMechanism, recordProblem } from './records'
import { archiveCall } from './saved'

function field(raw: Record<string, unknown>, name: string): string {
  const value = raw[name]
  if (typeof value !== 'string') throw new Error(`Expected a string for ${name}.`)
  return value
}

// Keep each terminator with its line. A trailing newline adds no selectable row.
function recordLines(text: string) {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? []
}

export function replaceLines(text: string, lines: string, replacement: string) {
  if (lines === 'all') return replacement
  const range = /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(lines)
  if (!range) throw new Error('Expected lines like "7", "7-12" or "all".')
  const rows = recordLines(text)
  const first = Number(range[1])
  const last = Number(range[2] ?? range[1])
  if (last < first || last > rows.length)
    throw new Error(`Invalid lines for this record (${rows.length} lines). Read with numbered=true and retry.`)
  const end = rows[last - 1] ?? ''
  const start = rows[first - 1] ?? ''
  const sample = start.endsWith('\n') ? start : rows[first - 2]
  const eol = sample?.endsWith('\r\n') ? '\r\n' : '\n'
  const body = replacement.replace(/\r?\n/g, eol)
  const suffix = body && !body.endsWith('\n') && end.endsWith('\n') ? eol : ''
  return rows.slice(0, first - 1).join('') + body + suffix + rows.slice(last).join('')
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

export function numberedText(text: string, section?: string) {
  const range = section === undefined ? { first: 0, after: undefined } : sectionRange(text, section)
  return recordLines(text)
    .slice(range.first, range.after)
    .map((line, i) => `${range.first + i + 1} | ${line}`)
    .join('')
}

async function editDocument(p: Project, raw: Record<string, unknown>, receipt?: Receipt) {
  const path = field(raw, 'path')
  if (raw.action !== 'replace' || raw.name !== undefined || raw.find !== undefined || raw.section !== undefined)
    throw Error('Use path with replace, revision, lines and replacement only.')
  const revision = field(raw, 'revision')
  const current = await documentVersion(p, path)
  if (current.revision !== revision) throw Error(DOCUMENT_CONFLICT)
  const text = replaceLines(current.text, field(raw, 'lines'), field(raw, 'replacement'))
  const saved = await documentVersion(p, path, { revision, text })
  await receipt?.(p, path, current.text, saved.text).catch(() => {})
  return `${path} ${saved.revision}`
}

export async function editRecord(p: Project, raw: Record<string, unknown>, receipt?: Receipt) {
  if (raw.path !== undefined) return editDocument(p, raw, receipt)
  if (raw.action === 'inspect' || raw.action === 'confirm') return verifyMechanism(p, raw)
  const w = p.working
  if (!w) throw new Error('This project uses file-backed records. Edit its Markdown files directly.')
  const action = field(raw, 'action')
  if (!['list', 'read', 'drafts'].includes(action)) {
    const kept = await keepRecordsOut(p)
    if ('deny' in kept) throw new Error(kept.deny)
  }
  if (action === 'import') {
    const names = await w.importFiles()
    return names.length ? `Imported ${names.join(', ')}. Originals remain on disk.` : 'No new internal files to import.'
  }
  const all = await w.all()
  if (action === 'list')
    return (
      Object.entries(all)
        .filter(([n]) => w.key(`${DIR}/${n}`))
        .map(([n, r]) => `${n} ${r.revision}`)
        .join('\n') || 'No current records. Use checkout to create one, or import existing internal files.'
    )
  const name = recordName(field(raw, 'name'))
  if (w.key(`${DIR}/${name}`) !== name)
    throw new Error(
      'Unknown or file-backed record. Use a logical name such as BOARD.md or knowledge/experience-build.md. Edit configured files at their paths.',
    )
  const r = all[name] ?? { revision: '', text: '' }
  if (`${DIR}/${name}` === SHIFT_FILE && pendingMap(r.text)) throw new Error('Map import is pending. Retry at the next session start.')
  if (!r.revision && (await w.disk.exists(`${p.root}/${DIR}/${name}`)))
    throw new Error('Existing Markdown record. Use import to adopt the internal files, or edit the original file.')
  if (action === 'read') {
    if (!r.revision) return 'Record missing. Use checkout or replace with lines="all" and revision="new" to create it.'
    const text = raw.numbered === true ? numberedText(r.text) : r.text
    const path = `${DIR}/${name}`
    const note = isMechanism(path) && !raw.numbered ? await mechanismNotice(p, path, r.text) : ''
    return `${r.revision}\n${note}${text}`
  }
  const session = w.session
  if (!session) throw new Error('A session identity is required to edit records.')
  const draft = <T>(op: string, revision: string, text = '') =>
    archiveCall<T>(p, { action: `draft-${op}`, session, file: storageName(name), revision, text })
  if (action === 'drafts') return JSON.stringify(await draft('list', ''))
  if (action === 'checkout') {
    const path = await draft<string>('open', r.revision, r.text)
    return JSON.stringify({ path, revision: r.revision || 'new' })
  }
  const version = field(raw, 'revision')
  const revision = version === 'new' ? '' : version
  if (action === 'delete') {
    if (!name.startsWith('knowledge/')) throw new Error('Only current knowledge records can be deleted.')
    if (await w.disk.exists(`${p.root}/${DIR}/${name}`))
      throw new Error('A loose source still exists. Move or retire that file before deleting the imported record.')
    await w.remove(name, revision)
    await receipt?.(p, `${DIR}/${name}`, r.text, null).catch(() => {})
    return `Deleted ${name}.`
  }
  if (action === 'discard') {
    const body = await draft<string>('read', revision)
    await draft('remove', revision, body)
    return 'Discarded draft.'
  }
  if (action !== 'apply' && action !== 'replace') throw new Error('Unknown record action.')
  let next: string
  if (action === 'apply') {
    next = await draft<string>('read', revision)
  } else {
    const replacement = field(raw, 'replacement')
    if (!version || revision !== r.revision)
      throw new Error('Record changed. Read the whole record, review the changes and reapply only the edits still needed.')
    if (raw.lines !== undefined) {
      if (raw.find !== undefined || raw.section !== undefined) throw new Error('Use lines without find or section.')
      next = replaceLines(r.text, field(raw, 'lines'), replacement)
    } else {
      const find = field(raw, 'find')
      next = replacePassage(r.text, find, replacement, raw.section === undefined ? undefined : field(raw, 'section'))
    }
  }
  const bad = recordProblem(name, next)
  if (bad) throw new Error(bad)
  // A crash after committing an apply can leave its draft. Identical text is
  // already saved, so the same request can finish cleaning up without a write.
  const expected = action === 'apply' && r.text === next && r.revision ? r.revision : revision
  const written = await w.put({ [name]: { text: next, revision: expected } })
  const saved = written[name]
  if (!saved) throw new Error('Missing record after write.')
  await receipt?.(p, `${DIR}/${name}`, r.revision ? r.text : null, saved.text).catch(() => {})
  const result = `${name} ${saved.revision}`
  if (action === 'apply') {
    try {
      await draft('remove', revision, next)
    } catch (error) {
      return `${result}\nThe record was saved. Check remaining drafts before editing again. ${String(error)}`
    }
  }
  return result
}
