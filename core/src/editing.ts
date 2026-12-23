import {
  addAddresses,
  addressSource,
  type AddressWatch,
  hasAddresses,
  knowledgePath,
  observeAddressSource,
  unavailableID,
} from './addresses'
import type { Receipt } from './delivery'
import { mappedSource, shadowIndex, workerAccess } from './docs'
import { DOCUMENT_CONFLICT, documentVersion, shadowRecord } from './documents'
import { BOARD, DIR, GLOSSARY, NAMES, OWNER, READ_TOOL, SHIFT_FILE, storageName } from './layout'
import { pendingMap } from './map-import'
import { type HeadingMode, headings, sectionRange, type ShadowHints, shadowMode } from './markdown'
import { readNotice, verifyMechanism } from './mechanisms'
import { budgetNotice, ownerSnapshot } from './owner-budget'
import { keepRecordsOut } from './privacy'
import type { Project } from './project'
import { inspectOptions, type PreparedRecord, recordBatch, requireSelection, RevisionConflict, validateEdits } from './record-batch'
import { agentName, recordFile, recordPath } from './record-names'
import { ownerForSession, recordProblem } from './records'
import { archiveCall } from './saved'
import { reviewWatch, shadowPrint } from './shadow'
import { recordHelp, resultHeader } from './texts/tools'
import type { KnowledgeCall } from './tools'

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
  const rows = recordLines(text)
  const { start, end, value } = lineChange(rows, lines, replacement)
  return rows.slice(0, start).join('') + value + rows.slice(end).join('')
}

