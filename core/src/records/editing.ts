import { type Receipt } from '../context/delivery'
import { workerAccess } from '../documents/access'
import { addAddresses, addressSource, type AddressWatch, hasAddresses, knowledgePath } from '../documents/addresses'
import { DOCUMENT_CONFLICT, documentVersion, shadowRecord } from '../documents/edits'
import { shadowIndex } from '../documents/scan'
import { reviewWatch, shadowPrint } from '../documents/shadow'
import { DIR, NAMES, READ_TOOL, SHIFT_FILE, storageName } from '../layout'
import { shadowMode } from '../markdown'
import { archiveCall } from '../project/archive'
import { type Project } from '../project/load'
import { pendingMap } from '../project/map-import'
import { keepRecordsOut } from '../project/privacy'
import { recordHelp } from '../texts/tools'
import { field } from '../tools/input'
import { checkNewKnowledge } from './authoring'
import { inspectOptions, type PreparedRecord, recordBatch, RevisionConflict } from './batch'
import { diskPath, glossaryVersion, projectGlossary } from './location'
import { verifyMechanism } from './mechanisms'
import { agentName, recordFile, recordPath } from './names'
import { budgetNotice, ownerSnapshot } from './owner-budget'
import { parseReplacement, type Replacement } from './replacement'
import { recordProblem } from './validation'

async function editDocument(p: Project, raw: Record<string, unknown>, replace: Replacement, receipt?: Receipt) {
  const path = field(raw, 'path')
  const revision = field(raw, 'revision')
  const current = await documentVersion(p, path, undefined, hasAddresses(p))
  if (current.revision !== revision) throw new RevisionConflict(DOCUMENT_CONFLICT)
  let text = replace(current.text, p.settings.docs.shadow.length ? shadowMode(path) : false)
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
    return recordBatch(p, raw, receipt, (item, apply) => prepareRecord(p, item, receipt, worker, apply), worker ? '' : recordHelp(raw))
  const result = await prepareRecord(p, raw, receipt, worker)
  return typeof result === 'function' ? result() : result
}

async function prepareRecord(
  p: Project,
  raw: Record<string, unknown>,
  receipt: Receipt | undefined,
  worker: boolean,
  prepared?: Replacement,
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
  if (raw.descriptionOnly !== undefined && (raw.action !== 'prepare' || raw.path === undefined))
    throw Error('Use descriptionOnly only when preparing a document description.')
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
  const replace = prepared ?? (raw.action === 'replace' ? parseReplacement(raw) : undefined)
  if (raw.path !== undefined) {
    if (!replace) throw Error('Use path with replace, revision and either lines with replacement or edits.')
    return editDocument(p, raw, replace, receipt)
  }
  if (raw.action === 'inspect' || raw.action === 'confirm') return verifyMechanism(p, raw)
  if (file === NAMES.glossary && projectGlossary(p)) return editProjectGlossary(p, raw, replace, receipt)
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

  let next: string
  if (action === 'apply') {
    next = await draft<string>('read', revision)
  } else {
    if (!replace) throw new Error('Unknown record action.')
    if (!version || revision !== r.revision)
      throw new RevisionConflict('Record changed. Read the whole record, review the changes and reapply only the edits still needed.')
    next = replace(r.text)
  }
  const bad = recordProblem(name, next)
  if (bad) throw new Error(bad)
  const advice = !r.revision && name.startsWith('knowledge/') ? checkNewKnowledge(agentName(name), next) : ''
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
    const response = [`${label} ${saved.revision}`, warning, advice].filter(Boolean)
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

async function editProjectGlossary(p: Project, raw: Record<string, unknown>, replace: Replacement | undefined, receipt?: Receipt) {
  const file = p.settings.files.glossary
  const current = await glossaryVersion(p)
  const revision = current.text === null ? 'new' : current.revision
  if (raw.action === 'list') return `glossary ${revision}`
  if (!replace) throw Error('Use shift_read or replace for a project glossary.')
  if (raw.revision !== revision) throw new RevisionConflict(DOCUMENT_CONFLICT)
  const text = replace(current.text ?? '')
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
