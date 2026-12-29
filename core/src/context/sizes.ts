import { alwaysPath, readScope, workerAccess } from '../documents/access'
import { shadowChecks } from '../documents/checks'
import { mapBounds, mapParts, startupPins } from '../documents/map-format'
import { type ShadowPresentation } from '../documents/map-render'
import { readMapped } from '../documents/read'
import { type ShadowIndex } from '../documents/scan'
import { characterCount, type DocumentSizes, type TextSize } from '../documents/shadow'
import { PATH_RESERVE } from '../documents/startup-map'
import { BOARD, DECISIONS, GLOSSARY, KNOWLEDGE, LETTER, MAP, NAMES, NEXT_SAVED, shiftLabel } from '../layout'
import { savedEntries } from '../project/archive'
import type { Project } from '../project/load'
import { decisionGroups, textCounts } from '../records/decision-budget'
import { recordLabel, recordPath } from '../records/names'
import { handBack } from '../shift/flows'
import { fileBlock, nativePrompt, renderHistoryEntry, renderRecent, renderSessionFiles, waitContext } from '../texts/prompts'
import type { SupportLevel } from '../types'
import { sessionDoctrine, workerContext, type WorkerProfile } from './instructions'
import { sessionSnapshot } from './session'
import { taskCounts } from './tasks'

const labels = {
  session: 'Session',
  doctrine: 'Instructions',
  continuation: 'Native recovery',
  recent: 'Recent shifts',
  activeCases: 'Cases in progress',
  remarks: 'Document remarks',
  draft: 'Working letter',
  estimate: 'Letter estimate (latest completion)',
  missing: 'Letter (missing)',
  framing: 'Message framing',
  map: 'Documentation and knowledge map',
  rules: 'Project rules and framing',
  decisionGroup: 'Ungrouped rules',
  documentation: 'Documentation',
  annotations: 'Annotations',
  saved: 'Saved letters',
  available: 'On demand',
  file: 'File',
  unavailable: 'Unavailable',
}
type Kind = keyof typeof labels
type Role = 'main' | 'worker'
type Options = { level?: SupportLevel; canContinue?: boolean; role?: Role; workerProfile?: WorkerProfile; details?: boolean }
type Source = {
  kind: Kind
  text?: string
  path?: string
  children?: Source[]
  target?: 'record' | 'document' | 'decisions' | 'history' | 'letter'
  size?: TextSize
  remainder?: Kind
}
export type SizeRow = Pick<Source, 'kind' | 'path' | 'target'> & TextSize & { children?: SizeRow[] }
type DocumentRow = ReturnType<typeof shadowChecks> & {
  path: string
  available: boolean
  folded: boolean
  overflow: boolean
  description: boolean
  summaries: number
  reviews: number
  headings: number
  virtual: number
  sizes?: DocumentSizes
}
type DocumentsReport = {
  limit: number
  reserve: number
  reserveUsed: number
  overflow: number
  omittedRows: number
  startup: TextSize
  full: TextSize
  estimated: boolean
  rows: DocumentRow[]
}

function documentsReport(
  snapshot: ShadowIndex,
  presentation: ShadowPresentation,
  docs: Project['settings']['docs'],
): DocumentsReport | undefined {
  const { plan } = presentation
  const folded = new Set(plan.folded)
  const overflow = new Set(plan.overflow)
  const rows = Object.entries(snapshot).map(([path, { shape, hints, sizes, stamp }]) => ({
    ...shadowChecks({ shape, hints, stamp }, docs),
    path,
    available: !!shape,
    folded: folded.has(path),
    overflow: overflow.has(path),
    description: !!hints?.description,
    summaries: hints?.sections.filter(h => h.summary).length ?? 0,
    reviews: hints?.reviews?.length ?? 0,
    headings: shape?.boundaries.filter(([title]) => title).length ?? 0,
    virtual: hints?.sections.filter(h => h.first !== undefined).length ?? 0,
    sizes,
  }))
  return {
    limit: docs.startupTokens,
    reserve: PATH_RESERVE,
    reserveUsed: plan.reserveUsed,
    overflow: overflow.size,
    omittedRows: plan.omittedRows,
    estimated: !!plan.estimated,
    startup: { characters: characterCount(plan.text), tokens: plan.tokens },
    full: { characters: characterCount(presentation.full), tokens: plan.fullTokens },
    rows,
  }
}

export type SizeTree = {
  documents?: DocumentsReport
  role: Role
  method: 'o200k_base' | 'estimate'
  total: number
  included: SizeRow[]
  outside: SizeRow[]
}

