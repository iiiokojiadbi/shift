import { mapBounds, mapParts, readMapped, shadowIndex } from './docs'
import { handBack, sessionFiles, taskCounts } from './flows'
import { BOARD, KNOWLEDGE, KNOWLEDGE_GROUPS, knowledgeGroup, LETTER, NAMES } from './layout'
import { ownerGroups, textCounts } from './owner-budget'
import type { Project } from './project'
import { archiveCall, hasArchive, NEXT_SAVED, type SavedEntry } from './saved'
import {
  continuePrompt,
  fileBlock,
  renderHistoryEntry,
  renderRecent,
  renderSessionFiles,
  renderWorkerContext,
  waitContext,
} from './texts/prompts'
import { sessionDoctrine } from './tools'
import type { SupportLevel } from './types'

const labels = {
  session: 'Session',
  doctrine: 'Instructions',
  continuation: 'Continue message',
  recent: 'Recent shifts',
  remarks: 'Document remarks',
  draft: 'Working letter',
  estimate: 'Letter estimate (latest completion)',
  missing: 'Letter (missing)',
  framing: 'Message framing',
  map: 'Documentation and knowledge map',
  rules: 'Project rules and framing',
  ownerGroup: 'Ungrouped rules',
  documentation: 'Documentation',
  runbook: 'Runbooks',
  experience: 'Experience',
  mechanism: 'Mechanisms',
  saved: 'Saved letters',
  available: 'On demand',
  file: 'File',
  unavailable: 'Unavailable',
}
type Kind = keyof typeof labels
type Role = 'main' | 'worker'
type Options = { level?: SupportLevel; role?: Role; details?: boolean }
type Source = {
  kind: Kind
  text?: string
  path?: string
  children?: Source[]
  target?: 'record' | 'document' | 'decisions' | 'history' | 'letter'
  remainder?: Kind
}
export type SizeRow = Pick<Source, 'kind' | 'path' | 'target'> & { tokens: number; children?: SizeRow[] }
export type SizeTree = { role: Role; method: 'o200k_base' | 'estimate'; total: number; included: SizeRow[]; outside: SizeRow[] }

function grouped(rows: Source[]): Source[] {
  const groups = ['documentation', ...KNOWLEDGE_GROUPS] as const
  return groups.flatMap(kind => {
    const children = rows.filter(
      ({ path = '' }) => (path.startsWith(`${KNOWLEDGE}/`) ? knowledgeGroup(path.slice(KNOWLEDGE.length + 1)) : 'documentation') === kind,
    )
    return children.length ? [{ kind, children }] : []
  })
}

// Send text only to the bundled local process. Only counts and path metadata leave the report.
async function measure(project: Project, role: Role, included: Source[], outside: Source[]): Promise<SizeTree> {
  const texts: string[] = []
  function collect(row: Source) {
    if (row.text !== undefined) texts.push(row.text)
    row.children?.forEach(collect)
  }
  included.forEach(collect)
  outside.forEach(collect)
  const { counts, estimated } = await textCounts(project, texts)
  const totalOf = (rows: SizeRow[]) => rows.reduce((n, row) => n + row.tokens, 0)
  let next = 0
  function render({ kind, path, text, children, target, remainder }: Source): SizeRow {
    const measured = text === undefined ? undefined : counts[next++]
    const items = children?.map(render)
    const sum = items ? totalOf(items) : 0
    if (items && remainder && measured !== undefined && measured > sum) items.push({ kind: remainder, tokens: measured - sum })
    return { kind, path, target, tokens: measured ?? sum, children: items }
  }
  const rows = included.map(render)
  return { role, method: estimated ? 'estimate' : 'o200k_base', total: totalOf(rows), included: rows, outside: outside.map(render) }
}

