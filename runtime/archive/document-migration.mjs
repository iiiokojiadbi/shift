import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { anchorIndex, editableToc, managedNavigation, parseSettings, shadowSettings } from './anchors.mjs'
import { annotation, binding, navigation, pendingDescription, retainedHints, shadowKey, sourceAt, sourceText } from './annotations.mjs'
import { documentCheckout } from './document-checkout.mjs'
import { checkSettings, cleanupConflict, document, replaceFile, settingsPath, shadowFile } from './document-files.mjs'
import { contentID } from './records.mjs'
import { openStore } from './store.mjs'

const markerID = ({ title, summary }) => contentID(JSON.stringify([title, summary]))

function importedRecord(root, record, snapshot, report, guard) {
  const tree = contentID(root)
  const { description, sections } = report
  const { saved, anchors, descriptionSource } = navigation(root, record, snapshot)
  const next = {
    description: saved.descriptionPending ? '' : saved.description || description,
    ...(saved.descriptionPending ? pendingDescription(saved, descriptionSource) : {}),
    sections: [...saved.sections],
  }
  const conflicts = []
  if (description && saved.description && description !== saved.description) conflicts.push('description')
  if (/<!--\s*\/?shift:docs/.test(description)) conflicts.push('reserved marker')
  for (const { title, summary } of sections) {
    try {
      if (!title || /<!--\s*\/?shift:docs/.test(title + summary)) throw Error('Invalid heading or hint')
      const old = next.sections.find(row => row.title === title)
      if (old && (old.summary !== summary || old.virtual)) throw Error('Different private hint')
      if (!old) next.sections.push({ title, summary, source: snapshot.digest, anchor: anchors().captureHint(title) })
    } catch (error) {
      conflicts.push(`${title}: ${error.message}`)
    }
  }
  // Never promote a previous description or a stale section to a new file version.
  if (!snapshot.current && (saved.description || saved.sections.length)) conflicts.push('previous version')
  if (conflicts.length) {
    report.conflicts = conflicts
    return record
  }
  report.status = 'ready'
  const versions = record.versions.filter(row => row !== snapshot.current)
  versions.unshift({ digest: snapshot.digest, tree, hints: next, checkout: documentCheckout(root, record.path, guard, snapshot.current) })
  const markers = { ...record.markers, [tree]: sections.map(markerID) }
  return { ...record, versions, markers, managed: [...(record.managed ?? []), tree], revision: randomUUID() }
}

// Rebuild the preview under the same SQLite writer as the commit. A single
// conflict prevents all writes. Per-tree receipts protect subsequent removals.
export function importManaged(root, store, request) {
  const tree = contentID(root)
  const reports = []
  const changes = []
  const revisions = []
  for (const path of request.paths) {
    if (!path.endsWith('.md')) throw Error('Managed import only accepts Markdown files.')
    const record = annotation(store, path)
    const file = shadowFile(root, path)
    if (!file) throw Error('Document selection changed. Preview again.')
    const snapshot = sourceAt(root, file, record)
    revisions.push([path, snapshot.revision])
    const { description, sections, archived, pins } = managedNavigation(snapshot.text)
    const report = { path, description, sections, archived, pins }
    reports.push(report)
    if (record.managed?.includes(tree)) {
      report.status = 'already imported'
      continue
    }
    const updated = importedRecord(root, record, snapshot, report, request.checkout)
    if (updated !== record) changes.push(updated)
  }
  const revision = contentID(JSON.stringify(revisions))
  if (request.action === 'shadow-preview') return { revision, documents: reports }
  if (request.revision !== revision) throw Error('Revision conflict. Preview Shadow Docs again.')
  if (reports.some(row => row.conflicts)) throw Error('Resolve conflicts in the Shadow Docs preview first.')
  for (const row of changes) store.setProof(shadowKey(row.path), row)
  return { imported: changes.length, skipped: reports.length - changes.length }
}

function cleanupSettings(before, switching) {
  if (before === null) throw Error('Create .shift/settings.toml with the intended Managed roots before cleanup.')
  const parsed = parseSettings(before)
  if (typeof parsed === 'string') throw Error(parsed)
  const { dirs, shadow } = parsed.settings.docs
  if (!switching) {
    if (!shadow.length) throw Error('Use shadow-cleanup only in Shadow Docs.')
    return { settings: before, roots: shadow }
  }
  if (!dirs.length || dirs.some(dir => dir.split('/').some(part => /^\.(git|shift)$/i.test(part))))
    throw Error('Select public Managed documentation roots before switching to Shadow Docs.')
  const text = shadowSettings(before)
  const next = parseSettings(text)
  if (typeof next === 'string' || JSON.stringify(next.settings.docs.shadow) !== JSON.stringify(dirs))
    throw Error('Check the documentation roots before switching to Shadow Docs.')
  return { settings: text, roots: dirs }
}

