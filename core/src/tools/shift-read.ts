import { observeContext } from '../context/observations'
import { readCases } from '../context/tasks'
import { readScope } from '../documents/access'
import { unavailableID } from '../documents/addresses'
import { GLOSSARY } from '../layout'
import type { Project } from '../project/load'
import { annotationPage, formatAnnotationPage, readAnnotations } from '../records/annotations'
import { annotationGraph } from '../records/graph'
import { knowledgeFile } from '../records/names'
import { readSourceMap } from '../records/source-map'
import { field } from './input'
import { type ReadAccess, ReadOperation } from './read-operation'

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
      !/^(?:[GC]?#\d+|annotations|at|review)$/.test(value) ||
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
  return ReadOperation.run(project, call, raw, readBatch(raw))
}