function grouped(rows: Source[]): Source[] {
  const groups = ['documentation', 'annotations'] as const
  return groups.flatMap(kind => {
    const children = rows.filter(({ path = '' }) => (path.startsWith(`${KNOWLEDGE}/`) ? 'annotations' : 'documentation') === kind)
    return children.length ? [{ kind, children }] : []
  })
}

// Send text only to the bundled local process. Only counts and path metadata leave the report.
async function measure(
  project: Project,
  role: Role,
  included: Source[],
  outside: Source[],
  documents?: DocumentsReport,
  presentation?: ShadowPresentation,
): Promise<SizeTree> {
  const texts: string[] = []
  function collect(row: Source) {
    if (row.text !== undefined) texts.push(row.text)
    row.children?.forEach(collect)
  }
  included.forEach(collect)
  outside.forEach(collect)
  // The startup path can prove a short list fits without counting tokens.
  // Measure both projections with the rest of the report in one call.
  const measureMap = documents?.estimated && presentation && !presentation.plan.folded.length && !presentation.plan.overflow.length
  if (measureMap) texts.push(presentation.plan.text, presentation.full)
  const { counts, estimated } = await textCounts(project, texts)
  if (measureMap && !estimated) {
    documents.estimated = false
    documents.startup.tokens = counts.at(-2)!
    documents.full.tokens = counts.at(-1)!
  }
  const totalOf = (rows: SizeRow[]) => rows.reduce((n, row) => n + row.tokens, 0)
  let next = 0
  function render({ kind, path, text, children, target, remainder, size }: Source): SizeRow {
    const measured = text === undefined ? size?.tokens : counts[next++]
    const items = children?.map(render)
    const sum = items ? totalOf(items) : 0
    const charSum = items?.reduce((n, item) => n + item.characters, 0) ?? 0
    const characters = text === undefined ? (size?.characters ?? charSum) : characterCount(text)
    if (items && remainder && measured !== undefined && (measured > sum || characters > charSum))
      items.push({ kind: remainder, tokens: Math.max(0, measured - sum), characters: Math.max(0, characters - charSum) })
    return { kind, path, target, tokens: measured ?? sum, characters, children: items }
  }
  const rows = included.map(render)
  return {
    documents,
    role,
    method: estimated ? 'estimate' : 'o200k_base',
    total: totalOf(rows),
    included: rows,
    outside: outside.map(render),
  }
}