// Keep every other byte, including the separator following each retained line.
function withoutSummaries(text, lines) {
  const remove = new Set(lines)
  return text
    .split(/(?<=\n)/)
    .filter((_, i) => !remove.has(i + 1))
    .join('')
}

// Recapture only verified locations. A passage spanning a deleted line needs
// human review, as does any hint whose target was already in doubt.
function cleanedRecord(root, record, source, report, tocMode, guard) {
  const { tree, saved, hints, positions, anchors: original, descriptionSource } = navigation(root, record, source)
  // Legacy imports kept no marker receipts. Only matching saved hints
  // demonstrate that the advice made it out of the public document.
  const known = new Set(record.markers?.[tree] ?? saved.sections.filter(row => !row.virtual && row.anchor).map(markerID))
  const plan = tocMode && !report.archived ? editableToc(source.text, tocMode === 'remove') : undefined
  let replacement = ''
  let lines = []
  if (tocMode) {
    report.tocState = report.archived ? 'archived' : (plan?.state ?? 'absent')
    if (plan && plan.state !== 'manual' && (tocMode === 'remove' || plan.state === 'stale')) {
      const rows = source.text.split(/(?<=\n)/)
      const first = plan.first + (tocMode === 'remove' ? 0 : 1)
      const after = plan.end + (tocMode === 'remove' ? 1 : 0)
      const newline = rows[plan.first].endsWith('\r\n') ? '\r\n' : '\n'
      replacement = tocMode === 'remove' ? '' : plan.rows.map(title => title + newline).join('')
      report.edit = { first, after, before: rows.slice(first, after).join(''), replacement }
      lines = rows.slice(first, after).map((_, i) => first + i + 1)
    }
  } else lines = report.sections.filter(row => known.has(markerID(row)) && original().unique(row.title)).map(row => row.line)
  report.lines = lines
  if (!lines.length && !report.edit) {
    report.review = hints.reviews?.map(row => row.title || 'File description') ?? []
    return record
  }
  const target = sourceText(root, applyCleanup(source.text, lines, report.edit), record)
  const anchors = anchorIndex(target.text)
  const matches = new Map(positions.map(row => [row.title, row]))
  const shift = at => {
    let lo = 0
    let hi = lines.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (lines[mid] <= at) lo = mid + 1
      else hi = mid
    }
    return at - lo + (report.edit && at >= report.edit.after ? (replacement.match(/\n/g)?.length ?? 0) : 0)
  }
  const sections = saved.sections.map((row, index) => {
    const match = matches.get(row.title)
    const pending = { ...row, pending: true }
    if (!match || match.state === 'review') return pending
    const first = shift(match.first)
    const after = shift(match.after)
    if (row.virtual && report.edit && match.first < report.edit.after && match.after > report.edit.first) return pending
    if (row.virtual && after - first !== match.after - match.first) return pending
    try {
      // A pre-upgrade retry must reproduce the already prepared anchor.
      // Do not add an optional diagnostic fingerprint to that snapshot.
      const legacy = target.current && !target.current.hints.sections[index]?.anchor?.proseV1
      const capture = legacy ? anchors.capture : anchors.captureHint
      const anchor = capture(row.title, row.virtual ? `${first + 1}-${after}` : undefined)
      if (anchor.first !== first || (row.virtual && anchor.hash !== row.anchor.hash)) return pending
      return { ...row, source: target.digest, anchor, ...(row.virtual ? { binding: binding(row) } : {}) }
    } catch {
      return pending
    }
  })
  const descriptionPending = hints.reviews?.some(row => !row.title)
  const previous = descriptionPending ? pendingDescription(saved, descriptionSource) : {}
  const next = { description: hints.description, ...previous, sections }
  report.rebased = sections.filter(row => !row.pending).length
  report.review = sections.filter(row => row.pending).map(row => row.title)
  if (descriptionPending) report.review.unshift('File description')
  if (target.current) {
    if (JSON.stringify(target.current.hints) !== JSON.stringify(next))
      report.conflicts = ['Different private hints for the cleaned version']
    return record
  }
  // The exact pre-cleanup snapshot stays usable if file publication fails.
  // A fresh preview can then reuse the prepared destination without a journal.
  const versions = [...record.versions]
  const checkout = documentCheckout(root, record.path, guard, source.current)
  if (!source.current)
    versions.unshift({
      tree,
      checkout,
      digest: source.digest,
      hints: { ...retainedHints(saved, hints), ...previous },
    })
  versions.unshift({ tree, digest: target.digest, hints: next, checkout })
  return { ...record, versions, revision: randomUUID() }
}

