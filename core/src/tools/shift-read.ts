import { addressRows, type MapUpdate, readMap } from '../context/map-reads'
import { type ContextHost, observeContext } from '../context/observations'
import { activeCases, readCases } from '../context/tasks'
import { readingPath, readScope, workerAccess } from '../documents/access'
import { addressTargets, knowledgePath, observeAddresses, observeAddressSource, unavailableID } from '../documents/addresses'
import { documentVersion } from '../documents/edits'
import { addressedReads, mappedSource, type ReadBatch, readSources } from '../documents/read'
import { GLOSSARY } from '../layout'
import { type HeadingMode, sectionRange, type ShadowHints, shadowMode } from '../markdown'
import { type Project } from '../project/load'
import type { ShiftRole } from '../project/role'
import { annotationPage, formatAnnotationPage, readAnnotations } from '../records/annotations'
import { annotationGraph } from '../records/graph'
import { knowledgeFile, recordLabel, recordPath } from '../records/names'
import { type Passage, readNotices } from '../records/read-notice'
import { recordLines } from '../records/replacement'
import { agentRevision } from '../records/revisions'
import { readSourceMap } from '../records/source-map'
import { renderSources } from '../records/sources'
import { decisionsForSession } from '../records/validation'
import { resultHeader } from '../texts/tools'
import { field, parsePath } from './input'

export type ReadAccess = {
  role: ShiftRole
  host?: ContextHost
  checkRead?: (path: string) => Promise<void>
  editShared?: boolean
  subagent?: boolean
  childSession?: string
  updateMap?: MapUpdate
  mapCancelled?: () => boolean
}

function numberedText(text: string, section?: string, shadow: HeadingMode = false, hints?: ShadowHints) {
  const range = section === undefined ? { first: 0, after: undefined } : sectionRange(text, section, shadow, hints)
  return recordLines(text)
    .slice(range.first, range.after)
    .map((line, i) => `${range.first + i + 1} | ${line}`)
    .join('')
}