export async function contextSizes(
  project: Project,
  { level = 1, canContinue = true, role = 'main', workerProfile = 'read', details = true }: Options = {},
): Promise<SizeTree> {
  project = readScope(project)
  const { files, shadow, presentation } = await sessionSnapshot(project, {
    refresh: false,
    role,
    contextOnly: role === 'worker' && workerProfile === 'context',
  })
  const documents = shadow && presentation ? documentsReport(shadow, presentation, project.settings.docs) : undefined
  const worker = role === 'worker' ? workerContext(project.settings, files, workerProfile) : null
  const doctrine = worker?.observation.doctrine ?? sessionDoctrine(project.settings, level, canContinue).doctrine
  const session = worker?.text ?? [doctrine, renderSessionFiles(files, await taskCounts(project))].filter(Boolean).join('\n\n')
  const rows: Source[] = [
    { kind: 'doctrine', text: doctrine },
    ...files.map(({ path, text, name }): Source => ({ kind: 'file', path, text: fileBlock(path, text, name) })),
  ]
  const included: Source[] = [{ kind: 'session', text: session, children: rows, remainder: 'framing' }]
  const outside: Source[] = []
  for (const { path, text } of files) {
    const target = path === DECISIONS ? 'decisions' : path === MAP || path === GLOSSARY ? 'record' : undefined
    const file = rows.find(row => row.path === path)
    if (!file) continue
    if (target) file.target = target
    else if (role === 'main' && alwaysPath(project, path)) file.target = 'document'
    if (path === DECISIONS && details) {
      file.children = []
      for (const group of decisionGroups(text)) {
        if (group.text) file.children.push({ kind: 'decisionGroup', path: group.heading, text: group.text })
      }
      file.remainder = 'framing'
    }
    if (path !== MAP) continue
    const lines = text.split('\n')
    const { start, end } = mapBounds(lines)
    if (end < 0) continue
    const map: Source = { kind: 'map', text: lines.slice(start, end + 1).join('\n') }
    file.children = [map]
    file.remainder = 'rules'
    if (!details) continue
    const hints: Source[] = [],
      available: Source[] = []
    // Include grouped files on demand, but charge only delivered entries to the session.
    if (shadow)
      for (const [name, row] of Object.entries(shadow)) {
        if (row.sizes || row.text !== undefined)
          available.push({ kind: 'file', path: name, target: 'document', size: row.sizes?.file, text: row.sizes ? undefined : row.text })
        else available.push({ kind: 'unavailable', path: name })
      }
    const { entries } = mapParts(text)
    for (const line of lines.slice(start + 1, end)) {
      const id = /^- (#[1-9]\d*) /.exec(line)?.[1]
      if (id) entries.set(recordPath(id), line)
    }
    for (const pin of startupPins(lines, start, end)) {
      const entry = entries.get(pin.path)
      entries.set(pin.path, entry ? entry + '\n' + pin.text : pin.text)
    }
    const allowed = role === 'worker' ? workerAccess(project) : undefined
    const articles = new Set<string>()
    for (const path of entries.keys()) {
      if (path.startsWith(KNOWLEDGE + '/') && (!allowed || (await allowed(path)))) articles.add(path)
    }
    await project.working?.preload([...articles]).catch(() => {})
    for (const [name, entry] of entries) {
      const hint: Source = { kind: 'file', path: name, text: entry }
      hints.push(hint)
      if (name === LETTER) continue
      if (name === BOARD || name === GLOSSARY || name === DECISIONS) {
        hint.target = name === DECISIONS ? 'decisions' : 'record'
        continue
      }
      if (shadow && !name.startsWith(`${KNOWLEDGE}/`)) {
        if (shadow[name]?.shape) hint.target = 'document'
        continue
      }
      // Size previews do not issue or retire short addresses.
      const body = name.startsWith(KNOWLEDGE + '/')
        ? articles.has(name)
          ? await project.store.read(project.root + '/' + name).catch(() => null)
          : null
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
    const retained = (await savedEntries(project, { key: 'sizes', letters: 3 })).reverse()
    const latest = retained.filter(e => e.state === 'complete').sort((a, b) => (b.completion ?? 0) - (a.completion ?? 0))[0]
    const saved: Source[] = []
    for (const e of retained.slice(0, 3)) {
      const letter = e.files?.[NAMES.letter]
      if (letter !== undefined) saved.push({ kind: 'file', path: e.id, text: letter, target: 'letter' })
    }
    if (saved.length) outside.push({ kind: 'saved', children: saved })
    const draft = project.actor ? await project.store.read(`${project.root}/${LETTER}`) : null
    const back = await handBack(project, NEXT_SAVED, project.actor)
    const letter = draft ?? latest?.files?.[NAMES.letter] ?? ''
    const children: Source[] = []
    if (back.board !== null) children.push({ kind: 'file', path: BOARD, text: back.board, target: 'record' })
    if (back.activeCases) children.push({ kind: 'activeCases', text: back.activeCases })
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
      text: level === 2 ? waitContext(letter, back) : nativePrompt(letter, back),
      children,
      remainder: 'framing',
    })
  }
  return measure(project, role, included, outside, documents, presentation)
}

export async function sizeReport(project: Project, options: Options = {}): Promise<string> {
  if (!project.settings.enabled) return 'Shift is disabled in this project.'
  const report = await contextSizes(project, { ...options, details: options.details ?? false })
  const row = (label: string, n: number) => `${String(n).padStart(7)}  ${label.replace(/[\r\n]/g, ' ')}`
  const lines = [
    report.method === 'estimate' ? 'Estimated text tokens (4 characters per token).' : 'Text tokens (o200k_base).',
    row(
      report.role === 'worker' ? 'Worker session' : options.level === 2 ? 'Session + explicit wait' : 'Session + native recovery',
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
                : item.path
                  ? item.target === 'letter' || item.target === 'history'
                    ? shiftLabel(item.path)
                    : recordLabel(item.path)
                  : labels[item.kind]) +
            (item.kind === 'unavailable' ? ' (unavailable)' : ''),
          item.tokens,
        ),
      )
      if (item.children) list(item.children, `${indent}  `)
    }
  }
  if (report.documents) {
    const { startup, full, limit, rows, estimated, reserveUsed, reserve, overflow, omittedRows } = report.documents
    lines.push(
      `Startup map budget${estimated ? ' (byte estimate)' : ''} — ${startup.tokens - reserveUsed}/${limit} tokens, reserve ${reserveUsed}/${reserve} for ${overflow} document paths, full ${full.tokens} tokens outside total, ${rows.filter(row => row.folded).length} of ${rows.length} files folded.`,
    )
    if (omittedRows) lines.push(`Omitted rows for annotations, manual paths and assets — ${omittedRows}.`)
  }
  list(report.included)
  if (report.outside.length) {
    lines.push('Outside total:')
    list(report.outside)
  }
  return lines.join('\n')
}