function applyCleanup(text, lines, edit) {
  if (!edit) return withoutSummaries(text, lines)
  const rows = text.split(/(?<=\n)/)
  return rows.slice(0, edit.first).join('') + edit.replacement + rows.slice(edit.after).join('')
}

export function prepareCleanup(root, store, request) {
  const tocMode = request.state === 'update' || request.state === 'remove' ? request.state : undefined
  const before = request.expected?.settings ?? null
  checkSettings(root, before)
  const switching = request.state === 'switch'
  const { settings, roots } = cleanupSettings(before, switching)
  const tree = contentID(root)
  const changes = []
  const files = []
  const documents = []
  let imported = 0
  for (const path of request.paths) {
    if (!path.endsWith('.md')) throw Error('Expected a Markdown file.')
    const original = annotation(store, path)
    const file = shadowFile(root, path)
    if (!file) throw Error(cleanupConflict)
    const source = sourceAt(root, file, original)
    const report = { path, ...managedNavigation(source.text, true), lines: [], review: [], rebased: 0 }
    documents.push(report)
    let record = original
    if (original.managed?.includes(tree)) report.status = 'already imported'
    else if (switching) {
      record = importedRecord(root, original, source, report, request.checkout)
      if (record !== original) imported++
    } else report.status = 'not imported'
    if (record.managed?.includes(tree))
      record = cleanedRecord(root, record, sourceText(root, source.text, record), report, tocMode, request.checkout)
    const removed = new Set(report.lines)
    report.retained = report.markers.filter(line => !removed.has(line))
    delete report.markers
    if (record !== original) changes.push(record)
    files.push({
      path,
      digest: source.digest,
      revision: original.revision,
      prepared: record.revision,
      lines: report.lines,
      edit: report.edit,
    })
  }
  const revision = contentID(
    JSON.stringify([
      request.state,
      before,
      settings,
      files.map(({ path, digest, revision, lines, edit }) => [path, digest, revision, lines, edit]),
    ]),
  )
  const result = {
    switching,
    roots,
    imported,
    documents,
    ...(tocMode ? { tocMode, blocks: documents.filter(row => row.edit).length } : {}),
    comments: tocMode ? 0 : documents.reduce((n, row) => n + row.lines.length, 0),
    review: documents.reduce((n, row) => n + row.review.length, 0),
  }
  if (request.action === 'shadow-clean-preview') return { ...result, revision }
  if (request.revision !== revision) throw Error(cleanupConflict)
  if (documents.some(row => row.conflicts)) throw Error('Resolve conflicts in the cleanup preview first.')
  for (const row of changes) store.setProof(shadowKey(row.path), row)
  return { before, settings, root, files, result }
}

// No history mutation here. Hold the annotation writer through publication,
// and the editor writer while comparing and replacing each document.
export function publishCleanup(history, store, { before, settings, root, files, result }) {
  if (realpathSync(dirname(dirname(history))) !== root) throw Error(cleanupConflict)
  for (const { path, digest, prepared } of files) {
    const file = shadowFile(root, path)
    const record = annotation(store, path)
    if (!file || record.revision !== prepared || sourceAt(root, file, record).digest !== digest) throw Error(cleanupConflict)
  }
  const path = checkSettings(root, before)
  if (result.switching && replaceFile(root, settingsPath, path, before, settings, false, false)) throw Error(cleanupConflict)
  if (!result.comments && !result.blocks) return result
  const db = openStore(join(dirname(history), 'documents.db'))
  try {
    for (const { path: file, digest, lines, edit } of files) {
      if (!lines.length && !edit) continue
      db.transactionSync(() => {
        checkSettings(root, settings)
        const current = document(db, root, { action: 'document-read', file, shadow: true })
        if (current.text === null || contentID(root + '\0' + current.text) !== digest) throw Error(cleanupConflict)
        const text = applyCleanup(current.text, lines, edit)
        if (!document(db, root, { action: 'document-write', file, revision: current.revision, text })) throw Error(cleanupConflict)
      })
    }
    return result
  } finally {
    db.close()
  }
}