function readBatch(raw: Record<string, unknown>): Record<string, unknown>[] | undefined {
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

function readSelection(text: string, raw: Record<string, unknown>, knowledge = false) {
  const numbered = raw.numbered === true
  if (raw.sections === undefined && raw.section === undefined) return { body: numbered ? numberedText(text) : text }
  if (raw.sections !== undefined && raw.section !== undefined) throw Error('Use section or sections, not both.')
  const titles = raw.sections === undefined ? [raw.section] : raw.sections
  if (!Array.isArray(titles) || !titles.length || titles.some(title => typeof title !== 'string' || !title.trim()))
    throw Error('Provide exact section headings.')
  const rows = recordLines(text)
  const ranges = [...new Set<string>(titles)]
    .map(title => ({ title, ...sectionRange(text, title, false, undefined, knowledge) }))
    .sort((a, b) => a.first - b.first)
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

// Never return the unfiltered stored map or a worker's unfiltered decisions.
// Rendered maps are for navigation, not revision-fenced editing.
type ReadBlock = {
  path: string
  text: string
  prefix?: string
  passage?: Passage
  heading?: string
  label?: string
}

async function readNamed(p: Project, raw: Record<string, unknown>, call: ReadAccess, name: string, path: string, batch?: ReadBatch) {
  const worker = call.role === 'worker' || !!call.subagent
  const knowledge = knowledgePath(path)
  if (worker && name === 'decisions') {
    const text = await p.store.read(`${p.root}/${path}`)
    if (text === null) throw Error('Record missing.')
    return { path, text: readSelection(decisionsForSession(text, 'worker'), raw).body }
  }
  if (name === 'map') {
    const refresh = !raw.numbered && raw.sections === undefined && raw.section === undefined
    const selection =
      refresh && !raw.full && (call.updateMap || raw.missing) ? addressRows(call.updateMap, raw.missing as string | undefined) : undefined
    const source = await mappedSource(p, path, worker ? 'worker' : 'main', { issued: selection })
    if (refresh) {
      if (call.mapCancelled?.()) throw Error('Map read cancelled.')
      return {
        path,
        text: await readMap(
          source.text,
          call.updateMap,
          raw.full === true,
          raw.missing as string | undefined,
          'locations' in source ? source.locations : undefined,
          'collections' in source ? source.collections : undefined,
        ),
      }
    }
    return { path, text: readSelection(source.text, raw).body }
  }
  const editable = !worker || (call.editShared === true && !call.subagent)
  const key = p.working?.key(path)
  const current = key ? await p.working!.get(key) : undefined
  const revision = editable ? current?.revision : undefined
  const text = current?.text ?? (await p.store.read(`${p.root}/${path}`))
  if (knowledge) await observeAddressSource(p, path, text, undefined, undefined, batch?.addresses)
  if (text === null) {
    if (!editable) throw Error('Record missing.')
    if (key && !p.working?.session) return { path, text: 'Record missing. A session identity is required to edit records.' }
    if (knowledge) return { path, text: 'Record missing. Create another annotation with prepare and annotation="new".' }
    const draft = key && !worker ? 'checkout or ' : ''
    return { path, text: `Record missing. Use ${draft}replace with revision="new", lines="all" and the complete text in replacement.` }
  }
  const prefix = revision ? agentRevision(revision) + '\n' : ''
  const selection = readSelection(text, raw, knowledge)
  if (name === 'board' && !raw.numbered && raw.section === undefined && raw.sections === undefined) {
    const cases = await activeCases(p, call.checkRead)
    return { path, prefix, text: cases ? selection.body + '\n\n---\n\n' + cases : selection.body }
  }
  const passage = !raw.numbered && (knowledge || name === 'glossary') ? { path, text, range: selection.ranges } : undefined
  return { path, prefix, passage, text: selection.body }
}

type PreparedRead = { source?: string; read(batch?: ReadBatch): Promise<ReadBlock> }

async function prepareRead(project: Project, call: ReadAccess, raw: Record<string, unknown>): Promise<PreparedRead> {
  if (raw.id !== undefined) throw Error('Use ids for short addresses, or id inside reads.')
  if (raw.numbered !== undefined && typeof raw.numbered !== 'boolean') throw Error('Use a boolean for numbered.')
  if (raw.name !== undefined) {
    if (raw.path !== undefined) throw Error('Use name or path, not both.')
    const name = field(raw, 'name')
    const path = recordPath(name)
    const knowledge = knowledgePath(path)
    if (
      (call.role === 'worker' || call.subagent) &&
      (name === 'board' || name === 'letter' || !(await workerAccess(project)(path, knowledge)))
    )
      throw Error('Workers can read the shared map, decisions, glossary and knowledge only.')
    await call.checkRead?.(path)
    return {
      source: knowledge ? path : undefined,
      async read(batch) {
        const result = await readNamed(project, raw, call, name, path, batch)
        const heading = typeof raw.section === 'string' ? raw.section : undefined
        return { ...result, ...(heading ? { heading } : {}) }
      },
    }
  }
  if (raw.sections !== undefined) throw Error('Use sections with a named record.')
  const path = parsePath(raw, 'path')
  if (!path) throw Error('Provide a Shift name or a document path from the map.')
  if (raw.section !== undefined && (typeof raw.section !== 'string' || !raw.section.trim())) throw Error('Name a section heading.')

  const requested = path.replace(/^\.\//, '')
  const extra = project.settings.files.always.includes(requested)
  const resolved = extra ? requested : readingPath(path)
  const label = recordLabel(resolved)
  if (label !== resolved && resolved.startsWith('.shift/')) throw Error(`Use shift_read(name="${label}") for this record.`)
  await call.checkRead?.(resolved)
  return {
    source: !raw.numbered && !extra ? resolved : undefined,
    read: batch => readFile(project, call, raw, path, resolved, extra, batch),
  }
}

async function readFile(
  project: Project,
  call: ReadAccess,
  raw: Record<string, unknown>,
  path: string,
  resolved: string,
  extra: boolean,
  batch?: ReadBatch,
) {
  const section = typeof raw.section === 'string' ? raw.section : undefined
  let result: string
  let passage: Passage | undefined
  if (raw.numbered === true && !call.subagent && call.role === 'main' && extra) {
    const source = await mappedSource(project, path, 'main')
    result = numberedText(source.text, section, source.shadow)
  } else if (raw.numbered === true) {
    const shadow = !!project.settings.docs.sources.length && !resolved.startsWith('.shift/')
    const editable =
      !call.subagent && (call.role === 'main' || (call.editShared && (await workerAccess(project)(path)) && !knowledgePath(path)))
    if (!editable) {
      const source = await mappedSource(project, path, 'worker')
      result = numberedText(source.text, section, source.shadow, source.hints)
    } else {
      const saved = await documentVersion(project, path, undefined, shadow && !!section)
      result = `${saved.revision}\n${numberedText(saved.text, section, shadow && shadowMode(path), saved.hints)}`
    }
  } else {
    const source = await mappedSource(project, path, !call.subagent && call.role === 'main' ? 'main' : 'worker', { batch })
    const range = section === undefined ? undefined : sectionRange(source.text, section, source.shadow, source.hints)
    const body = range ? source.text.split('\n').slice(range.first, range.after).join('\n').trimEnd() : source.text
    passage = { path: resolved, text: source.text, range }
    result = body
  }
  return { path: resolved, passage, text: result, ...(section === undefined ? {} : { heading: section }) }
}

async function readAddresses(project: Project, ids: string[], partial: boolean, call: ReadAccess) {
  const targets = await addressTargets(project, [...new Set(ids)], partial)
  const role = call.role === 'main' && !call.subagent ? 'main' : 'worker'
  const rows = await addressedReads(project, targets, { role, partial, checkRead: call.checkRead })
  const blocks = new Map<string, ReadBlock>()
  for (const { id, label, fullText, range, ...block } of rows) {
    blocks.set(id, { label, ...block, passage: { path: block.path, text: fullText, range } })
  }
  return blocks
}

export async function readDocuments(project: Project, call: ReadAccess, raw: Record<string, unknown>) {
  project = readScope(project)
  if (raw.sources !== undefined || raw.query !== undefined) return readSourceMap(project, raw, call.checkRead)
  if (raw.link !== undefined) throw Error('Unknown read selector.')
  if (raw.annotation === 'graph') {
    if (Object.keys(raw).some(k => raw[k] !== undefined && !['annotation', 'path', 'name', 'source'].includes(k)))
      throw Error('Use graph with a path, annotation name or place ID.')
    const path = raw.path === undefined ? undefined : field(raw, 'path')
    if (path) await call.checkRead?.(path)
    return JSON.stringify(
      await annotationGraph(project, {
        path,
        annotation: raw.name === undefined ? undefined : field(raw, 'name'),
        place: raw.source === undefined ? undefined : field(raw, 'source'),
      }),
    )
  }
  const selection = raw.annotation
  const page = selection === 'at' || selection === 'review'
  const named =
    selection === 'at' && raw.path === undefined && typeof raw.name === 'string' && (raw.name === 'glossary' || !!knowledgeFile(raw.name))
  if (raw.after !== undefined && !page) throw Error('Use after only with annotation="at" or "review".')
  if (raw.case !== undefined || raw.annotation !== undefined) {
    const key = raw.case !== undefined ? 'case' : 'annotation'
    const value = raw[key]
    const extra = Object.keys(raw).filter(k => k !== key && raw[k] !== undefined)
    let text: string
    if (key === 'case') {
      if (typeof value !== 'string' || !/^(?:list|archived|[A-Z][A-Z0-9]{0,11}-[1-9]\d*)$/.test(value) || extra.length)
        throw Error('Use case alone with list, archived or a case or epic ID.')
      await call.checkRead?.('.shift/cases/data.mdb')
      text = await readCases(project, value)
    } else if (
      typeof value !== 'string' ||
      !/^(?:G?#\d+|annotations|at|review)$/.test(value) ||
      extra.some(k => !page || (k !== 'after' && !(selection === 'at' && k === (named ? 'name' : 'path'))))
    )
      throw Error('Use annotation alone with #ID, annotations or review, or use "at" with a project path or a knowledge or glossary name.')
    else if (page) {
      if (typeof raw.path === 'string' && knowledgeFile(raw.path)) throw Error('Use name for knowledge annotations.')
      const result = await annotationPage(project, selection, named ? (raw.name === 'glossary' ? GLOSSARY : raw.name) : raw.path, raw.after)
      const path = named ? ', name=' + JSON.stringify(raw.name) : selection === 'at' ? ', path=' + JSON.stringify(raw.path) : ''
      text = formatAnnotationPage(
        result,
        result.next && 'Next: shift_read(annotation="' + selection + '"' + path + ', after="' + result.next + '")',
      )
    } else text = await readAnnotations(project, value)
    if (call.host)
      await observeContext(project, call.host, call.subagent ? call.childSession : project.actor, 'shift-read', {
        kind: 'read',
        role: call.role === 'worker' || call.subagent ? 'worker' : 'main',
        path: value === 'annotations' ? value : key + ':' + value,
        text,
      })
    return text
  }
  if (raw.full !== undefined || raw.missing !== undefined) {
    if (
      raw.name !== 'map' ||
      (raw.full !== undefined && typeof raw.full !== 'boolean') ||
      (raw.missing !== undefined && (typeof raw.missing !== 'string' || !raw.missing.trim() || raw.full)) ||
      raw.section !== undefined ||
      raw.sections !== undefined ||
      raw.numbered
    )
      throw Error('Use full or missing only with name="map" alone.')
  }
  const batch = readBatch(raw)
  const ids = batch?.flatMap(row => (typeof row.id === 'string' ? [row.id] : [])) ?? []
  const partial = raw.partial === true
  const addressed = ids.length
    ? await readAddresses(project, ids, partial, call).catch(() => {
        if (!partial) throw Error(unavailableID)
        return new Map<string, ReadBlock>()
      })
    : new Map<string, ReadBlock>()
  const prepared: (PreparedRead | ReadBlock | string)[] = []
  for (const row of batch ?? [raw]) {
    try {
      if (typeof row.id === 'string' && batch) {
        const block = addressed.get(row.id)
        if (!block) throw Error(unavailableID)
        prepared.push(block)
      } else prepared.push(await prepareRead(project, batch ? { ...call, updateMap: undefined } : call, row))
    } catch (error) {
      if (!partial) throw error
      prepared.push(String(error))
    }
  }
  const paths = prepared.flatMap(row => (typeof row !== 'string' && 'source' in row && row.source ? [row.source] : []))
  const sources = paths.length > 1 ? await readSources(project, paths) : undefined
  const rows: (ReadBlock | string)[] = []
  try {
    for (const row of prepared) {
      try {
        rows.push(typeof row !== 'string' && 'read' in row ? await row.read(sources) : row)
      } catch (error) {
        if (!partial) throw error
        rows.push(String(error))
      }
    }
  } finally {
    if (sources) await observeAddresses(project, sources.addresses)
  }
  const checks = await readNotices(
    project,
    rows.map(row => (typeof row === 'string' ? undefined : row.passage)),
    !batch && raw.name !== undefined,
  )
  const notices = renderSources(checks.map(check => check?.sources))
  const results = []
  for (const [i, row] of rows.entries()) {
    if (typeof row === 'string') {
      results.push(rows.length > 1 ? `${resultHeader('ERROR', i, rows.length)}\n${row}` : `ERROR [1] ${row}`)
      continue
    }
    const { label, prefix = '', passage: _passage, ...block } = row
    const notice = checks[i]
    block.text = prefix + (notice ? notice.marks + notices[i] : '') + block.text + (notice?.route ?? '')
    if (call.host)
      await observeContext(project, call.host, call.subagent ? call.childSession : project.actor, 'shift-read', {
        kind: 'read',
        role: call.role === 'worker' || call.subagent ? 'worker' : 'main',
        ...block,
      })
    const header =
      rows.length > 1
        ? resultHeader(label ?? [recordLabel(block.path), block.heading].filter(Boolean).join(' → '), i, rows.length)
        : (label ?? recordLabel(block.path))
    results.push(batch ? `${header}\n${block.text}` : block.text)
  }
  return results.join('\n\n')
}