function lineChange(rows: string[], lines: string, replacement: string) {
  const range = /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(lines)
  if (!range) throw new Error('Expected lines like "7", "7-12" or "all".')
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

export function numberedText(text: string, section?: string, shadow: HeadingMode = false, hints?: ShadowHints) {
  const range = section === undefined ? { first: 0, after: undefined } : sectionRange(text, section, shadow, hints)
  return recordLines(text)
    .slice(range.first, range.after)
    .map((line, i) => `${range.first + i + 1} | ${line}`)
    .join('')
}

export function readBatch(raw: Record<string, unknown>): Record<string, unknown>[] | undefined {
  if (raw.partial !== undefined && typeof raw.partial !== 'boolean') throw Error('Use a boolean for partial.')
  if (raw.ids !== undefined) {
    if (Object.keys(raw).some(key => key !== 'ids' && key !== 'partial' && raw[key] !== undefined))
      throw Error('Use ids with optional partial. For a mixed batch put each selector in reads.')
    if (!Array.isArray(raw.ids) || !raw.ids.length || raw.ids.some(id => typeof id !== 'string' || !id.trim())) throw Error(unavailableID)
    return raw.ids.map(id => ({ id }))
  }
  if (raw.reads === undefined) {
    if (raw.partial !== undefined) throw Error('Use partial only with ids or reads.')
    return
  }
  if (
    Object.keys(raw).some(k => raw[k] !== undefined && k !== 'reads' && k !== 'partial') ||
    !Array.isArray(raw.reads) ||
    !raw.reads.length
  )
    throw Error('Supply reads alone as a nonempty array. Put each selector inside reads.')
  return raw.reads.map(row => {
    if (row?.id !== undefined) {
      if (typeof row.id !== 'string' || !row.id.trim() || Object.keys(row).some(k => k !== 'id' && row[k] !== undefined))
        throw Error('An id selects the whole addressed passage. Use id alone or use path with section or numbered.')
      return row
    }
    const key = row?.name === undefined ? 'path' : 'name'
    if (
      !row ||
      typeof row !== 'object' ||
      typeof row[key] !== 'string' ||
      !row[key].trim() ||
      (row.section !== undefined && (typeof row.section !== 'string' || !row.section.trim())) ||
      Object.keys(row).some(k => row[k] !== undefined && ![key, 'section', 'numbered'].includes(k)) ||
      (row.numbered !== undefined && typeof row.numbered !== 'boolean')
    )
      throw Error('Each read needs one name or path with optional section and numbered, or id alone.')
    return row
  })
}

function readSelection(text: string, raw: Record<string, unknown>) {
  const numbered = raw.numbered === true
  if (raw.sections === undefined && raw.section === undefined) return { body: numbered ? numberedText(text) : text }
  if (raw.sections !== undefined && raw.section !== undefined) throw Error('Use section or sections, not both.')
  const titles = raw.sections === undefined ? [raw.section] : raw.sections
  if (!Array.isArray(titles) || !titles.length || titles.some(title => typeof title !== 'string' || !title.trim()))
    throw Error('Provide exact section headings.')
  const rows = recordLines(text)
  const ranges = [...new Set<string>(titles)].map(title => ({ title, ...sectionRange(text, title) })).sort((a, b) => a.first - b.first)
  // A parent already includes its descendants.
  let through = 0
  const blocks = []
  for (const { title, first, after } of ranges) {
    if (first < through) continue
    through = after ?? rows.length
    const body = rows
      .slice(first, through)
      .map((line, i) => (numbered ? `${i + first + 1} | ${line}` : line))
      .join('')
    blocks.push({ title, body })
  }
  const body = blocks
    .map(({ title, body }, i) => (blocks.length > 1 ? `${resultHeader(title, i, blocks.length)}\n${body}` : body))
    .join('\n')
  return { body, ranges }
}

function diskPath(p: Project, path: string) {
  if (path === BOARD) return p.store.boardPath ?? path
  if (path === OWNER) return p.store.userPath ?? path
  return path
}

// Never return the unfiltered stored map or a worker's unfiltered decisions.
// Rendered maps are for navigation, not revision-fenced editing.
export async function readNamed(p: Project, raw: Record<string, unknown>, call: KnowledgeCall) {
  const worker = call.role === 'worker' || !!call.subagent
  const name = field(raw, 'name')
  const path = recordPath(name, p.settings.files)
  const knowledge = name !== 'decisions' && name !== 'glossary' && knowledgePath(path)
  if (worker && (name === 'board' || name === 'letter' || !(await workerAccess(p)(path, knowledge))))
    throw Error('Workers can read the shared map, decisions, glossary and knowledge only.')
  if (call.checkRead) await call.checkRead(diskPath(p, path))
  if (worker && name === 'decisions') {
    const text = await p.store.read(`${p.root}/${path}`)
    if (text === null) throw Error('Record missing.')
    return { path, text: readSelection(ownerForSession(text, 'worker'), raw).body }
  }
  if (name === 'map') {
    const source = await mappedSource(p, path, worker ? 'worker' : 'main')
    return { path, text: readSelection(source.text, raw).body }
  }
  const editable = !worker || (call.editShared === true && !call.subagent)
  const key = p.working?.key(path)
  const current = key ? (await p.working!.all())[key] : undefined
  let revision = editable ? current?.revision : undefined
  let text: string | null
  if (editable && name === 'glossary' && projectGlossary(p)) {
    const entry = await glossaryVersion(p)
    text = entry.text
    if (text !== null) revision = entry.revision
  } else {
    text = current?.text ?? (await p.store.read(`${p.root}/${path}`))
  }
  if (knowledge) await observeAddressSource(p, path, text)
  if (text === null) {
    if (!editable) throw Error('Record missing.')
    if (!key && !(name === 'glossary' && projectGlossary(p)))
      return { path, text: `Record missing. Create the configured file at ${path}.` }
    if (key && !p.working?.session) return { path, text: 'Record missing. A session identity is required to edit records.' }
    const draft = key && !worker ? 'checkout or ' : ''
    return { path, text: `Record missing. Use ${draft}replace with revision="new", lines="all" and the complete text in replacement.` }
  }
  const prefix = revision ? `${revision}\n` : editable ? `File-backed record: ${diskPath(p, path)}\n` : ''
  const selection = readSelection(text, raw)
  const notice = !raw.numbered && (knowledge || name === 'glossary') ? await readNotice(p, path, text, selection.ranges) : ''
  return { path, text: prefix + notice + selection.body }
}
// Locate all bodies in the same source. Leave headings, summaries and boundary whitespace in place.
export function editBatch(text: string, edits: unknown, shadow: HeadingMode = false) {
  validateEdits(edits)
  const rows = recordLines(text)
  if (edits.some(edit => edit?.lines !== undefined)) {
    const ranges = edits
      .map(edit => {
        return lineChange(rows, field(edit, 'lines'), field(edit, 'replacement'))
      })
      .sort((a, b) => b.start - a.start)
    for (const { start, end, value } of ranges) rows.splice(start, end - start, value)
    return rows.join('')
  }
  if (shadow === 'txt' || shadow === 'mdx') throw Error('Use line ranges to edit plain text or MDX.')
  const outline = headings(text, shadow)
  const changes = edits
    .map(edit => {
      const { first, after = rows.length } = sectionRange(text, field(edit, 'section'), shadow)
      if (outline.some(h => h.line > first + 1 && h.line <= after)) throw Error('Choose a nested section or use lines to edit a parent.')
      const append = edit.append !== undefined
      const body = field(edit, append ? 'append' : 'replacement')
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

function replacementText(text: string, raw: Record<string, unknown>, shadow: HeadingMode = false) {
  if (raw.edits !== undefined) {
    if (['replacement', 'lines', 'find', 'section'].some(k => raw[k] !== undefined))
      throw Error('Use edits without lines, find, section or replacement at the top level.')
    return editBatch(text, raw.edits, shadow)
  }
  requireSelection(raw)
  const replacement = field(raw, 'replacement')
  if (raw.lines !== undefined) {
    if (raw.find !== undefined || raw.section !== undefined) throw Error('Use lines without find or section.')
    return replaceLines(text, field(raw, 'lines'), replacement)
  }
  return replacePassage(text, field(raw, 'find'), replacement, raw.section === undefined ? undefined : field(raw, 'section'))
}

async function editDocument(p: Project, raw: Record<string, unknown>, receipt?: Receipt) {
  const path = field(raw, 'path')
  if (raw.action !== 'replace' || raw.name !== undefined || raw.find !== undefined || raw.section !== undefined)
    throw Error('Use path with replace, revision and either lines with replacement or edits.')
  const revision = field(raw, 'revision')
  const current = await documentVersion(p, path, undefined, hasAddresses(p))
  if (current.revision !== revision) throw new RevisionConflict(DOCUMENT_CONFLICT)
  let text = replacementText(current.text, raw, p.settings.docs.shadow.length ? shadowMode(path) : false)
  if (raw.lines !== 'all' && current.text.startsWith('\uFEFF') && !text.startsWith('\uFEFF')) text = '\uFEFF' + text
  return async () => {
    const saved = await documentVersion(p, path, { revision, text })
    const after: AddressWatch = {}
    const result = [`${path} ${saved.revision}`]
    if (hasAddresses(p)) {
      const row = await shadowIndex(p, [path])
        .then(entries => entries[path])
        .catch(() => undefined)
      if (row?.text === saved.text)
        await addAddresses(p, result, [
          {
            index: 0,
            direct: true,
            after,
            path,
            source: { ...addressSource(path, saved.text, row.hints), stamp: row.stamp },
            before: { ...shadowPrint(addressSource(path, current.text).shape), ...reviewWatch(current.hints) },
          },
        ])
      else result.push('Refresh doc_outline for current addresses.')
    }
    await receipt?.(p, path, current.text, saved.text, undefined, hasAddresses(p) ? after : undefined).catch(() => {})
    return result.join('\n')
  }
}

export async function editRecord(p: Project, raw: Record<string, unknown>, receipt?: Receipt, worker = false): Promise<string> {
  if (raw.hints !== undefined)
    throw Error(
      'Use replacement for one hint. For several, use action="annotate" with targets: [{path, revision, hints: [{section, replacement}]}].',
    )
  if (raw.ids !== undefined) throw Error(`For short addresses use ${READ_TOOL}(ids), then pass the document path and heading.`)
  if (raw.targets !== undefined)
    return recordBatch(p, raw, receipt, item => prepareRecord(p, item, receipt, worker), worker ? '' : recordHelp(raw))
  const result = await prepareRecord(p, raw, receipt, worker)
  return typeof result === 'function' ? result() : result
}

async function prepareRecord(
  p: Project,
  raw: Record<string, unknown>,
  receipt: Receipt | undefined,
  worker: boolean,
): Promise<PreparedRecord> {
  const inspecting = raw.action === 'inspect' || raw.action === 'prepare'
  if (raw.action === 'prepare' && raw.path === undefined)
    throw Error(`Use path and optional sections. For short addresses use ${READ_TOOL}(ids), then pass its path and heading.`)
  if (raw.action === 'read' || raw.reads !== undefined)
    throw Error(`Read records and documents with ${READ_TOOL} using name, path, ids or reads.`)
  if (raw.path !== undefined && raw.action === 'confirm')
    throw Error(
      'confirm checks a named mechanism, not a document hint. For a Shadow Docs hint, prepare the section, check the source, then annotate at that revision.',
    )
  if (raw.allowLarge !== undefined && (raw.action !== 'prepare' || raw.path === undefined))
    throw Error('Use allowLarge only with prepare and named sections.')
  if (raw.details !== undefined && !(inspecting && raw.path !== undefined)) throw Error('Use details with a document inspection.')
  if (raw.action === 'selective' || raw.action === 'automatic') {
    const { sections } = raw
    if (
      Object.keys(raw).some(key => raw[key] !== undefined && !['action', 'path', 'revision', 'sections'].includes(key)) ||
      (raw.action === 'automatic'
        ? sections !== undefined
        : !Array.isArray(sections) || sections.some(name => typeof name !== 'string' || !name.trim()))
    )
      throw Error('Use selective with path, revision and sections, or automatic with path and revision.')
    return shadowRecord(
      p,
      field(raw, 'path'),
      { revision: field(raw, 'revision'), selection: Array.isArray(sections) ? sections : null, hints: [] },
      receipt,
    )
  }
  const pin = raw.action === 'pin'
  if (pin && (!raw.path || !raw.section || !raw.lines || raw.lines === 'remove'))
    throw Error('Pin a passage with its document path, revision, unique virtual section title and lines.')
  if (raw.path !== undefined && (inspecting || raw.action === 'annotate' || pin)) {
    if (
      raw.name !== undefined ||
      raw.edits !== undefined ||
      (raw.lines !== undefined && ((!pin && raw.action !== 'annotate') || !raw.section || !raw.lines)) ||
      raw.find !== undefined ||
      (raw.sections !== undefined && !inspecting) ||
      (inspecting && (raw.revision !== undefined || raw.replacement !== undefined))
    )
      throw Error('Inspect or prepare a path with optional sections. Annotate with revision, replacement and optional section.')
    return shadowRecord(
      p,
      field(raw, 'path'),
      inspecting
        ? undefined
        : {
            revision: field(raw, 'revision'),
            pin,
            hints: [
              {
                lines: raw.lines === undefined ? undefined : field(raw, 'lines'),
                replacement: pin && raw.replacement === undefined ? '' : field(raw, 'replacement'),
                section: raw.section === undefined ? undefined : field(raw, 'section'),
              },
            ],
          },
      receipt,
      inspecting ? inspectOptions(raw) : undefined,
    )
  }
  if (raw.name !== undefined && raw.path !== undefined) throw Error('Use name or path, not both.')
  const label = raw.name === undefined ? undefined : field(raw, 'name')
  const file = label === undefined ? undefined : recordFile(label)
  if (worker) {
    const denied = 'Workers can list or replace named knowledge records and glossary, or replace a mapped document.'
    if (p.problem || !['list', 'replace'].includes(field(raw, 'action'))) throw Error(denied)
    const allowed = workerAccess(p)
    if (raw.path !== undefined) {
      if (raw.action !== 'replace' || !(await allowed(field(raw, 'path')))) throw Error(denied)
    } else {
      const glossary = file === NAMES.glossary
      const path = glossary ? p.settings.files.glossary : `${DIR}/${file}`
      if ((!glossary && !knowledgePath(path)) || !(await allowed(path, !glossary))) throw Error(denied)
    }
  }
  if (raw.sections !== undefined) throw Error('Use sections with shift_read or document inspection.')
  if (raw.edits !== undefined && raw.action !== 'replace') throw Error('Use edits with replace.')
  if (raw.path !== undefined) return editDocument(p, raw, receipt)
  if (raw.action === 'inspect' || raw.action === 'confirm') return verifyMechanism(p, raw)
  if (file === NAMES.glossary && projectGlossary(p)) return editProjectGlossary(p, raw, receipt)
  const w = p.working
  if (!w)
    throw new Error(
      file
        ? `File-backed record. Edit ${diskPath(p, recordPath(label, p.settings.files))} directly.`
        : 'This project uses file-backed records. Edit its Markdown files directly.',
    )
  const action = field(raw, 'action')
  if (!['list', 'drafts'].includes(action)) {
    const kept = await keepRecordsOut(p)
    if ('deny' in kept) throw new Error(kept.deny)
  }
  if (action === 'import') {
    const names = await w.importFiles()
    return names.length ? `Imported ${names.map(agentName).join(', ')}. Originals remain on disk.` : 'No new internal files to import.'
  }
  const all = await w.all()
  if (action === 'list' && raw.name === undefined)
    return (
      Object.entries(all)
        .filter(([n]) => w.key(w.path(n)))
        .map(([n, r]) => `${agentName(n)} ${r.revision}`)
        .join('\n') ||
      (w.session ? 'No current records. Use checkout to create one, or import existing internal files.' : 'No current records.')
    )
  if (!file) throw Error('Supply a Shift record name.')
  const name = file
  if (w.key(w.path(name)) !== name)
    throw new Error(`File-backed record. Edit ${diskPath(p, recordPath(raw.name, p.settings.files))} directly.`)
  const r = all[name] ?? { revision: '', text: '' }
  if (`${DIR}/${name}` === SHIFT_FILE && pendingMap(r.text)) throw new Error('Map import is pending. Retry at the next session start.')
  if (!r.revision && (await w.disk.exists(`${p.root}/${w.path(name)}`)))
    throw new Error('Existing Markdown record. Use import to adopt the internal files, or edit the original file.')
  if (action === 'list') return `${label} ${r.revision || 'new'}`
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
    const lines = [`Deleted ${label}.`]
    await addAddresses(p, lines, [{ index: 0, path: DIR + '/' + name, source: null, before: {} }])
    return lines[0]!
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
    if (!version || revision !== r.revision)
      throw new RevisionConflict('Record changed. Read the whole record, review the changes and reapply only the edits still needed.')
    next = replacementText(r.text, raw)
  }
  const bad = recordProblem(name, next)
  if (bad) throw new Error(bad)
  // A crash after committing an apply can leave its draft. Identical text is
  // already saved, so the same request can finish cleaning up without a write.
  const expected = action === 'apply' && r.text === next && r.revision ? r.revision : revision
  return async () => {
    const written = await w.put({ [name]: { text: next, revision: expected } }, undefined, worker ? 'Worker' : 'Main')
    const saved = written[name]
    if (!saved) throw new Error('Missing record after write.')
    const budget = name === NAMES.owner ? await ownerSnapshot(p, saved.text) : undefined
    const warning =
      budget && r.text !== saved.text && (budget.main || budget.worker) ? budgetNotice(await ownerSnapshot(p, r.text), budget) : ''
    await receipt?.(p, w.path(name), r.revision ? r.text : null, saved.text, budget).catch(() => {})
    const response = [`${label} ${saved.revision}`, warning].filter(Boolean)
    const path = DIR + '/' + name
    if (hasAddresses(p) && knowledgePath(path) && (await workerAccess(p)(path)))
      await addAddresses(p, response, [
        { index: 0, direct: true, path, source: addressSource(path, saved.text), before: shadowPrint(addressSource(path, r.text).shape) },
      ])
    const result = response.join('\n')
    if (action === 'apply') {
      try {
        await draft('remove', revision, next)
      } catch (error) {
        return `${result}\nThe record was saved. Check remaining drafts before editing again. ${String(error)}`
      }
    }
    return result
  }
}

// Use the same revision fence as editable documents, without applying document
// formatting or making the glossary an ordinary entry in the document map.
function projectGlossary(p: Project) {
  const path = p.settings.files.glossary
  return (
    p.set.has('files.glossary') && path !== GLOSSARY && path.endsWith('.md') && !path.split('/').some(part => /^\.(git|shift)$/i.test(part))
  )
}

async function glossaryVersion(p: Project) {
  const { glossary: file, owner, shift } = p.settings.files
  if (p.problem || !p.settings.enabled || file === owner || file === shift || !(await workerAccess(p)(file, false)))
    throw Error('Choose a shared project glossary path.')
  const kept = await keepRecordsOut(p, true)
  if ('deny' in kept) throw Error(kept.deny)
  return archiveCall<{ revision: string; text: string | null }>(p, { action: 'document-read', file })
}

async function editProjectGlossary(p: Project, raw: Record<string, unknown>, receipt?: Receipt) {
  const file = p.settings.files.glossary
  const current = await glossaryVersion(p)
  const revision = current.text === null ? 'new' : current.revision
  if (raw.action === 'list') return `glossary ${revision}`
  if (raw.action !== 'replace') throw Error('Use shift_read or replace for a project glossary.')
  if (raw.revision !== revision) throw new RevisionConflict(DOCUMENT_CONFLICT)
  const text = replacementText(current.text ?? '', raw)
  const problem = recordProblem(NAMES.glossary, text)
  if (problem) throw Error(problem)
  return async () => {
    const result = await archiveCall<{ revision: string } | null>(p, {
      action: 'document-write',
      file,
      revision,
      text,
      create: current.text === null,
    })
    if (!result) throw new RevisionConflict(DOCUMENT_CONFLICT)
    await receipt?.(p, file, current.text, text).catch(() => {})
    return `glossary ${result.revision}`
  }
}