export async function contextSizes(project: Project, { level, role = 'main', details = true }: Options = {}): Promise<SizeTree> {
  const files = await sessionFiles(project, { refresh: false, role })
  const worker =
    role === 'worker'
      ? renderWorkerContext(files, project.settings.docs.shadow.length ? 'shadow' : project.settings.docs.dirs.length > 0)
      : null
  const doctrine = worker?.observation.doctrine ?? sessionDoctrine(project.settings, level).doctrine
  const session = worker?.text ?? [doctrine, renderSessionFiles(files, await taskCounts(project))].filter(Boolean).join('\n\n')
  const rows: Source[] = [
    { kind: 'doctrine', text: doctrine },
    ...files.map(({ path, text }): Source => ({ kind: 'file', path, text: fileBlock(path, text) })),
  ]
  const included: Source[] = [{ kind: 'session', text: session, children: rows, remainder: 'framing' }]
  const outside: Source[] = []
  const paths = project.settings.files
  for (const { path, text } of files) {
    const target = path === paths.owner ? 'decisions' : path === paths.shift || path === paths.glossary ? 'record' : undefined
    const file = rows.find(row => row.path === path)
    if (!file) continue
    if (target) file.target = target
    if (path === paths.owner && details) {
      const groups = ownerGroups(text).filter(group => group.text)
      if (groups.length) {
        file.children = groups.map(group => ({ kind: 'ownerGroup', path: group.heading, text: group.text }))
        file.remainder = 'framing'
      }
    }
    if (path !== paths.shift) continue
    const lines = text.split('\n')
    const { start, end } = mapBounds(lines)
    if (end < 0) continue
    const map: Source = { kind: 'map', text: lines.slice(start, end + 1).join('\n') }
    file.children = [map]
    file.remainder = 'rules'
    if (!details) continue
    const hints: Source[] = [],
      available: Source[] = []
    const shadow = project.settings.docs.shadow.length ? await shadowIndex(project) : undefined
    for (const [name, entry] of mapParts(text).entries) {
      const hint: Source = { kind: 'file', path: name, text: entry }
      hints.push(hint)
      if (name === LETTER) continue
      if (name === BOARD || name === paths.glossary || name === paths.owner) {
        hint.target = name === paths.owner ? 'decisions' : 'record'
        continue
      }
      const body =
        shadow && !name.startsWith(`${KNOWLEDGE}/`)
          ? (shadow[name]?.text ?? null)
          : await readMapped(project, name, undefined, role).catch(() => null)
      if (body === null) available.push({ kind: 'unavailable', path: name })
      else {
        hint.target = 'document'
        const includedFile = rows.find(item => item.path === name)
        if (includedFile) includedFile.target = 'document'
        else available.push({ kind: 'file', path: name, text: body, target: 'document' })
      }
    }
    map.children = grouped(hints)
    map.remainder = 'framing'
    if (available.length) outside.push({ kind: 'available', children: grouped(available) })
  }
  if (role === 'main') {
    // Read letters in the same snapshot as their IDs. Rotation may run between calls.
    const retained = (await hasArchive(project))
      ? (await archiveCall<SavedEntry[]>(project, { action: 'list', key: 'sizes', letters: 3 })).reverse()
      : []
    const latest = retained.filter(e => e.state === 'complete').sort((a, b) => (b.completion ?? 0) - (a.completion ?? 0))[0]
    const saved: Source[] = []
    for (const e of retained.slice(0, 3)) {
      const letter = e.files?.[NAMES.letter]
      if (letter !== undefined) saved.push({ kind: 'file', path: e.id, text: letter, target: 'letter' })
    }
    if (saved.length) outside.push({ kind: 'saved', children: saved })
    if (level === 1) return measure(project, role, included, outside)
    const draft = project.actor ? await project.store.read(`${project.root}/${LETTER}`) : null
    const back = await handBack(project, NEXT_SAVED, project.actor)
    const letter = draft ?? latest?.files?.[NAMES.letter] ?? ''
    const children: Source[] = []
    if (back.work) children.push({ kind: 'file', path: BOARD, text: back.work.board, target: 'record' })
    const recent: Source = { kind: 'recent', text: renderRecent(back.recent) }
    if (details && back.recent.entries.length) {
      recent.children = back.recent.entries.map(entry => ({
        kind: 'file',
        path: entry.name,
        text: renderHistoryEntry(entry),
        target: 'history',
      }))
      recent.remainder = 'framing'
    }
    children.push(recent)
    if (back.remarks) children.push({ kind: 'remarks', text: back.remarks })
    if (draft === null && letter && latest) children.push({ kind: 'estimate', text: letter.trim(), path: latest.id, target: 'letter' })
    else children.push({ kind: draft !== null ? 'draft' : 'missing', text: letter.trim() })
    included.push({
      kind: 'continuation',
      text: level === 2 ? waitContext(letter, back) : continuePrompt(letter, back),
      children,
      remainder: 'framing',
    })
  }
  return measure(project, role, included, outside)
}

export async function sizeReport(project: Project, options: Options = {}): Promise<string> {
  if (!project.settings.enabled) return 'Shift is disabled in this project.'
  const report = await contextSizes(project, { ...options, details: options.details ?? false })
  const row = (label: string, n: number) => `${String(n).padStart(7)}  ${label.replace(/[\r\n]/g, ' ')}`
  const lines = [
    report.method === 'estimate' ? 'Estimated text tokens (4 characters per token).' : 'Text tokens (o200k_base).',
    row(
      report.role === 'worker'
        ? 'Worker session'
        : options.level === 1
          ? 'Session'
          : options.level === 2
            ? 'Session + resume'
            : 'Session + continue',
      report.total,
    ),
  ]
  function list(rows: SizeRow[], indent = '') {
    for (const item of rows) {
      lines.push(
        row(
          indent +
            (item.kind === 'estimate'
              ? labels.estimate
              : item.kind === 'continuation' && options.level === 2
                ? 'Wait message'
                : (item.path ?? labels[item.kind])) +
            (item.kind === 'unavailable' ? ' (unavailable)' : ''),
          item.tokens,
        ),
      )
      if (item.children) list(item.children, `${indent}  `)
    }
  }
  list(report.included)
  if (report.outside.length) {
    lines.push('Outside total:')
    list(report.outside)
  }
  return lines.join('\n')
}
