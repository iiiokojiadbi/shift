import { docStamps, TOC_END, TOC_START, withMap, workerAccess } from './docs'
import { lineOutside, mappedSections, textFingerprint } from './markdown'
import type { Project } from './project'
import type { SessionFile } from './types'
import { sourceOf } from './working'

// Keep the deadline with the live observation only. A cold hook or restored
// checkpoint verifies the content once, without persisting a heartbeat.
const verified = new WeakMap<object, number>()
export function contentCheck(previous?: object | null) {
  const now = Date.now()
  const last = previous && verified.get(previous)
  const due = !last || now < last || now - last >= 20_000
  return {
    due,
    finish(next: object) {
      verified.set(next, due ? now : last)
    },
  }
}

// A session remembers only fingerprints and section names, never a second copy
// of a document. Small unsectioned files can also identify a changed span.
export type OutlinePrint = { hash: number; sections?: [string, number][]; rows?: number[] }
export function outlinePrint(text: string): OutlinePrint {
  const lines = text.split('\n')
  const start = lineOutside(lines, line => line.trim() === TOC_START)
  const end = start < 0 ? -1 : lineOutside(lines, line => line.trim() === TOC_END, start + 1)
  if (end >= 0) {
    const first = start && !lines[start - 1]?.trim() ? start - 1 : start
    lines.splice(first, end - first + 1)
  }
  const body = lines.join('\n')
  const hash = textFingerprint(body)
  const topics = mappedSections(body)
  if (!topics.length) return lines.length <= 512 && end < 0 ? { hash, rows: lines.map(textFingerprint) } : { hash }
  const sections: [string, number][] = topics.map((heading, i) => [
    heading.title,
    textFingerprint(
      lines
        .slice(heading.line, (topics[i + 1]?.line ?? lines.length + 1) - 1)
        .join('\n')
        .trim(),
    ),
  ])
  return { hash, sections }
}

export function describeChange(old: OutlinePrint, now: OutlinePrint) {
  const names: string[] = []
  const before = old.sections ?? []
  const after = now.sections ?? []
  const missing = before.slice()
  for (const [name, hash] of after) {
    const same = missing.findIndex(p => p[0] === name && p[1] === hash)
    if (same >= 0) missing.splice(same, 1)
    else names.push(name)
  }
  for (const [name] of missing) if (!names.includes(name)) names.push(name)
  if (names.length) return [...new Set(names)].join(' · ')
  const a = old.rows
  const b = now.rows
  if (!a || !b) return ''
  let first = 0
  while (first < a.length && a[first] === b[first]) first++
  let last = b.length
  let end = a.length
  while (end > first && last > first && a[end - 1] === b[last - 1]) {
    end--
    last--
  }
  if (last <= first) return `removed from line ${first + 1}`
  return last === first + 1 ? `line ${last}` : `lines ${first + 1}-${last}`
}

export type WorkerWatch = { root: string; files: Record<string, { stamp: string; print: OutlinePrint }> }

// A successful write advances only the matching file in the writer's watch.
// Leave a pending external edit visible if the writer had not seen its base.
export function acknowledgeWorkerWrite(
  watch: WorkerWatch | undefined,
  project: Project,
  path: string,
  before: string | null,
  after: string | null,
  _budget?: unknown,
) {
  if (!watch || watch.root !== project.root || after === null) return watch
  const old = watch.files[path]
  if (before === null ? !!old : old?.print.hash !== outlinePrint(before).hash) return watch
  const key = project.working?.key(path)
  const stamp = key ? (project.working?.saved.get(key) ?? '') : ''
  return { root: watch.root, files: { ...watch.files, [path]: { stamp, print: outlinePrint(after) } } }
}

// Each worker has an independent cursor. Its shared inputs have already been
// filtered for this role. Never consult the parent's working letter or board.
export async function workerChanges(project: Project, shared: SessionFile[], previous?: WorkerWatch, allowed = workerAccess(project)) {
  const old = previous?.root === project.root ? previous.files : undefined
  const files: WorkerWatch['files'] = Object.create(null)
  const check = contentCheck(old)
  const stamps = await docStamps(project)
  const settings = project.settings.files
  for (const path of [settings.owner, settings.glossary, settings.shift]) delete stamps[path]
  for (const { path, text } of shared) {
    const key = project.working?.key(path)
    const stamp = key ? ((await project.working?.all())?.[key]?.revision ?? '') : ''
    files[path] = { stamp, print: outlinePrint(path === settings.shift ? withMap(text, '').trim() : text) }
  }
  for (const [path, stamp] of Object.entries(stamps)) {
    if (!(await allowed(path))) continue
    const prior = old?.[path]
    if (!check.due && prior?.stamp === stamp) {
      files[path] = prior
      continue
    }
    const text = await project.store.read(`${project.root}/${path}`)
    if (text !== null) files[path] = { stamp, print: outlinePrint(text) }
    else if (prior) files[path] = prior
  }
  const rows: string[] = []
  if (old) {
    for (const [path, entry] of Object.entries(files)) {
      const prior = old[path]
      if (!prior) rows.push(`+ ${path}${await sourceOf(project, path, '', entry.stamp)}`)
      else if (prior.print.hash !== entry.print.hash) {
        const detail = describeChange(prior.print, entry.print)
        rows.push(`~ ${path}${await sourceOf(project, path, prior.stamp, entry.stamp)}${detail ? ` — ${detail}` : ''}`)
      }
    }
    for (const path of Object.keys(old)) {
      if (Object.hasOwn(files, path) || !(await allowed(path, false))) continue
      if ((await project.store.exists(`${project.root}/${path}`)) && ![settings.owner, settings.glossary, settings.shift].includes(path)) {
        const prior = old[path]
        if (prior) files[path] = prior
      } else rows.push(`- ${path}`)
    }
  }
  check.finish(files)
  // An unchanged rewrite only updates the fast path in memory. A previously
  // visible path that became private must still be retired from the checkpoint.
  const persistWatch =
    !old ||
    rows.length > 0 ||
    Object.keys(files).some(path => files[path]?.stamp.startsWith('r-') && files[path]?.stamp !== old[path]?.stamp) ||
    Object.keys(old).length !== Object.keys(files).length
  if (old && !persistWatch && Object.keys(files).every(path => old[path]?.stamp === files[path]?.stamp)) {
    check.finish(old)
    return { watch: previous, notice: '', persistWatch }
  }
  const notice = rows.length ? `Project knowledge updated. Reread affected sections before acting.\n${rows.join('\n')}` : ''
  return { watch: { root: project.root, files }, notice, persistWatch }
}
